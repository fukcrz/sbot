/**
 * Sbot 后端 HTTP API 与 watch 事件类型（前后端共享）。
 * 权威说明见 docs/接口契约.md。
 */

export const API_PREFIX = "/api";

export type Shape =
  | "circle"
  | "square"
  | "diamond"
  | "triangle"
  | "hexagon"
  | "star"
  | "cat"
  | "ghost"
  | "robot"
  | "cloud"
  | "bunny"
  | "flame"
  | "flower"
  | "mushroom"
  | "octopus"
  | "bear";

export type ThinkingLevel = "off" | "low" | "medium" | "high" | "xhigh" | "max";

export type BotStatus = "running" | "idle";

export type ProviderAuthMethod = "api_key" | "oauth" | "none";
export type ProviderLoginState = "idle" | "waiting" | "connected";
export type InputModality = "text" | "image";

export interface ProviderHeader {
  name: string;
  value: string;
}

export interface ProviderModel {
  id: string;
  name: string;
  model: string;
  contextWindow: number;
  /** 单次输出 token 上限；缺省由运行时取默认值 */
  maxTokens?: number;
  inputModalities: InputModality[];
}

/** 账号登录等待用户输入的方式：选择登录方式、粘贴授权码或回调链接等 */
export interface ProviderLoginPromptOption {
  id: string;
  label: string;
  description?: string;
}

export interface ProviderLoginPrompt {
  type: "text" | "secret" | "manual_code" | "select";
  placeholder?: string;
  options?: ProviderLoginPromptOption[];
}

/** 设备码登录：用户在验证页输入验证码 */
export interface ProviderLoginDevice {
  userCode: string;
  verificationUri: string;
}

/** 账号登录进行中的界面提示：授权地址、设备码、等待用户输入的提示或最近一次失败原因。 */
export interface ProviderLoginHint {
  authUrl?: string;
  device?: ProviderLoginDevice;
  prompt?: ProviderLoginPrompt;
  error?: string;
}

/** 返回给客户端的供应商视图：不含 API Key 明文与账号凭据。 */
export interface ProviderView {
  id: string;
  name: string;
  preset: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
  hasApiKey: boolean;
  loginState: ProviderLoginState;
  loginHint?: ProviderLoginHint;
  /** 账号登录态/提示的单调修订号：客户端据此避免较旧的响应覆盖较新的登录提示 */
  loginRevision: number;
  models: ProviderModel[];
}

/** Bot 级上下文压缩阈值（tokens）；达到阈值后在下一次模型请求前压缩 */
export interface CompactionThresholds {
  botTokens: number;
  workerTokens: number;
}

/** 手动压缩的来源：Bot 主会话工具申请或面板按钮 */
export type CompactionSource = "tool" | "panel";

/** 压缩任务的触发来源：手动、阈值或上下文溢出 */
export type CompactionTrigger = "manual" | "threshold" | "overflow";

/** 一次主会话压缩的状态；只有摘要真正放置生效才是 applied */
export type CompactionOperationState =
  | "running"
  | "awaiting_apply"
  | "applied"
  | "skipped"
  | "stale"
  | "failed"
  | "aborted";

/** 一次压缩操作的记录（总结算后的结果会保留供面板查看） */
export interface CompactionOperationView {
  requestId: string;
  source: CompactionSource | "auto";
  state: CompactionOperationState;
  startedAt: string;
  finishedAt?: string;
  /** 摘要 entry（applied 且直接放置时） */
  entryId?: string;
  /** 压缩前／后的上下文估算（tokens），同口径估算，不与用量计费混用 */
  beforeTokens?: number;
  afterTokens?: number;
  error?: string;
}

/** 正在进行的压缩（含阈值与超窗触发的自动压缩） */
export interface CompactionActiveView {
  trigger: CompactionTrigger;
  phase: "running" | "retrying" | "awaiting_apply";
  attempt?: number;
}

/** 主会话上下文压缩的状态与可执行性（面板「上下文压缩」页与 compact_context 工具共用） */
export interface CompactionStatusView {
  botId: string;
  /** 配置的 Bot 主会话阈值 */
  configuredThreshold: number;
  /** 按当前模型窗口换算后的有效触发线 */
  effectiveThreshold: number;
  contextWindow?: number;
  /** 当前上下文估算（tokens）；无可用估算时缺省 */
  contextTokens?: number;
  canRun: boolean;
  disabledReason?: string;
  active?: CompactionActiveView;
  last?: CompactionOperationView;
}

