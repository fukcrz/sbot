import type { BotRuntime } from "@sbot/runtime";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Attachment, CompactionOperationView, CompactionSource, CompactionStatusView, CompactionThresholds, MemoryCandidateView, ResolveMemoryCandidateRequest, Matter, MatterCreateInput, MatterDeliverable, MatterDeliverableInput, MatterEvent, MatterEventInput, MatterPatch, MatterState, MemoryFileView, ProviderView, QuestionTimeout, RoutineView, SkillView, ThinkingLevel, BotSummary } from "@sbot/protocol";

export interface SchedulableModelView {
  providerId: string;
  providerName: string;
  modelId: string;
  model: string;
  contextWindow: number;
  maxTokens?: number;
  inputModalities: string[];
}
import type { StoredBot } from "./botData.ts";

export type DefinitionScope =
  | "rules"
  | "memory"
  | "skills"
  | "providers"
  | "models"
  | "routines"
  | "inheritance";

export interface ConfigUpdatePatch {
  model?: string;
  providerId?: string;
  modelId?: string;
  thinking?: ThinkingLevel;
  /** 标签（能力/专长关键词，供其他 Bot 发现时参考） */
  role?: string;
  compaction?: CompactionThresholds;
  questionTimeout?: QuestionTimeout;
  provider?: {
    id?: string;
    name: string;
    preset?: string;
    api: string;
    baseUrl: string;
    headers?: Array<{ name: string; value: string }>;
    authMethod?: "api_key" | "oauth" | "none";
    apiKey?: string;
  };
  providerModel?: {
    providerId: string;
    id?: string;
    name: string;
    model: string;
    contextWindow: number;
    maxTokens?: number;
    image?: boolean;
  };
  deleteProvider?: string;
  deleteProviderModel?: { providerId: string; modelId: string };
}

/** bot-core 内部由工具/任务使用的宿主能力（由 service 实现） */
export interface CoreHost {
  readBot(botId: string): StoredBot;
  botDirOf(botId: string): string;
  runtimeOf(botId: string): BotRuntime;
  emitBotUpdated(botId: string): void;
  emitDefinition(botId: string, scope: DefinitionScope): void;
  emitRoutines(botId: string): void;

  /** Bot 可维护的长期记忆文件；底层使用原子写入并校验相对 .md 路径。 */
  listMemory(botId: string): Promise<MemoryFileView[]>;
  saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]>;
  deleteMemory(botId: string, name: string): Promise<MemoryFileView[]>;

  /** 主会话上下文压缩：状态、执行入口（与面板同一条路径）、恢复卡与记忆候选 */
  getCompactionStatus(botId: string): Promise<CompactionStatusView>;
  requestContextCompaction(botId: string, input: { source: CompactionSource; reason?: string; requestId: string }): Promise<{
    operation: CompactionOperationView;
    merged: boolean;
    status: CompactionStatusView;
  }>;
  memoryOverview(botId: string): { pending: number; candidates: MemoryCandidateView[] };
  collectCompactionMemoryCandidates(botId: string, input: {
    reason: string;
    entries: readonly EntryRecord[];
    recent: readonly EntryRecord[];
  }): Promise<void>;
  buildCompactionRecoveryCard(botId: string): Promise<string>;
  resolveMemoryCandidate(botId: string, input: ResolveMemoryCandidateRequest): Promise<CompactionStatusView>;

  /** 供应商/模型变更后的同步（runtime providers、主模型配置、通知子 Bot、事件） */
  afterProvidersChanged(botId: string): Promise<void>;
  /** 当前配置完整且凭据已准备好的可调度模型目录，不含凭据。 */
  availableModels(botId: string): SchedulableModelView[];

  listMatterState(botId: string): MatterState;
  createMatter(botId: string, input: MatterCreateInput): Promise<Matter>;
  updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter>;
  appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent>;
  updateMatterEvent(botId: string, id: string, handledStatus: MatterEvent["handledStatus"]): Promise<MatterEvent>;
  addDeliverable(botId: string, matterId: string, input: MatterDeliverableInput): Promise<MatterDeliverable>;
  updateDeliverable(botId: string, id: string, patch: Partial<Pick<MatterDeliverable, "path" | "summary" | "workerCheck" | "validationStatus" | "deliveryStatus">>): MatterDeliverable;

  /** 把供应商配置转成给模型看的文本（API Key 打码） */
  describeConfig(botId: string): Promise<string>;
  /** 给模型看的继承关系文本（父 Bot、继承项、直接子 Bot） */
  describeInheritance(botId: string): string;
  /** 应用 bot_config_update 的补丁 */
  applyConfigUpdate(botId: string, patch: ConfigUpdatePatch): Promise<string>;
  /** 从磁盘重载指定 Bot 的配置与定义变更。 */
  reloadBot(botId: string, scopes?: string[]): Promise<string>;
  /** worker_create 的模型解析：缺省返回当前主模型 modelRef */
  resolveWorkerModel(botId: string, spec?: string): string;
  /** 解析主模型选择并设置 */
  setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary>;

  listRoutineViews(botId: string): RoutineView[];
  createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView>;
  updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView>;
  deleteRoutine(botId: string, id: string): Promise<void>;
  runRoutineNow(botId: string, id: string): Promise<void>;

  /** 同一后端上的其他 Bot（公开身份、标签与当前运行态） */
  listOtherBots(botId: string): Array<{ id: string; name: string; role: string; status: "running" | "idle"; workers: number }>;
  sendBotMessage(fromBotId: string, toBotId: string, message: string, requestId?: string): Promise<void>;
  /** 把 Bot 目录内的多个文件登记为附件并发给用户（单个文件不存在时整次失败） */
  sendFilesToUser(botId: string, input: { paths: string[]; text?: string }): Promise<Attachment[]>;

  providerViews(botId: string): Promise<ProviderView[]>;
  skillViews(botId: string): Promise<SkillView[]>;
}
