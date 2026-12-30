/** BotCoreService 内部共享对象：状态 + 各域方法（由 core.ts 装配） */
import type { BotRuntime, ResumeResult, RuntimeEvent, RuntimeProviderInput } from "@sbot/runtime";
import type {
  AnswerQuestionRequest,
  Attachment,
  BotSummary,
  CompactionOperationView,
  CompactionSource,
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
  MessageQuote,
  MessagesPage,
  MessageView,
  ProviderAuthMethod,
  ProviderDefinition,
  ProviderModelInput,
  ProviderView,
  RoutineView,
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
  WatchEvent,
  Matter, MatterCreateInput, MatterPatch, MatterEvent, MatterEventInput, MatterState,
} from "@sbot/protocol";
import type { StoredBot, StoredProvider, StoredRoutine } from "../botData.ts";
import type { BotArchive } from "./archive.ts";
import type { EventBus } from "../eventBus.ts";
import type { ConfigUpdatePatch, DefinitionScope, SchedulableModelView } from "../host.ts";
import type { DataDirLock } from "../lock.ts";
import type { SchedulerPayload } from "./messages.ts";
import type { RoutineProgressPatch } from "../tasks.ts";
import type { RegisterDirectoryRequest, RegisterFileRequest, UploadFileInput } from "../service.ts";

export interface BotHandle {
  id: string;
  dir: string;
  runtime: BotRuntime;
  resumeResult?: ResumeResult;
}

export interface Core {
  dataDir: string;
  version: string;
  bus: EventBus;
  handles: Map<string, BotHandle>;
  lastMessages: Map<string, BotSummary["lastMessage"]>;
  lock: Promise<void>;
  routineLock: Promise<void>;
  lifecycleLock: Promise<void>;
  admissionLock: Promise<void>;
  withLifecycleLock<T>(fn: () => Promise<T>): Promise<T>;
  withAdmissionLock<T>(fn: () => Promise<T>): Promise<T>;
  assertActive(botId: string): StoredBot;
  archiveBot(botId: string): Promise<BotSummary>;
  restoreBot(botId: string): Promise<BotSummary>;
  serverId: string;
  started: boolean;
  dataDirLock: DataDirLock | null;
  withDefsLock<T>(fn: () => Promise<T>): Promise<T>;
  /** Routine 定义变更与后台任务调度的串行队列；与 withDefsLock 并列，持有期间不得再以 withDefsLock 做异步等待 */
  withRoutineLock<T>(fn: () => Promise<T>): Promise<T>;