/** POST /compaction/run：requestId 由请求方生成，重试沿用同一个 */
export interface RunCompactionRequest {
  requestId: string;
}

/** 结构化提问等待用户回复的超时时长（分钟）；超时后提问过期并通知 Bot */
export interface QuestionTimeout {
  minutes: number;
}

export const MATTER_STATUSES = ["active", "waiting_user", "delivered", "cancelled"] as const;
export type MatterStatus = (typeof MATTER_STATUSES)[number];
export type MatterPriority = "user" | "urgent" | "acceptance" | "worker" | "routine";
export type MatterHandledStatus = "pending" | "processing" | "handled";

export interface Matter {
  id: string;
  title: string;
  goal: string;
  goalRevision: number;
  status: MatterStatus;
  createdAt: string;
  updatedAt: string;
  messageRefs: string[];
  workerRefs: string[];
  pendingDecision?: string;
}

export interface MatterEvent {
  id: string;
  type: string;
  source: string;
  priority: MatterPriority;
  matterId?: string;
  sequence: number;
  handledStatus: MatterHandledStatus;
}

export interface MatterState {
  matters: Matter[];
  events: MatterEvent[];
  nextSequence: number;
}

export interface MatterCreateInput { title: string; goal: string; messageRefs?: string[]; workerRefs?: string[]; }
export interface MatterPatch { title?: string; goal?: string; status?: MatterStatus; messageRefs?: string[]; workerRefs?: string[]; pendingDecision?: string | null; }
export interface MatterEventInput { id?: string; type: string; source: string; priority: MatterPriority; matterId?: string; }

export interface RoutineView {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
}

export interface MemoryFileView {
  /** 相对 memory/ 的路径，如 "MEMORY.md"、"topic/foo.md" */
  name: string;
  content: string;
}

export interface SkillView {
  id: string;
  name: string;
  description: string;
  files: Record<string, string>;
}

export interface Attachment {
  id: string;
  name: string;
  /** 字节数；本机路径登记且未提供或目录引用时为 0 */
  size: number;
  /** 文件类型；目录引用为 "dir" */
  kind: string;
  /** Bot files/ 内的绝对路径，或本机登记路径 */
  path: string;
  /** 客户端可访问的受控 URL：/api/bots/:botId/files/:id */
  url: string;
}

export interface BotSummary {
  id: string;
  name: string;
  role: string;
  color: string;
  shape: Shape;
  status: BotStatus;
  /** 正在运行的 Worker 数量 */
  workers: number;
  modelRef: string;
  thinking: ThinkingLevel;
  parentId: string;
  links: string[];
  /** 已归档时间；缺省为正常 Bot */
  archivedAt?: string;
  /** 继承关联的父/子已归档，但不阻止归档 */
  archivedRelation?: "parent" | "child";
  /** 父级当前指纹与本地已同步指纹不一致，提示用户手动同步；不自动派活 */
  inheritPending?: boolean;
  compaction: CompactionThresholds;
  questionTimeout: QuestionTimeout;
  counts: {
    memory: number;
    skills: number;
    routines: number;
    models: number;
  };
  lastMessage?: {
    text: string;
    time: string;
    out: boolean;
  };
}

export type CreateBotMode = "blank" | "copy" | "inherit";

/** 供应商定义：导出、导入与跨 Bot 复用的通用形状 */
export interface ProviderDefinition {
  id: string;
  name: string;
  preset: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
  apiKey: string;
  models: ProviderModel[];
}

/** Skill 元数据；文件内容在压缩包 `skills/<id>/` 目录中 */
export interface SkillArchiveMeta {
  id: string;
  name: string;
  description: string;
}

/**
 * Bot 压缩包 `.sbot.zip` 的 manifest.json 形状。
 * 包内：manifest.json、AGENTS.md、`memory/...`、`skills/<id>/...`（原始文件）。
 * 条目 key 与继承/导出同源：`rules`、`memory`、`providers:<id>`、`skills:<id>`。
 */
export interface BotArchiveManifest {
  format: "sbot-bot-archive";
  version: 1;
  name: string;
  role: string;
  color: string;
  shape: Shape;
  keys: string[];
  providers: ProviderDefinition[];
  skills: SkillArchiveMeta[];
}

/** 把其他 Bot 的压缩包内容并入当前 Bot 时选中的项 */
export interface ImportArchiveOptions {
  keys: string[];
  /** 带入来源的主模型与思考等级；对应模型不存在时主模型置空 */
  applyModel?: { modelRef: string; thinking: ThinkingLevel };
}

