/**
 * packages/runtime 对外契约（由 bot-core 使用）。
 * runtime 负责单个 Bot 的 Pi Durable Harness 生命周期、provider/model 接线、
 * 逐请求用量采集、conversation 消息投影与实时事件、Worker anchor task 与删除。
 * 产品定义文件 / 继承 / 工具语义属于 bot-core，不在 runtime。
 */
import type { Cursor, EntryRecord, Registry } from "@earendil-works/pi-durable";
import type { FailureInfo } from "./entries.ts";
import type {
  Attachment,
  DocumentMessage,
  BotStatus,
  CompactionOperationView,
  CompactionSource,
  CompactionStatusView,
  DocQuote,
  MessageKind,
  MessageNoteItem,
  MessageQuote,
  MessageRole,
  MessagesPage,
  MessageView,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderLoginHint,
  ProviderLoginState,
  ProviderModel,
  ThinkingLevel,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  WatchEventPayload,
} from "@sbot/protocol";

export interface RuntimeProviderInput {
  id: string;
  name: string;
  preset: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
  apiKey: string;
  models: Array<ProviderModel & { reasoning?: boolean }>;
}

/** 主 Bot 历史检索输入（history_search 工具）：只查本人主会话用户可见消息 */
export interface HistorySearchInput {
  /** 关键词（空白分隔多词 AND，大小写不敏感子串）；空/省略时按角色或时间范围列消息 */
  query?: string;
  /** 角色过滤；省略为全部 */
  role?: MessageRole;
  /** 起始时间（含），YYYY-MM-DD（本地日 00:00）或 ISO 时间 */
  from?: string;
  /** 结束时间（不含），格式同 from */
  to?: string;
  /** 最多返回命中条数，默认 10、上限 20 */
  limit?: number;
  /** 翻页游标（消息 id）：只取该消息之前（更早）的命中；取上次结果的 nextBefore 可继续往前查 */
  before?: string;
  /** 命中前后各取几条相邻消息，0–3，默认 0 */
  context?: number;
  /** 精确定位单条消息查看原文（与过滤条件互斥，优先处理） */
  messageId?: string;
}

export interface HistorySnippet {
  id: string;
  time: string;
  role: MessageRole;
  kind: MessageKind;
  /** 截断后的可见文本片段；超出上限以 … 结尾 */
  excerpt: string;
  /** 原展示文本字符数 */
  chars: number;
  truncated: boolean;
}

export interface HistoryHit extends HistorySnippet {
  /** 命中之前的相邻消息（升序、最多 context 条） */
  before: HistorySnippet[];
  /** 命中之后的相邻消息（升序、最多 context 条） */
  after: HistorySnippet[];
}

export interface HistorySearchResult {
  hits: HistoryHit[];
  /** 满足条件的命中总数（before 游标之前；messageId 模式为 1） */
  totalHits: number;
  /** 是否还有更早的命中未返回 */
  hasMore: boolean;
  /** 继续向更早翻页时传给 before 的消息 id（本次最旧命中） */
  nextBefore?: string;
  /** 本人主会话当前用户可见消息总数 */
  totalMessages: number;
  contextRequested: number;
  budgetChars: number;
  usedChars: number;
  omitted: {
    /** 受 limit 限制未返回的命中数 */
    byLimit: number;
    /** 受字符预算限制未尝试的命中数 */
    byBudget: number;
    /** 返回命中中片段被截断的条数 */
    truncatedHits: number;
    /** 返回前后文中片段被截断的条数 */
    truncatedContext: number;
    /** 前后文因预算未返回的条数 */
    omittedContext: number;
  };
}

/** runtime 发出的 watch 事件（不含 seq，由 bot-core 服务层分配序号） */
export type RuntimeEvent = Extract<
  WatchEventPayload,
  {
    type:
      | "message.append"
      | "message.delta"
      | "message.done"
      | "message.answered"
      | "message.expired"
      | "bot.status"
      | "compaction.updated";
  }
