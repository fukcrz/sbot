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

export type TaskKind = "chat" | "research" | "code" | "write" | "plan";

export interface BotActivity {
  task: TaskKind;
  workers: number;
}

export type ProviderAuthMethod = "api_key" | "oauth" | "none";

export type ProviderLoginState = "idle" | "waiting" | "connected";

export type InputModality = "text" | "image";

export interface ProviderModel {
  id: string;
  name: string;
  model: string;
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
  lastRun?: string;
  nextRun?: string;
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
}

export interface MessageFile {
  name: string;
  url: string;
  kind?: string;
}

export interface Message {
  time: string;
  wake?: string;
  text?: string;
  out?: boolean;
  images?: string[];
  files?: MessageFile[];
  question?: string;
  choices?: string[];
  answered?: boolean;
  id?: string;
}

export type BotStatus = "running" | "idle";

export interface Bot {
  id: string;
  name: string;
  status: BotStatus;
  activity?: BotActivity;
  role?: string;
  color: string;
  shape: Shape;
  avatar: string;
  messages: Message[];
  memory: MemoryFile[];
  routines: Routine[];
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