export interface ImportDefinitionResult {
  /** 实际并入的项 */
  imported: string[];
  providers: ProviderView[];
  skills: SkillView[];
}

export interface CreateBotRequest {
  name: string;
  role?: string;
  color: string;
  shape: Shape;
  mode: CreateBotMode;
  sourceBotId?: string;
  /** mode=copy|inherit 时选中的继承项 key；空表示全部 */
  selectedKeys?: string[];
}

export interface UpdateBotProfileRequest {
  name?: string;
  role?: string;
  color?: string;
  shape?: Shape;
}

/** 同服务内手动排序：把 Bot 插到 beforeId 之前；beforeId 为 null 表示移到末尾 */
export interface MoveBotRequest {
  beforeId: string | null;
}

export type MessageRole = "user" | "bot" | "system";
export type MessageKind = "message" | "question" | "answer";

export type QuoteRole = "user" | "bot";

/** 引用快照里的附件：只保留展示名、类型与模型可用的路径 */
export interface QuotedAttachment {
  name: string;
  kind: string;
  path: string;
  /** 附件记录 id（本机上传的附件才有；客户端据此重建受控 URL 显示图片缩略图） */
  id?: string;
}

/** 引用回复：被引用消息的作者、摘要、附件快照与消息 id（用于跳转到原消息；旧数据可能缺少 id） */
export interface MessageQuote {
  id: string;
  role: QuoteRole;
  text: string;
  attachments?: QuotedAttachment[];
}

/**
 * 一次发送里的引用选择：由客户端按用户实际选择给出（整条时无 attachmentPath，单附件时为该附件 path）。
 * 展示快照由服务端按 id 解析，客户端不凭正文或附件数量反推选择。
 */
export interface QuoteSelection {
  messageId: string;
  attachmentPath?: string;
}

/** 一次发送最多引用的条数；超出拒绝，不截断 */
export const MULTI_QUOTE_MAX_ITEMS = 10;

/** 合并结果：added 追加/整条覆盖同源单件；duplicate 完全重复；covered 已有整条时选其附件；limit 超过上限 */
export type QuoteMergeOutcome = "added" | "duplicate" | "covered" | "limit" | "locked";

/** 引用去重键：消息 id + 明确选择的附件 path（整条为空） */
export function quoteSelectionKey(selection: QuoteSelection): string {
  return `${selection.messageId}|${selection.attachmentPath ?? ""}`;
}

/**
 * 前后端共用的引用归并规则：按二元组精确去重；整条引用覆盖同源单件（占最早同源项位置、移除其余同源项）；
 * 已有整条时再选其附件忽略。返回新数组，不修改入参。
 */
export function mergeQuoteSelections(
  current: QuoteSelection[],
  next: QuoteSelection,
): { selections: QuoteSelection[]; outcome: QuoteMergeOutcome } {
  const key = quoteSelectionKey(next);
  if (current.some((item) => quoteSelectionKey(item) === key)) {
    return { selections: current, outcome: "duplicate" };
  }
  if (next.attachmentPath !== undefined) {
    if (current.some((item) => item.messageId === next.messageId && item.attachmentPath === undefined)) {
      return { selections: current, outcome: "covered" };
    }
    if (current.length >= MULTI_QUOTE_MAX_ITEMS) return { selections: current, outcome: "limit" };
    return { selections: [...current, next], outcome: "added" };
  }
  const earliest = current.findIndex((item) => item.messageId === next.messageId);
  if (earliest < 0) {
    if (current.length >= MULTI_QUOTE_MAX_ITEMS) return { selections: current, outcome: "limit" };
    return { selections: [...current, next], outcome: "added" };
  }
  const rest = current.filter((item) => item.messageId !== next.messageId);
  rest.splice(earliest, 0, next);
  return { selections: rest, outcome: "added" };
}

/** 文档批注里的一条：选中的原文（历史整篇意见为空）与用户的评论（可为空，表示只选不评） */
export interface DocQuoteItem {
  /** 选中的原文（纯文本，超 2000 字截断）；历史整篇意见批注为空 */
  excerpt: string;
  /** 用户的评论或问题 */
  comment: string;
}

/**
 * 文档批注：用户对某个文档的多条选文批注合并成一条用户消息时随消息保存的结构化引用。
 * 不选文、只对整份文档发整体回复时 items 为空，正文即整体回复；历史整篇意见批注保留为空 excerpt 的条目。
 */
