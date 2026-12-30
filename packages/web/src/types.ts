import type {
  AuthStatus,
  BotStatus,
  BotSummary,
  CompactionOperationView,
  CompactionStatusView,
  CompactionThresholds,
  DocQuote,
  DocQuoteItem,
  DocumentMessage,
  InheritanceView,
  MemoryFileView,
  MessageQuote,
  MessageView,
  QuoteSelection,
  MultiQuoteSendRequest,
  ProviderAuthMethod,
  ProviderView,
  QuestionTimeout,
  RoutineView,
  SkillView,
  ThinkingLevel,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  UserTodo,
  UserTodoAttachment,
  UserTodoMarkRequest,
  UserTodosView,
} from "@sbot/protocol";

export type {
  AnswerQuestionRequest,
  Attachment,
  AttachmentInput,
  BotArchiveManifest,
  BotStatus,
  BotSummary,
  CompactionActiveView,
  CompactionOperationState,
  CompactionOperationView,
  CompactionSource,
  CompactionStatusView,
  CompactionThresholds,
  CompactionTrigger,
  CreateBotMode,
  CreateBotRequest,
  CreateProviderRequest,
  DocQuote,
  DocQuoteItem,
  DocumentMessage,
  FrpConfig,
  FrpLogEntry,
  FrpState,
  FrpView,
  InheritanceView,
  InputModality,
  LoginAction,
  MemoryFileView,
  MessageKind,
  MessageNoteItem,
  MessageQuote,
  MessageRole,
  QuoteSelection,
  MultiQuoteSendRequest,
  MessagesPage,
  MessageView,
  QuoteRole,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderLoginDevice,
  ProviderLoginHint,
  ProviderLoginPrompt,
  ProviderLoginPromptOption,
  ProviderLoginState,
  ProviderModel,
  ProviderModelInput,
  ProviderView,
  QuestionTimeout,
  RoutineView,
  RunCompactionRequest,
  SendMessageRequest,
  SaveFrpRequest,
  SendMessageResponse,
  Shape,
  SkillArchiveMeta,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageBucket,
  UsageModelRow,
  UsageRange,
  UsageSourceFilter,
  UsageSummary,
  WatchEvent,
  QuotedAttachment,
} from "@sbot/protocol";

export type { MessageView as Message };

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

/** 输入区草稿里的一条引用：保存明确选择（attachmentPath 缺省为整条）与服务端风格的展示预览 */
export interface DraftQuote extends MessageQuote {
  /** 这一条只引用该附件 path；缺省表示整条消息 */
  attachmentPath?: string;
  /** 整条引用的是已发送的批注消息（docQuote/messageNotes）：发送前需目标服 capability 含 quoteAnnotated */
  annotated?: boolean;
}

/** 客户端 Bot 视图：后端 BotSummary + 客户端本地状态与按需加载的面板数据。 */
export interface Bot extends Omit<BotSummary, "status" | "thinking"> {
  status: BotStatus;
  thinking: ThinkingLevel;
  unread?: boolean;
  draft?: string;
  draftFiles?: DraftFile[];
  draftDirs?: DraftDir[];
  draftQuotes?: DraftQuote[];
  usageRange?: UsageRange;
  usageSource?: UsageSourceFilter;
  usageProvider?: string;
  sending?: boolean;
  uploading?: boolean;
  /** 失败提示上正在进行的「继续运行 / 切换模型并继续」对应的失败消息 id（在途时禁用按钮） */
  continuingFailure?: string;

  messages: MessageView[];
  messagesLoaded?: boolean;
  hasMore?: boolean;
  hasNewer?: boolean;
  loadingMore?: boolean;
  loadingNewer?: boolean;
  /** 搜索命中跳转的目标消息 id，滚动到并高亮后清除 */
  pendingJumpId?: string;
  /** 历史窗口期间被窗口门槛拦下的实时消息：只做「有新消息」提示，不抢阅读位置 */
  unseenMessages?: boolean;
  /** 被拦下的实时消息计数：切窗期间有增长时，回到最新后再补一次最新快照，避免「回复下次发送才出现」 */
  droppedLive?: number;

