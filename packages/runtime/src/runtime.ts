/** BotRuntime 实现：单个 Bot 的 Pi Durable Harness 生命周期、会话输入、后台任务与用量。 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  AgentDoc,
  ConversationBusy,
  ConversationIdle,
  GenerationTask,
  Harness,
  InboxDoc,
  LiveDoc,
  ProviderDoc,
  defineDoc,
  defineExtension,
} from "@earendil-works/pi-durable";
import type {
  AgentChange,
  CompactionSettings,
  Conversation,
  ConversationId,
  Cursor,
  ConversationWatch,
  EntryRecord,
  Extension,
  LiveState,
  RegistrySnapshot,
  Task,
  TaskGraph,
  TaskGraphWatch,
  TaskId,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  Attachment,
  BotStatus,
  DocQuote,
  DocumentMessage,
  MessageNoteItem,
  MessageQuote,
  MessageView,
  MessagesPage,
  ProviderLoginHint,
  ProviderLoginState,
  ThinkingLevel,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
} from "@sbot/protocol";
import type {
  BackgroundTaskInfo,
  BotInputDraft,
  BotRuntime,
  HistorySearchInput,
  HistorySearchResult,
  OpenBotRuntimeOptions,
  ResumeResult,
  RuntimeEvent,
  RuntimeProviderInput,
  WorkerInfo,
  WorkerNote,
} from "./types.ts";
import { ContinueRunError } from "./types.ts";
import {
  AnswerEntry,
  AdmittedUserInputEntry,
  BotMessageEntry,
  ExpiredEntry,
  QuestionTimeoutNudgeEntry,
  QuestionTimeoutNudgeAdmittedEntry,
  InternalInputEntry,
  QuestionEntry,
  SystemStatusEntry,
  UserMessageEntry,
  entryData,
  answerMapOf,
  failureInfoOf,
  inputPeerOriginOf,
  isRecoverableFailure,
  projectAll,
  type FailureInfo,
  type PeerRef,
} from "./entries.ts";
import { searchProjectedHistory } from "./history-search.ts";
import { TASK_KIND } from "./kinds.ts";
import { UsageStore, wrapModelsWithUsage } from "./usage.ts";
import { TimingStore } from "./timing.ts";
import { ProviderManager } from "./providers.ts";
import { deleteWorkerRows } from "./delete-worker.ts";
import {
  WORKER_BOT_REPLY_KEY,
  WORKER_ANCHOR_NAME,
  WorkerBotReplySignal,
  createWorkerAnchorTask,
  type WorkerAnchorInput,
} from "./worker-task.ts";
import { PendingDeleteStore } from "./pending-deletes.ts";
import { WorkerDirectory } from "./worker-directory.ts";
import { StreamProjector } from "./stream-projector.ts";
import { createQuestionTimeoutTask, QUESTION_TIMEOUT_TASK_NAME, type QuestionTimeoutHost } from "./question-timeout.ts";
import { withInternalEventMarker } from "./internal-input.ts";
import { inputTimeLine } from "./time.ts";
import { createLogger, redact, type Logger } from "./log.ts";
import { CompactionManager } from "./compaction.ts";

const DB_FILE = "runtime.sqlite";
const ROOT = BACKGROUND_CONTEXT;

const TaskKeysDoc = defineDoc<{ keys: { [key: string]: JsonValue } }>({
  kind: "sbot.task_keys",
  version: 1,
  scope: "session",
  initial: () => ({ keys: {} }),
  checkpointWhen: () => false,
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 可见用户消息 id：带 requestId 时确定性生成（重试/去重稳定），否则新生成。 */
export function messageIdFor(requestId: string | undefined): string {
  const seed = requestId && requestId !== "" ? requestId : randomUUID();
  return "msg_" + createHash("sha1").update(seed).digest("hex").slice(0, 16);
}

function isImageAttachment(a: Attachment): boolean {
  const kind = (a.kind ?? "").toLowerCase();
  if (kind === "dir") return false;
  if (kind.startsWith("image/")) return true;
  const name = (a.name ?? a.path ?? "").toLowerCase();
  return /\.(png|jpe?g|gif|webp|bmp)$/.test(name);
}

const DEFAULT_COMPACTION_BOT_TOKENS = 500_000;
const DEFAULT_COMPACTION_WORKER_TOKENS = 300_000;
/** 触发压缩时给模型回答预留的最小空间；模型窗口小于配置阈值时用它回退 */
const MIN_COMPACTION_RESERVE_TOKENS = 16_384;

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

function mimeOf(nameOrPath: string, kind?: string): string {
  if (kind && kind.includes("/")) return kind;
  const ext = nameOrPath.toLowerCase().split(".").pop() ?? "";
  return IMAGE_MIME[ext] ?? "application/octet-stream";
}

export class Runtime implements BotRuntime {
  readonly botId: string;
  rootConversationId: string;

  private readonly options: OpenBotRuntimeOptions;
  private readonly logger: Logger;
  private readonly providers: ProviderManager;
  private readonly usageStore: UsageStore;
  private readonly timingStore: TimingStore;
  /** 运行时观测到的 Bot 主会话 run 身份（inputs 或 answer 后的 afterRun 阶段）；工具轮交接不换轮 */
  private rootRunKey: string | null = null;
  private readonly pendingStore: PendingDeleteStore;
  private readonly directory: WorkerDirectory;
  private readonly projector: StreamProjector;
  private harness: Harness | null = null;
  private root: Conversation | null = null;
  private rootWatch: ConversationWatch | null = null;
  private taskWatch: TaskGraphWatch | null = null;
  private graph: TaskGraph = { tasks: {} };
  private workerAnchorTask: ReturnType<typeof createWorkerAnchorTask>;
  private questionTimeoutTask: ReturnType<typeof createQuestionTimeoutTask>;
  private questionTimeoutMinutes = 10;
  /** messageId → 超时任务 id */
  private questionTasks = new Map<string, string>();
  private trackedTaskDefs = new Map<string, Task<never, never, never, never>>();
  /** 活跃 anchor 任务 id → Worker 会话 id */
  private anchorWorkers = new Map<string, string>();
  /** 已提交输入（submission id）→ 来源：对端 Bot 或普通用户/内部通道 */
  private submissionOrigins = new Map<string, PeerRef | "user">();
  private compactionThresholds: { botTokens: number; workerTokens: number };
  private readonly compaction: CompactionManager;
  /** Bot 主模型在 Bot 定义里的 modelRef（"model:<id>" 或空）；用于压缩状态判断模型与窗口 */
  private rootModelRef = "";

  private busy = false;
  private cachedStatus: { status: BotStatus; workers: number } = { status: "idle", workers: 0 };
  private sessionConversations = new Map<string, string>();
  private sessionResolved = new Set<string>();
  private refreshChain: Promise<void> = Promise.resolve();
  private closing = false;