export interface DocQuote {
  /** 文件路径，语义同 Attachment.path；无法取得路径时为空 */
  path: string;
  name: string;
  items: DocQuoteItem[];
  /** 文档消息批注时指向被批注的文档消息 id；旧文件批注与旧消息没有此字段 */
  messageId?: string;
}

/** 文档消息：Bot 直接发送的 Markdown 文档，无实体文件、无路径；images 为 Markdown 图片源引用到受控文件 URL 的映射 */
export interface DocumentMessage {
  markdown: string;
  images?: Record<string, string>;
}

/** 普通消息批注里的一条：来源消息 id、作者角色（服务端按来源回填）、选中原文与用户意见 */
export interface MessageNoteItem {
  /** 被批注的来源消息 id（跳转原消息用） */
  messageId: string;
  /** 来源消息作者：user 或 bot；请求入参可不传，由服务端按 messageId 回填 */
  role?: QuoteRole;
  /** 用户选取的可见文字快照（非 Markdown 源码子串，最长 2000 字） */
  excerpt: string;
  /** 用户对该条原文的意见，可为空（只选不评，最长 4000 字） */
  comment: string;
}

/** Bot 间消息：方向与对端 Bot，用于单行协作展示及未读/通知排除 */
/**
 * 整条引用「批注消息」（文档批注 docQuote 或普通消息批注 messageNotes）时的纯文本摘要：
 * 文档名/条目标记 + 每条原文与意见（空白归一成单行）+ 整体回复（若有）；不做长度截断，
 * 调用方按各自的引用快照上限（服务端 QUOTE_MAX_CHARS / 输入区预览）截断。
 */
export function annotationQuoteText(message: {
  text?: string;
  docQuote?: DocQuote;
  messageNotes?: MessageNoteItem[];
}): string {
  const flat = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const itemLine = (excerpt: string, comment: string) =>
    [flat(excerpt), flat(comment)].filter(Boolean).join(" — ");
  const reply = flat(message.text);
  // 单行摘要：输入区/气泡引用条本身单行截断，文档名与批注条目摘要放在同一行才看得到
  if (message.docQuote) {
    const name = flat(message.docQuote.name) || "文档";
    const items = message.docQuote.items
      .map((item, index) => {
        const line = itemLine(item.excerpt, item.comment);
        return line ? `${index + 1}. ${line}` : "";
      })
      .filter(Boolean);
    return [`[文档] ${name}`, items.length ? `：${items.join("；")}` : "", reply ? `${items.length ? "；" : "："}整体回复：${reply}` : ""].join("");
  }
  if (message.messageNotes?.length) {
    const items = message.messageNotes
      .map((note, index) => {
        const line = itemLine(note.excerpt, note.comment);
        return line ? `${index + 1}. ${note.role === "bot" ? "Bot" : "用户"}：${line}` : "";
      })
      .filter(Boolean);
    return ["[消息批注]", items.length ? `：${items.join("；")}` : "", reply ? `${items.length ? "；" : "："}整体回复：${reply}` : ""].join("");
  }
  return "";
}

export interface MessagePeer {
  direction: "in" | "out";
  botId: string;
  name: string;
}

export interface MessageView {
  id: string;
  time: string;
  role: MessageRole;
  kind: MessageKind;
  text: string;
  /** 运行归属（内部任务 id）：由某次运行产出的消息；显示排序时排队用户消息排到该运行输出之后 */
  turn?: string;
  /** 排队归属（内部任务 id）：该用户消息在某次运行进行中入队，显示上排在那一轮输出之后 */
  queuedAfter?: string;
  /** 文档消息：text 仅存短显示标题，正文与图片映射在此 */
  document?: DocumentMessage;
  wake?: string;
  peer?: MessagePeer;
  /** 旧单条引用；新多条引用只写 quotes，不双写 */
  quote?: MessageQuote;
  /** 多条引用快照（非空数组优先于 quote）；每条可整条或只含一个附件 */
  quotes?: MessageQuote[];
  /** 文档批注（多条批注合并发送），与 quote 不同时出现 */
  docQuote?: DocQuote;
  /** 普通消息批注（多条跨消息批注合并成一条发送），与 docQuote 不同时出现 */
  messageNotes?: MessageNoteItem[];
  streaming?: boolean;
  /** 模型输出达到单次输出上限被截断 */
  truncated?: boolean;
  /** 工具调用前的进度说明（本轮未结束）；照常展示，但不作为该轮最终回复触发通知 */
  interim?: boolean;
  attachments?: Attachment[];
  question?: {
    choices: string[];
    answered: boolean;
    /** 已作答时用户选择的选项（服务端回填，供原消息标注选中的那一项） */
    choice?: string;
    /** 超时未回复，提问已过期 */
    expired?: boolean;
  };
  /** 运行失败提示的机器可读信息；旧版本写入的失败消息没有此字段，不可继续 */
  failure?: {
    /** 失败原因（pi.live.runFailure.reason） */
    reason: string;
    /** 是否属于可继续恢复的失败类型 */
    recoverable: boolean;
  };
}