>;

export interface WorkerNote {
  /** 当前目标一句话 */
  focus?: string;
  /** 正在改动的路径范围，用于同行避让 */
  paths?: string[];
  /** 卡在谁或什么上 */
  blockers?: string;
}

export interface WorkerInfo {
  conversationId: string;
  taskId?: string;
  title: string;
  /** waiting_reply：停在 ask_bot 等 Bot 回复；与 running（模型/工具真在推进）区分 */
  status: "running" | "waiting_reply" | "sleeping" | "idle" | "completed" | "failed" | "aborted";
  createdAt?: string;
  lastActiveAt?: string;
  /** Worker 的工作目录（创建时指定；未指定则为 Bot 目录） */
  cwd?: string;
  /** 一句话进度：当前轮次、正在执行的工具、最近一段输出（已截断，供 Bot 直接读取） */
  progress?: string;
  /** Worker 主动维护的协作备注（供 Bot 与同 Bot 其他 Worker 查看） */
  note?: WorkerNote;
  /** 会话当前使用的模型，形如「供应商名/模型名」（取自会话 `pi.agent` 的 model；引用失效时缺省） */
  model?: string;
}

/** 桌面临时更新判空闲用的活动快照（只读） */
export interface DesktopActivity {
  rootBusy: boolean;
  runningWorkers: number;
  compactionActive: boolean;
}

/** 空闲关机用的活动快照：在 DesktopActivity 上补在途已受理工作、非终态后台任务等真实待执行项 */
export interface PowerActivity {
  rootBusy: boolean;
  /** 已受理但尚未进入运行的输入（queued input），含 Worker 会话 */
  queuedSubmissions: number;
  runningWorkers: number;
  /** pending/running/completing 的后台任务；sleeping/waiting 不计入 */
  activeTasks: number;
  compactionActive: boolean;
}

export interface BotInputDraft {
  text: string;
  attachments?: Attachment[];
  /** 旧单条引用；多条引用只写 quotes */
  quote?: MessageQuote;
  /** 多条引用快照（非空数组优先于 quote） */
  quotes?: MessageQuote[];
  /** 文档批注：用户对某个文档的多条批注（与 quote 不同时出现） */
  docQuote?: DocQuote;
  /** 普通消息批注：用户对若干条普通消息摘录的多条批注（与 docQuote 不同时出现） */
  messageNotes?: MessageNoteItem[];
  /** 是否投影到用户可见消息列表；Worker 内部通信等为 false */
  visible: boolean;
  /** 唤醒标记文本（定时唤醒、启动检查、其他 Bot 消息） */
  wake?: string;
  from?: "user" | "wake" | "worker" | "bot";
  /** 来源是其他 Bot 时的发送者（仅由 Bot 消息触发的轮次不把 assistant 文本投影给用户） */
  peer?: { botId: string; name: string };
  /**
   * 内部输入的来源标签（不含统一前后缀），用于模型上下文开头的 `[系统事件 · …，不是用户消息]` 标记。
   * 不提供时按来源回退：visible:false 的 worker 输入记为 Worker 通知，from:"bot" 记为来自另一个 Bot 的消息；
   * 真实用户消息与唤醒输入不加标记。
   */
  internalLabel?: string;
  requestId?: string;
  /** Admission already appended the visible entry; submit only the model input. */
  admitted?: boolean;
  /** 后端收到该消息的时刻（epoch ms），用于响应耗时统计；不参与模型内容 */
  receivedAt?: number;
}

