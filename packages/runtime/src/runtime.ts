/** BotRuntime 实现：单个 Bot 的 Pi Durable Harness、消息投影、Worker 与用量。 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  Harness,
  LiveDoc,
  ProviderDoc,
  defineDoc,
  defineExtension,
} from "@earendil-works/pi-durable";
import type {
  AgentChange,
  Conversation,
  ConversationId,
  Cursor,
  ConversationView,
  ConversationWatch,
  EntryRecord,
  Extension,
  LiveState,
  RegistrySnapshot,
  Task,
  TaskGraph,
  TaskGraphWatch,
  TaskId,
  TaskRecord,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  Attachment,
  BotStatus,
  MessageQuote,
  MessageView,
  MessagesPage,
  ProviderLoginState,
  ThinkingLevel,
  UsageRange,
  UsageSummary,
} from "@sbot/protocol";
import type {
  BackgroundTaskInfo,
  BotInputDraft,
  BotRuntime,
  OpenBotRuntimeOptions,
  ResumeResult,
  RuntimeEvent,
  RuntimeProviderInput,
  WorkerInfo,
} from "./types.ts";
import {
  AnswerEntry,
  BotMessageEntry,
  InternalInputEntry,
  QuestionEntry,
  SystemStatusEntry,
  UserMessageEntry,
  extractText,
  firstModelMessage,
  projectAll,
  projectEntry,
  entryData,
} from "./entries.ts";
import { UsageStore, wrapModelsWithUsage } from "./usage.ts";
import { ProviderManager } from "./providers.ts";
import { deleteWorkerRows } from "./delete-worker.ts";
import {
  WORKER_BOT_REPLY_KEY,
  WORKER_ANCHOR_NAME,
  WorkerBotReplySignal,
  WorkerIndexDoc,
  createWorkerAnchorTask,
  readLastAssistantText,
  type WorkerAnchorInput,
  type WorkerMeta,
} from "./worker-task.ts";
import { createLogger, redact, type Logger } from "./log.ts";

const DB_FILE = "runtime.sqlite";
const PENDING_DELETE_FILE = "deleting-workers.json";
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
function messageIdFor(requestId: string | undefined): string {
  const seed = requestId && requestId !== "" ? requestId : randomUUID();
  return "msg_" + createHash("sha1").update(seed).digest("hex").slice(0, 16);
}

const iso = (ms?: number) => new Date(ms ?? Date.now()).toISOString();

function failureText(reason: string, detail?: string): string {
  const labels: Record<string, string> = {
    model_error: "模型请求失败",
    no_model: "没有可用的模型（未配置模型、模型不存在或凭据不可用）",
    interrupted: "模型请求被中断",
    restart_limit: "任务连续中断达到上限",
    faulted: "运行任务发生内部错误",
    orphaned: "运行任务无法恢复",
    reset: "上下文已重置",
    nothing_to_answer: "没有可回答的内容",
    turn_limit: "达到工具轮次上限",
  };
  const label = labels[reason] ?? reason;
  return `Bot 运行失败：${label}${detail ? `（${redact(String(detail))}）` : ""}`;
}

function extractAssistantText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  return extractText((message as { content?: unknown }).content);
}

/** 单条输出/文本的截断上限：进度摘要与对话投影共用，避免一次灌进过长内容 */
function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function isImageAttachment(a: Attachment): boolean {
  const kind = (a.kind ?? "").toLowerCase();
  if (kind.startsWith("image/")) return true;
  const name = (a.name ?? a.path ?? "").toLowerCase();
  return /\.(png|jpe?g|gif|webp|bmp)$/.test(name);
}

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
  private harness: Harness | null = null;
  private root: Conversation | null = null;
  private rootWatch: ConversationWatch | null = null;
  private taskWatch: TaskGraphWatch | null = null;
  private graph: TaskGraph = { tasks: {} };
  private workerAnchorTask: ReturnType<typeof createWorkerAnchorTask>;
  private trackedTaskDefs = new Map<string, Task<never, never, never, never>>();

  private knownEntries = new Set<string>();
  private answers = new Map<string, string>();
  private streaming: { pendingId: string; text: string } | null = null;
  private lastRunFailureKey: string | null = null;
  private initialSyncDone = false;
  private busy = false;
  private cachedStatus: { status: BotStatus; workers: number } = { status: "idle", workers: 0 };
  private sessionConversations = new Map<string, string>();
  private sessionResolved = new Set<string>();
  private refreshChain: Promise<void> = Promise.resolve();
  private serial: Promise<void> = Promise.resolve();
  private pendingDeletes = new Set<string>();
  private finalizeChain: Promise<void> = Promise.resolve();
  private finalizeTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(options: OpenBotRuntimeOptions) {
    this.options = options;
    this.botId = options.botId;
    this.rootConversationId = "";
    this.logger = createLogger({ botId: options.botId, component: "runtime" });
    this.providers = new ProviderManager({
      botId: options.botId,
      botDir: options.botDir,
      logger: this.logger,
      onLoginState: (providerId, state, extra) => {
        this.emit({
          type: "provider.login",
          botId: this.botId,
          providerId,
          loginState: state,
          ...(extra?.authUrl ? { authUrl: extra.authUrl } : {}),
          ...(extra?.instructions ? { instructions: extra.instructions } : {}),
        });
        this.options.onProviderLogin?.(providerId, state, extra);
      },
    });
    this.usageStore = new UsageStore(path.join(options.botDir, "usage.jsonl"), (sessionId) =>
      this.sessionConversations.get(sessionId),
    );
    this.workerAnchorTask = createWorkerAnchorTask({
      resolveSelection: (registry, extNames, toolNames) => this.resolveSelection(registry, extNames, toolNames),
      lastAssistantText: async (workerId) => this.readWorkerLastAnswer(workerId),
    });
  }

  // ------------------------------------------------------------------
  // 生命周期
  // ------------------------------------------------------------------

  async init(): Promise<void> {
    fs.mkdirSync(this.options.botDir, { recursive: true });
    this.processPendingDeletions();
    await this.providers.init(this.options.providers);
    this.usageStore.load();
    this.installRuntimeTasks();
    await this.openHarness();
  }

  private installRuntimeTasks(): void {
    const snapshot = this.options.registry.snapshot();
    const tasks: Task<never, never, never, never>[] = [];
    const addIfAbsent = (name: string, def: Task<never, never, never, never>) => {
      if (snapshot.task(name)) return; // 已由 bot-core 的扩展注册
      tasks.push(def);
    };
    addIfAbsent(WORKER_ANCHOR_NAME, this.workerAnchorTask as unknown as Task<never, never, never, never>);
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
            onTextDelta: (conversationId, delta) => this.handleModelTextDelta(conversationId, delta),
          }),
        registry: this.options.registry,
        settings: { followUpMode: "all", afterFailedRun: "keep" },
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
    this.initialSyncDone = false;
    this.knownEntries.clear();
    this.streaming = null;
    this.lastRunFailureKey = null;
    this.busy = false;
    this.sessionResolved.clear();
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
        const initial = !this.initialSyncDone;
        this.initialSyncDone = true;
        await this.handleView(call.value, initial);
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
    await this.refreshGraph();
    this.refreshStatus();
    let failedTasks = 0;
    try {
      const inspection = await harness.inspect(ROOT);
      failedTasks = inspection.tasks.filter((t) => t.state.kind === "blocked").length;
    } catch {
      /* ignore */
    }
    return { activeWorkers: this.countActiveWorkers(), failedTasks, dueScheduled: 0 };
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.finalizeTimer) {
      clearTimeout(this.finalizeTimer);
      this.finalizeTimer = null;
    }
    this.providers.dispose();
    await this.finalizeChain;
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

  getLoginState(providerId: string): ProviderLoginState {
    return this.providers.getLoginState(providerId);
  }

  fetchProviderModels(providerId: string) {
    return this.providers.fetchProviderModels(providerId);
  }

  async startProviderLogin(providerId: string) {
    return this.providers.startLogin(providerId);
  }

  async finishProviderLogin(providerId: string, code?: string) {
    return this.providers.finishLogin(providerId, code);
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
    await root.configure(change, ROOT);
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

  async submitInput(input: BotInputDraft): Promise<{ submissionId: string; messageId?: string }> {
    const root = this.requireRoot();
    const attachments = input.attachments ?? [];
    const content = buildUserContent(input.text ?? "", attachments, input.quote);
    const kind = input.visible ? UserMessageEntry.kind : InternalInputEntry.kind;
    const messageId = input.visible ? messageIdFor(input.requestId) : undefined;
    const data = input.visible
      ? {
          text: input.text ?? "",
          time: Date.now(),
          ...(messageId ? { messageId } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.wake ? { wake: input.wake } : {}),
          ...(input.quote ? { quote: input.quote as unknown as JsonValue } : {}),
          ...(attachments.length ? { attachments: attachments as unknown as JsonValue } : {}),
        }
      : { from: input.from ?? "system", time: Date.now() };
    const submission = await root.submit(
      {
        type: "input",
        content: content as never,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(input.visible ? {} : { onAbort: "keep" as const }),
        entry: { kind, data },
      },
      ROOT,
    );
    return { submissionId: String(submission.id), ...(messageId ? { messageId } : {}) };
  }

  async appendQuestion(input: { question: string; choices: string[] }): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const entry = await root.commit(
      (tx) =>
        tx.appendEntry(QuestionEntry, root.id, {
          data: { question: input.question, choices: input.choices.map(String), time: Date.now() },
        }),
      ROOT,
    );
    return { messageId: String(entry.id) };
  }

  async appendSystemStatus(text: string): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const entry = await root.commit(
      (tx) => tx.appendEntry(SystemStatusEntry, root.id, { data: { text, time: Date.now() } }),
      ROOT,
    );
    return { messageId: String(entry.id) };
  }

  async appendBotMessage(input: { text?: string; attachments?: Attachment[] }): Promise<{ messageId: string }> {
    const root = this.requireRoot();
    const attachments = input.attachments ?? [];
    const entry = await root.commit(
      (tx) =>
        tx.appendEntry(BotMessageEntry, root.id, {
          data: {
            text: input.text ?? "",
            time: Date.now(),
            ...(attachments.length ? { attachments: attachments as unknown as JsonValue } : {}),
          },
        }),
      ROOT,
    );
    return { messageId: String(entry.id) };
  }

  async answerQuestion(messageId: string, choice: string, requestId?: string): Promise<void> {
    const root = this.requireRoot();
    const entries = await this.allRootEntries();
    const question = entries.find((e) => String(e.id) === messageId && e.kind === QuestionEntry.kind);
    if (!question) {
      const idNum = Number(messageId);
      if (!Number.isFinite(idNum)) throw new Error(`提问消息不存在：${messageId}`);
      const match = entries.find((e) => Number(e.id) === idNum && e.kind === QuestionEntry.kind);
      if (!match) throw new Error(`提问消息不存在：${messageId}`);
    }
    const answered = entries.some((e) => {
      if (e.kind !== AnswerEntry.kind) return false;
      const data = entryData<{ messageId?: string }>(e);
      return data?.messageId === messageId || data?.messageId === String(Number(messageId));
    });
    if (answered) return;
    await root.commit(
      (tx) => tx.appendEntry(AnswerEntry, root.id, { data: { messageId, choice, time: Date.now() } }),
      ROOT,
    );
    const answerRequestId = requestId ?? `answer:${messageId}`;
    await root.submit(
      {
        type: "input",
        content: choice,
        requestId: answerRequestId,
        entry: {
          kind: UserMessageEntry.kind,
          data: { text: choice, time: Date.now(), from: "user", messageId: messageIdFor(answerRequestId) },
        },
      },
      ROOT,
    );
  }

  async abortRoot(): Promise<void> {
    await this.requireRoot().abort(ROOT);
  }

  async listMessages(input: { before?: string; limit?: number }): Promise<MessagesPage> {
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    const limit = Math.max(1, Math.min(500, input.limit ?? 50));
    let list = all;
    if (input.before) {
      const idx = all.findIndex((m) => m.id === input.before);
      if (idx >= 0) list = all.slice(0, idx);
    }
    const hasMore = list.length > limit;
    return { items: hasMore ? list.slice(list.length - limit) : list, hasMore };
  }

  async getMessage(messageId: string): Promise<MessageView | null> {
    const entries = await this.allRootEntries();
    const all = projectAll(entries);
    return all.find((m) => m.id === messageId) ?? null;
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

  private countActiveWorkers(): number {
    let count = 0;
    for (const node of Object.values(this.graph.tasks)) {
      if (node.kind === WORKER_ANCHOR_NAME && String(node.conversationId) === this.rootConversationId) count += 1;
    }
    return count;
  }

  private refreshStatus(): void {
    const status: BotStatus = this.busy ? "running" : "idle";
    const workers = this.countActiveWorkers();
    if (status === this.cachedStatus.status && workers === this.cachedStatus.workers) return;
    this.cachedStatus = { status, workers };
    this.emit({ type: "bot.status", botId: this.botId, status, workers });
  }

  private async refreshGraph(): Promise<void> {
    try {
      const watch = await this.requireHarness().watchTaskGraph(ROOT);
      this.graph = watch.value;
      await watch.stop();
    } catch {
      /* ignore */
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
      this.sessionResolved.add(String(id));
      await this.rememberSessionId(id as unknown as ConversationId);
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
    } catch {
      /* ignore */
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

  private async rememberSessionId(conversationId: ConversationId): Promise<void> {
    try {
      const doc = await this.requireHarness().snapshot(ProviderDoc, conversationId, ROOT);
      const sessionId = (doc as { sessionId?: string } | undefined)?.sessionId;
      if (sessionId) this.sessionConversations.set(sessionId, String(conversationId));
    } catch {
      /* ignore */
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
    return String(taskId);
  }

  async createWorker(input: {
    modelRef: string;
    thinking: ThinkingLevel;
    cwd: string;
    title: string;
    message: string;
    requestId?: string;
  }): Promise<{ conversationId: string; taskId: string }> {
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
    };
    const taskId = await this.createAnchorTask(anchorInput);
    // 等待 spawn 阶段在任务图里登记 Worker 会话
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const fresh = await this.freshGraph();
      const node = fresh.tasks[taskId];
      if (node && node.conversations.length > 0) {
        const conversationId = String(node.conversations[0]);
        await this.rememberSessionId(node.conversations[0]);
        return { conversationId, taskId };
      }
      const meta = await this.getWorkerMetaByTask(taskId);
      if (meta) return { conversationId: meta.conversationId, taskId };
      await delay(40);
    }
    this.logger.warn("worker conversation not observed after createWorker", { taskId });
    throw new Error("Worker 会话创建超时");
  }

  private async freshGraph(): Promise<TaskGraph> {
    try {
      const watch = await this.requireHarness().watchTaskGraph(ROOT);
      const value = watch.value;
      await watch.stop();
      return value;
    } catch {
      return this.graph;
    }
  }

  async sendWorkerMessage(conversationId: string, text: string, requestId?: string): Promise<void> {
    const harness = this.requireHarness();
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${conversationId}`);
    const graph = await this.freshGraph();
    const parked = Object.values(graph.tasks).find(
      (node) =>
        node.kind === "pi.tool" &&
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
    const meta = await this.getWorkerMeta(conversationId);
    await this.createAnchorTask({
      conversationId,
      title: meta?.title ?? "Worker",
      message: text,
      workerExtensions: this.options.workerExtensions,
      workerTools: this.options.workerTools,
      ...(requestId ? { requestId } : {}),
    });
  }

  async abortWorker(conversationId: string): Promise<void> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) return;
    const conv = await this.requireHarness().conversation(convNum as unknown as ConversationId, ROOT);
    if (conv) await conv.abort(ROOT);
  }

  async deleteWorker(conversationId: string): Promise<void> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的 Worker 会话：${conversationId}`);
    const harness = this.requireHarness();

    // 1. 应用层先标记删除并立即从列表中隐藏（持久化标记覆盖清理前崩溃）
    this.pendingDeletes.add(conversationId);
    this.addPendingDelete(conversationId);

    // 2. 中止与该 Worker 相关的任务并等待结束（best-effort，有超时）
    try {
      const graph = await this.freshGraph();
      const related = Object.values(graph.tasks).filter(
        (node) =>
          Number(node.conversationId) === convNum || node.conversations.some((c) => Number(c) === convNum),
      );
      for (const node of related) {
        await harness.abortTask(node.id, ROOT).catch(() => undefined);
      }
      await Promise.all(
        related.map((node) =>
          Promise.race([harness.waitForTask(node.id, ROOT).catch(() => undefined), delay(5000)]),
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
      this.scheduleFinalizeDeletes();
      return;
    }
    await this.finalizeNow();
  }

  /** 延后触发的清理（等 root run 结束后）：去抖后串行执行。 */
  private scheduleFinalizeDeletes(delayMs = 150): void {
    if (this.closing || this.finalizeTimer) return;
    this.finalizeTimer = setTimeout(() => {
      this.finalizeTimer = null;
      void this.finalizeNow().catch((err) => {
        this.logger.error("deferred worker delete failed", { error: err });
      });
    }, delayMs);
    this.finalizeTimer.unref?.();
  }

  private finalizeNow(): Promise<void> {
    const run = this.finalizeChain.then(() => this.finalizePendingDeletes());
    this.finalizeChain = run.catch(() => undefined);
    return run;
  }

  /**
   * 关闭 Harness → 事务清理所有待删 Worker 的 SQLite 行 → integrity_check → 重开并 resume。
   * 只在 root 无活动 run 时调用；失败时保留持久化删除标记并稍后重试（启动时也会补清）。
   */
  private async finalizePendingDeletes(): Promise<void> {
    if (this.closing || this.pendingDeletes.size === 0) return;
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
      this.scheduleFinalizeDeletes(300);
      return;
    }

    const ids = [...this.pendingDeletes];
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
      this.scheduleFinalizeDeletes(1000);
      if (failure) throw failure;
      throw err;
    }

    for (const id of deleted) {
      this.pendingDeletes.delete(id);
      this.removePendingDelete(id);
      await this.requireRoot()
        .commit(async (tx) => {
          const draft = await tx.doc(WorkerIndexDoc);
          const workers = { ...((draft.workers ?? {}) as Record<string, JsonValue>) };
          delete workers[id];
          draft.workers = workers;
        }, ROOT)
        .catch((err) => this.logger.warn("failed to drop worker meta", { conversationId: id, error: err }));
    }
    if (failure) {
      this.scheduleFinalizeDeletes(1000);
      throw failure;
    }
  }

  async listWorkers(): Promise<WorkerInfo[]> {
    const harness = this.requireHarness();
    const doc = await harness.snapshot(WorkerIndexDoc, ROOT);
    const workers = ((doc?.workers ?? {}) as unknown as Record<string, WorkerMeta>) ?? {};
    const infos: WorkerInfo[] = [];
    for (const [conversationId, meta] of Object.entries(workers)) {
      if (this.pendingDeletes.has(conversationId)) continue;
      infos.push(await this.workerInfoOf(harness, meta));
    }
    infos.sort((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""));
    return infos;
  }

  async getWorker(conversationId: string): Promise<WorkerInfo | null> {
    if (this.pendingDeletes.has(conversationId)) return null;
    const harness = this.requireHarness();
    const meta = await this.getWorkerMeta(conversationId);
    if (!meta) return null;
    return this.workerInfoOf(harness, meta);
  }

  private async workerInfoOf(harness: Harness, meta: WorkerMeta): Promise<WorkerInfo> {
    let status: WorkerInfo["status"] = "idle";
    let lastActiveAt: string | undefined = meta.updatedAt;
    let taskId: string | undefined;
    if (meta.anchorTaskId) {
      taskId = meta.anchorTaskId;
      const rec = await harness
        .getTask(Number(meta.anchorTaskId) as unknown as TaskId, ROOT)
        .catch(() => undefined as TaskRecord<JsonValue, JsonValue, unknown> | undefined);
      if (rec) {
        lastActiveAt = iso(rec.endedAt ?? rec.startedAt);
        if (rec.state.status === "terminal") {
          const outcome = rec.state.outcome?.status;
          if (outcome === "completed") status = meta.lastStatus === "failed" ? "failed" : "completed";
          else if (outcome === "aborted") status = "aborted";
          else status = "failed";
        } else {
          const node = this.graph.tasks[meta.anchorTaskId];
          const nodeStatus = node?.state.status;
          // anchor 任务在 Worker 提交消息后即 park，不能反映 Worker 是否在跑：以 Worker 会话自身的 run/generation 为准。
          const workerLive = await harness
            .snapshot(LiveDoc, Number(meta.conversationId) as unknown as ConversationId, ROOT)
            .catch(() => undefined);
          const workerBusy = !!workerLive?.run || !!workerLive?.generation;
          if (workerBusy) status = "running";
          else if (nodeStatus === "sleeping" || nodeStatus === "waiting") status = "sleeping";
          else status = "running";
        }
      } else if (meta.lastStatus === "failed") status = "failed";
      else if (meta.lastStatus === "completed") status = "completed";
    } else if (meta.lastStatus === "failed") status = "failed";
    else if (meta.lastStatus === "completed") status = "completed";
    const progress = status === "running" || status === "sleeping" ? await this.workerProgress(meta.conversationId) : undefined;
    return {
      conversationId: meta.conversationId,
      ...(taskId ? { taskId } : {}),
      title: meta.title,
      status,
      ...(lastActiveAt ? { lastActiveAt } : {}),
      ...(meta.cwd ? { cwd: meta.cwd } : {}),
      ...(progress ? { progress } : {}),
    };
  }

  /**
   * 一句话进度：当前轮次、正在执行的工具、最近一段输出。全部来自 `pi.live` 与近期 entry，只读。
   * 内容硬截断，供 Bot 直接读，不需要再做加工。
   */
  private async workerProgress(conversationId: string): Promise<string | undefined> {
    const harness = this.harness;
    if (!harness) return undefined;
    const parts: string[] = [];
    try {
      const live = await harness.snapshot(LiveDoc, Number(conversationId) as unknown as ConversationId, ROOT);
      if (live?.run) parts.push(`轮次 ${live.run.turns}`);
      const slots = live?.tools ?? [];
      const active = slots.filter((slot) => slot.status === "pending" || slot.status === "running" || slot.status === "sleeping" || slot.status === "waiting");
      if (active.length > 0) {
        const labels = active.map((slot) => {
          const state =
            slot.status === "sleeping" || slot.status === "waiting" ? "等待中" : slot.status === "pending" ? "未开始" : "执行中";
          return `${slot.name}（${state}）`;
        });
        parts.push(`正在执行 ${labels.join("、")}`);
        const output = active.map((slot) => slot.output ?? "").find((text) => text.trim() !== "");
        if (output) parts.push(`输出：${clip(output, 200)}`);
      }
      if (slots.length > 0 && active.length === 0) parts.push(`本轮 ${slots.length} 个工具调用已完成`);
      if (live?.runFailure) parts.push(`上次运行失败：${redact(live.runFailure.reason)}`);
    } catch {
      /* 快照不可用时只报状态 */
    }
    try {
      const conv = await harness.conversation(Number(conversationId) as unknown as ConversationId, ROOT);
      if (conv) {
        const page = await conv.entries({ order: "descending" }, 12, undefined, ROOT);
        const said = page.items
          .filter((entry) => entry.kind === "pi.assistant")
          .map((entry) => extractAssistantText(firstModelMessage(entry)))
          .find((text) => text.trim() !== "");
        if (said) parts.push(`最近一句：${clip(said, 160)}`);
      }
    } catch {
      /* ignore */
    }
    if (parts.length === 0) return undefined;
    return clip(parts.join(" · "), 400);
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
    input: { limit?: number; cursor?: string; kinds?: string[] } = {},
  ): Promise<{ items: EntryRecord[]; next?: string }> {
    const convNum = Number(conversationId);
    if (!Number.isFinite(convNum)) throw new Error(`无效的会话：${conversationId}`);
    if (conversationId !== this.rootConversationId && !(await this.getWorkerMeta(conversationId))) {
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
    const page = await conv.entries({ order: "ascending" }, limit, cursor, ROOT);
    const kinds = input.kinds ? new Set(input.kinds) : undefined;
    return {
      items: page.items.filter((entry) => !kinds || kinds.has(entry.kind)),
      ...(page.next ? { next: Buffer.from(JSON.stringify(page.next)).toString("base64url") } : {}),
    };
  }

  private async getWorkerMeta(conversationId: string): Promise<WorkerMeta | undefined> {
    const doc = await this.requireHarness().snapshot(WorkerIndexDoc, ROOT);
    const workers = (doc?.workers ?? {}) as unknown as Record<string, WorkerMeta>;
    return workers[conversationId];
  }

  private async getWorkerMetaByTask(taskId: string): Promise<WorkerMeta | undefined> {
    const doc = await this.requireHarness().snapshot(WorkerIndexDoc, ROOT);
    const workers = (doc?.workers ?? {}) as unknown as Record<string, WorkerMeta>;
    return Object.values(workers).find((w) => w.anchorTaskId === taskId);
  }

  private async readWorkerLastAnswer(workerId: string): Promise<string | undefined> {
    const harness = this.harness;
    if (!harness) return undefined;
    const conv = await harness.conversation(Number(workerId) as unknown as ConversationId, ROOT);
    return readLastAssistantText(conv, ROOT);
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
    await this.requireHarness().abortTask(id as unknown as TaskId, ROOT);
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

  queryUsage(range: UsageRange, now?: Date): UsageSummary {
    return this.usageStore.query(range, now ?? new Date());
  }

  // ------------------------------------------------------------------
  // watch 视图 → 消息投影与事件
  // ------------------------------------------------------------------

  private emit(event: RuntimeEvent): void {
    try {
      this.options.onEvent(event);
    } catch (err) {
      this.logger.warn("event listener failed", { error: err, type: event.type });
    }
  }

  private async handleView(view: ConversationView, initial: boolean): Promise<void> {
    const newEntries = view.entries
      .filter((e) => !this.knownEntries.has(String(e.id)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    for (const entry of newEntries) {
      this.knownEntries.add(String(entry.id));
      this.handleEntry(entry, initial);
    }

    const live = view.docs["pi.live"] as LiveState | undefined;
    this.busy = !!live?.run;
    this.refreshStatus();

    if (!initial) this.updateStreamingFromLive(live);
    // 运行结束却没有对应 assistant entry 承接占位（例如失败/中止无最终文本）：清掉流式占位
    if (!initial && !live?.run && !live?.generation && this.streaming) {
      const stream = this.streaming;
      this.streaming = null;
      this.emit({
        type: "message.done",
        botId: this.botId,
        messageId: stream.pendingId,
        message: { id: stream.pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: false },
      });
    }
    this.handleRunFailure(live, initial);
    if (!initial && !this.busy && this.pendingDeletes.size > 0) this.scheduleFinalizeDeletes();
  }

  /** 模型流式文本增量（models.streamSimple 包装层透传）：只投影 Bot 主会话。 */
  private handleModelTextDelta(conversationId: string, delta: string): void {
    if (this.closing || !this.root || !delta) return;
    if (conversationId !== String(this.root.id)) return;
    if (!this.streaming) {
      const pendingId = `stream:${this.rootConversationId}`;
      this.streaming = { pendingId, text: "" };
      this.emit({
        type: "message.append",
        botId: this.botId,
        message: { id: pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: true },
      });
    }
    this.streaming.text += delta;
    this.emit({ type: "message.delta", botId: this.botId, messageId: this.streaming.pendingId, delta });
  }

  private handleEntry(entry: EntryRecord, initial: boolean): void {
    if (entry.kind === AnswerEntry.kind) {
      const data = entryData<{ messageId?: string; choice?: string }>(entry);
      if (data?.messageId && typeof data.choice === "string") {
        this.answers.set(data.messageId, data.choice);
        if (!initial) {
          this.emit({ type: "message.answered", botId: this.botId, messageId: data.messageId, choice: data.choice });
        }
      }
      return;
    }

    if (entry.kind === "pi.assistant") {
      const projected = projectEntry(entry, this.answers);
      const stream = this.streaming;
      this.streaming = null;
      if (projected) {
        if (stream) {
          if (!initial) {
            // 流式增量可能早于/少于最终 entry 文本：补齐剩余后缀，保证拼接 == 最终文本
            if (projected.text.startsWith(stream.text)) {
              const rest = projected.text.slice(stream.text.length);
              if (rest) {
                stream.text = projected.text;
                this.emit({
                  type: "message.delta",
                  botId: this.botId,
                  messageId: stream.pendingId,
                  delta: rest,
                });
              }
            }
            // 最终文本挂到真实 entry id 上；占位 id 在 messageId 里告知客户端替换掉
            // （占位 id 每个会话固定，若继续复用会在下一轮 append 时覆盖上一条回复）
            this.emit({
              type: "message.done",
              botId: this.botId,
              messageId: stream.pendingId,
              message: { ...projected, streaming: false },
            });
          }
        } else if (!initial) {
          this.emit({ type: "message.append", botId: this.botId, message: projected });
          this.emit({ type: "message.done", botId: this.botId, messageId: projected.id, message: projected });
        }
      } else if (stream && !initial) {
        // 流式片段最终不是用户可见消息（工具调用中间文本 / 失败 / 中止）：清掉流式气泡
        this.emit({
          type: "message.done",
          botId: this.botId,
          messageId: stream.pendingId,
          message: { id: stream.pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: false },
        });
      }
      return;
    }

    const projected = projectEntry(entry, this.answers);
    if (!projected) return;
    if (!initial) this.emit({ type: "message.append", botId: this.botId, message: projected });
  }

  private updateStreamingFromLive(live: LiveState | undefined): void {
    const partial = extractAssistantText(live?.generation?.message);
    if (!partial) return;
    if (!this.streaming) {
      const pendingId = `stream:${this.rootConversationId}`;
      this.streaming = { pendingId, text: "" };
      this.emit({
        type: "message.append",
        botId: this.botId,
        message: { id: pendingId, time: iso(), role: "bot", kind: "message", text: "", streaming: true },
      });
    }
    if (partial === this.streaming.text) return;
    // 已由流式增量透传推进到更靠后的文本（或文本被重写）：不重复发送
    if (!partial.startsWith(this.streaming.text)) return;
    const delta = partial.slice(this.streaming.text.length);
    this.streaming.text = partial;
    if (delta) {
      this.emit({ type: "message.delta", botId: this.botId, messageId: this.streaming.pendingId, delta });
    }
  }

  private handleRunFailure(live: LiveState | undefined, initial: boolean): void {
    const failure = live?.runFailure;
    if (!failure) return;
    const key = `${String(failure.taskId)}|${failure.reason}|${failure.detail ?? ""}|${(failure.inputs ?? []).join(",")}`;
    if (key === this.lastRunFailureKey) return;
    this.lastRunFailureKey = key;
    if (initial) return;
    if (failure.reason === "aborted") return;
    const detail = typeof failure.detail === "string" ? failure.detail : failure.detail === undefined ? undefined : JSON.stringify(failure.detail);
    const text = failureText(failure.reason, detail);
    this.logger.warn("bot run failed", { reason: failure.reason, detail });
    try {
      this.options.onRunFailure?.({ reason: failure.reason, detail, conversationId: this.rootConversationId });
    } catch (err) {
      this.logger.warn("onRunFailure callback failed", { error: err });
    }
    this.serial = this.serial
      .then(async () => {
        await this.appendSystemStatus(text);
      })
      .catch((err) => this.logger.error("append system status failed", { error: err }));
  }

  // ------------------------------------------------------------------
  // 待删 Worker 的启动补清
  // ------------------------------------------------------------------

  private get dbPath(): string {
    return path.join(this.options.botDir, DB_FILE);
  }

  private get pendingDeleteFile(): string {
    return path.join(this.options.botDir, PENDING_DELETE_FILE);
  }

  private readPendingDeletes(): string[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.pendingDeleteFile, "utf8")) as unknown;
      if (Array.isArray(raw)) return raw.map(String);
      if (raw && typeof raw === "object" && Array.isArray((raw as { conversations?: unknown[] }).conversations)) {
        return ((raw as { conversations: unknown[] }).conversations ?? []).map(String);
      }
      return [];
    } catch {
      return [];
    }
  }

  private writePendingDeletes(list: string[]): void {
    try {
      if (list.length === 0) {
        fs.rmSync(this.pendingDeleteFile, { force: true });
      } else {
        fs.writeFileSync(this.pendingDeleteFile, JSON.stringify({ conversations: list }), "utf8");
      }
    } catch (err) {
      this.logger.warn("failed to update pending delete file", { error: err });
    }
  }

  private addPendingDelete(conversationId: string): void {
    const list = this.readPendingDeletes();
    if (!list.includes(conversationId)) list.push(conversationId);
    this.writePendingDeletes(list);
  }

  private removePendingDelete(conversationId: string): void {
    this.writePendingDeletes(this.readPendingDeletes().filter((id) => id !== conversationId));
  }

  /** 启动时扫描残留删除标记，补做 SQL 清理（Harness 尚未打开）。 */
  private processPendingDeletions(): void {
    if (!fs.existsSync(this.pendingDeleteFile)) return;
    const list = this.readPendingDeletes();
    if (list.length === 0) {
      this.writePendingDeletes([]);
      return;
    }
    if (!fs.existsSync(this.dbPath)) {
      this.writePendingDeletes([]);
      return;
    }
    for (const id of list) {
      const convNum = Number(id);
      if (!Number.isFinite(convNum)) continue;
      try {
        const result = deleteWorkerRows(this.dbPath, convNum);
        this.logger.info("pending worker delete completed on startup", {
          conversationId: id,
          integrity: result.integrity,
          entries: result.deletedEntries,
        });
      } catch (err) {
        this.logger.error("pending worker delete failed on startup", { conversationId: id, error: err });
      }
    }
    this.writePendingDeletes([]);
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

/** 组装模型可见的用户输入内容：图片进 image block，其余只给引用文本。 */
export function buildUserContent(
  text: string,
  attachments: Attachment[],
  quote?: MessageQuote,
): unknown {
  const quoteText = quote ? quoteTextFor(quote, text) : text;
  if (!attachments || attachments.length === 0) return quoteText;
  const blocks: Array<Record<string, unknown>> = [];
  const refs: string[] = [];
  for (const att of attachments) {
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

/** 引用回复的模型可见文本：标明作者，原文逐行加 `> `；引用自己的话时第二人称。 */
function quoteTextFor(quote: MessageQuote, text: string): string {
  const quoted = quote.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const head = `用户引用了以下消息\n作者：${quote.role === "user" ? "用户" : "你（你自己之前说过的话）"}\n${quoted}\n用户回复：\n${text}`;
  return head;
}
