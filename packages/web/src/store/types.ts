import type {
  Bot,
  BotSummary,
  ContextMenuState,
  CreateBotRequest,
  DocQuote,
  ExportDraft,
  FrpView,
  InheritDraft,
  LoginAction,
  MessageNoteItem,
  MessageQuote,
  PreviewItem,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderModel,
  ProviderView,
  SaveFrpRequest,
  Server,
  SettingsPrefs,
  ThemeMode,
  ThinkingLevel,
  UsageRange,
  UsageSourceFilter,
} from "../types";
import type { TransferItem } from "../lib/inherit";
import type { UserTodo, UserTodoMarkRequest } from "@sbot/protocol";

export type PanelKey =
  | "home"
  | "rules"
  | "models"
  | "provider"
  | "memory"
  | "skills"
  | "skillFiles"
  | "routines"
  | "compaction"
  | "questionTimeout"
  | "matters"
  | "inherit"
  | "transfer"
  | "usage";

export type NewBotMode = "blank" | "copy" | "inherit" | "import";

export type ModalState =
  | {
      kind: "new-bot";
      targetId: string;
      mode: NewBotMode;
      sourceId: string;
    }
  | { kind: "edit-profile" }
  | { kind: "add-provider" }
  | { kind: "edit-provider"; providerId: string }
  | { kind: "edit-model"; providerId: string; modelId?: string }
  | { kind: "add-model"; providerId: string }
  | { kind: "choose-model" }
  | { kind: "choose-thinking" }
  | { kind: "edit-server"; serverId?: string }
  | {
      kind: "confirm";
      title: string;
      text: string;
      action: () => void | Promise<void>;
      /** 确认按钮文案，缺省「确认删除」 */
      label?: string;
      /** 可逆操作不追加“不可恢复”提示 */
      reversible?: boolean;
    }
  | { kind: "compact-confirm" }
  | { kind: "memory-file"; path: string }
  | { kind: "skill-file"; path: string; skillId: string }
  | { kind: "inherit-links" }
  | { kind: "import-from-bot" }
  | { kind: "search-chat" }
  | { kind: "todos" }
  | { kind: "download-path" };

export const defaultPrefs: SettingsPrefs = {
  startup: "",
  launch: false,
  minimize: true,
  accent: "#66a9ff",
  zoom: "100",
  size: "15px",
  send: "enter",
  timestamps: true,
  images: "标准",
  wrap: true,
  desktop: true,
  preview: false,
  sound: false,
  quiet: false,
  path: "下载",
  ask: true,
  copyFiles: false,
};

export type StoreSet = (updater: (state: AppState) => void) => void;
export type StoreGet = () => AppState;

export interface ProfileFields {
  name: string;
  role: string;
  color: string;
  shape: Bot["shape"];
}

export interface ProviderDraft {
  preset: string;
  name: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
}

export interface ProviderEditFields {
  name: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
}

export interface ModelFields {
  name: string;
  model: string;
  contextWindow: number;
  maxTokens?: number;
  inputModalities: ProviderModel["inputModalities"];
}

export interface AppState {
  servers: Server[];
  theme: ThemeMode;
  collapsed: string[];
  currentServerId: string;
  filter: string;
  settings: SettingsPrefs;
  panelPath: PanelKey[];
  inheritDrafts: Record<string, InheritDraft>;
  exportDrafts: Record<string, ExportDraft>;
  definitionItems: Record<string, TransferItem[]>;
  skillId: string | null;
  providerId: string | null;
  mobile: boolean;
  compact: boolean;
  settingsOpen: boolean;
  modal: ModalState | null;
  toast: string | null;
  contextMenu: ContextMenuState | null;
  viewer: { items: PreviewItem[]; index: number } | null;
  frp: FrpView | null;