export interface OpenBotRuntimeOptions {
  botId: string;
  /** <dataDir>/bots/<botId>，内含 runtime.sqlite 与 files/ 等 */
  botDir: string;
  /** <dataDir>（本机数据目录，安装级）；用于 device-id.json 等跨 Bot 状态 */
  dataDir: string;
  providers: RuntimeProviderInput[];
  /** bot-core 构建的注册表：Bot 扩展、Worker 扩展与工具都在其中 */
  registry: Registry;
  /** Bot 主会话允许的 extension 名与 tool 名（显式隔离，不能默认全选） */
  botExtensions: string[];
  botTools: string[];
  /** Worker 会话允许的 extension 名与 tool 名 */
  workerExtensions: string[];
  workerTools: string[];
  onEvent: (event: RuntimeEvent) => void;
  /** bot-core 定义的 Durable 任务（Routine 等），按名字供 createBackgroundTask 使用 */
  taskDefs?: Record<string, unknown>;
  /** 账号登录态、登录提示或失败原因变化时回调（bot-core 据此重发 provider.updated） */
  onProviderLogin?: (providerId: string) => void;
  /** Bot 主会话 run 失败时回调（runtime 内部同时负责兜底写系统状态消息） */
  onRunFailure?: (failure: { reason: string; detail?: string; conversationId: string }) => void;
  /** bot-core 注入的 Worker 通知队列入口；未提供时使用 runtime 直提交流程。 */
  enqueueWorkerReport?: import("./worker-task.ts").WorkerReportEnqueue;
  /** 上下文压缩触发阈值（tokens）：Bot 主会话与 Worker 会话分别配置；未提供时使用默认值 500K / 300K */
  compaction?: { botTokens: number; workerTokens: number };
  /** 结构化提问超时分钟数；未提供时使用默认值 10 */
  questionTimeout?: number;
}

/** 失败后继续被拒的原因：busy 正在运行；no_failure 当前没有失败或失败提示已不是最新；not_recoverable 失败类型不可继续 */
export type ContinueRunErrorCode = "busy" | "no_failure" | "not_recoverable";

export class ContinueRunError extends Error {
  constructor(
    readonly code: ContinueRunErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ContinueRunError";
  }
}

export interface ResumeResult {
  /** 恢复后仍存在/未结束的 Worker 数量 */
  activeWorkers: number;
  /** 恢复失败或达到 restartLimit 的任务数 */
  failedTasks: number;
  /** 当前已到期的 Routine/定时任务数量（若可判定） */
  dueScheduled: number;
}

export interface BackgroundTaskInfo {
  taskId: string;
  kind: string;
  status: "pending" | "running" | "sleeping" | "waiting" | "terminal";
  outcomeStatus?: "completed" | "failed" | "aborted";
  result?: unknown;
  state?: unknown;
}

export interface BotRuntime {
  readonly botId: string;
  readonly rootConversationId: string;

  resume(): Promise<ResumeResult>;
  close(): Promise<void>;

  // ---- 供应商与模型 ----
  /** 定义中 provider 变化后重建 pi-ai providers；进行中的账号登录在供应商删除或离开 oauth 时中止 */
  updateProviders(providers: RuntimeProviderInput[]): void;
  hasUsableCredential(providerId: string): boolean;
  /** 账号登录态与进行中的登录提示（loginRevision 为登录态单调修订号） */
  getProviderLogin(providerId: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number };
  fetchProviderModels(providerId: string): Promise<Array<{ id: string; name?: string }>>;
  /** 启动账号登录（异步推进，步骤变化通过 onProviderLogin 回调） */
  startProviderLogin(providerId: string): Promise<void>;
  /** 提交登录输入或所选选项 */
  finishProviderLogin(providerId: string, value?: string): Promise<void>;
  cancelProviderLogin(providerId: string): Promise<void>;
  logoutProvider(providerId: string): Promise<void>;