  defs: { rules?: string };
  providers: ProviderView[];
  providersLoaded?: boolean;
  skills: SkillView[];
  skillsLoaded?: boolean;
  memory: MemoryFileView[];
  memoryLoaded?: boolean;
  routines: RoutineView[];
  routinesLoaded?: boolean;
  /** 主会话上下文压缩的状态（面板「上下文压缩」页与 watch 更新共用） */
  compactionStatus?: CompactionStatusView;
  /** 本次手动压缩确认生成的 requestId；网络失败重试时沿用，结算后清除 */
  compactionRequestId?: string;
  inheritance?: InheritanceView;
  inheritanceLoaded?: boolean;
  usage?: { range: UsageRange; data: UsageSummary } | null;
  usageLoading?: boolean;
}

/** 草稿附件：带稳定 id 便于列表渲染与移除 */
export interface DraftFile {
  id: string;
  file: File;
}

/** 草稿目录引用：只保存本机绝对路径，发送时不复制内容 */
export interface DraftDir {
  id: string;
  name: string;
  path: string;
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
  /** 本次连接已拉到过 Bot 列表（空列表也算），用于区分「加载中」与「还没有 Bot」 */
  botsLoaded?: boolean;
}

export type ThemeMode = "dark" | "light" | "auto";

export interface SettingsPrefs {
  startup: string;
  launch: boolean;
  minimize: boolean;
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
  /** 附件在 Bot files/ 内的路径（从输入框草稿打开时没有） */
  path?: string;
  /** 文档消息：内联 Markdown 正文与图片映射；有该字段时跳过 fetch，按消息 id 隔离批注 */
  document?: DocumentMessage;
  /** 明确来源：来自某条消息的附件时带上，用于个人待办标记；草稿等无来源时缺省 */
  source?: PreviewSource;
}

/** 查看器条目或图片菜单可定位到的来源 */
export interface PreviewSource {
  /** 所属后端（客户端 Server.id） */
  serverId: string;
  botId: string;
  /** 来源消息角色（展示用） */
  role: "user" | "bot";
  messageId: string;
  /** 来源附件；只看消息本身时缺省 */
  attachment?: UserTodoAttachment;
}

/** 可右键/长按操作的图片目标（聊天图片附件或查看器中的图片） */
export interface ImageTarget {
  url: string;
  name?: string;
  /** 明确来源：聊天图片附件与从消息打开的查看器图片带；输入框草稿图片没有 */
  source?: PreviewSource;
}

export interface ContextMenuState {
  botId: string;
  x: number;
  y: number;
}

export interface DesktopNotification {
  serverId: string;
  botId: string;
  title: string;
  body: string;
  silent?: boolean;
}

export interface DesktopUpdateState {
  state: "idle" | "downloading" | "ready" | "error" | "manual";
  progress: number;
  version: string;
  notes: string;
  reason?: string;
}

export interface DesktopUpdateConfig {
  autoInstallIdle: boolean;
  canAutoInstall: boolean;
  updaterMode?: "disabled" | "auto" | "manual";
  reason?: string;
  message?: string;
}

export interface DesktopUpdateCommandResult {
  ok: boolean;
  code?: string;
  message?: string;
}

export interface DesktopPowerConfig {
  enabled: boolean;
  start: string;
  end: string;
  idleMinutes: number;
  skippedPeriod?: string;
  attemptedPeriod?: string;
  supported?: boolean;
  backendAvailable?: boolean;
}

export interface DesktopPowerConfigResult {
  ok: boolean;
  config?: DesktopPowerConfig;
  code?: string;
  message?: string;
}

export interface DesktopUpdateResult {
  requestId: string;
  fromVersion: string;
  toVersion: string;
  ok: boolean;
  message: string;
  source: string;
  verifiedAt: string;
}

