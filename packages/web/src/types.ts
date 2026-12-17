export type Shape = "circle" | "square" | "diamond" | "triangle";

export type ProviderAuthMethod = "api_key" | "oauth" | "none";

export type ProviderLoginState = "idle" | "waiting" | "connected";

export type InputModality = "text" | "image";

export interface ProviderModel {
  id: string;
  name: string;
  model: string;
  thinking: string;
  contextWindow: number;
  inputModalities: InputModality[];
}

export interface ProviderHeader {
  name: string;
  value: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  preset: string;
  api: string;
  baseUrl: string;
  headers: ProviderHeader[];
  authMethod: ProviderAuthMethod;
  apiKey: string;
  loginState: ProviderLoginState;
  models: ProviderModel[];
}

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
    inputModalities: InputModality[];
  }[];
}

export interface TierRoute {
  modelId: string;
  thinking: string;
}

export interface Tier {
  id: string;
  name: string;
  routes: TierRoute[];
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  files: Record<string, string>;
}

export interface McpServer {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
}

export interface MemoryFile {
  id: string;
  name: string;
  content: string;
}

export interface Routine {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
}

export interface RunRecord {
  id: string;
  time: string;
  title: string;
  status: string;
}

export interface Heartbeat {
  enabled: boolean;
  minutes: number;
}

export interface BotDefs {
  soul: string;
  rules: string;
  providers: ProviderConfig[];
  tiers: Tier[];
  skills: Skill[];
  mcp: McpServer[];
}

export interface MessageFile {
  name: string;
  url: string;
  kind?: string;
}

export interface Message {
  time: string;
  text?: string;
  out?: boolean;
  images?: string[];
  files?: MessageFile[];
  question?: string;
  choices?: string[];
  answered?: boolean;
  liked?: boolean;
  id?: string;
}

export interface Bot {
  id: string;
  name: string;
  role?: string;
  color: string;
  shape: Shape;
  avatar: string;
  messages: Message[];
  memory: MemoryFile[];
  routines: Routine[];
  history: RunRecord[];
  heartbeat: Heartbeat;
  modelRef: string;
  defs: BotDefs;
  parentId: string;
  links: string[];
  overrides: string[];
  unread?: boolean;
  draft?: string;
  draftFiles?: File[];
  usageRange?: string;
}

export interface Server {
  id: string;
  name: string;
  url: string;
  online?: boolean;
  secret?: string;
  active: string;
  bots: Bot[];
}

export type ThemeMode = "dark" | "light" | "auto";

export type ThinkingLevel = [string, string];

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
  cache: string;
  updates: boolean;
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
