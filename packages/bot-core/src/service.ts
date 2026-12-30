/**
 * packages/bot-core 对 backend 暴露的服务契约（由 backend 的路由直接调用）。
 * 数据与语义以 docs/接口契约.md、docs/产品规则.md、docs/技术方案.md 为准。
 */
import type {
  AnswerQuestionRequest,
  Attachment,
  BotSummary,
  CompactionOperationView,
  CompactionStatusView,
  CompactionThresholds,
  QuestionTimeout,
  CreateBotRequest,
  CreateProviderRequest,
  ImportArchiveOptions,
  ImportDefinitionResult,
  InheritanceView,
  LoginAction,
  MemoryFileView,
  MessagesPage,
  MessageView,
  ProviderAuthMethod,
  ProviderModelInput,
  ProviderView,
  RoutineView,
  RunCompactionRequest,
  SaveInheritanceRequest,
  MultiQuoteSendRequest,
  SendMessageRequest,
  SendMessageResponse,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  WatchEvent, Matter, MatterCreateInput, MatterPatch, MatterEvent, MatterEventInput, MatterState,
} from "@sbot/protocol";
import type { SchedulableModelView } from "./host.ts";


export interface SbotServiceOptions {
  dataDir: string;
  /** 后端版本号：由 backend 传入 `VERSION`（`SBOT_VERSION` 或内置默认值），不在此处另设默认值 */
  version: string;
}

export interface UploadFileInput {
  name: string;
  data: Buffer;
  mime?: string;
}

export interface RegisterFileRequest {
  path: string;
  copy?: boolean;
  name?: string;
  size?: number;
  kind?: string;
}

export interface RegisterDirectoryRequest {
  path: string;
  name?: string;
}

export interface SbotService {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** 在 createApp 前确定本机身份（server.json 的 serverId）；不占目录锁，可重复调用 */
  initIdentity?(): void;
  /** 持久化在 dataDir/server.json 的后端标识 */
  getServerId?(): string;

  /** 桌面临时更新判空闲：读取全部 Bot 的真实活动状态（不新增公开触发能力） */
  getDesktopActivity(): Promise<{
    idle: boolean;
    bots: Array<{
      botId: string;
      rootBusy: boolean;
      runningWorkers: number;
      compactionActive: boolean;
      schedulerPending: number;
      error?: string;
    }>;
  }>;
  /** 空闲关机用的只读活动快照：覆盖真实待执行项，查询失败按忙碌处理 */
  getPowerActivity(): Promise<{
    idle: boolean;
    generation: string;
    activitySeq: number;
    bots: Array<{
      botId: string;
      rootBusy: boolean;
      queuedSubmissions: number;
      runningWorkers: number;
      activeTasks: number;
      compactionActive: boolean;
      schedulerPending: number;
      routineDue: number;
      error?: string;
    }>;
  }>;
  // ---- Bot ----
  listBots(includeArchived?: boolean): BotSummary[];
  /** 同服务内手动排序：把 botId 插到 beforeId 之前（null 为末尾），返回重排后的全部摘要 */
  moveBot(botId: string, beforeId: string | null): Promise<BotSummary[]>;
  getBot(botId: string): BotSummary;
  /** 空闲时归档：保留定义、关系与历史，停止运行时、协作和定时 */
  archiveBot(botId: string): Promise<BotSummary>;
  /** 恢复：按恢复时刻重排未来定时，不补跑、不自动启动检查 */
  restoreBot(botId: string): Promise<BotSummary>;
  createBot(req: CreateBotRequest): Promise<BotSummary>;
  /** 从  压缩包创建新 Bot（按选中项写入规则、记忆、供应商与 Skill） */
  createBotFromArchive(req: {
    name: string;
    role: string;
    color: string;
    shape: string;
    archive: Buffer;
    keys: string[];
  }): Promise<BotSummary>;
  updateBotProfile(botId: string, req: UpdateBotProfileRequest): Promise<BotSummary>;
  deleteBot(botId: string): Promise<void>;