export interface DesktopBridge {
  customTitlebar?: boolean;
  /** 桌面壳应用版本（打包态为安装包版本 app.getVersion()，源码态读桌面壳 package.json） */
  getAppVersion?: () => Promise<string>;
  minimize?: () => void;
  toggleMaximize?: () => void;
  close?: () => void;
  isMaximized?: () => Promise<boolean>;
  onMaximizedChange?: (callback: (maximized: boolean) => void) => void;
  notify?: (payload: DesktopNotification) => void;
  onNotificationClick?: (callback: (botId: string) => void) => void;
  getPathForFile?: (file: File) => string | undefined;
  inspectPath?: (path: string) => Promise<{ isDirectory: boolean; path: string; name: string } | null>;
  setDownloadPrefs?: (prefs: { path: string; ask: boolean }) => void;
  setWindowPrefs?: (prefs: { launch: boolean; minimize: boolean }) => void;
  getWindowCapabilities?: () => Promise<{ loginItem: boolean }>;
  chooseDownloadDir?: () => Promise<string>;
  showItemInFolder?: (path: string) => Promise<boolean>;
  /** 把 PNG 字节写入系统剪贴板；失败返回 false */
  writeImage?: (png: Uint8Array) => Promise<boolean>;
  /** 桌面端下载被中断（磁盘/权限等，用户取消不算）时回调，用于提示保存失败 */
  onDownloadFailed?: (callback: (payload: { filename?: string }) => void) => void;
  /** 主进程未能把外链交给系统浏览器时回调，用于提示打开失败 */
  onOpenExternalFailed?: (callback: (payload: { url?: string }) => void) => void;
  updateGetState?: () => Promise<DesktopUpdateState>;
  updateShow?: () => Promise<void>;
  onUpdateStatus?: (callback: (state: DesktopUpdateState) => void) => void;
  updateGetConfig?: () => Promise<{ ok: boolean; config?: DesktopUpdateConfig; code?: string; message?: string }>;
  updateSetConfig?: (config: { autoInstallIdle: boolean }) => Promise<{ ok: boolean; config?: DesktopUpdateConfig; code?: string; message?: string }>;
  updateCommand?: (payload: { command: string; trusted: boolean; local: boolean }) => Promise<DesktopUpdateCommandResult>;
  onUpdateCommandResult?: (callback: (result: DesktopUpdateCommandResult) => void) => (() => void) | void;
  onUpdateResult?: (callback: (result: DesktopUpdateResult) => void) => (() => void) | void;
  onDraftStateQuery?: (callback: (queryId: number) => void) => (() => void) | void;
  replyDraftState?: (queryId: number, state: { hasDraft: boolean }) => void;
  powerGetConfig?: () => Promise<DesktopPowerConfigResult>;
  powerSetConfig?: (payload: { config: DesktopPowerConfig; confirmed?: boolean }) => Promise<DesktopPowerConfigResult>;
  onPowerConfigChanged?: (callback: (config: DesktopPowerConfig) => void) => (() => void) | void;
  onPowerMessage?: (callback: (payload: { message?: string }) => void) => (() => void) | void;
  /** 访问密码只经主进程与本机后端的私有令牌通道管理，不向渲染层暴露该令牌 */
  authGetStatus?: () => Promise<{ ok: boolean; status?: AuthStatus; code?: string; message?: string }>;
  authSetPassword?: (password: string) => Promise<{ ok: boolean; status?: AuthStatus; code?: string; message?: string }>;
  authClearPassword?: () => Promise<{ ok: boolean; status?: AuthStatus; code?: string; message?: string }>;
  authCreateMachineToken?: (label: string) => Promise<{ ok: boolean; token?: string; count?: number; code?: string; message?: string }>;
}

declare global {
  interface Window {
    sbotDesktop?: DesktopBridge;
  }
}