  constructor(options: OpenBotRuntimeOptions) {
    this.options = options;
    this.botId = options.botId;
    this.rootConversationId = "";
    this.compactionThresholds = {
      botTokens: options.compaction?.botTokens ?? DEFAULT_COMPACTION_BOT_TOKENS,
      workerTokens: options.compaction?.workerTokens ?? DEFAULT_COMPACTION_WORKER_TOKENS,
    };
    if (typeof options.questionTimeout === "number" && options.questionTimeout > 0) {
      this.questionTimeoutMinutes = options.questionTimeout;
    }
    this.logger = createLogger({ botId: options.botId, component: "runtime" });
    this.providers = new ProviderManager({
      botId: options.botId,
      botDir: options.botDir,
      dataDir: options.dataDir,
      logger: this.logger,
      onLoginChange: (providerId) => {
        try {
          this.options.onProviderLogin?.(providerId);
        } catch (error) {
          this.logger.warn("onProviderLogin callback failed", { providerId, error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    this.usageStore = new UsageStore(
      path.join(options.botDir, "usage.jsonl"),
      (sessionId) => this.sessionConversations.get(sessionId),
      async (conversationId) => {
        if (conversationId === this.rootConversationId) return "bot";
        const meta = await this.directory.metaOf(conversationId).catch(() => null);
        return meta ? "worker" : undefined;
      },
    );
    this.timingStore = new TimingStore(path.join(options.botDir, "timing.jsonl"));
    this.pendingStore = new PendingDeleteStore(
      options.botDir,
      path.join(options.botDir, DB_FILE),
      this.logger,
      () => this.closing,
      () => this.finalizePendingDeletes(),
    );
    this.directory = new WorkerDirectory({
      requireHarness: () => this.requireHarness(),
      requireRoot: () => this.requireRoot(),
      graph: () => this.graph,
      rootConversationId: () => this.rootConversationId,
      isPendingDelete: (conversationId) => this.pendingStore.has(conversationId),
      workerIdForTask: (taskId) => this.anchorWorkers.get(taskId),
      describeModel: (ref) => this.providers.describeModelRef(ref),
      logger: this.logger,
    });
    this.projector = new StreamProjector({
      botId: options.botId,
      logger: this.logger,
      emit: (event) => this.emit(event),
      isClosing: () => this.closing,
      rootId: () => (this.root ? String(this.root.id) : null),
      onLiveState: (runBusy) => {
        this.busy = runBusy;
        this.refreshStatus();
      },
      onLiveSnapshot: (live) => {
        this.compaction.observeLive(live);
        this.observeRunTiming(live);
      },
      onViewHandled: (initial, busy) => {
        if (!initial && !busy && this.pendingStore.size > 0) this.pendingStore.schedule();
      },
      runInputsPeerOnly: (inputs) => this.runInputsPeerOnly(inputs),
      appendSystemStatus: (text, failure) => this.appendSystemStatus(text, failure),
      onRunFailure: options.onRunFailure,
    });
    this.workerAnchorTask = createWorkerAnchorTask({
      resolveSelection: (registry, extNames, toolNames) => this.resolveSelection(registry, extNames, toolNames),
      lastAssistantText: async (workerId, options) => this.directory.lastAnswer(workerId, options),
      compaction: () => this.compactionSettingsFor(this.compactionThresholds.workerTokens),
      trackSubmissionOrigin: (submissionId, peerOrigin) => {
        this.submissionOrigins.set(submissionId, peerOrigin ? { ...peerOrigin } : "user");
      },
      enqueueWorkerReport: options.enqueueWorkerReport,
      onWorkerSubmitted: (workerId, at) => {
        this.timingStore.beginTurn({ conversationId: workerId, source: "worker", startedAt: at });
      },
      onWorkerSettled: (workerId, at, outcome) => {
        this.timingStore.endTurn(workerId, {
          endedAt: at,
          ...(outcome.status === "done"
            ? {}
            : {
                failed: {
                  status: outcome.reason === "aborted" ? ("aborted" as const) : ("failed" as const),
                  ...(outcome.reason ? { reason: outcome.reason } : {}),
                },
              }),
        });
      },
      logger: this.logger,
    });
    const questionTimeoutHost: QuestionTimeoutHost = {
      questionState: (messageId) => this.questionStateOf(messageId),
      nudgeQuestion: (messageId) => this.nudgeQuestion(messageId),
    };
    this.questionTimeoutTask = createQuestionTimeoutTask(questionTimeoutHost);
    this.compaction = new CompactionManager({
      botId: options.botId,
      botDir: options.botDir,
      logger: this.logger,
      emit: (event) => this.emit(event),
      root: () => this.root,
      harness: () => this.harness,
      isClosing: () => this.closing,
      botTokens: () => this.compactionThresholds.botTokens,
      hasUsableModel: () => this.providers.resolveModel(this.rootModelRef) !== null,
      modelWindow: () => this.rootModelWindow(),
    });
  }

  // ------------------------------------------------------------------
  // 生命周期
  // ------------------------------------------------------------------

  async init(): Promise<void> {
    fs.mkdirSync(this.options.botDir, { recursive: true });
    this.pendingStore.processStartup();
    this.compaction.load();
    await this.providers.init(this.options.providers);
    this.usageStore.load();
    this.timingStore.load();
    this.installRuntimeTasks();
    await this.openHarness();
  }

  /** 更新提问超时分钟数；只影响之后发出的提问 */
  configureQuestionTimeout(minutes: number): void {
    if (Number.isFinite(minutes) && minutes > 0) this.questionTimeoutMinutes = minutes;
  }

  /** 旧版本可能在写入过期标记后、任务结算前中断；恢复的任务也不能补发。 */
  private questionReminderHandled(entries: readonly EntryRecord[], id: string): boolean {
    return entries.some((entry) =>
      (entry.kind === QuestionTimeoutNudgeAdmittedEntry.kind || entry.kind === ExpiredEntry.kind) &&
      entryData<{ messageId?: string }>(entry)?.messageId === id,
    );
  }

  /** 提问状态：已回答、已送达提醒或仍待回答（重读 transcript，供超时任务判定） */
  private async questionStateOf(messageId: string): Promise<"answered" | "nudged" | "open"> {
    const entries = await this.allRootEntries();
    const id = this.questionIdOf(entries, messageId);
    if (!id) return "nudged";
    if (answerMapOf(entries).has(id)) return "answered";
    return this.questionReminderHandled(entries, id) ? "nudged" : "open";
  }

  /** 按字符串或数字形式在 transcript 中找到提问 entry 的真实 id */
  private questionIdOf(entries: readonly EntryRecord[], messageId: string): string | null {
    const direct = entries.find((entry) => entry.kind === QuestionEntry.kind && String(entry.id) === messageId);
    if (direct) return String(direct.id);
    const idNum = Number(messageId);
    if (!Number.isFinite(idNum)) return null;
    const match = entries.find((entry) => entry.kind === QuestionEntry.kind && Number(entry.id) === idNum);
    return match ? String(match.id) : null;
  }

  /** 提问超时提醒：提醒创建与 Durable admission 分开记录；问题仍可回答。 */
  private async nudgeQuestion(messageId: string): Promise<void> {
    const root = this.requireRoot();
    const entries = await this.allRootEntries();
    const id = this.questionIdOf(entries, messageId);
    if (!id) return;
    const requestId = `question-timeout:${id}`;
    if (answerMapOf(entries).has(id) || this.questionReminderHandled(entries, id)) return;
    const created = entries.some(
      (entry) => entry.kind === QuestionTimeoutNudgeEntry.kind && entryData<{ messageId?: string }>(entry)?.messageId === id,
    );
    const question = entries.find((entry) => String(entry.id) === id);
    const data = question ? entryData<{ question?: string }>(question) : undefined;
    const now = Date.now();
    if (!created) {
      await root.commit((tx) => tx.appendEntry(QuestionTimeoutNudgeEntry, root.id, { data: { messageId: id, time: now } }), ROOT);
    }
    const text = `用户暂未回应提问：「${data?.question ?? ""}」。你可以搁置，或按已有信息自行安排；用户稍后作答会另行送达。`;
    await root.submit(
      {
        type: "input",
        content: withInternalEventMarker("提问超时", text),
        requestId,
        onAbort: "keep",
        entry: { kind: InternalInputEntry.kind, data: { from: "system", time: now } },
      },
      ROOT,
    );
    await root.commit(
      (tx) => tx.appendEntry(QuestionTimeoutNudgeAdmittedEntry, root.id, { data: { messageId: id, time: now, requestId } }),
      ROOT,
    );
  }

  /** 为提问启动超时任务；返回任务 id（未注册任务定义或时间无效时为 undefined） */
  private async startQuestionTimeout(messageId: string, time: number): Promise<string | undefined> {
    const minutes = this.questionTimeoutMinutes;
    if (!Number.isFinite(minutes) || minutes <= 0) return undefined;
    const until = (Number.isFinite(time) ? time : Date.now()) + minutes * 60_000;
    try {
      const { taskId } = await this.createBackgroundTask({
        taskName: QUESTION_TIMEOUT_TASK_NAME,
        input: { messageId, until },
        key: `question:${messageId}`,
      });
      this.questionTasks.set(messageId, taskId);
      return taskId;
    } catch (err) {
      this.logger.warn("start question timeout failed", { messageId, error: err });
      return undefined;
    }
  }

  /**
   * 恢复时为仍未回答的历史提问补建超时任务。
   * 旧版本写过 `sbot.question_expired` 的提问（旧语义：已超时、不再回答）视作已处理：
   * 升级不为它们重建任务或补发提醒，用户仍可照常回答。
   */
  private async ensureQuestionTimeouts(): Promise<void> {
    let entries: EntryRecord[];
    try {
      entries = await this.allRootEntries();
    } catch (err) {
      this.logger.warn("scan questions for timeout failed", { error: err });
      return;
    }
    const answered = new Set<string>();
    const admitted = new Set<string>();
    const created = new Set<string>();
    const expired = new Set<string>();
    const questions: Array<{ id: string; time: number }> = [];
    for (const entry of entries) {
      if (entry.kind === AnswerEntry.kind) {
        const id = entryData<{ messageId?: string }>(entry)?.messageId;
        if (id) answered.add(id);
        continue;
      }
      if (entry.kind === QuestionTimeoutNudgeEntry.kind) {
        const id = entryData<{ messageId?: string }>(entry)?.messageId;
        if (id) created.add(id);
        continue;
      }
      if (entry.kind === QuestionTimeoutNudgeAdmittedEntry.kind) {
        const id = entryData<{ messageId?: string }>(entry)?.messageId;
        if (id) admitted.add(id);
        continue;
      }
      // 旧版本过期标记：只用于兼容读取。新语义下既不阻止回答，也不再为它建超时任务或补发提醒。
      if (entry.kind === ExpiredEntry.kind) {
        const id = entryData<{ messageId?: string }>(entry)?.messageId;
        if (id) expired.add(id);
        continue;
      }
      if (entry.kind === QuestionEntry.kind) {
        const data = entryData<{ time?: number }>(entry);
        questions.push({ id: String(entry.id), time: Number(data?.time ?? Date.now()) });
      }
    }
    for (const question of questions) {
      if (answered.has(question.id) || admitted.has(question.id) || expired.has(question.id)) continue;
      if (created.has(question.id)) {
        // The reminder was created before admission but may have been lost on crash.
        // Reuse the stable request id through the existing timeout task.
        await this.nudgeQuestion(question.id).catch((err) => this.logger.warn("retry question timeout nudge failed", { messageId: question.id, error: err }));
        continue;
      }
      if (this.questionTasks.has(question.id)) continue;
      await this.startQuestionTimeout(question.id, question.time);
    }
  }

  private installRuntimeTasks(): void {
    const snapshot = this.options.registry.snapshot();
    const tasks: Task<never, never, never, never>[] = [];
    const addIfAbsent = (name: string, def: Task<never, never, never, never>) => {
      if (snapshot.task(name)) return; // 已由 bot-core 的扩展注册
      tasks.push(def);
    };
    this.trackedTaskDefs.set(QUESTION_TIMEOUT_TASK_NAME, this.questionTimeoutTask as unknown as Task<never, never, never, never>);
    addIfAbsent(WORKER_ANCHOR_NAME, this.workerAnchorTask as unknown as Task<never, never, never, never>);
    addIfAbsent(QUESTION_TIMEOUT_TASK_NAME, this.questionTimeoutTask as unknown as Task<never, never, never, never>);
    for (const [name, def] of Object.entries(this.options.taskDefs ?? {})) {
      if (!def || typeof def !== "object") continue;
      const candidate = def as { definition?: { name?: string; phases?: unknown } };
      if (!candidate.definition || typeof candidate.definition.name !== "string") continue;
      const taskName = candidate.definition.name;
      this.trackedTaskDefs.set(name, def as Task<never, never, never, never>);
      addIfAbsent(taskName, def as Task<never, never, never, never>);
    }
    if (tasks.length === 0) return;
    this.options.registry.install(
      defineExtension({
        name: "sbot-runtime",
        tasks: tasks as unknown as NonNullable<Extension["tasks"]>,
      }),
    );
  }

  private async openHarness(): Promise<void> {
    const dbPath = this.dbPath;
    const storage = await openNodeSqliteStorage(dbPath);
    const harness = await Harness.open(
      storage,
      {
        models: () =>
          wrapModelsWithUsage(this.providers.models, this.usageStore, this.botId, {
            getConversationBySession: (sessionId) => this.sessionConversations.get(sessionId),
            resolveConversation: (sessionId) => this.resolveSessionConversation(sessionId),
            onTextDelta: (conversationId, delta) => {
              this.timingStore.noteFirstDelta(conversationId, Date.now());
              this.projector.handleModelTextDelta(conversationId, delta);
            },
          }),
        registry: this.options.registry,
        // steeringMode: "all" 让同一工具轮边界前到达的多条 steer 一次性加入当前 run；Bot 主会话不使用 steer。
        // retry：只覆盖框架层重试次数为 5（最多 6 次请求），退避沿用原生 2s×2^(n-1)（封顶 60s）；
        // 不设 stream/SDK 层重试，不设单次请求超时以外的特殊等待或累计时限。
        settings: { followUpMode: "all", steeringMode: "all", afterFailedRun: "keep", retry: { maxRetries: 5 } },
        env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd || this.options.botDir }),
        onReport: (report) => {
          const err = (report as { error?: unknown })?.error;
          this.logger.warn("durable report", {
            kind: (report as { kind?: string })?.kind,
            reason: (report as { reason?: string })?.reason,
            error: err,
            stack: err instanceof Error ? String(err.stack ?? "").split("\n").slice(0, 16).join("\n") : undefined,
          });
        },
      },
      ROOT,
    );
    this.harness = harness;
    this.root = await harness.root(ROOT);
    this.rootConversationId = String(this.root.id);
    this.projector.reset();
    this.busy = false;
    this.anchorWorkers.clear();
    this.sessionResolved.clear();
    this.submissionOrigins.clear();
    await this.attachWatchers();
    await this.rememberSessionId(this.root.id);
  }

  private async attachWatchers(): Promise<void> {
    const root = this.root!;
    const harness = this.harness!;
    const rootWatch = await root.watch(ROOT, { min: 100, max: 400 });
    this.rootWatch = rootWatch;
    rootWatch.start(async (call) => {
      if (call.kind !== "value") return;
      try {
        await this.projector.handleCall(call.value);
      } catch (err) {
        this.logger.error("root watch handler failed", { error: err });
      }
    });
    const taskWatch = await harness.watchTaskGraph(ROOT);
    this.taskWatch = taskWatch;
    this.graph = taskWatch.value;
    taskWatch.start(async (call) => {
      if (call.kind !== "value") return;
      try {
        this.graph = call.value;
        this.pruneAnchorWorkers();
        this.refreshStatus();
        this.scheduleSessionRefresh();
      } catch (err) {
        this.logger.error("task graph watch handler failed", { error: err });
      }
    });
    this.refreshStatus();
  }

  private async teardownHarness(): Promise<void> {
    try {
      await this.rootWatch?.stop();
    } catch {
      /* ignore */
    }
    try {
      await this.taskWatch?.stop();
    } catch {
      /* ignore */
    }
    this.rootWatch = null;
    this.taskWatch = null;
    try {
      await this.harness?.close(ROOT);
    } catch (err) {
      this.logger.warn("harness close failed", { error: err });
    }
    this.harness = null;
    this.root = null;
  }

  async resume(): Promise<ResumeResult> {
    const harness = this.requireHarness();
    harness.resume();
    await this.compaction.restore();
    await this.reconcileStuckWorkerAnchors();
    await this.reconcileMissingTaskDefs();
    await this.refreshGraph();
    this.pruneAnchorWorkers();
    this.refreshStatus();
    await this.ensureQuestionTimeouts();
    let failedTasks = 0;
    try {
      const inspection = await harness.inspect(ROOT);
      failedTasks = inspection.tasks.filter((t) => t.state.kind === "blocked").length;
    } catch {
      /* ignore */
    }
    return { activeWorkers: this.directory.countActive(), failedTasks, dueScheduled: 0 };
  }

  /**
   * 清理不可能再运行的遗留任务，中止后以 terminal orphaned 结算。判定与调度器一致：
   * 注册表里没有该 kind 的定义（旧功能已删），或定义版本接不下这条记录
   * （`task_too_old`：旧程序打开新记录；`migration_failed`：新定义无迁移）——两个方向都永远跑不起来。
   * 不只看 blocked：定义已删但还没到期的 sleeping / waiting 任务也一并清理，
   * 否则要等到到期后才变 blocked、再等到下一次恢复才被清，期间会被计入恢复失败任务并占住任务 key。
   */
  private async reconcileMissingTaskDefs(): Promise<void> {
    const harness = this.harness;
    if (!harness) return;
    let inspection;
    try {
      inspection = await harness.inspect(ROOT);
    } catch (err) {
      this.logger.warn("inspect tasks for missing definitions failed", { error: err });
      return;
    }
    const snapshot = this.options.registry.snapshot();
    for (const item of inspection.tasks) {
      const record = item.record;
      const def = snapshot.task(record.kind);
      let reason: string;
      if (def === undefined) reason = "missing_task";
      else if (def.definition.version < record.version) reason = "task_too_old";
      else if (def.definition.version > record.version && def.definition.migrate === undefined) reason = "migration_failed";
      else continue; // 定义能接下这条记录（同版本，或更新版本且有 migrate）
      try {
        await harness.abortTask(record.id, ROOT);
        this.logger.info("aborting task with missing definition", {
          taskId: String(record.id),
          kind: record.kind,
          reason,
          state: item.state.kind,
        });
      } catch (err) {
        this.logger.warn("abort orphaned task failed", { taskId: String(record.id), kind: record.kind, error: err });
      }
    }
  }

  /**
   * 清理历史遗留的僵尸 anchor：Worker 会话空闲但 anchor 仍睡在 report 阶段等一个停留在队列里的输入
   * （旧版 `onAbort: keep` 留下的输入不会自行结算）。中止 anchor 让其进入 terminal aborted。
   */
  private async reconcileStuckWorkerAnchors(): Promise<void> {
    const harness = this.harness;
    if (!harness) return;
    let inspection;
    try {
      inspection = await harness.inspect(ROOT);
    } catch (err) {
      this.logger.warn("inspect worker anchors failed", { error: err });
      return;
    }
    const queuedByTask = new Map<string, (typeof inspection.submissions)[number]>();
    for (const sub of inspection.submissions) {
      if (sub.type !== "input" || sub.status !== "queued" || !sub.notify) continue;
      queuedByTask.set(String(sub.notify.taskId), sub);
    }
    const aborts: Array<{ taskId: TaskId; reason: string; workerId: string }> = [];
    for (const item of inspection.tasks) {
      if (item.record.kind !== WORKER_ANCHOR_NAME) continue;
      const inputConv = (item.record.input as { conversationId?: unknown } | undefined)?.conversationId;
      const checkpoint = (item.record.state as { checkpoint?: { phase?: unknown; workerId?: unknown } }).checkpoint;
      const mapped = typeof checkpoint?.workerId === "string" ? checkpoint.workerId : typeof inputConv === "string" ? inputConv : undefined;
      if (mapped) this.anchorWorkers.set(String(item.record.id), mapped);
      if (item.state.kind !== "sleeping") continue;
      if (checkpoint?.phase !== "report") continue;
      const workerId = typeof checkpoint.workerId === "string" ? checkpoint.workerId : "";
      const conv = workerId !== "" ? await harness.conversation(Number(workerId) as unknown as ConversationId, ROOT).catch(() => undefined) : undefined;
      if (!conv) {
        // Worker 会话已被删除（删除闭包未覆盖重锚的 anchor），anchor 永远等不到结算。
        aborts.push({ taskId: item.record.id, reason: "worker_missing", workerId });
        continue;
      }
      const workerLive = await harness.snapshot(LiveDoc, conv.id, ROOT).catch(() => undefined);
      if (workerLive?.run || workerLive?.generation) continue;
      if (!queuedByTask.has(String(item.record.id))) continue;
      // 空闲会话里排队但永不放置的输入（旧版 onAbort keep / 失败后队列保留）会卡住 anchor。
      aborts.push({ taskId: item.record.id, reason: "queued_input_stuck", workerId });
    }
    if (aborts.length === 0) return;
    const aborted: TaskId[] = [];
    for (const { taskId, reason, workerId } of aborts) {
      this.logger.info("aborting stuck worker anchor", { taskId: String(taskId), workerId, reason });
      try {
        await harness.abortTask(taskId, ROOT);
        aborted.push(taskId);
      } catch (err) {
        this.logger.warn("abort stuck worker anchor failed", { taskId: String(taskId), error: err });
      }
    }
    if (aborted.length === 0) return;
    await Promise.allSettled(
      aborted.map((id) => Promise.race([harness.waitForTask(id, ROOT).catch(() => undefined), delay(3000)])),
    );
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.timingStore.flush(Date.now());
    this.compaction.dispose();
    this.providers.dispose();
    await this.pendingStore.stop();
    await this.teardownHarness();
  }

  // ------------------------------------------------------------------
  // 供应商与模型
  // ------------------------------------------------------------------

  updateProviders(providers: RuntimeProviderInput[]): void {
    this.providers.update(providers);
  }

  hasUsableCredential(providerId: string): boolean {
    return this.providers.hasUsableCredential(providerId);
  }

  getProviderLogin(providerId: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number } {
    return this.providers.getLoginSnapshot(providerId);
  }

  fetchProviderModels(providerId: string) {
    return this.providers.fetchProviderModels(providerId);
  }

  async startProviderLogin(providerId: string): Promise<void> {
    this.providers.startLogin(providerId);
  }

  async finishProviderLogin(providerId: string, value?: string): Promise<void> {
    this.providers.finishLogin(providerId, value);
  }

  async cancelProviderLogin(providerId: string): Promise<void> {
    this.providers.cancelLogin(providerId);
  }

  async logoutProvider(providerId: string): Promise<void> {
    await this.providers.logout(providerId);
  }

  async configureRoot(input: { modelRef: string; thinking: ThinkingLevel }): Promise<void> {
    const root = this.requireRoot();
    const resolved = this.providers.resolveModel(input.modelRef);
    this.rootModelRef = resolved ? input.modelRef : "";
    const selection = this.resolveSelection(
      this.options.registry.snapshot(),
      this.options.botExtensions,
      this.options.botTools,
    );
    const change: AgentChange = {
      model: resolved ? { provider: resolved.provider, modelId: resolved.modelId } : null,
      thinkingLevel: input.thinking as ModelThinkingLevel,
      extensions: selection.extensions,
      tools: selection.tools,
      cwd: this.options.botDir,
    };
    const compaction = this.compactionSettingsFor(this.compactionThresholds.botTokens);
    await root.configure({ ...change, ...(compaction ? { compaction } : {}) }, ROOT);
  }

  /**
   * 给已有 Worker 换模型/思考等级：只改该会话的 `pi.agent`（model/thinkingLevel），历史 entries 保留；
   * `configure` 自己走一次 commit，模型改动从下一次请求生效（运行中的 Worker 无需中断）。
   * 同时按当前模型清单重算 compaction（按新的模型算，不塌回 harness 默认 reserve）。
   */
  async setWorkerModel(
    conversationId: string,
    input: { modelRef?: string; thinking?: ThinkingLevel },
  ): Promise<{ model?: string; thinking?: ThinkingLevel }> {
    const harness = this.requireHarness();
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${conversationId}`);
    const meta = await this.directory.metaOf(conversationId);
    if (!meta) throw new Error(`找不到 Worker：${conversationId}`);
    const spec = (input.modelRef ?? "").trim();
    if (spec === "" && input.thinking === undefined) throw new Error("至少需要 modelRef 或 thinking");
    const resolved = spec === "" ? null : this.providers.resolveModel(spec);
    if (spec !== "" && !resolved) throw new Error(`模型不可用（不存在或凭据不可用）：${spec}`);
    const conv = await harness.conversation(convNum as unknown as ConversationId, ROOT);
    if (!conv) throw new Error(`找不到 Worker 会话：${conversationId}`);
    const compaction = this.compactionSettingsFor(this.compactionThresholds.workerTokens);
    const change: AgentChange = {
      ...(resolved ? { model: { provider: resolved.provider, modelId: resolved.modelId } } : {}),
      ...(input.thinking !== undefined ? { thinkingLevel: input.thinking as ModelThinkingLevel } : {}),
      ...(compaction ? { compaction } : {}),
    };
    await conv.configure(change, ROOT);
    const after = await harness
      .snapshot(AgentDoc, convNum as unknown as ConversationId, ROOT)
      .catch(() => undefined);
    const model = resolved
      ? this.providers.describeModelRef({ provider: resolved.provider, modelId: resolved.modelId })
      : undefined;
    this.logger.info("worker model reconfigured", {
      conversationId,
      model: this.providers.describeModelRef(after?.model),
      thinking: after?.thinkingLevel,
    });
    // 只返回本次实际改动的字段（未传的字段不变，也不报告）
    return { ...(model ? { model } : {}), ...(input.thinking !== undefined ? { thinking: input.thinking } : {}) };
  }

  async configureCompaction(input: { botTokens: number; workerTokens: number }): Promise<void> {
    const botTokens = Number(input.botTokens);
    const workerTokens = Number(input.workerTokens);
    if (!Number.isSafeInteger(botTokens) || botTokens <= 0) throw new RangeError("Bot 压缩阈值必须是正整数");
    if (!Number.isSafeInteger(workerTokens) || workerTokens <= 0) throw new RangeError("Worker 压缩阈值必须是正整数");
    this.compactionThresholds = { botTokens, workerTokens };
    const harness = this.harness;
    if (!harness) return;
    if (this.root) {
      const botCompaction = this.compactionSettingsFor(botTokens);
      if (botCompaction) await this.root.configure({ compaction: botCompaction }, ROOT);
    }
    const workerCompaction = this.compactionSettingsFor(workerTokens);
    if (!workerCompaction) return;
    const workers = await this.directory.list().catch(() => []);
    for (const worker of workers) {
      const convNum = Number(worker.conversationId);
      if (!Number.isFinite(convNum)) continue;
      const conv = await harness.conversation(convNum as unknown as ConversationId, ROOT).catch(() => undefined);
      if (conv) await conv.configure({ compaction: workerCompaction }, ROOT).catch((err) => {
        this.logger.warn("worker compaction configure failed", { conversationId: worker.conversationId, error: err });
      });
    }
  }

  // ------------------------------------------------------------------
  // 主会话手动压缩（工具与面板入口共用）
  // ------------------------------------------------------------------

  requestRootCompaction(input: { source: "tool" | "panel"; reason?: string; requestId: string }) {
    return this.compaction.request(input);
  }

  getRootCompactionStatus() {
    return this.compaction.status();
  }

  /** 主会话当前模型的上下文窗口；模型不可用时按缺省 */
  private rootModelWindow(): { contextWindow: number } | null {
    const resolved = this.providers.resolveModel(this.rootModelRef);
    if (!resolved) return null;
    const match = this.providers
      .listModelWindows()
      .find((item) => item.provider === resolved.provider && item.modelId === resolved.modelId);
    return match ? { contextWindow: match.contextWindow } : null;
  }

  /**
   * 把“上下文到阈值就压缩”换算成 pi-durable 的会话级 compaction：
   * 阈值 = contextWindow - reserveTokens；关闭提前的 background compaction，保证按配置阈值触发。
   */
  private compactionSettingsFor(thresholdTokens: number): CompactionSettings | undefined {
    const models = this.providers.listModelWindows();
    if (models.length === 0) return undefined;
    const modelOverrides: Record<string, { reserveTokens: number; backgroundTokens: number }> = {};
    for (const model of models) {
      const maxThreshold = Math.max(1, model.contextWindow - MIN_COMPACTION_RESERVE_TOKENS);
      const effective = Math.min(thresholdTokens, maxThreshold);
      modelOverrides[`${model.provider}/${model.modelId}`] = {
        reserveTokens: Math.max(0, model.contextWindow - effective),
        backgroundTokens: 0,
      };
    }
    return { backgroundTokens: 0, modelOverrides };
  }

  private resolveSelection(
    registry: RegistrySnapshot,
    extensionNames: string[],
    toolNames: string[],
  ): { extensions: Extension[]; tools: ToolRegistration[] } {
    const extensions: Extension[] = [];
    for (const name of extensionNames ?? []) {
      const ext = registry.extension(name);
      if (ext) extensions.push(ext);
      else this.logger.warn("extension not found in registry", { extension: name });
    }
    const wanted = new Set(toolNames ?? []);
    const tools: ToolRegistration[] = [];
    for (const item of registry.tools()) {
      if (!extensions.includes(item.extension)) continue;
      if (wanted.has(item.tool.name)) tools.push(item.tool);
    }
    return { extensions, tools };
  }

  // ------------------------------------------------------------------
  // Bot 主会话：输入与消息条目
  // ------------------------------------------------------------------

  async admitUserMessage(input: Pick<BotInputDraft, "text" | "attachments" | "quote" | "quotes" | "docQuote" | "messageNotes" | "from" | "wake" | "requestId">): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const messageId = messageIdFor(input.requestId);
    // 入队预投影、并发重试和队列回放可能同时到达；查重和写入须在同一事务内。
    await root.commit(async (tx) => {
      // 运行进行中入队：记下当时运行的任务 id，显示排序时这条消息排在那一轮输出之后
      const live = await tx.doc(LiveDoc, root.id);
      const runTaskId = (live as { run?: { taskId?: unknown } } | undefined)?.run?.taskId;
      const queuedAfter = runTaskId !== undefined ? String(runTaskId) : undefined;
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanEntries({ conversationId: root.id, order: "descending" }, 500, cursor);
        if (page.items.some((entry) => entry.kind === UserMessageEntry.kind && entryData<{ messageId?: string }>(entry)?.messageId === messageId)) return;
        cursor = page.next;
      } while (cursor);
      await tx.appendEntry(UserMessageEntry, root.id, { data: {
        text: input.text ?? "",
        time: Date.now(),
        messageId,
        ...(input.from ? { from: input.from } : {}),
        ...(input.wake ? { wake: input.wake } : {}),
        ...(input.quote ? { quote: input.quote as unknown as JsonValue } : {}),
        ...(input.quotes ? { quotes: input.quotes as unknown as JsonValue } : {}),
        ...(input.docQuote ? { docQuote: input.docQuote as unknown as JsonValue } : {}),
        ...(input.messageNotes ? { messageNotes: input.messageNotes as unknown as JsonValue } : {}),
        ...((input.attachments ?? []).length ? { attachments: input.attachments as unknown as JsonValue } : {}),
        ...(queuedAfter ? { queuedAfter } : {}),
      } });
    }, ROOT);
    return { messageId };
  }

  /** 把调用方的输入组装成模型内容与 entry；单条提交与批量准入共用同一口径。 */
  private prepareInput(input: BotInputDraft) {
    const attachments = input.attachments ?? [];
    // 内部输入进入模型上下文的文本开头带来源标记；用户消息与唤醒输入不标记。
    // 标记只进 model content，entry kind/data 与投影（用户可见文本）保持不变。
    const rawText = input.text ?? "";
    const label = internalLabelOf(input);
    // 内部输入的来源标记已含时间；普通用户消息与可见唤醒的时间行附在本次新输入的模型内容开头，不进 system。
    const content = label
      ? buildUserContent(withInternalEventMarker(label, rawText), attachments, input.quote, input.docQuote, input.messageNotes, input.quotes)
      : withInputTime(buildUserContent(rawText, attachments, input.quote, input.docQuote, input.messageNotes, input.quotes), input.from === "wake" ? "唤醒时间" : "消息时间");
    const kind = input.visible ? UserMessageEntry.kind : InternalInputEntry.kind;
    const messageId = input.visible ? messageIdFor(input.requestId) : undefined;
    const time = Date.now();
    const data = input.visible
      ? {
          text: input.text ?? "",
          time,
          ...(messageId ? { messageId } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.wake ? { wake: input.wake } : {}),
          ...(input.peer ? { peer: input.peer as unknown as JsonValue } : {}),
          ...(input.quote ? { quote: input.quote as unknown as JsonValue } : {}),
          ...(input.quotes ? { quotes: input.quotes as unknown as JsonValue } : {}),
          ...(input.docQuote ? { docQuote: input.docQuote as unknown as JsonValue } : {}),
          ...(input.messageNotes ? { messageNotes: input.messageNotes as unknown as JsonValue } : {}),
          ...(attachments.length ? { attachments: attachments as unknown as JsonValue } : {}),
        }
      : {
          from: input.from ?? "system",
          time,
          ...(input.peer ? { peerOrigin: input.peer as unknown as JsonValue } : {}),
        };
    // 已 admission 的可见消息已经写成 sbot.user_message（立即显示），这里只承载模型输入；
    // 不能省略 entry：pi-durable 缺省回退为 `pi.user`，会被投影成第二条可见用户消息。
    const entry = input.admitted
      ? { kind: AdmittedUserInputEntry.kind, data: { time, ...(messageId ? { messageId } : {}) } }
      : { kind, data };
    return { input, content, time, messageId, entry };
  }

  async submitInput(input: BotInputDraft): Promise<{ submissionId: string; messageId?: string }> {
    const root = this.requireRoot();
    const prepared = this.prepareInput(input);
    const submission = await root.submit(
      {
        type: "input",
        content: prepared.content as never,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        // 中止只停当前轮：排队中的输入（含用户消息与内部输入）一律保留，不随中止撤回，
        // 由 abortRoot 在轮次结束后接着起新一轮处理。
        onAbort: "keep" as const,
        entry: prepared.entry,
      },
      ROOT,
    );
    const submissionId = String(submission.id);
    this.submissionOrigins.set(submissionId, input.peer ? { ...input.peer } : "user");
    return { submissionId, ...(prepared.messageId ? { messageId: prepared.messageId } : {}) };
  }

  async submitInputBatch(inputs: BotInputDraft[]): Promise<Array<{ submissionId: string; messageId?: string }>> {
    if (inputs.length === 0) return [];
    const root = this.requireRoot();
    const admittedAt = Date.now();
    const receivedAt = earliestReceivedAt(inputs);
    const prepared = inputs.map((input) => this.prepareInput(input));
    type BatchResult = { fallback: true } | { fallback?: false; ids: Array<{ submissionId: string; messageId?: string }>; created: Set<string> };
    // 事务内一次性检查所有 requestId，再把缺失输入逐条落成独立 entry、同一运行承接。
    // 已有提交（并发重试/崩溃回放）原样返回，不重复写 entry，也不重复起轮。
    const result = await root.commit<BatchResult>(async (tx) => {
      const existing = new Map<number, string>();
      for (let index = 0; index < prepared.length; index += 1) {
        const requestId = prepared[index].input.requestId;
        if (!requestId) continue;
        const record = await tx.submissionByRequest(root.id, requestId);
        if (!record) continue;
        if (record.type !== "input") {
          throw new Error(`Request ${requestId} already identifies a submission of type ${record.type}`);
        }
        existing.set(index, String(record.id));
      }
      const live = await tx.doc(LiveDoc, root.id);
      const inbox = await tx.doc(InboxDoc, root.id);
      const missing = prepared.map((_, index) => index).filter((index) => !existing.has(index));
      if (missing.length === 0) {
        return {
          ids: prepared.map((item, index) => ({
            submissionId: existing.get(index)!,
            ...(item.messageId ? { messageId: item.messageId } : {}),
          })),
          created: new Set<string>(),
        };
      }
      // 忙碌或已有队列时沿用 pi-durable 的排队边界，不越过既有运行/续轮语义。
      if (live.run !== undefined || inbox.items.length > 0) return { fallback: true };
      const createdIds = new Map<number, string>();
      const runInputs = [];
      let first: EntryRecord["id"] | undefined;
      for (const index of missing) {
        const item = prepared[index];
        const entry = await tx.appendEntry(root.id, {
          kind: item.entry.kind,
          data: item.entry.data,
          model: [{ role: "user", content: item.content as never, timestamp: item.time }],
        });
        const submission = await tx.createSubmission({
          conversationId: root.id,
          ...(item.input.requestId ? { requestId: item.input.requestId } : {}),
          type: "input",
          status: "placed",
          entry: entry.id,
        });
        const submissionId = String(submission.id);
        createdIds.set(index, submissionId);
        runInputs.push(submission.id);
        first ??= entry.id;
      }
      const taskId = await tx.createTask(GenerationTask, {}, { ownership: { kind: "conversation" }, conversationId: root.id });
      live.run = { taskId, inputs: runInputs, turns: 0, ...(first ? { first } : {}) };
      delete live.runFailure;
      return {
        ids: prepared.map((item, index) => ({
          submissionId: createdIds.get(index) ?? existing.get(index)!,
          ...(item.messageId ? { messageId: item.messageId } : {}),
        })),
        created: new Set(createdIds.values()),
      };
    }, ROOT);
    if (result.fallback) {
      // 忙碌时提交会排队：运行边界出现新 run 时再配对，只记接纳时刻
      const ids: Array<{ submissionId: string; messageId?: string }> = [];
      for (const input of inputs) {
        this.timingStore.queueInput({ ...(input.receivedAt !== undefined ? { receivedAt: input.receivedAt } : {}), admittedAt });
        ids.push(await this.submitInput(input));
      }
      return ids;
    }
    // 空闲提交在同一事务里起轮：以提交返回时刻作为运行开始，精确到毫秒级
    if (result.created.size > 0 && this.rootConversationId) {
      this.timingStore.beginTurn({
        conversationId: this.rootConversationId,
        source: "bot",
        startedAt: Date.now(),
        ...(receivedAt !== undefined ? { receivedAt } : {}),
        admittedAt,
      });
    }
    for (let index = 0; index < prepared.length; index += 1) {
      const submissionId = result.ids[index].submissionId;
      if (!result.created.has(submissionId)) continue;
      const peer = prepared[index]?.input.peer;
      this.submissionOrigins.set(submissionId, peer ? { botId: peer.botId, name: peer.name } : "user");
    }
    return result.ids;
  }

  async appendQuestion(input: { question: string; choices: string[] }): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const time = Date.now();
    const entry = await root.commit(
      (tx) =>
        tx.appendEntry(QuestionEntry, root.id, {
          data: { question: input.question, choices: input.choices.map(String), time },
        }),
      ROOT,
    );
    const messageId = String(entry.id);
    await this.startQuestionTimeout(messageId, time);
    return { messageId };
  }

  async appendSystemStatus(text: string, failure?: FailureInfo): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const data = {
      text,
      time: Date.now(),
      ...(failure ? { reason: failure.reason, failure } : {}),
    };
    const entry = await root.commit((tx) => tx.appendEntry(SystemStatusEntry, root.id, { data }), ROOT);
    return { messageId: String(entry.id) };
  }

  /**
   * 失败后继续运行（pi-durable 原生 continue）：不新增用户消息、不写新 entry。
   * 受理条件（缺一不可）：会话空闲；pi.live.runFailure 存在且为可恢复原因；最新一条可见消息就是该次失败的失败提示。
   * 旧版本写入的失败提示没有 data.failure，或失败后又有新消息（旧记录），一律拒绝。
   */
  async continueRoot(input?: { failureMessageId?: string }): Promise<{ ok: true }> {
    const harness = this.requireHarness();
    const root = this.requireRoot();
    if (this.closing) throw new ContinueRunError("busy", "Bot 正在关闭，无法继续");
    const live = (await harness.snapshot(LiveDoc, root.id, ROOT)) as
      | { run?: unknown; generation?: unknown; runFailure?: { taskId: unknown; reason: string } }
      | undefined;
    if (live?.run !== undefined || live?.generation !== undefined) {
      throw new ContinueRunError("busy", "Bot 正在运行，稍后再试");
    }
    const runFailure = live?.runFailure;
    if (!runFailure) throw new ContinueRunError("no_failure", "没有可继续的运行失败");
    if (!isRecoverableFailure(runFailure.reason)) {
      throw new ContinueRunError("not_recoverable", "本次失败不支持继续");
    }
    // 最新一条可见消息必须就是这次失败的提示（同一 taskId），避免对旧失败记录或已恢复的会话误续。
    const entries = await this.allRootEntries();
    const messages = projectAll(entries);
    const last = messages[messages.length - 1];
    const lastEntry = last ? entries.find((item) => String(item.id) === last.id) : undefined;
    const failure = lastEntry ? failureInfoOf(entryData<{ failure?: unknown }>(lastEntry)?.failure) : undefined;
    const sameFailure =
      !!last &&
      last.role === "system" &&
      last.failure?.recoverable === true &&
      last.failure.reason === runFailure.reason &&
      failure?.taskId === String(runFailure.taskId) &&
      (input?.failureMessageId === undefined || input.failureMessageId === last.id);
    if (!sameFailure) throw new ContinueRunError("no_failure", "没有可继续的运行失败");
    // 固定 requestId：同一条失败提示重复提交（双击/重试）只会命中同一个 submission，不会起第二个 run。
    try {
      await root.submit({ type: "continue", requestId: `continue:run:${last.id}` }, ROOT);
    } catch (err) {
      if (err instanceof ConversationBusy) throw new ContinueRunError("busy", "Bot 正在运行，稍后再试");
      throw err;
    }
    return { ok: true };
  }

  async appendBotMessage(input: {
    text?: string;
    attachments?: Attachment[];
    document?: DocumentMessage;
    wake?: string;
    peer?: { botId: string; name: string };
    requestId?: string;
  }): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const attachments = input.attachments ?? [];
    const messageId = input.requestId ? messageIdFor(`bot-msg-out:${input.requestId}`) : undefined;
    if (messageId) {
      const existing = (await this.allRootEntries()).find(
        (item) => item.kind === BotMessageEntry.kind && entryData<{ messageId?: string }>(item)?.messageId === messageId,
      );
      if (existing) return { messageId };
    }
    const entry = await root.commit(
      (tx) =>
        tx.appendEntry(BotMessageEntry, root.id, {
          data: {
            text: input.text ?? "",
            time: Date.now(),
            ...(input.wake ? { wake: input.wake } : {}),
            ...(input.peer ? { peer: input.peer as unknown as JsonValue } : {}),
            ...(messageId ? { messageId } : {}),
            ...(attachments.length ? { attachments: attachments as unknown as JsonValue } : {}),
            ...(input.document ? { document: input.document as unknown as JsonValue } : {}),
          },
        }),
      ROOT,
    );
    return { messageId: messageId ?? String(entry.id) };
  }

  async answerQuestion(messageId: string, choice: string, requestId?: string): Promise<void> {
    const root = this.requireRoot();
    const entries = await this.allRootEntries();
    const id = this.questionIdOf(entries, messageId);
    if (!id) throw new Error(`提问消息不存在：${messageId}`);
    // 同一提问可能从多个客户端同时作答；与写入串行查重，只有首次回答负责提交。
    const accepted = await root.commit(async (tx) => {
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanEntries({ conversationId: root.id, order: "descending" }, 500, cursor);
        if (answerMapOf(page.items).has(id)) return false;
        if (page.items.some((entry) => String(entry.id) === id)) break;
        cursor = page.next;
      } while (cursor);
      await tx.appendEntry(AnswerEntry, root.id, { data: { messageId: id, choice, time: Date.now() } });
      return true;
    }, ROOT);
    if (!accepted) return;
    // 已提醒过用户暂未回应的提问：迟答内容带上原问题，供模型准确关联；用户可见文本仍只是回答本身。
    const latest = await this.allRootEntries();
    const late = this.questionReminderHandled(latest, id);
    const questionEntry = latest.find((entry) => entry.kind === QuestionEntry.kind && String(entry.id) === id);
    const questionText = questionEntry ? (entryData<{ question?: string }>(questionEntry)?.question ?? "") : "";
    const content = late
      ? [
          "用户回答了你之前提出的提问（此前已提醒用户暂未回应）",
          ...(questionText ? [`问题：${questionText}`] : []),
          `回答：${choice}`,
        ].join("\n")
      : choice;
    const taskId = this.questionTasks.get(id);
    this.questionTasks.delete(id);
    if (taskId) {
      await this.abortTask(taskId).catch((err) => {
        this.logger.warn("abort question timeout task failed", { messageId: id, taskId, error: err });
      });
    }
    const answerRequestId = requestId ?? `answer:${messageId}`;
    const liveNow = await this.harness?.snapshot(LiveDoc, root.id, ROOT).catch(() => undefined);
    const answerQueuedAfter = (liveNow as { run?: { taskId?: unknown } } | undefined)?.run?.taskId;
    await root.submit(
      {
        type: "input",
        content: withInputTime(content, "消息时间") as never,
        requestId: answerRequestId,
        onAbort: "keep",
        entry: {
          kind: UserMessageEntry.kind,
          data: {
            text: choice,
            time: Date.now(),
            from: "user",
            messageId: messageIdFor(answerRequestId),
            // 选项回复按引用回复展示：引用块放原提问，正文即被选中的选项（仅展示用，模型输入仍是回答本身）
            ...(questionText ? { quote: { id, role: "bot", text: questionText } } : {}),
            ...(answerQueuedAfter !== undefined ? { queuedAfter: String(answerQueuedAfter) } : {}),
          },
        },
      },
      ROOT,
    );
  }

  async abortRoot(): Promise<void> {
    await this.requireRoot().abort(ROOT);
    await this.resumeKeptQueuedInputs();
  }

  /**
   * 中止只停当前轮：inbox 里保留（onAbort: "keep"）的排队输入不丢弃，也不能滞留。
   * abort 结束后检查 inbox，仍有排队输入就提交一个 `continue`：pi-durable 在同一次准入里把排队项按原顺序、
   * 原 requestId 落成 entry 并开启新一轮（continue 本身不产生 entry）。
   * 这里只发 continue、不发 abort，排队项被放置后 inbox 为空，不会形成中止循环；
   * 用户若在新一轮里再次中止，那次只停当时那一轮（此时 inbox 已空，不会再起新一轮）。
   */
  private async resumeKeptQueuedInputs(): Promise<void> {
    const harness = this.harness;
    const root = this.root;
    if (!harness || !root || this.closing) return;
    let queued: string[];
    try {
      const inspection = await harness.inspect(ROOT);
      queued = inspection.submissions
        .filter((sub) => sub.conversationId === root.id && sub.type === "input" && sub.status === "queued")
        .map((sub) => String(sub.id));
    } catch (err) {
      this.logger.warn("inspect queued inputs after abort failed", { error: err });
      return;
    }
    if (queued.length === 0) return;
    this.logger.info("resuming kept queued inputs after abort", { queued: queued.length });
    try {
      await root.submit({ type: "continue", requestId: `continue:after-abort:${queued.join("-")}` }, ROOT);
    } catch (err) {
      // 会话已被新输入/唤醒占用时（ConversationBusy），那次准入会一并放置排队项，这里无需再跑。
      this.logger.warn("resume kept queued inputs after abort failed", { queued: queued.length, error: err });
    }
  }

  async listMessages(input: { before?: string; around?: string; after?: string; limit?: number }): Promise<MessagesPage> {
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    const limit = Math.max(1, Math.min(500, input.limit ?? 50));
    if (input.after) {
      // 增量向后翻页（独立阅读窗口按需加载更新消息）：从 after 的下一条起取 limit 条
      const idx = all.findIndex((m) => m.id === input.after);
      if (idx >= 0) {
        const start = idx + 1;
        const end = Math.min(all.length, start + limit);
        return { items: all.slice(start, end), hasMore: start > 0, hasNewer: end < all.length };
      }
    }
    if (input.around) {
      const idx = all.findIndex((m) => m.id === input.around);
      if (idx >= 0) {
        const start = Math.max(0, Math.min(idx - Math.floor((limit - 1) / 2), all.length - limit));
        const end = Math.min(all.length, start + limit);
        return {
          items: all.slice(start, end),
          hasMore: start > 0,
          hasNewer: end < all.length,
        };
      }
      // 游标不存在时按未指定处理，返回最新一页
    }
    let end = all.length;
    if (input.before) {
      const idx = all.findIndex((m) => m.id === input.before);
      if (idx >= 0) end = idx;
    }
    const start = Math.max(0, end - limit);
    return { items: all.slice(start, end), hasMore: start > 0, hasNewer: end < all.length };
  }

  async searchMessages(input: { query: string; limit?: number }): Promise<MessageView[]> {
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    const limit = Math.max(1, Math.min(500, input.limit ?? 200));
    const q = input.query.trim().toLowerCase();
    if (!q) return all.slice(-limit);
    const hits = all.filter((m) => {
      const quotes = m.quotes?.length ? m.quotes : m.quote ? [m.quote] : [];
      const quoteParts = quotes.flatMap((quote) => [
        quote.text,
        ...(quote.attachments ?? []).map((a) => a.name),
      ]);
      const haystack = [
        m.text,
        m.document?.markdown ?? "",
        ...(m.attachments ?? []).map((a) => a.name),
        ...quoteParts,
      ].filter(Boolean).join(" ");
      return haystack.toLowerCase().includes(q);
    });
    return hits.slice(-limit);
  }

  async searchHistory(input: HistorySearchInput): Promise<HistorySearchResult> {
    // 只读本人主会话全部原始 entries 的用户可见投影（跨多次压缩），不暴露内部输入、Worker 会话或原始记录
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    return searchProjectedHistory(all, input);
  }

  async getMessage(messageId: string): Promise<MessageView | null> {
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    return all.find((m) => m.id === messageId) ?? null;
  }

  /** 按 id 批量取消息：只扫一次全部 entry，避免逐条 getMessage 反复全量投影 */
  async getMessagesByIds(ids: string[]): Promise<Map<string, MessageView>> {
    const wanted = new Set(ids);
    const found = new Map<string, MessageView>();
    if (!wanted.size) return found;
    const entries = await this.allRootEntries();
    for (const message of projectAll(entries)) {
      if (wanted.has(message.id) && !found.has(message.id)) found.set(message.id, message);
    }
    return found;
  }

  private async allRootEntries(): Promise<EntryRecord[]> {
    const root = this.requireRoot();
    const items: EntryRecord[] = [];
    let cursor: Cursor | undefined;
    for (let guard = 0; guard < 10_000; guard++) {
      const page = await root.entries({ order: "ascending" }, 500, cursor, ROOT);
      items.push(...page.items);
      if (!page.next) break;
      cursor = page.next;
    }
    return items;
  }

  // ------------------------------------------------------------------
  // 状态与任务图
  // ------------------------------------------------------------------

  getStatus(): { status: BotStatus; workers: number } {
    return { ...this.cachedStatus };
  }

  async getDesktopActivity(): Promise<import("./types.ts").DesktopActivity> {
    const harness = this.requireHarness();
    const root = this.requireRoot();
    const rootLive = await harness.snapshot(LiveDoc, root.id, ROOT);
    const rootBusy = this.busy || !!rootLive?.run || !!rootLive?.generation;
    const workers = await this.directory.list();
    // 停在 ask_bot 等 Bot 回复也算未结束的 Worker：空闲关机/休眠不能把它当已完成。
    const runningWorkers = workers.filter((worker) => worker.status === "running" || worker.status === "waiting_reply").length;
    const compaction = await this.compaction.status();
    return { rootBusy, runningWorkers, compactionActive: Boolean(compaction.active) };
  }

  async getPowerActivity(): Promise<import("./types.ts").PowerActivity> {
    const harness = this.requireHarness();
    const root = this.requireRoot();
    const rootLive = await harness.snapshot(LiveDoc, root.id, ROOT);
    const rootBusy = this.busy || !!rootLive?.run || !!rootLive?.generation;
    const workers = await this.directory.list();
    // 停在 ask_bot 等 Bot 回复也算未结束的 Worker：空闲关机/休眠不能把它当已完成。
    const runningWorkers = workers.filter((worker) => worker.status === "running" || worker.status === "waiting_reply").length;
    const compaction = await this.compaction.status();
    const inspection = await harness.inspect(ROOT);
    // 已受理但尚未进入运行的输入是真实待执行工作；被动写入不算。
    const queuedSubmissions = inspection.submissions.filter(
      (sub) => sub.status === "queued" && sub.type !== "write",
    ).length;
    // sleeping/waiting 的 park 任务（含等待回答、等待信号、未来定时）不单独阻断；
    // pending/running/completing 仍在执行或即将执行。
    const activeTasks = inspection.tasks.filter((item) => {
      const kind = item.state.kind;
      return kind === "pending" || kind === "running" || kind === "completing";
    }).length;
    return { rootBusy, queuedSubmissions, runningWorkers, activeTasks, compactionActive: Boolean(compaction.active) };
  }

  private pruneAnchorWorkers(): void {
    const live = new Set<string>();
    for (const node of Object.values(this.graph.tasks)) {
      if (node.kind === WORKER_ANCHOR_NAME) live.add(String(node.id));
    }
    for (const id of this.anchorWorkers.keys()) {
      if (!live.has(id)) this.anchorWorkers.delete(id);
    }
  }

  private refreshStatus(): void {
    const status: BotStatus = this.busy ? "running" : "idle";
    const workers = this.directory.countActive();
    if (status === this.cachedStatus.status && workers === this.cachedStatus.workers) return;
    this.cachedStatus = { status, workers };
    this.emit({ type: "bot.status", botId: this.botId, status, workers });
  }

  private async refreshGraph(): Promise<void> {
    try {
      const watch = await this.requireHarness().watchTaskGraph(ROOT);
      this.graph = watch.value;
      await watch.stop();
    } catch (err) {
      this.logger.warn("task graph refresh failed", { error: err });
    }
  }

  private scheduleSessionRefresh(): void {
    this.refreshChain = this.refreshChain
      .then(() => this.refreshSessionMap())
      .catch((err) => this.logger.warn("session map refresh failed", { error: err }));
  }

  private async refreshSessionMap(): Promise<void> {
    const harness = this.harness;
    if (!harness) return;
    const candidates = new Set<number>();
    if (this.root) candidates.add(this.root.id as unknown as number);
    for (const node of Object.values(this.graph.tasks)) {
      candidates.add(node.conversationId as unknown as number);
      for (const id of node.conversations) candidates.add(id as unknown as number);
    }
    for (const id of candidates) {
      if (this.sessionResolved.has(String(id))) continue;
      if (await this.rememberSessionId(id as unknown as ConversationId)) this.sessionResolved.add(String(id));
    }
  }

  /**
   * 由 pi-ai sessionId 反查所属会话（ProviderDoc.sessionId 为权威）：
   * 首次生成会在 ProviderDoc 写入 sessionId，streamSimple 返回后、事件被消费前调用本函数，
   * 扫描 root 与任务图中的全部会话并缓存映射；供流式增量只投影 Bot 主会话。
   */
  private async resolveSessionConversation(sessionId: string): Promise<string | undefined> {
    const cached = this.sessionConversations.get(sessionId);
    if (cached) return cached;
    const harness = this.harness;
    if (!harness) return undefined;
    const ids = new Set<number>();
    if (this.root) ids.add(Number(this.root.id));
    for (const node of Object.values(this.graph.tasks)) {
      ids.add(Number(node.conversationId));
      for (const c of node.conversations) ids.add(Number(c));
    }
    try {
      const graph = await this.freshGraph();
      for (const node of Object.values(graph.tasks)) {
        ids.add(Number(node.conversationId));
        for (const c of node.conversations) ids.add(Number(c));
      }
    } catch (err) {
      this.logger.warn("fresh task graph unavailable while resolving session", { error: err });
    }
    for (const id of ids) {
      if (!Number.isFinite(id)) continue;
      try {
        const doc = await harness.snapshot(ProviderDoc, id as unknown as ConversationId, ROOT);
        const sid = (doc as { sessionId?: string } | undefined)?.sessionId;
        if (sid) this.sessionConversations.set(sid, String(id));
      } catch {
        /* ignore */
      }
    }
    const resolved = this.sessionConversations.get(sessionId);
    if (resolved) this.sessionResolved.add(resolved);
    return resolved;
  }

  private async rememberSessionId(conversationId: ConversationId): Promise<boolean> {
    try {
      const doc = await this.requireHarness().snapshot(ProviderDoc, conversationId, ROOT);
      const sessionId = (doc as { sessionId?: string } | undefined)?.sessionId;
      if (sessionId) this.sessionConversations.set(sessionId, String(conversationId));
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Worker
  // ------------------------------------------------------------------

  private async createAnchorTask(input: WorkerAnchorInput): Promise<string> {
    const root = this.requireRoot();
    const taskId = await root.commit(
      (tx) =>
        tx.createTask(this.workerAnchorTask, input, {
          ownership: { kind: "conversation" },
          conversationId: root.id,
          background: true,
        }),
      ROOT,
    );
    if (input.conversationId) {
      this.anchorWorkers.set(String(taskId), input.conversationId);
      this.refreshStatus();
    }
    return String(taskId);
  }

  /** 当前 root 轮次输入是否全部来自其他 Bot（用于 stream 投影抑制） */
  private runInputsPeerOnly(inputs: readonly string[]): boolean {
    if (inputs.length === 0) return false;
    return inputs.every((id) => {
      const origin = this.submissionOrigins.get(id);
      return typeof origin === "object" && origin !== null;
    });
  }

  async currentPeerOrigin(): Promise<PeerRef | null> {
    const harness = this.harness;
    const root = this.root;
    if (!harness || !root) return null;
    const live = await harness.snapshot(LiveDoc, root.id, ROOT).catch(() => undefined);
    const inputs = live?.run?.inputs ?? [];
    if (inputs.length === 0) return null;
    const resolved: Array<PeerRef | "user" | undefined> = inputs.map((id) => this.submissionOrigins.get(String(id)));
    if (resolved.some((value) => value === undefined)) {
      const inspection = await harness.inspect(ROOT).catch(() => undefined);
      const entries = await this.allRootEntries().catch(() => [] as EntryRecord[]);
      const byId = new Map(entries.map((entry) => [String(entry.id), entry]));
      for (let i = 0; i < inputs.length; i++) {
        if (resolved[i] !== undefined) continue;
        const sub = inspection?.submissions.find((item) => String(item.id) === String(inputs[i]));
        const entryId = sub && "entry" in sub ? sub.entry : undefined;
        const entry = entryId ? byId.get(String(entryId)) : undefined;
        resolved[i] = entry ? (inputPeerOriginOf(entry) ?? "user") : "user";
      }
    }
    const peers = resolved.filter((value): value is PeerRef => typeof value === "object" && value !== null);
    if (peers.length !== resolved.length || peers.length === 0) return null;
    const first = peers[0];
    if (!peers.every((peer) => peer.botId === first.botId && peer.name === first.name)) return null;
    return { ...first };
  }

  async createWorker(input: {
    modelRef: string;
    thinking: ThinkingLevel;
    cwd: string;
    title: string;
    message: string;
    requestId?: string;
    peerOrigin?: PeerRef;
  }): Promise<{ conversationId: string; taskId: string }> {
    const dispatchAt = Date.now();
    const resolved = this.providers.resolveModel(input.modelRef);
    const anchorInput: WorkerAnchorInput = {
      title: input.title || "Worker",
      message: input.message,
      model: resolved ? { provider: resolved.provider, modelId: resolved.modelId } : null,
      thinking: input.thinking,
      cwd: input.cwd,
      workerExtensions: this.options.workerExtensions,
      workerTools: this.options.workerTools,
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.peerOrigin ? { peerOrigin: input.peerOrigin } : {}),
    };
    const taskId = await this.createAnchorTask(anchorInput);
    // 等待 spawn 阶段在任务图里登记 Worker 会话
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const fresh = await this.freshGraph();
      const node = fresh.tasks[taskId];
      if (node && node.conversations.length > 0) {
        const conversationId = String(node.conversations[0]);
        this.anchorWorkers.set(String(taskId), conversationId);
        this.timingStore.recordDispatch(conversationId, dispatchAt);
        this.refreshStatus();
        await this.rememberSessionId(node.conversations[0]);
        return { conversationId, taskId };
      }
      const meta = await this.directory.metaByTask(taskId);
      if (meta) {
        this.anchorWorkers.set(String(taskId), meta.conversationId);
        this.timingStore.recordDispatch(meta.conversationId, dispatchAt);
        this.refreshStatus();
        return { conversationId: meta.conversationId, taskId };
      }
      await delay(40);
    }
    this.logger.warn("worker conversation not observed after createWorker", { taskId });
    throw new Error("Worker 会话创建超时");
  }

  /** 读取最新任务图；读取失败退回到缓存的 this.graph（记 warn） */
  private async freshGraph(): Promise<TaskGraph> {
    try {
      const watch = await this.requireHarness().watchTaskGraph(ROOT);
      const value = watch.value;
      await watch.stop();
      return value;
    } catch (err) {
      this.logger.warn("task graph snapshot failed; using cached graph", { error: err });
      return this.graph;
    }
  }

  async sendWorkerMessage(
    conversationId: string,
    text: string,
    requestId?: string,
    peerOrigin?: PeerRef,
  ): Promise<void> {
    const harness = this.requireHarness();
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${conversationId}`);
    const graph = await this.freshGraph();
    const parked = Object.values(graph.tasks).find(
      (node) =>
        node.kind === TASK_KIND.tool &&
        Number(node.conversationId) === convNum &&
        node.state.status === "sleeping" &&
        (node.state as { signals?: Array<{ signal: string; key: string }> }).signals?.some(
          (s) => s.signal === WorkerBotReplySignal.name && s.key === WORKER_BOT_REPLY_KEY,
        ),
    );
    if (parked) {
      const result = await harness.signal(
        parked.id,
        WorkerBotReplySignal,
        WORKER_BOT_REPLY_KEY,
        { text },
        ROOT,
      );
      this.logger.info("worker reply delivered as signal", { conversationId, taskId: String(parked.id), result });
      if (result === "delivered" || result === "duplicate") return;
    }
    // Worker 正在执行：以 steer 加入当前 run，在当前工具轮结束后的边界追加为一条用户输入，
    // 原任务、已完成的工具结果与上下文全部保留，由原有 anchor 的 report 汇总结果。
    const live = await harness
      .snapshot(LiveDoc, convNum as unknown as ConversationId, ROOT)
      .catch(() => undefined);
    if (live?.run) {
      const handle = await harness.conversation(convNum as unknown as ConversationId, ROOT);
      if (handle) {
        try {
          await handle.submit(
            {
              type: "input",
              content: text,
              ...(requestId ? { requestId } : {}),
              whenBusy: "steer",
              whenIdle: "reject",
            },
            ROOT,
          );
          this.logger.info("worker message delivered as steer", { conversationId });
          return;
        } catch (err) {
          // 快照与提交之间 run 已结束：按空闲 Worker 走下面的续跑 anchor。
          if (!(err instanceof ConversationIdle)) throw err;
        }
      }
    }
    const meta = await this.directory.metaOf(conversationId);
    await this.createAnchorTask({
      conversationId,
      title: meta?.title ?? "Worker",
      message: text,
      workerExtensions: this.options.workerExtensions,
      workerTools: this.options.workerTools,
      ...(requestId ? { requestId } : {}),
      ...(peerOrigin ? { peerOrigin } : {}),
    });
  }

  /**
   * 同 Bot 内 Worker 直接发消息：不当作 Bot 的 ask_bot 回复信号（停在 ask_bot 时也不投 signal），
   * 运行中以 steer 并入当前 run，空闲时按原会话续跑；正文带发送方来源标记。
   */
  async sendPeerWorkerMessage(
    fromWorkerId: string,
    toWorkerId: string,
    text: string,
    requestId?: string,
  ): Promise<void> {
    const from = String(fromWorkerId);
    const to = String(toWorkerId);
    if (from === to) throw new Error("不能给自己发消息");
    const sender = await this.directory.get(from);
    const target = await this.directory.get(to);
    if (!sender) throw new Error(`找不到 Worker：${from}`);
    if (!target) throw new Error(`找不到 Worker：${to}`);
    const content = withInternalEventMarker(
      `来自 Worker 标题 ${sender.title}（会话 ${from}）的消息 · 回复用 message_worker`,
      text,
    );
    const harness = this.requireHarness();
    const convNum = Number(to);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${to}`);
    const live = await harness
      .snapshot(LiveDoc, convNum as unknown as ConversationId, ROOT)
      .catch(() => undefined);
    if (live?.run) {
      const handle = await harness.conversation(convNum as unknown as ConversationId, ROOT);
      if (handle) {
        try {
          await handle.submit(
            {
              type: "input",
              content,
              ...(requestId ? { requestId } : {}),
              whenBusy: "steer",
              whenIdle: "reject",
            },
            ROOT,
          );
          this.logger.info("worker peer message delivered as steer", { fromWorkerId: from, toWorkerId: to });
          return;
        } catch (err) {
          if (!(err instanceof ConversationIdle)) throw err;
        }
      }
    }
    await this.createAnchorTask({
      conversationId: to,
      title: target.title || "Worker",
      message: content,
      workerExtensions: this.options.workerExtensions,
      workerTools: this.options.workerTools,
      ...(requestId ? { requestId } : {}),
    });
    this.logger.info("worker peer message delivered as anchor", { fromWorkerId: from, toWorkerId: to });
  }

  async setWorkerNote(conversationId: string, note: WorkerNote): Promise<void> {
    await this.directory.setNote(conversationId, note);
    this.logger.info("worker note updated", { conversationId });
  }

  async abortWorker(conversationId: string): Promise<void> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) return;
    const harness = this.requireHarness();
    const meta = await this.directory.metaOf(conversationId).catch(() => null);
    if (meta?.anchorTaskId) {
      try {
        await harness.abortTask(Number(meta.anchorTaskId) as unknown as TaskId, ROOT);
      } catch (err) {
        this.logger.warn("abort worker anchor failed", { conversationId, taskId: meta.anchorTaskId, error: err });
      }
    }
    const conv = await harness.conversation(convNum as unknown as ConversationId, ROOT);
    if (conv) await conv.abort(ROOT);
  }

  async deleteWorker(conversationId: string): Promise<void> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${conversationId}`);
    const harness = this.requireHarness();

    // 1. 应用层先标记删除并立即从列表中隐藏（持久化标记覆盖清理前崩溃）
    this.pendingStore.mark(conversationId);

    // 2. 中止与该 Worker 相关的任务并等待结束（best-effort，有超时）
    try {
      const graph = await this.freshGraph();
      const related = new Map<string, TaskId>();
      for (const node of Object.values(graph.tasks)) {
        if (Number(node.conversationId) === convNum || node.conversations.some((c) => Number(c) === convNum)) {
          related.set(String(node.id), node.id);
        } else if (node.kind === WORKER_ANCHOR_NAME) {
          // 续跑时的 anchor 只持有 workerId，不拥有 Worker 会话，需按 checkpoint 归属找出。
          const task = await harness.getTask(node.id, ROOT).catch(() => undefined);
          const checkpoint = (task?.state as { checkpoint?: { workerId?: string } } | undefined)?.checkpoint;
          if (checkpoint?.workerId === conversationId) related.set(String(node.id), node.id);
        }
      }
      const meta = await this.directory.metaOf(conversationId).catch(() => null);
      if (meta?.anchorTaskId) related.set(meta.anchorTaskId, Number(meta.anchorTaskId) as unknown as TaskId);
      for (const taskId of related.values()) {
        await harness.abortTask(taskId, ROOT).catch(() => undefined);
      }
      await Promise.all(
        [...related.values()].map((taskId) =>
          Promise.race([harness.waitForTask(taskId, ROOT).catch(() => undefined), delay(5000)]),
        ),
      );
      const workerConv = await harness.conversation(convNum as unknown as ConversationId, ROOT);
      if (workerConv) await workerConv.abort(ROOT).catch(() => undefined);
    } catch (err) {
      this.logger.warn("abort worker before delete failed", { conversationId, error: err });
    }

    // 3. 单写者清理只能在 Bot 主会话无活动 run 时执行：
    //    在工具执行/root run 内调用时直接关闭 Harness 会让进行中的 run 持有已关闭 session。
    let rootBusy = true;
    try {
      const root = this.requireRoot();
      const live = await harness.snapshot(LiveDoc, root.id, ROOT);
      rootBusy = !!live?.run || !!live?.generation;
    } catch {
      rootBusy = true;
    }
    if (rootBusy || this.busy) {
      this.logger.info("worker delete deferred until bot idle", { conversationId });
      this.pendingStore.schedule();
      return;
    }
    await this.pendingStore.finalizeNow();
  }

  /**
   * 关闭 Harness → 事务清理所有待删 Worker 的 SQLite 行 → integrity_check → 重开并 resume。
   * 只在 root 无活动 run 时调用；失败时保留持久化删除标记并稍后重试（启动时也会补清）。
   */
  private async finalizePendingDeletes(): Promise<void> {
    if (this.closing || this.pendingStore.size === 0) return;
    const harness = this.harness;
    if (!harness) return;

    let rootBusy = true;
    try {
      const root = this.root;
      if (root) {
        const live = await harness.snapshot(LiveDoc, root.id, ROOT);
        rootBusy = !!live?.run || !!live?.generation;
      }
    } catch {
      rootBusy = true;
    }
    if (rootBusy || this.busy) {
      this.pendingStore.schedule(300);
      return;
    }

    const ids = this.pendingStore.ids();
    const deleted: string[] = [];
    this.logger.info("worker delete finalizing", { ids });
    await this.teardownHarness();
    // teardown 期间可能已进入 close：不再删行也不重开 Harness，标记留给下次启动补清
    if (this.closing) return;
    let failure: unknown = null;
    try {
      for (const id of ids) {
        const convNum = Number(id);
        if (!Number.isFinite(convNum)) {
          deleted.push(id);
          continue;
        }
        const result = deleteWorkerRows(this.dbPath, convNum);
        if (result.integrity !== "ok") {
          throw new Error(`Worker 删除后 SQLite integrity_check 未通过：${result.integrity}`);
        }
        this.logger.info("worker rows deleted", {
          conversationId: id,
          tasks: result.taskIds.length,
          entries: result.deletedEntries,
          submissions: result.deletedSubmissions,
          documents: result.deletedDocuments,
        });
        deleted.push(id);
      }
    } catch (err) {
      failure = err;
      this.logger.warn("worker rows deletion failed; will retry", { ids, error: err });
    }

    try {
      if (this.closing) return;
      await this.openHarness();
      this.requireHarness().resume();
    } catch (err) {
      this.logger.error("reopen after worker delete failed", { error: err });
      this.pendingStore.schedule(1000);
      if (failure) throw failure;
      throw err;
    }

    for (const id of deleted) {
      this.pendingStore.clear(id);
      await this.directory.dropMeta(id);
    }
    if (failure) {
      this.pendingStore.schedule(1000);
      throw failure;
    }
  }

  async listWorkers(): Promise<WorkerInfo[]> {
    return this.directory.list();
  }

  async getWorker(conversationId: string): Promise<WorkerInfo | null> {
    return this.directory.get(conversationId);
  }

  async listSessions(): Promise<Array<{ conversationId: string; kind: "bot" | "worker"; title: string; status?: string; cwd?: string; lastActiveAt?: string }>> {
    const workers = await this.listWorkers();
    return [
      { conversationId: this.rootConversationId, kind: "bot", title: "Bot 主会话", status: this.cachedStatus.status },
      ...workers.map((worker) => ({
        conversationId: worker.conversationId,
        kind: "worker" as const,
        title: worker.title,
        status: worker.status,
        ...(worker.cwd ? { cwd: worker.cwd } : {}),
        ...(worker.lastActiveAt ? { lastActiveAt: worker.lastActiveAt } : {}),
      })),
    ];
  }

  async readSessionEntries(
    conversationId: string,
    input: { limit?: number; cursor?: string; kinds?: string[]; order?: "ascending" | "descending" } = {},
  ): Promise<{ items: EntryRecord[]; next?: string }> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的会话：${conversationId}`);
    if (conversationId !== this.rootConversationId && !(await this.directory.metaOf(conversationId))) {
      throw new Error(`会话不属于当前 Bot：${conversationId}`);
    }
    const conv = await this.requireHarness().conversation(convNum as unknown as ConversationId, ROOT);
    if (!conv) throw new Error(`找不到会话：${conversationId}`);
    const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)));
    let cursor: Cursor | undefined;
    if (input.cursor) {
      try {
        cursor = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")) as Cursor;
      } catch {
        throw new Error("无效的会话读取游标");
      }
    }
    // 默认自旧到新；传 descending 时自新到旧（游标随首次请求的 order 继续，不能中途换序）
    const order = input.order === "descending" ? "descending" : "ascending";
    const page = await conv.entries({ order }, limit, cursor, ROOT);
    const kinds = input.kinds ? new Set(input.kinds) : undefined;
    return {
      items: page.items.filter((entry) => !kinds || kinds.has(entry.kind)),
      ...(page.next ? { next: Buffer.from(JSON.stringify(page.next)).toString("base64url") } : {}),
    };
  }

  // ------------------------------------------------------------------
  // 通用后台任务
  // ------------------------------------------------------------------

  async createBackgroundTask(input: {
    taskName: string;
    input: unknown;
    key?: string;
  }): Promise<{ taskId: string }> {
    const def = this.trackedTaskDefs.get(input.taskName);
    if (!def) throw new Error(`未注册的后台任务：${input.taskName}`);
    const root = this.requireRoot();
    const harness = this.requireHarness();
    if (input.key) {
      const doc = await harness.snapshot(TaskKeysDoc, ROOT);
      const existing = (doc?.keys ?? {})[input.key];
      if (typeof existing === "number") {
        const rec = await harness.getTask(existing as unknown as TaskId, ROOT).catch(() => undefined);
        if (rec && rec.state.status !== "terminal") return { taskId: String(existing) };
      }
    }
    const taskId = await root.commit(async (tx) => {
      const id = await tx.createTask(def, input.input as never, {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        background: true,
      });
      if (input.key) {
        const draft = await tx.doc(TaskKeysDoc);
        draft.keys = { ...((draft.keys ?? {}) as Record<string, JsonValue>), [input.key]: Number(id) };
      }
      return id;
    }, ROOT);
    return { taskId: String(taskId) };
  }

  async abortTask(taskId: string): Promise<void> {
    const id = Number(taskId);
    if (!Number.isFinite(id)) return;
    const harness = this.requireHarness();
    await harness.abortTask(id as unknown as TaskId, ROOT);
    // abort 只落标记就返回；同 key 去重会复用“尚未 terminal”的旧任务，因此等待任务真正终结（含 abort 阶段）再返回。
    const record = await harness.getTask(id as unknown as TaskId, ROOT).catch(() => undefined);
    if (record === undefined || record.state.status === "terminal") return;
    await harness.waitForTask(id as unknown as TaskId, ROOT);
  }

  async listTasks(): Promise<BackgroundTaskInfo[]> {
    const harness = this.requireHarness();
    const doc = await harness.snapshot(TaskKeysDoc, ROOT);
    const ids = new Set<number>();
    for (const value of Object.values((doc?.keys ?? {}) as Record<string, JsonValue>)) {
      if (typeof value === "number") ids.add(value);
    }
    for (const key of Object.keys(this.graph.tasks)) {
      const n = Number(key);
      if (Number.isFinite(n)) ids.add(n);
    }
    const infos: BackgroundTaskInfo[] = [];
    for (const id of ids) {
      const rec = await harness.getTask(id as unknown as TaskId, ROOT).catch(() => undefined);
      if (!rec) continue;
      if (rec.kind === WORKER_ANCHOR_NAME) continue;
      const state = rec.state;
      let status: BackgroundTaskInfo["status"] = "pending";
      if (state.status === "running") status = "running";
      else if (state.status === "sleeping") status = "sleeping";
      else if (state.status === "waiting") status = "waiting";
      else if (state.status === "terminal") status = "terminal";
      else if (state.status === "completing") status = "running";
      else status = "pending";
      const info: BackgroundTaskInfo = { taskId: String(rec.id), kind: rec.kind, status };
      if (state.status === "terminal") {
        const outcome = state.outcome;
        info.outcomeStatus = outcome.status === "completed" ? "completed" : outcome.status === "aborted" ? "aborted" : "failed";
        if (outcome.status === "completed") info.result = outcome.result as unknown;
      }
      infos.push(info);
    }
    return infos;
  }

  async queryUsage(
    range: UsageRange,
    source: UsageSourceFilter = "all",
    provider = "",
    now?: Date,
  ): Promise<UsageSummary> {
    const at = now ?? new Date();
    const [usage, requests] = await Promise.all([this.usageStore.query(range, at, source, provider), this.usageStore.snapshot()]);
    const timing = await this.timingStore.query(range, at, source, provider, requests);
    return { ...usage, timing };
  }

  // ------------------------------------------------------------------
  // 事件与内部访问器
  // ------------------------------------------------------------------

  /**
   * 运行边界观测：按 run 的输入身份区分多轮（工具轮交接同属一轮），供单轮计时与排队输入配对。
   * 边界时刻受会话 watch 节流（min 100 / max 400 ms）影响；请求发出与增量接收的时间戳本身精确。
   */
  private observeRunTiming(live: LiveState | undefined): void {
    const conversationId = this.rootConversationId;
    if (!conversationId || this.closing) return;
    if (live?.compactions?.some((item) => item.blocking)) this.timingStore.noteBlockingCompaction(conversationId);
    // run 身份用它的输入：工具轮之间 taskId 会交接，但仍属同一轮；输入结清后只剩 afterRun
    const runKey = live?.run
      ? live.run.inputs.length > 0
        ? `inputs:${live.run.inputs.map(String).join(",")}`
        : `after:${String(live.run.taskId)}`
      : null;
    if (runKey && runKey !== this.rootRunKey) {
      // 上一轮结束与下一轮开始可能落在同一个快照里：先收尾上一轮，再按排队输入配对
      if (this.rootRunKey !== null) this.endTimingTurn(live);
      if (!this.timingStore.activeOf(conversationId)) {
        this.timingStore.beginObservedTurn({ conversationId, source: "bot", startedAt: Date.now() });
      }
      this.rootRunKey = runKey;
      return;
    }
    if (!runKey && this.rootRunKey !== null) this.endTimingTurn(live);
  }

  /** 收尾当前轮：失败/中止按 runFailure，其余按是否出现过用户可见回复区分完成与无回复 */
  private endTimingTurn(live: LiveState | undefined): void {
    this.rootRunKey = null;
    const conversationId = this.rootConversationId;
    if (!conversationId) return;
    const reason = live?.runFailure?.reason;
    const failed =
      reason === "aborted"
        ? ({ status: "aborted", reason } as const)
        : reason
          ? ({ status: "failed", reason } as const)
          : undefined;
    this.timingStore.endTurn(conversationId, { endedAt: Date.now(), ...(failed ? { failed } : {}) });
  }

  private emit(event: RuntimeEvent): void {
    // 首个用户可见的 Bot 正文：流式占位气泡创建（message.append）或整条消息追加
    if (event.type === "message.append" && event.message.role === "bot" && this.rootConversationId) {
      this.timingStore.noteFirstVisible(this.rootConversationId, Date.now());
    }
    try {
      this.options.onEvent(event);
    } catch (err) {
      this.logger.warn("event listener failed", { error: err, type: event.type });
    }
  }

  private get dbPath(): string {
    return path.join(this.options.botDir, DB_FILE);
  }

  private requireHarness(): Harness {
    if (!this.harness) throw new Error("runtime 未打开或已关闭");
    return this.harness;
  }

  private requireRoot(): Conversation {
    if (!this.root) throw new Error("runtime 未打开或已关闭");
    return this.root;
  }
}

/** 同一批输入里最早的接收时刻（供接收→运行计时；没有接收时刻的输入不参与） */
function earliestReceivedAt(inputs: BotInputDraft[]): number | undefined {
  let earliest: number | undefined;
  for (const input of inputs) {
    if (input.receivedAt === undefined || !Number.isFinite(input.receivedAt)) continue;
    if (earliest === undefined || input.receivedAt < earliest) earliest = input.receivedAt;
  }
  return earliest;
}

/** 在模型可见输入（纯文本或 content blocks）最前加一行时间；只影响 model content，不改 entry.data 与用户可见文本。 */
function withInputTime(content: unknown, kind: "消息时间" | "唤醒时间", now: Date = new Date()): unknown {
  const line = inputTimeLine(kind, now);
  if (typeof content === "string") return content ? `${line}\n${content}` : line;
  if (Array.isArray(content)) {
    const blocks = [...content];
    const first = blocks[0] as { type?: string; text?: string } | undefined;
    if (first && typeof first === "object" && first.type === "text") {
      const text = first.text ?? "";
      blocks[0] = { ...first, text: text ? `${line}\n${text}` : line };
      return blocks;
    }
    blocks.unshift({ type: "text", text: line });
    return blocks;
  }
  return content;
}

/** 组装模型可见的用户输入内容：图片进 image block，其余只给引用文本。 */
export function buildUserContent(
  text: string,
  attachments: Attachment[],
  quote?: MessageQuote,
  docQuote?: DocQuote,
  messageNotes?: MessageNoteItem[],
  quotes?: MessageQuote[],
): unknown {
  // 读取口径：非空 quotes 优先，否则把旧单条 quote 包装成一项；单条文案与旧行为逐字一致
  const quoteList = quotes?.length ? quotes : quote ? [quote] : [];
  const quoteText = messageNotes?.length
    ? messageNotesTextFor(messageNotes, quoteList, text)
    : docQuote
      ? docQuoteTextFor(docQuote, text)
      : quotesModelText(quoteList, text);
  if (!attachments || attachments.length === 0) return quoteText;
  const blocks: Array<Record<string, unknown>> = [];
  const refs: string[] = [];
  for (const att of attachments) {
    if (att.kind === "dir") {
      refs.push(`[目录] ${att.name} 路径：${att.path}（仅引用路径，未复制，可直接访问）`);
      continue;
    }
    if (isImageAttachment(att)) {
      let data: string | null = null;
      try {
        data = fs.readFileSync(att.path).toString("base64");
      } catch {
        data = null;
      }
      if (data) blocks.push({ type: "image", data, mimeType: mimeOf(att.name || att.path, att.kind) });
      refs.push(`[图片] ${att.name}（${att.size ?? 0} 字节）路径：${att.path}`);
    } else {
      refs.push(`[附件] ${att.name}（${att.size ?? 0} 字节，${att.kind || "未知类型"}）路径：${att.path}`);
    }
  }
  const fullText = refs.length ? `${quoteText ? `${quoteText}\n` : ""}${refs.join("\n")}` : quoteText;
  blocks.unshift({ type: "text", text: fullText });
  return blocks;
}

/** 内部输入的来源标记标签：显式标签优先，否则按来源回退；用户消息与唤醒输入返回 undefined。 */
function internalLabelOf(input: BotInputDraft): string | undefined {
  if (input.internalLabel) return input.internalLabel;
  if (!input.visible) return input.from === "worker" ? "Worker 通知" : "内部输入";
  if (input.from === "bot") return "来自另一个 Bot 的消息";
  return undefined;
}

/** 引用作者在模型文本里的称谓：引用用户的话用第三人称，引用 Bot 自己的话用第二人称 */
function quoteAuthorLabel(role: MessageQuote["role"]): string {
  return role === "user" ? "用户" : "你（你自己之前说过的话）";
}

/** 单条引用的内容行：原文逐行加 `> `，附件给出名称、类型与路径（目录只给路径） */
function quoteBodyLines(quote: MessageQuote): string[] {
  return [
    ...(quote.text ? quote.text.split("\n").map((line) => `> ${line}`) : []),
    ...(quote.attachments ?? []).map((att) =>
      att.kind === "dir"
        ? `[目录] ${att.name} 路径：${att.path}（仅引用路径，未复制）`
        : `[附件] ${att.name}（${att.kind || "未知类型"}）路径：${att.path}`,
    ),
  ];
}

/** 引用回复的模型可见文本：标明作者，原文逐行加 `> `，附件给出名称与路径；引用自己的话时第二人称。 */
function quoteTextFor(quote: MessageQuote, text: string): string {
  const lines = quoteBodyLines(quote).join("\n");
  return `用户引用了以下消息\n作者：${quoteAuthorLabel(quote.role)}\n${lines}\n用户回复：\n${text}`;
}

/** 引用段（0/1/多条）：单条沿用旧文案，多条按提交顺序编号；返回的行已带段前标题 */
function quoteSectionLines(quotes: MessageQuote[]): string[] {
  if (quotes.length === 0) return [];
  if (quotes.length === 1) {
    return ["用户引用了以下消息", `作者：${quoteAuthorLabel(quotes[0].role)}`, ...quoteBodyLines(quotes[0])];
  }
  const lines = [`用户引用了以下消息（共 ${quotes.length} 条）`];
  quotes.forEach((quote, index) => {
    lines.push(`引用 ${index + 1}（作者：${quoteAuthorLabel(quote.role)}）`, ...quoteBodyLines(quote));
  });
  return lines;
}

/** 模型可见引用文本：0 条返回正文；单条沿用旧文案；多条按序编号且“用户回复”只出现一次 */
function quotesModelText(quotes: MessageQuote[], text: string): string {
  if (quotes.length === 0) return text;
  if (quotes.length === 1) return quoteTextFor(quotes[0], text);
  return `${quoteSectionLines(quotes).join("\n")}\n用户回复：\n${text}`;
}

/**
 * 文档批注的模型可见文本：文件与路径，每条批注的原文逐行加 `> ` 与用户意见；
 * 没有选文批注时明确说明是用户对整份文档的回复，整体回复只拼一次。
 */
function docQuoteTextFor(docQuote: DocQuote, text: string): string {
  const annotated = docQuote.items.length > 0;
  const lines = docQuote.messageId
    ? [annotated ? "用户批注了文档消息" : "用户回复了文档消息", `标题：${docQuote.name}`, `消息 id：${docQuote.messageId}`]
    : [annotated ? "用户批注了文档" : "用户回复了文档", `文件：${docQuote.name}`];
  if (!docQuote.messageId && docQuote.path) lines.push(`路径：${docQuote.path}`);
  docQuote.items.forEach((item, index) => {
    lines.push(`批注 ${index + 1}`);
    if (item.excerpt) lines.push("原文：", ...item.excerpt.split("\n").map((line) => `> ${line}`));
    if (item.comment) lines.push(`意见：${item.comment}`);
  });
  if (text) lines.push(annotated ? "用户补充：" : "用户回复：", text);
  return lines.join("\n");
}

/**
 * 普通消息批注的模型可见文本：标明每条原文来自谁（用户或 Bot 自己），原文逐行加 `> ` 与用户意见。
 * 若同时带常规引用回复，引用段放在批注段之前；用户整体回复只在最后拼一次，不重复。
 */
function messageNotesTextFor(notes: MessageNoteItem[], quotes: MessageQuote[], text: string): string {
  const lines: string[] = [];
  const quoteLines = quoteSectionLines(quotes);
  if (quoteLines.length) {
    lines.push(...quoteLines);
    lines.push("");
  }
  lines.push("用户批注了以下对话消息");
  notes.forEach((note, index) => {
    lines.push(`批注 ${index + 1}（作者：${note.role === "bot" ? "你（你自己之前说过的话）" : "用户"}）`);
    lines.push("原文：", ...note.excerpt.split("\n").map((line) => `> ${line}`));
    if (note.comment) lines.push(`意见：${note.comment}`);
  });
  if (text) lines.push("用户回复：", text);
  return lines.join("\n");
}