  // ---- Bot 主会话 ----
  /** 设置 Bot 主会话使用的模型与思考等级；模型来自 Bot 定义中的 modelRef（"model:<modelId>" 或 ""） */
  configureRoot(input: { modelRef: string; thinking: ThinkingLevel }): Promise<void>;
  /** 更新 Bot 主会话与 Worker 会话的上下文压缩阈值，并同步到现有会话 */
  configureCompaction(input: { botTokens: number; workerTokens: number }): Promise<void>;
  /**
   * 申请压缩 Bot 主会话上下文（与面板、阈值自动压缩共用同一套 pi-durable 压缩任务）：
   * 不切会话、不删历史、不中断 Worker；同一请求 requestId 幂等，已有在途请求时合并返回。
   */
  requestRootCompaction(input: { source: CompactionSource; reason?: string; requestId: string }): Promise<{
    operation: CompactionOperationView;
    merged: boolean;
    status: CompactionStatusView;
  }>;
  /** 当前主会话的压缩状态：估算用量、有效阈值、可执行性、在途压缩与最近结果 */
  getRootCompactionStatus(): Promise<CompactionStatusView>;
  admitUserMessage(input: Pick<BotInputDraft, "text" | "attachments" | "quote" | "quotes" | "docQuote" | "messageNotes" | "from" | "wake" | "requestId"> & { visible?: boolean }): Promise<{ messageId: string }>;
  submitInput(input: BotInputDraft): Promise<{ submissionId: string; messageId?: string }>;
  /** 一次事务准入同批尚未提交的输入，并在空闲时只启动一次运行；逐条保留 entry、requestId 幂等与顺序。 */
  submitInputBatch(inputs: BotInputDraft[]): Promise<Array<{ submissionId: string; messageId?: string }>>;
  /** 结构化提问（Bot 工具用），返回消息 id */
  appendQuestion(input: { question: string; choices: string[] }): Promise<{ messageId: string }>;
  /** 提问超时分钟数（只影响之后发出的提问） */
  configureQuestionTimeout(minutes: number): void;
  /** 追加一条无 model 的系统状态消息（run 失败、恢复提示等），不进入模型上下文；失败时带结构化信息 */
  appendSystemStatus(text: string, failure?: FailureInfo): Promise<{ messageId: string }>;
  /**
   * 失败后继续运行（pi-durable 原生 continue）：不新增用户消息、不写新 entry，直接把当前上下文交给模型。
   * 仅当主会话空闲、存在可恢复的 pi.live.runFailure，且最新一条可见消息就是该次失败的失败提示时受理；
   * 同一条失败提示重复点击幂等（固定 requestId），不会起第二个 run。
   */
  continueRoot(input?: { failureMessageId?: string }): Promise<{ ok: true }>;
  /** 追加一条 Bot 主动消息（给用户的可见消息或 Bot 间回信记录，可带多个附件），不进入模型上下文 */
  appendBotMessage(input: {
    text?: string;
    attachments?: Attachment[];
    document?: DocumentMessage;
    wake?: string;
    peer?: { botId: string; name: string };
    requestId?: string;
  }): Promise<{ messageId: string }>;
  /** 标记提问已答并向 Bot 提交所选文本 */
  answerQuestion(messageId: string, choice: string, requestId?: string): Promise<void>;
  abortRoot(): Promise<void>;
  listMessages(input: { before?: string; around?: string; after?: string; limit?: number }): Promise<MessagesPage>;
  /** 按 id 批量取消息（一次扫描，供批注来源校验与回填角色用；缺失的 id 不在 Map 里） */
  getMessagesByIds(ids: string[]): Promise<Map<string, MessageView>>;
  /** 搜索全部历史消息（文本与附件名，大小写不敏感）；空查询返回最新 limit 条 */
  searchMessages(input: { query: string; limit?: number }): Promise<MessageView[]>;
  /**
   * 按需检索本人主会话的用户可见历史消息（跨全部压缩保留的原始历史）：
   * 关键词/角色/时间过滤、按需前后文、有限结果与续查游标；只读，不返回内部输入或其他会话内容。
   */
  searchHistory(input: HistorySearchInput): Promise<HistorySearchResult>;

  // ---- 状态 ----
  getStatus(): { status: BotStatus; workers: number };
  /**
   * 桌面临时更新用的只读活动快照：区分真正运行中的根会话/Worker/压缩，
   * 不把已 park、等待用户或休眠的 Worker 当作忙碌。读取失败抛错（调用方按忙碌处理）。
   */
  getDesktopActivity(): Promise<DesktopActivity>;
  /**
   * 空闲关机用的只读活动快照：区分真正待执行的工作；读取失败抛错（调用方按忙碌处理）。
   */
  getPowerActivity(): Promise<PowerActivity>;