  // ---- 定义文件 ----
  getDefinition(botId: string, key: "rules"): Promise<{ key: "rules"; content: string }>;
  saveDefinition(botId: string, key: "rules", content: string): Promise<void>;
  listMemory(botId: string): Promise<MemoryFileView[]>;
  saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]>;
  deleteMemory(botId: string, name: string): Promise<MemoryFileView[]>;
  listSkills(botId: string): Promise<SkillView[]>;
  listRoutines(botId: string): Promise<RoutineView[]>;
  saveCompaction(botId: string, input: CompactionThresholds): Promise<CompactionThresholds>;
  /** 主会话上下文压缩的状态：估算用量、有效阈值、在途压缩与最近结果 */
  getCompactionStatus(botId: string): Promise<CompactionStatusView>;
  /** 面板手动压缩主会话（与 compact_context 工具同一条路径；不启动对话生成、不改阈值） */
  runCompaction(
    botId: string,
    input: RunCompactionRequest,
  ): Promise<{ operation: CompactionOperationView; merged: boolean; status: CompactionStatusView }>;
  saveQuestionTimeout(botId: string, input: QuestionTimeout): Promise<QuestionTimeout>;

  // ---- 供应商与模型 ----
  availableModels(botId: string): SchedulableModelView[];
  listProviders(botId: string): Promise<ProviderView[]>;
  fetchProviderModels(botId: string, providerId: string): Promise<Array<{ id: string; name?: string }>>;
  createProvider(botId: string, req: CreateProviderRequest): Promise<ProviderView>;
  updateProvider(botId: string, providerId: string, req: UpdateProviderRequest): Promise<ProviderView>;
  deleteProvider(botId: string, providerId: string): Promise<void>;
  setProviderAuth(botId: string, providerId: string, authMethod: ProviderAuthMethod): Promise<ProviderView>;
  setProviderApiKey(botId: string, providerId: string, apiKey: string): Promise<ProviderView>;
  providerLogin(
    botId: string,
    providerId: string,
    action: LoginAction,
    body?: { code?: string },
  ): Promise<ProviderView>;
  addProviderModel(botId: string, providerId: string, input: ProviderModelInput): Promise<ProviderView>;
  updateProviderModel(
    botId: string,
    providerId: string,
    modelId: string,
    input: ProviderModelInput,
  ): Promise<ProviderView>;
  deleteProviderModel(botId: string, providerId: string, modelId: string): Promise<ProviderView>;
  setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary>;

  // ---- 继承与导出 ----
  getInheritance(botId: string): Promise<InheritanceView>;
  saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView>;
  /** 向该 Bot 发一条从父级同步继承项的内部通知（由 Bot 自己派 Worker 执行） */
  syncInheritance(botId: string, keys?: string[]): Promise<InheritanceView>;
  /** 导出  压缩包字节（manifest.json + AGENTS.md + memory/ + skills/） */
  exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<Buffer>;
  /** 把压缩包内选中的定义项并入指定 Bot；同名供应商 / Skill 以来源内容替换，记忆逐文件合并 */
  importDefinition(botId: string, archive: Buffer, options: ImportArchiveOptions): Promise<ImportDefinitionResult>;

  // ---- 对话 ----
  listMessages(botId: string, options: { before?: string; around?: string; after?: string; limit?: number }): Promise<MessagesPage>;
  searchMessages(botId: string, options: { query: string; limit?: number }): Promise<MessageView[]>;
  sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse>;
  /** 多条引用发送：专用路径，复用单条快照规则与附件处理，任一引用无效整次不入队 */
  sendMultiQuoteMessage(botId: string, req: MultiQuoteSendRequest): Promise<SendMessageResponse>;
  answerQuestion(botId: string, messageId: string, req: AnswerQuestionRequest): Promise<{ ok: true }>;
  abortBot(botId: string): Promise<{ ok: true }>;
  /** 失败后继续运行：仅当前可恢复的失败提示可受理，原生 continue 不发新消息 */
  continueBot(botId: string, req: { messageId: string }): Promise<{ ok: true }>;

  // ---- 附件 ----
  uploadFiles(botId: string, files: UploadFileInput[]): Promise<Attachment[]>;
  registerFile(botId: string, req: RegisterFileRequest): Promise<Attachment>;
  /** 登记本机目录引用：只记绝对路径，不复制目录内容 */
  registerDirectory(botId: string, req: RegisterDirectoryRequest): Promise<Attachment>;
  /** 按 Attachment.id 返回附件字节流信息；不存在返回 null */
  resolveFile(botId: string, fileId: string): Promise<{ path: string; name: string; kind: string } | null>;

  // ---- 用量 ----
  queryUsage(botId: string, range: UsageRange, source?: UsageSourceFilter, provider?: string): Promise<UsageSummary>;
  listMatterState(botId: string): MatterState;
  getMatter(botId: string, id: string): Matter;
  createMatter(botId: string, input: MatterCreateInput): Promise<Matter>;
  updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter>;
  deleteMatter(botId: string, id: string): Promise<void>;
  listMatterEvents(botId: string, matterId?: string): MatterEvent[];
  appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent>;
  updateMatterEvent(botId: string, id: string, handledStatus: MatterEvent["handledStatus"]): Promise<MatterEvent>;

  // ---- watch 事件流 ----
  subscribe(listener: (event: WatchEvent) => void): () => void;
  /** 当前最新序号（用于客户端断线重连） */
  currentSeq(): number;
  /** 返回 seq > since 的缓存事件（环形缓冲）；缓冲不足时返回 null 表示需全量重取 */
  eventsSince(since: number): WatchEvent[] | null;
}