  // UI
  setFilter: (value: string) => void;
  toggleGroup: (id: string) => void;
  toggleSidebar: () => void;
  closeMobile: () => void;
  setTheme: (theme: ThemeMode) => void;
  openSettings: () => void;
  closeSettings: () => void;
  openModal: (modal: ModalState) => void;
  closeModal: () => void;
  confirmDelete: (
    title: string,
    text: string,
    action: () => void | Promise<void>,
    label?: string,
    reversible?: boolean,
  ) => void;
  showToast: (msg: string) => void;
  openContextMenu: (botId: string, x: number, y: number) => void;
  closeContextMenu: () => void;
  openViewer: (items: PreviewItem[], index: number) => void;
  closeViewer: () => void;
  stepViewer: (delta: number) => void;
  setViewerIndex: (index: number) => void;

  // navigation
  selectBot: (id: string) => void;
  openPanel: (key?: PanelKey) => void;
  goPanel: (key: PanelKey) => void;
  backPanel: () => void;
  closePanel: () => void;
  setPanel: (key: PanelKey, keepHistory?: boolean) => void;
  openProvider: (providerId: string) => void;
  ensurePanelData: (panelKey: PanelKey, botId: string) => Promise<void>;

  // servers & settings
  bootstrap: () => Promise<void>;
  connectServer: (serverId: string) => Promise<void>;
  resyncServer: (serverId: string) => Promise<void>;
  saveServer: (
    serverId: string | undefined,
    fields: { name: string; url: string; secret?: string },
  ) => void;
  deleteServer: (serverId: string) => void;
  moveServer: (serverId: string, direction: -1 | 1) => void;
  updatePrefs: (patch: Partial<SettingsPrefs>) => void;
  loadFrp: () => Promise<void>;
  saveFrp: (input: SaveFrpRequest) => Promise<FrpView | undefined>;
  startFrp: () => Promise<void>;
  stopFrp: () => Promise<void>;
  updateBotUsageRange: (range: UsageRange) => void;
  updateBotUsageSource: (source: UsageSourceFilter) => void;
  updateBotUsageProvider: (provider: string) => void;

  // bots
  createBotOnServer: (
    serverId: string,
    request: CreateBotRequest,
  ) => Promise<BotSummary | undefined>;
  createBotFromArchiveOnServer: (
    serverId: string,
    input: {
      name: string;
      role: string;
      color: string;
      shape: string;
      archive: Blob;
      keys: string[];
    },
  ) => Promise<BotSummary | undefined>;
  updateProfile: (botId: string, fields: ProfileFields) => Promise<void>;
  deleteBot: (botId: string) => Promise<void>;
  archiveBot: (botId: string) => Promise<void>;
  restoreBot: (botId: string) => Promise<void>;

  // definitions
  saveDefinition: (key: "rules", value: string) => Promise<void>;
  saveProvider: (fields: ProviderDraft) => Promise<ProviderView | undefined>;
  fetchProviderModels: (providerId: string) => Promise<Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>>;
  updateProvider: (
    providerId: string,
    fields: ProviderEditFields,
  ) => Promise<void>;
  deleteProvider: (providerId: string) => Promise<void>;
  setProviderAuth: (
    providerId: string,
    method: ProviderAuthMethod,
  ) => Promise<void>;
  setProviderApiKey: (providerId: string, apiKey: string) => Promise<boolean>;
  providerLogin: (
    providerId: string,
    action: LoginAction,
    code?: string,
  ) => Promise<boolean>;
  saveProviderModel: (
    providerId: string,
    modelId: string | undefined,
    fields: ModelFields,
  ) => Promise<boolean>;
  deleteProviderModel: (providerId: string, modelId: string) => Promise<void>;
  setBotModelRef: (ref: string) => Promise<void>;
  setBotThinking: (level: string) => Promise<void>;
  setSkillId: (id: string | null) => void;
  saveMemoryFile: (
    originalPath: string,
    nextPath: string,
    content: string,
  ) => Promise<boolean>;
  deleteMemoryFile: (path: string) => Promise<void>;
  saveCompaction: (botTokens: number, workerTokens: number) => Promise<void>;
  /** 读取主会话上下文压缩状态（估算用量、有效阈值、在途压缩与最近结果） */
  loadCompactionStatus: (botId: string) => Promise<void>;
  /** 手动压缩主会话（与 compact_context 同一条路径） */
  runCompaction: (botId: string) => Promise<void>;
  saveQuestionTimeout: (minutes: number) => Promise<void>;

