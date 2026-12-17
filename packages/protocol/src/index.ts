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
  inputModalities: InputModality[];
}

/** 返回给客户端的供应商视图：不含 API Key 明文。 */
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
  models: ProviderModel[];
}

export interface Heartbeat {
  enabled: boolean;
  minutes: number;
}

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
  /** 相对 memory/ 的路径，如 "USER.md"、"topic/foo.md" */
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
  /** 字节数；本机路径登记且未提供时为 0 */
  size: number;
  kind: string;
  /** Bot files/ 内的绝对路径，或本机登记路径 */
  path: string;
  /** 客户端可访问的受控 URL（/api/bots/:botId/files/:id 或 ?path= 形式） */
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
  overrides: string[];
  heartbeat: Heartbeat;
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

export type CreateBotMode = "blank" | "copy" | "inherit" | "import";

export interface BotDefinitionExport {
  format: "sbot-bot-definition";
  version: 1;
  name: string;
  role: string;
  color: string;
  shape: Shape;
  soul: string;
  rules: string;
  providers: Array<{
    id: string;
    name: string;
    preset: string;
    api: string;
    baseUrl: string;
    headers: ProviderHeader[];
    authMethod: ProviderAuthMethod;
    apiKey: string;
    models: ProviderModel[];
  }>;
  skills: Array<{ id: string; name: string; description: string; files: Record<string, string> }>;
  memory: MemoryFileView[];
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
  /** mode=import */
  definition?: BotDefinitionExport;
}

export interface UpdateBotProfileRequest {
  name?: string;
  role?: string;
  color?: string;
  shape?: Shape;
}

export type MessageRole = "user" | "bot" | "system";
export type MessageKind = "message" | "question" | "answer";

export interface MessageView {
  id: string;
  time: string;
  role: MessageRole;
  kind: MessageKind;
  text: string;
  wake?: string;
  streaming?: boolean;
  attachments?: Attachment[];
  question?: {
    choices: string[];
    answered: boolean;
  };
}

export interface MessagesPage {
  items: MessageView[];
  hasMore: boolean;
}

/** 发送消息时的附件引用 */
export type AttachmentInput =
  | { type: "uploaded"; attachmentId: string }
  | { type: "local-path"; path: string; name?: string; size?: number; kind?: string; copy?: boolean }
  /** 引用 Bot 已有文件（如 Bot 产出文件再次发送） */
  | { type: "path"; path: string; name?: string; kind?: string };

export interface SendMessageRequest {
  text: string;
  attachments?: AttachmentInput[];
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
  inputModalities: InputModality[];
}

export interface LoginStartResponse {
  loginState: ProviderLoginState;
  authUrl?: string;
  instructions?: string;
}

export type LoginAction = "start" | "finish" | "cancel" | "logout";

export interface InheritanceView {
  parentId: string;
  links: string[];
  overrides: string[];
  /** 可选的父 Bot（同后端、非自身、不构成环） */
  candidates: Array<{ id: string; name: string }>;
  items: Array<{
    key: string;
    label: string;
    overridden: boolean;
  }>;
}

export interface SaveInheritanceRequest {
  parentId: string;
  links: string[];
}

export type UsageRange = "today" | "yesterday" | "week" | "lastWeek" | "month" | "lastMonth" | "all";

export interface UsageBucket {
  label: string;
  input: number;
  output: number;
}

export interface UsageModelRow {
  provider: string;
  model: string;
  input: number;
  output: number;
  requests: number;
}

export interface UsageSummary {
  range: UsageRange;
  input: number;
  output: number;
  unknownRequests: number;
  requests: number;
  series: UsageBucket[];
  models: UsageModelRow[];
}

export interface TargetKind {
  botId?: string;
  model: string;
  thinking: ThinkingLevel;
}

export interface HealthResponse {
  ok: true;
  name: string;
  version: string;
  hostname: string;
  serverId: string;
  time: string;
}

export interface ErrorResponse {
  error: string;
  code?: string;
}

/** watch 事件：seq 为后端内单调递增序号，断线重连用 since=lastSeq 续传。 */
export type WatchEvent =
  | { seq: number; type: "bot.created"; bot: BotSummary }
  | { seq: number; type: "bot.updated"; bot: BotSummary }
  | { seq: number; type: "bot.deleted"; botId: string }
  | { seq: number; type: "bot.status"; botId: string; status: BotStatus; workers: number }
  | { seq: number; type: "message.append"; botId: string; message: MessageView }
  | { seq: number; type: "message.delta"; botId: string; messageId: string; delta: string }
  | { seq: number; type: "message.done"; botId: string; messageId: string; message: MessageView }
  | { seq: number; type: "message.answered"; botId: string; messageId: string; choice: string }
  | {
      seq: number;
      type: "definition.changed";
      botId: string;
      scope: "soul" | "rules" | "memory" | "skills" | "providers" | "models" | "routines" | "heartbeat" | "inheritance";
    }
  | { seq: number; type: "provider.login"; botId: string; providerId: string; loginState: ProviderLoginState; authUrl?: string; instructions?: string }
  | { seq: number; type: "provider.updated"; botId: string; provider: ProviderView }
  | { seq: number; type: "provider.deleted"; botId: string; providerId: string }
  | { seq: number; type: "routine.updated"; botId: string; routines: RoutineView[] };

export type WatchEventPayload = WatchEvent extends infer E ? (E extends { seq: number } ? Omit<E, "seq"> : never) : never;

/** HTTP 路由表（文档与实现共用的路径模板） */
export const Routes = {
  health: "/api/health",
  bots: "/api/bots",
  bot: (botId: string) => `/api/bots/${botId}`,
  definition: (botId: string, key: "soul" | "rules") => `/api/bots/${botId}/definition/${key}`,
  memory: (botId: string) => `/api/bots/${botId}/memory`,
  skills: (botId: string) => `/api/bots/${botId}/skills`,
  routines: (botId: string) => `/api/bots/${botId}/routines`,
  heartbeat: (botId: string) => `/api/bots/${botId}/heartbeat`,
  providers: (botId: string) => `/api/bots/${botId}/providers`,
  provider: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}`,
  providerAuth: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/auth`,
  providerApiKey: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/api-key`,
  providerLogin: (botId: string, providerId: string, action: "start" | "finish" | "cancel" | "logout") =>
    `/api/bots/${botId}/providers/${providerId}/login/${action}`,
  providerModels: (botId: string, providerId: string) => `/api/bots/${botId}/providers/${providerId}/models`,
  providerModel: (botId: string, providerId: string, modelId: string) =>
    `/api/bots/${botId}/providers/${providerId}/models/${modelId}`,
  model: (botId: string) => `/api/bots/${botId}/model`,
  inheritance: (botId: string) => `/api/bots/${botId}/inheritance`,
  inheritanceReset: (botId: string) => `/api/bots/${botId}/inheritance/reset`,
  exportBot: (botId: string) => `/api/bots/${botId}/export`,
  messages: (botId: string) => `/api/bots/${botId}/messages`,
  answer: (botId: string, messageId: string) => `/api/bots/${botId}/messages/${messageId}/answer`,
  abort: (botId: string) => `/api/bots/${botId}/abort`,
  files: (botId: string) => `/api/bots/${botId}/files`,
  fileRegister: (botId: string) => `/api/bots/${botId}/files/register`,
  file: (botId: string, fileId: string) => `/api/bots/${botId}/files/${fileId}`,
  usage: (botId: string) => `/api/bots/${botId}/usage`,
  watch: "/api/watch",
} as const;