export interface MessagesPage {
  items: MessageView[];
  /** 返回窗口之前还有更早的消息 */
  hasMore: boolean;
  /** 返回窗口之后还有更新的消息 */
  hasNewer: boolean;
}

/** 消息搜索结果（按时间升序，最多返回请求的 limit 条最新命中） */
export interface MessageSearchResult {
  items: MessageView[];
}

/** 发送消息时的附件引用 */
export type AttachmentInput =
  | { type: "uploaded"; attachmentId: string }
  | { type: "local-path"; path: string; name?: string; size?: number; kind?: string; copy?: boolean }
  /** 本机目录引用：始终只登记原路径，不复制目录内容 */
  | { type: "local-dir"; path: string; name?: string }
  /** 引用 Bot 已有文件（如 Bot 产出文件再次发送） */
  | { type: "path"; path: string; name?: string; kind?: string };

export interface SendMessageRequest {
  text: string;
  attachments?: AttachmentInput[];
  /** 引用回复：被引用消息的 id（单条引用沿用旧字段） */
  quoteMessageId?: string;
  /** 只引用被引用消息里的这一个附件（附件 path），此时引用块不带原文 */
  quoteAttachmentPath?: string;
  /** 文档批注：此时不解析 quoteMessageId / quoteAttachmentPath */
  docQuote?: DocQuote;
  /** 普通消息批注（与 docQuote 互斥；可与 text、attachments、quoteMessageId 同时出现） */
  messageNotes?: MessageNoteItem[];
  requestId?: string;
}

/** 多条引用的发送请求：只走 POST /messages/multi-quote，不复用单条字段 */
export interface MultiQuoteSendRequest {
  text: string;
  attachments?: AttachmentInput[];
  /** 非空引用数组；选择按顺序提交，服务端按原序号报错 */
  quotes: QuoteSelection[];
  /** 普通消息批注（与文档批注互斥；可与引用、正文同时出现） */
  messageNotes?: MessageNoteItem[];
  requestId?: string;
}

export interface SendMessageResponse {
  accepted: true;
  messageId: string;
}

export interface AnswerQuestionRequest {
  choice: string;
  requestId?: string;
}

/** 失败后继续运行：messageId 为当前失败提示（Bot 运行失败系统消息）的 id */
export interface ContinueRunRequest {
  messageId: string;
}

export interface CreateProviderRequest {
  preset: string;
  name: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
}

export interface UpdateProviderRequest {
  name?: string;
  api?: string;
  baseUrl?: string;
  headers?: ProviderHeader[];
}

export interface ProviderModelInput {
  id?: string;
  name: string;
  model: string;
  contextWindow: number;
  maxTokens?: number;
  inputModalities: InputModality[];
}

export interface FetchedProviderModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export type LoginAction = "start" | "finish" | "cancel" | "logout";

export interface InheritanceView {
  parentId: string;
  links: string[];
  /** 可选的父 Bot（同后端、非自身、不构成环） */
  candidates: Array<{ id: string; name: string }>;
  items: Array<{
    key: string;
    label: string;
  }>;
}

export interface SaveInheritanceRequest {
  parentId: string;
  links: string[];
}

export type UsageRange = "today" | "yesterday" | "week" | "lastWeek" | "month" | "lastMonth" | "all";
export type UsageSourceFilter = "all" | "bot" | "worker";
export type UsageSource = "bot" | "worker";