  // 个人待办（仅当前会话过滤展示，不参与模型、事项、调度与通知）
  todos: UserTodo[];
  todosLoaded: boolean;
  loadTodos: () => Promise<void>;
  addTodo: (request: UserTodoMarkRequest) => Promise<void>;
  removeTodo: (todoId: string) => Promise<void>;

  // loaders
  loadDefinition: (botId: string, key: "rules") => Promise<void>;
  loadProviders: (botId: string) => Promise<void>;
  loadSkills: (botId: string) => Promise<void>;
  loadMemory: (botId: string) => Promise<void>;
  loadRoutines: (botId: string) => Promise<void>;
  loadInheritance: (botId: string) => Promise<void>;
  loadMessages: (botId: string) => Promise<void>;
  loadMoreMessages: (botId: string) => Promise<void>;
  /** 从搜索命中跳转：目标未加载时先取以它为中心的窗口，再由消息区滚到并高亮 */
  jumpToMessage: (botId: string, messageId: string) => Promise<void>;
  clearPendingJump: (botId: string) => void;
  /** 脱离最新消息窗口后回到最新一页 */
  returnToLatest: (botId: string) => Promise<void>;
  /** 正在看最新且长时间未上看历史时，把较早的已加载消息释放回分页状态 */
  releaseHistory: (botId: string) => void;
  loadUsage: (botId: string, range: UsageRange, source?: UsageSourceFilter, provider?: string) => Promise<void>;
  getTransferItems: (
    serverId: string,
    botId: string,
  ) => Promise<TransferItem[]>;

  // inherit & transfer
  setInheritDraftParent: (parentId: string) => Promise<void>;
  setInheritDraftLinks: (links: string[]) => void;
  saveInherit: () => Promise<void>;
  syncInherit: (keys?: string[]) => Promise<void>;
  setExportDeselected: (botId: string, deselected: string[]) => void;
  setExportIncludeKey: (botId: string, includeKey: boolean) => void;
  exportBot: (botId: string) => Promise<void>;
  /** 从任意服务器上的 Bot 导入选定定义项到当前 Bot */
  importIntoBot: (
    sourceServerId: string,
    sourceBotId: string,
    keys: string[],
  ) => Promise<boolean>;

  // chat
  setBotDraft: (botId: string, draft: string) => void;
  setBotQuote: (botId: string, quote: MessageQuote | null) => void;
  addBotFiles: (botId: string, files: File[]) => void;
  removeBotFile: (botId: string, index: number) => void;
  addBotDirs: (botId: string, dirs: { name: string; path: string }[]) => void;
  removeBotDir: (botId: string, index: number) => void;
  sendMessage: () => Promise<void>;
  /** 把一个文档的多条批注（可带整体回复文字）作为一条用户消息发给 Bot，返回该消息 id */
  sendDocQuote: (botId: string, docQuote: DocQuote, text?: string) => Promise<string>;
  /** 普通消息批注合并发送：批注 + 可选整体回复 + 可选附件一条发出，返回该消息 id */
  sendMessageNotes: (
    botId: string,
    payload: {
      text: string;
      notes: MessageNoteItem[];
      files: File[];
      dirs: import("../types").DraftDir[];
      requestId: string;
    },
  ) => Promise<string>;
  chooseAnswer: (
    botId: string,
    messageId: string,
    choice: string,
  ) => Promise<void>;
}