  // ---- Worker ----
  createWorker(input: {
    modelRef: string;
    thinking: ThinkingLevel;
    cwd: string;
    title: string;
    message: string;
    requestId?: string;
    peerOrigin?: { botId: string; name: string };
  }): Promise<{ conversationId: string; taskId: string }>;
  /**
   * 给已有 Worker 换模型/思考等级：改该会话 `pi.agent` 的 model/thinkingLevel，并按当前模型清单重算
   * compaction 一并写入；历史 entries 保留，新设置从下一次模型请求生效（运行中的 Worker 不必中断）。
   * modelRef 与 thinking 至少传一个；返回本次实际改动的字段（未传的字段不变、不返回）。
   */
  setWorkerModel(
    conversationId: string,
    input: { modelRef?: string; thinking?: ThinkingLevel },
  ): Promise<{ model?: string; thinking?: ThinkingLevel }>;
  /**
   * 给 Worker 发消息：若该 Worker 会话当前有等待 `WorkerBotReplySignal`（key `bot_reply`）的挂起工具任务，
   * 则通过 `harness.signal(...)` 投递 `{ text }`（不额外 submit）；否则走正常 submit（新建后台 followup 任务以便完成后回报 Bot）。
   */
  sendWorkerMessage(
    conversationId: string,
    text: string,
    requestId?: string,
    peerOrigin?: { botId: string; name: string },
  ): Promise<void>;
  /** 当前 Bot 主会话轮次的输入是否全部来自同一个其他 Bot；是则返回该发送者 */
  currentPeerOrigin(): Promise<{ botId: string; name: string } | null>;
  /** 给同一 Bot 的另一个 Worker 发消息；不当作 Bot 的 ask_bot 回复，运行中以 steer 并入，空闲时续跑 */
  sendPeerWorkerMessage(
    fromWorkerId: string,
    toWorkerId: string,
    text: string,
    requestId?: string,
  ): Promise<void>;
  /** 更新某个 Worker 的协作备注（只改传入的字段；空串/空数组清除） */
  setWorkerNote(conversationId: string, note: WorkerNote): Promise<void>;
  abortWorker(conversationId: string): Promise<void>;
  deleteWorker(conversationId: string): Promise<void>;
  listWorkers(): Promise<WorkerInfo[]>;
  getWorker(conversationId: string): Promise<WorkerInfo | null>;
  /** 列出当前 Bot 主会话及其 Worker 会话。 */
  listSessions(): Promise<Array<{ conversationId: string; kind: "bot" | "worker"; title: string; status?: string; cwd?: string; lastActiveAt?: string }>>;
  /** 分页读取本 Bot 会话的原始 Durable entries；`order` 默认自旧到新，`descending` 自新到旧。 */
  readSessionEntries(conversationId: string, input?: { limit?: number; cursor?: string; kinds?: string[]; order?: "ascending" | "descending" }): Promise<{ items: EntryRecord[]; next?: string }>;

  // ---- 通用后台任务（Routine/定时由 bot-core 定义任务类型并在此调度） ----
  createBackgroundTask(input: {
    taskName: string;
    input: unknown;
    /** 用于去重：同 key 已存在未结束任务时直接返回已有 taskId */
    key?: string;
  }): Promise<{ taskId: string }>;
  abortTask(taskId: string): Promise<void>;
  listTasks(): Promise<BackgroundTaskInfo[]>;

  // ---- 用量 ----
  queryUsage(range: UsageRange, source?: UsageSourceFilter, provider?: string, now?: Date): Promise<UsageSummary>;

  // ---- 消息查询（供 bot-core 工具读取历史等） ----
  getMessage(messageId: string): Promise<MessageView | null>;
}