export interface UsageBucket {
  label: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsageModelRow {
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  requests: number;
}

/**
 * 响应耗时分段中位数（毫秒）。各段独立取样本中位数，不做相加推导；
 * 缺样本的段不出现，前端显示「不可测」而不是 0。
 */
export interface UsageTimingMedian {
  /** 接收→运行开始 */
  recvToRun?: number;
  /** 接收→纳入运行（合批等待） */
  batch?: number;
  /** 运行开始→首个模型请求发出（含排队、阻塞压缩与本地准备） */
  prep?: number;
  /** 运行时→首个模型文本增量 */
  firstDelta?: number;
  /** 运行时→首个用户可见回复 */
  firstVisible?: number;
  /** 运行开始→运行结束（单轮） */
  turn?: number;
}

/** 各段实际参与计算中位数的轮次数 */
export interface UsageTimingSamples {
  recvToRun: number;
  batch: number;
  prep: number;
  firstDelta: number;
  firstVisible: number;
  turn: number;
}

/** 按 provider/model 或整体聚合的一行耗时统计 */
export interface UsageTimingRow {
  provider: string;
  model: string;
  /** 可归属到该行的轮次总数 */
  runs: number;
  /** 这些轮次内的模型请求数（含生成、重试与压缩请求） */
  requests: number;
  /** 其中未取得 provider usage 的请求数 */
  unknownRequests: number;
  /** 有回复、无回复、失败/中止、单轮不可测的轮次数 */
  replied: number;
  noReply: number;
  failed: number;
  unmeasured: number;
  median: UsageTimingMedian;
  samples: UsageTimingSamples;
}

/** Worker 调度：Worker 创建→该 Worker 首个模型请求发出 */
export interface UsageTimingDispatch {
  medianMs?: number;
  samples: number;
}

export interface UsageTimingSummary {
  rows: UsageTimingRow[];
  /** 范围内全部轮次（含无法归属到模型的行） */
  overall: UsageTimingRow;
  dispatch: UsageTimingDispatch;
}

export interface UsageSummary {
  range: UsageRange;
  source: UsageSourceFilter;
  /** 生效的供应商筛选值（原始 provider 标识），空字符串表示全部供应商 */
  provider: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unknownRequests: number;
  unknownSourceRequests: number;
  requests: number;
  series: UsageBucket[];
  models: UsageModelRow[];
  /** 响应耗时分段统计（复用同样的时间范围、来源与供应商筛选） */
  timing: UsageTimingSummary;
  /** 当前时间与来源范围内（供应商筛选前）出现过的原始 provider 标识，供筛选下拉使用 */
  providers: string[];
}

export interface TargetKind {
  botId?: string;
  model: string;
  thinking: ThinkingLevel;
}

export type AuthMode = "open" | "password" | "environment" | "locked";
export type AuthMethod = "open" | "desktop" | "session" | "environment" | "machine";

/** GET /api/auth/status：不含任何密码或会话凭据。 */
export interface AuthStatus {
  required: boolean;
  mode: AuthMode;
  authenticated: boolean;
  method: AuthMethod;
  /** 当前是否通过加密直连或可信代理的安全传输访问 */
  secure: boolean;
  /** 仅桌面私有通道返回 true，可设置/修改/清除访问密码 */
  canManage: boolean;
  /** 本地密码或环境密码模式下的网页登录入口是否可用 */
  canLogin: boolean;
  /** 当前是浏览器登录会话（可退出此设备） */
  canLogout: boolean;
  /** 本地密码模式下已登记、可访问本后端的远程服务器令牌数量 */
  machineTokenCount: number;
}

export interface AuthLoginResponse {
  status: AuthStatus;
  /** 记住登录时才设置持久 Cookie；浏览器脚本不可读 */
  remembered: boolean;
}
export interface HealthResponse {
  ok: true;
  name: string;
  version: string;
  hostname: string;
  serverId: string;
  /** 后端所在系统的 `process.platform`（旧后端不返回） */
  platform?: string;
  time: string;
  /** 后端支持的可选能力标识（旧后端不返回）；前端据此拦截当前服务器不支持的请求字段 */
  features?: string[];
}

export interface ErrorResponse {
  error: string;
  code?: string;
}

// ---------------------------------------------------------------------------
// 内网穿透（frp）
// ---------------------------------------------------------------------------

export type FrpState = "idle" | "starting" | "running" | "error";

/** 后端保存的内网穿透配置（frpc 二进制由用户自行提供，不下载、不内置）。 */
export interface FrpConfig {
  /** frps 地址："host" 或 "host:port"，缺端口用 7000 */
  server: string;
  token?: string;
  /** 缺省 = 后端当前监听端口 */
  remotePort?: number;
  /** 用户自行提供的 frpc 可执行文件绝对路径（必需才能启动） */
  frpcPath?: string;
  /** 后端启动时自动拉起 */
  enabled?: boolean;
}

export interface FrpLogEntry {
  t: number;
  line: string;
}

/** 返回给客户端的穿透状态：不含 token 明文。 */
export interface FrpView {
  configured: boolean;
  server?: string;
  remotePort?: number;
  hasToken: boolean;
  enabled: boolean;
  frpcPath?: string;
  state: FrpState;
  url?: string;
  error?: string;
  startedAt?: number;
  pid?: number;
  /** 尾部 300 行，内存 */
  logs: FrpLogEntry[];
  /** 后端是否设置了访问密码（本地访问密码或 SBOT_SECRET） */
  authRequired: boolean;
}

/** PUT /api/frp：token / remotePort / frpcPath 缺省保持原值，null 表示清除。 */
export interface SaveFrpRequest {
  server: string;
  token?: string | null;
  remotePort?: number | null;
  frpcPath?: string | null;
  enabled?: boolean;
}

/** watch 事件：seq 为后端内单调递增序号，断线重连用 since=lastSeq 续传。 */
export type WatchEvent =
  | { seq: number; type: "bot.created"; bot: BotSummary }
  | { seq: number; type: "bot.updated"; bot: BotSummary }
  | { seq: number; type: "bot.deleted"; botId: string }
  /** 同服务 Bot 列表手动排序变更：order 为该服务全部 Bot id（含已归档）的新顺序 */
  | { seq: number; type: "bots.reordered"; order: string[] }
  | { seq: number; type: "bot.status"; botId: string; status: BotStatus; workers: number }
  | { seq: number; type: "message.append"; botId: string; message: MessageView }
  | { seq: number; type: "message.delta"; botId: string; messageId: string; delta: string }
  | { seq: number; type: "message.done"; botId: string; messageId: string; message: MessageView }
  | { seq: number; type: "message.answered"; botId: string; messageId: string; choice: string }
  | { seq: number; type: "message.expired"; botId: string; messageId: string }
  | {
      seq: number;
      type: "definition.changed";
      botId: string;
      scope: "rules" | "memory" | "skills" | "providers" | "models" | "routines" | "inheritance";
    }
  | { seq: number; type: "provider.updated"; botId: string; provider: ProviderView }
  | { seq: number; type: "provider.deleted"; botId: string; providerId: string }
  | { seq: number; type: "routine.updated"; botId: string; routines: RoutineView[] }
  | { seq: number; type: "compaction.updated"; botId: string; status: CompactionStatusView }
  | { seq: number; type: "frp.updated"; frp: FrpView };

export type WatchEventPayload = WatchEvent extends infer E ? (E extends { seq: number } ? Omit<E, "seq"> : never) : never;

/** HTTP 路由表（文档与实现共用的路径模板） */
export const Routes = {
  health: "/api/health",
  bots: "/api/bots",
  bot: (botId: string) => `/api/bots/${botId}`,
  botMove: (botId: string) => `/api/bots/${botId}/move`,
  definition: (botId: string, key: "rules") => `/api/bots/${botId}/definition/${key}`,
  memory: (botId: string) => `/api/bots/${botId}/memory`,
  skills: (botId: string) => `/api/bots/${botId}/skills`,
  routines: (botId: string) => `/api/bots/${botId}/routines`,
  compaction: (botId: string) => `/api/bots/${botId}/compaction`,
  compactionRun: (botId: string) => `/api/bots/${botId}/compaction/run`,
  compactionStatus: (botId: string) => `/api/bots/${botId}/compaction/status`,
  questionTimeout: (botId: string) => `/api/bots/${botId}/question-timeout`,
  providers: (botId: string) => `/api/bots/${botId}/providers`,
  provider: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}`,
  providerAuth: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/auth`,
  providerApiKey: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/api-key`,
  providerLogin: (botId: string, providerId: string, action: LoginAction) =>
    `/api/bots/${botId}/providers/${providerId}/login/${action}`,
  providerModels: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/models`,
  fetchProviderModels: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/models/fetch`,
  providerModel: (botId: string, providerId: string, modelId: string) =>
    `/api/bots/${botId}/providers/${providerId}/models/${modelId}`,
  model: (botId: string) => `/api/bots/${botId}/model`,
  inheritance: (botId: string) => `/api/bots/${botId}/inheritance`,
  inheritanceSync: (botId: string) => `/api/bots/${botId}/inheritance/sync`,
  exportBot: (botId: string) => `/api/bots/${botId}/export`,
  importDefinition: (botId: string) => `/api/bots/${botId}/import`,
  messages: (botId: string) => `/api/bots/${botId}/messages`,
  searchMessages: (botId: string) => `/api/bots/${botId}/messages/search`,
  answer: (botId: string, messageId: string) => `/api/bots/${botId}/messages/${messageId}/answer`,
  abort: (botId: string) => `/api/bots/${botId}/abort`,
  continue: (botId: string) => `/api/bots/${botId}/continue`,
  files: (botId: string) => `/api/bots/${botId}/files`,
  fileRegister: (botId: string) => `/api/bots/${botId}/files/register`,
  file: (botId: string, fileId: string) => `/api/bots/${botId}/files/${fileId}`,
  usage: (botId: string) => `/api/bots/${botId}/usage`,
  watch: "/api/watch",
  frp: "/api/frp",
  frpStart: "/api/frp/start",
  frpStop: "/api/frp/stop",
} as const;

// ---------------------------------------------------------------------------
// 多后端：服务器登记、代理与汇聚 watch
// ---------------------------------------------------------------------------

/**
 * 后端登记的服务器视图。id 取远程后端自身 serverId（重启稳定），本地条目取本机 serverId。
 * secret 永不下发到客户端。
 */
export interface ServerView {
  id: string;
  name: string;
  /** 远程基址；本地条目为空字符串（客户端即当前 origin） */
  url: string;
  /** 是否为客户端当前直连的后端自身 */
  local: boolean;
  online: boolean;
  hostname?: string;
  version?: string;
}

export interface AddServerRequest {
  name?: string;
  url: string;
  /** 远程后端设置了 SBOT_SECRET 时必填 */
  secret?: string;
}

export interface UpdateServerRequest {
  name?: string;
  url?: string;
  /** null 表示清除 */
  secret?: string | null;
}

/** 汇聚后的 watch 事件：所有后端的事件都从直连后端的一条连接下发 */
export interface WatchEnvelope {
  serverId: string;
  event: WatchEvent;
}

/** 客户端偏好，存在直连后端；与连接的具体服务器无关的纯前端状态仍然留在浏览器 */
export interface ClientPrefs {
  theme: string;
  settings: Record<string, unknown>;
}

/** 个人待办里指向的附件：记录 id、展示名、类型与 Bot files/ 内路径 */
export interface UserTodoAttachment {
  id: string;
  name: string;
  kind: string;
  path: string;
}

/**
 * 个人待办：用户自己标记的一条消息、一个文件或一张图片。
 * 只存在直连后端的用户数据文件里，按后端隔离、同后端多客户端可见；
 * 不进入模型上下文、Bot 事项、任务或通知，移除不影响原消息与附件。
 */
export interface UserTodo {
  /** 由 kind + serverId + botId + messageId + 附件路径/记录 id 派生的稳定 id */
  id: string;
  kind: "message" | "attachment";
  /** 标记时所在后端（与 /api/servers 的 id 一致） */
  serverId: string;
  botId: string;
  /** 来源消息 id；附件待办也以它定位原消息 */
  messageId: string;
  /** 来源消息角色（展示用） */
  role: "user" | "bot";
  /** 列表展示快照：消息摘要或附件名 */
  preview: string;
  attachment?: UserTodoAttachment;
  createdAt: string;
}

/** 加入待办的请求体；id 由后端按来源派生，重复加入幂等 */
export interface UserTodoMarkRequest {
  kind: "message" | "attachment";
  serverId: string;
  botId: string;
  messageId: string;
  role: "user" | "bot";
  preview: string;
  attachment?: UserTodoAttachment;
}

export interface UserTodosView {
  items: UserTodo[];
}

/** 服务器登记与代理路由 */
export const MultiServerRoutes = {
  servers: "/api/servers",
  server: (serverId: string) => `/api/servers/${serverId}`,
  serverMove: (serverId: string) => `/api/servers/${serverId}/move`,
  prefs: "/api/prefs",
  userTodos: "/api/user-todos",
  userTodo: (todoId: string) => `/api/user-todos/${todoId}`,
  /** 远程后端 API 代理：/api/remote/:serverId/api/... */
  remote: (serverId: string, path: string) =>
    `/api/remote/${serverId}${path.startsWith("/") ? path : `/${path}`}`,
} as const;