  start(): Promise<void>;
  initIdentity(): void;
  startUnlocked(botsRoot: string): Promise<void>;
  stop(): Promise<void>;
  openBot(botId: string): Promise<BotHandle>;
  handleRuntimeEvent(botId: string, event: RuntimeEvent): void;
  setLastMessage(botId: string, value: { text: string; time: string; out: boolean }): void;
  botDirOf(botId: string): string;
  readBot(botId: string): StoredBot;
  readBotOrNull(botId: string): StoredBot | null;
  saveBot(botId: string, bot: StoredBot): void;
  availableModels(botId: string): SchedulableModelView[];
  listMatterState(botId: string): MatterState;
  getMatter(botId: string, id: string): Matter;
  createMatter(botId: string, input: MatterCreateInput): Promise<Matter>;
  updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter>;
  deleteMatter(botId: string, id: string): Promise<void>;
  listMatterEvents(botId: string, matterId?: string): MatterEvent[];
  appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent>;
  updateMatterEvent(botId: string, id: string, handledStatus: MatterEvent["handledStatus"]): Promise<MatterEvent>;
  replayPendingSchedulerEvents(botId: string): Promise<void>;
  enqueueSchedulerEvent(botId: string, input: { requestId: string; type: string; source: string; priority: import("../tasks.ts").SchedulerPriority; payload: SchedulerPayload }): Promise<string>;
  runtimeOf(botId: string): BotRuntime;
  emitBotUpdated(botId: string): void;
  emitDefinition(botId: string, scope: DefinitionScope): void;
  emitRoutines(botId: string): void;
  allBotIds(): string[];
  skillDirsOf(botId: string): Array<{ id: string; dir: string }>;
  findSkillDirs(root: string): Array<{ id: string; dir: string }>;
  skillMeta(dir: string, id: string): { id: string; name: string; description: string };
  memoryNames(botId: string): string[];
  memoryViews(botId: string): MemoryFileView[];
  routineViews(bot: StoredBot): RoutineView[];
  listRoutineViews(botId: string): RoutineView[];
  providerLoginOf(botId: string, providerId: string): { loginState: ProviderView["loginState"]; loginHint?: ProviderView["loginHint"]; loginRevision: number };
  providerView(bot: StoredBot, provider: StoredProvider): ProviderView;
  providerViews(botId: string): Promise<ProviderView[]>;
  skillViews(botId: string): Promise<SkillView[]>;
  toRuntimeProviders(bot: StoredBot): RuntimeProviderInput[];
  summaryOf(bot: StoredBot): BotSummary;
  findModel(bot: StoredBot, modelRef: string): { provider: StoredProvider; model: StoredProvider["models"][number] } | null;
  credentialUsable(bot: StoredBot, provider: StoredProvider): boolean;
  hasUsableModel(bot: StoredBot): boolean;
  resolveModelSpecInBot(bot: StoredBot, spec: string): string;
  resolveWorkerModel(botId: string, spec?: string): string;
  applyRootConfig(botId: string): Promise<void>;
  inheritKeysOf(bot: StoredBot): string[];
  canBeParent(botId: string, candidateId: string): boolean;
  applyRuntimeAfterDefinitionChange(botId: string, changed: ReadonlySet<string>): Promise<void>;
  notifyInheritChangeUnlocked(botId: string): Promise<void>;
  notifyInheritSyncUnlocked(targetId: string, parentId: string, keys: string[], droppedKeys?: string[]): Promise<void>;
  notifyInheritanceEndedUnlocked(
    targetId: string,
    parentId: string,
    parentName: string,
    reason: "detached" | "parent_deleted",
  ): Promise<void>;
  describeInheritance(botId: string): string;
  inheritanceViewOf(bot: StoredBot): InheritanceView;
  getInheritance(botId: string): Promise<InheritanceView>;
  saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView>;
  syncInheritance(botId: string, keys?: string[]): Promise<InheritanceView>;
  getDefinition(botId: string, key: "rules"): Promise<{ key: "rules"; content: string }>;
  saveDefinition(botId: string, key: "rules", content: string): Promise<void>;
  listMemory(botId: string): Promise<MemoryFileView[]>;
  validateMemoryName(input: string): string;
  memoryAbs(botId: string, name: string): string;
  saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]>;
  deleteMemory(botId: string, name: string): Promise<MemoryFileView[]>;
  listSkills(botId: string): Promise<SkillView[]>;
  listRoutines(botId: string): Promise<RoutineView[]>;
  saveCompaction(botId: string, input: CompactionThresholds): Promise<CompactionThresholds>;
  /** 主会话上下文压缩的状态（估算用量、有效阈值、在途压缩与最近结果） */
  getCompactionStatus(botId: string): Promise<CompactionStatusView>;
  /** 申请压缩主会话（工具与面板共用；requestId 幂等，在途请求合并返回） */
  requestContextCompaction(botId: string, input: { source: CompactionSource; reason?: string; requestId: string }): Promise<{
    operation: CompactionOperationView;
    merged: boolean;
    status: CompactionStatusView;
  }>;
  /** 压缩后首个请求附带的持久事实快照（非用户指令） */
  buildCompactionRecoveryCard(botId: string): Promise<string>;
  /** 未回答的结构化提问 */
  openQuestions(botId: string): Promise<Array<{ id: string; question: string }>>;
  saveQuestionTimeout(botId: string, input: QuestionTimeout): Promise<QuestionTimeout>;
  findProvider(bot: StoredBot, providerId: string): StoredProvider;
  removeProvider(bot: StoredBot, providerId: string): StoredProvider;
  removeModel(bot: StoredBot, providerId: string, modelId: string): StoredProvider["models"][number];
  validateProviderFields(input: {
    name?: string;
    api?: string;
    baseUrl?: string;
    headers?: Array<{ name: string; value: string }>;
    authMethod?: ProviderAuthMethod;
    preset?: string;
  }): void;
  validateModelInput(input: ProviderModelInput): void;
  afterProvidersChangedUnlocked(botId: string): Promise<void>;
  afterProvidersChanged(botId: string): Promise<void>;
  listProviders(botId: string): Promise<ProviderView[]>;
  fetchProviderModels(botId: string, providerId: string): Promise<Array<{ id: string; name?: string }>>;
  createProvider(botId: string, req: CreateProviderRequest): Promise<ProviderView>;
  updateProvider(botId: string, providerId: string, req: UpdateProviderRequest): Promise<ProviderView>;
  deleteProvider(botId: string, providerId: string): Promise<void>;
  changeProviderAuth(botId: string, bot: StoredBot, provider: StoredProvider, authMethod: ProviderAuthMethod): Promise<void>;
  setProviderAuth(botId: string, providerId: string, authMethod: ProviderAuthMethod): Promise<ProviderView>;
  setProviderApiKey(botId: string, providerId: string, apiKey: string): Promise<ProviderView>;
  providerLogin(botId: string, providerId: string, action: LoginAction, body?: { code?: string }): Promise<ProviderView>;
  addProviderModel(botId: string, providerId: string, input: ProviderModelInput): Promise<ProviderView>;
  updateProviderModel(botId: string, providerId: string, modelId: string, input: ProviderModelInput): Promise<ProviderView>;
  deleteProviderModel(botId: string, providerId: string, modelId: string): Promise<ProviderView>;
  setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary>;
  requireRoutine(bot: StoredBot, routineId: string): StoredRoutine;
  scheduleRoutineTaskUnlocked(botId: string, routineId: string, abortExisting: boolean): Promise<void>;
  saveRoutineProgress(botId: string, routineId: string, patch: RoutineProgressPatch): Promise<boolean>;
  ensureSchedules(botId: string): Promise<void>;
  submitStartupCheck(botId: string): Promise<void>;
  createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView>;
  updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView>;
  deleteRoutine(botId: string, id: string): Promise<void>;
  runRoutineNow(botId: string, id: string): Promise<void>;
  describeConfig(botId: string): Promise<string>;
  reloadBot(botId: string, scopes?: string[]): Promise<string>;
  applyConfigUpdate(botId: string, patch: ConfigUpdatePatch): Promise<string>;
  listOtherBots(botId: string): Array<{ id: string; name: string; role: string; status: "running" | "idle"; workers: number }>;
  sendBotMessage(fromBotId: string, toBotId: string, message: string, requestId?: string): Promise<void>;
  sendFilesToUser(botId: string, input: { paths: string[]; text?: string }): Promise<Attachment[]>;
  /** Bot 工具 send_document：把 Markdown 正文作为无实体文件的文档消息发给用户 */
  sendDocumentToUser(botId: string, input: { title?: string; markdown: string }): Promise<{ title: string }>;
  listBots(includeArchived?: boolean): BotSummary[];
  /** 同服务内手动排序：把 botId 插到 beforeId 之前（null 为末尾），返回重排后的全部摘要 */
  moveBot(botId: string, beforeId: string | null): Promise<BotSummary[]>;
  getBot(botId: string): BotSummary;
  validateBotBase(input: { name?: string; color?: string; shape?: string }): void;
  copySelectedDefinition(
    sourceId: string,
    source: StoredBot,
    destId: string,
    dest: StoredBot,
    keys: string[],
  ): void;
  applyImportArchive(destId: string, dest: StoredBot, archive: BotArchive, keys: string[]): void;
  createBot(req: CreateBotRequest): Promise<BotSummary>;
  createBotFromArchive(req: { name: string; role: string; color: string; shape: string; archive: Buffer; keys: string[] }): Promise<BotSummary>;
  updateBotProfile(botId: string, req: UpdateBotProfileRequest): Promise<BotSummary>;
  deleteBot(botId: string): Promise<void>;
  exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<Buffer>;
  importDefinition(botId: string, archive: Buffer, options: ImportArchiveOptions): Promise<ImportDefinitionResult>;
  storedProviderOf(raw: ProviderDefinition): StoredProvider;
  listMessages(botId: string, options: { before?: string; around?: string; limit?: number }): Promise<MessagesPage>;
  searchMessages(botId: string, options: { query: string; limit?: number }): Promise<MessageView[]>;
  sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse>;
  /** 多条引用发送：专用路径，复用单条快照规则与附件处理，任一引用无效整次不入队 */
  sendMultiQuoteMessage(botId: string, req: MultiQuoteSendRequest): Promise<SendMessageResponse>;
  resolveQuote(botId: string, messageId: string | undefined, attachmentPath?: string): Promise<MessageQuote | undefined>;
  attachmentFromRecord(botId: string, record: StoredBot["attachments"][string]): Attachment;
  resolveAttachmentInput(bot: StoredBot, input: NonNullable<SendMessageRequest["attachments"]>[number]): Promise<Attachment>;
  uploadFiles(botId: string, files: UploadFileInput[]): Promise<Attachment[]>;
  registerFile(botId: string, req: RegisterFileRequest): Promise<Attachment>;
  registerDirectory(botId: string, req: RegisterDirectoryRequest): Promise<Attachment>;
  resolveFile(botId: string, fileId: string): Promise<{ path: string; name: string; kind: string } | null>;
  answerQuestion(botId: string, messageId: string, req: AnswerQuestionRequest): Promise<{ ok: true }>;
  abortBot(botId: string): Promise<{ ok: true }>;
  continueBot(botId: string, req: { messageId: string }): Promise<{ ok: true }>;
  queryUsage(botId: string, range: UsageRange, source?: UsageSourceFilter, provider?: string): Promise<UsageSummary>;
  subscribe(listener: (event: WatchEvent) => void): () => void;
  currentSeq(): number;
  eventsSince(since: number): WatchEvent[] | null;
  getServerId(): string;
}
