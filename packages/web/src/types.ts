import type {
  BotStatus,
  BotSummary,
  InheritanceView,
  MemoryFileView,
  MessageQuote,
  MessageView,
  ProviderAuthMethod,
  ProviderView,
  RoutineView,
  SkillView,
  ThinkingLevel,
  UsageRange,
  UsageSummary,
} from "@sbot/protocol";

export type {
  AnswerQuestionRequest,
  Attachment,
  AttachmentInput,
  BotDefinitionExport,
  BotStatus,
  BotSummary,
  CreateBotMode,
  CreateBotRequest,
  CreateProviderRequest,
  Heartbeat,
  InheritanceView,
  InputModality,
  LoginAction,
  LoginStartResponse,
  MemoryFileView,
  MessageKind,
  MessageQuote,
  MessageRole,
  MessagesPage,
  MessageView,
  QuoteRole,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderLoginState,
  ProviderModel,
  ProviderModelInput,
  ProviderView,
  RoutineView,
  SendMessageRequest,
  SendMessageResponse,
  Shape,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageBucket,
  UsageModelRow,
  UsageRange,
  UsageSummary,
  WatchEvent,
} from "@sbot/protocol";

export type { MessageView as Message };

export type TaskKind = "chat" | "research" | "code" | "write" | "plan";
export interface ProviderPreset {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  auth: ProviderAuthMethod[];
  models: {
    name: string;
    model: string;
    contextWindow: number;
    inputModalities: ("text" | "image")[];
  }[];
}

/** 客户端 Bot 视图：后端 BotSummary + 客户端本地状态与按需加载的面板数据。 */
export interface Bot extends Omit<BotSummary, "status" | "thinking"> {
  status: BotStatus;
  thinking: ThinkingLevel;
  unread?: boolean;
  draft?: string;
  draftFiles?: File[];
  draftQuote?: MessageQuote;
  usageRange?: UsageRange;
  sending?: boolean;

  messages: MessageView[];
  messagesLoaded?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;

  defs: { soul?: string; rules?: string };
  providers: ProviderView[];
  providersLoaded?: boolean;
  skills: SkillView[];
  skillsLoaded?: boolean;
  memory: MemoryFileView[];
  memoryLoaded?: boolean;
  routines: RoutineView[];
  routinesLoaded?: boolean;
  inheritance?: InheritanceView;
  inheritanceLoaded?: boolean;
  usage?: { range: UsageRange; data: UsageSummary } | null;
  usageLoading?: boolean;
  loginHints?: Record<string, LoginHint>;
}

export interface LoginHint {
  authUrl?: string;
  instructions?: string;
  providerId: string;
  botId: string;
}

/** 客户端侧服务器视图：由后端 /api/servers 下发，客户端不持久化服务器信息 */
export interface Server {
  id: string;
  name: string;
  /** 远程基址；本机自身为空字符串 */
  url: string;
  /** 是否为当前直连后端自身 */
  local: boolean;
  online?: boolean;
  hostname?: string;
  version?: string;
  /** 当前展开在该服务器上的 Bot（纯客户端 UI 状态） */
  active: string;
  bots: Bot[];
}

export interface StoredServer {
  id: string;
  name: string;
  url: string;
  secret?: string;
}

export type ThemeMode = "dark" | "light" | "auto";

export interface SettingsPrefs {
  language: string;
  startup: string;
  launch: boolean;
  minimize: boolean;
  top?: boolean;
  accent: string;
  zoom: string;
  size: string;
  send: string;
  timestamps: boolean;
  images: string;
  compact?: boolean;
  wrap: boolean;
  desktop: boolean;
  sound?: boolean;
  preview?: boolean;
  quiet?: boolean;
  path: string;
  ask: boolean;
  copyFiles: boolean;
}

export interface InheritDraft {
  parentId: string;
  links: string[];
}

export interface ExportDraft {
  deselected: string[];
  includeKey: boolean;
}

export type SelectOption = [value: string, label: string];

export interface PreviewItem {
  url: string;
  kind: string;
  name?: string;
}

export interface ContextMenuState {
  botId: string;
  x: number;
  y: number;
}

export interface DesktopBridge {
  getPathForFile?: (file: File) => string | undefined;
}

declare global {
  interface Window {
    sbotDesktop?: DesktopBridge;
  }
}
