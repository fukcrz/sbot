import fs from "node:fs";
import path from "node:path";
import type {
  CompactionThresholds,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderModel,
  QuestionTimeout,
  Shape,
  ThinkingLevel,
} from "@sbot/protocol";
import { ensureDir, readJsonFile, writeJsonFile } from "./util.ts";

export interface StoredProvider {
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

export interface StoredRoutine {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
}

export interface StoredAttachment {
  id: string;
  name: string;
  size: number;
  kind: string;
  /** Bot files/ 内的相对或绝对路径；external 时为本机绝对路径 */
  path: string;
  external?: boolean;
}

export interface StoredMatterState {
  matters: import("@sbot/protocol").Matter[];
  events: import("@sbot/protocol").MatterEvent[];
  deliverables: import("@sbot/protocol").MatterDeliverable[];
  nextSequence: number;
}

export interface StoredBot {
  id: string;
  name: string;
  role: string;
  color: string;
  shape: Shape;
  createdAt: string;
  updatedAt: string;
  modelRef: string;
  thinking: ThinkingLevel;
  /** Bot 级上下文压缩阈值；旧数据缺省时使用 compactionOf 的默认值 */
  compaction?: CompactionThresholds;
  /** 结构化提问的超时时长；旧数据缺省时使用 questionTimeoutOf 的默认值 */
  questionTimeout?: QuestionTimeout;
  providers: StoredProvider[];
  parentId: string;
  links: string[];
  /** 自身可继承项的内容指纹（key -> 指纹），用于判断本 Bot 定义改动并通知子 Bot */
  stamps?: Record<string, string>;
  routines: StoredRoutine[];
  attachments: Record<string, StoredAttachment>;
  /** routineId -> 后台任务 id */
  routineTasks: Record<string, string>;
}

export const SHAPES: readonly Shape[] = [
  "circle",
  "square",
  "diamond",
  "triangle",
  "hexagon",
  "star",
  "cat",
  "ghost",
  "robot",
  "cloud",
  "bunny",
  "flame",
  "flower",
  "mushroom",
  "octopus",
  "bear",
];

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "xhigh", "max"];

/** 上下文压缩阈值默认值（tokens） */
export const DEFAULT_COMPACTION_BOT_TOKENS = 500_000;
export const DEFAULT_COMPACTION_WORKER_TOKENS = 300_000;

export function compactionOf(bot: StoredBot): CompactionThresholds {
  return {
    botTokens: bot.compaction?.botTokens ?? DEFAULT_COMPACTION_BOT_TOKENS,
    workerTokens: bot.compaction?.workerTokens ?? DEFAULT_COMPACTION_WORKER_TOKENS,
  };
}

/** 提问超时默认值（分钟） */
export const DEFAULT_QUESTION_TIMEOUT_MINUTES = 10;

export function questionTimeoutOf(bot: StoredBot): QuestionTimeout {
  return { minutes: bot.questionTimeout?.minutes ?? DEFAULT_QUESTION_TIMEOUT_MINUTES };
}

export const MEMORY_CORE = ["MEMORY.md"] as const;

export const DEFAULT_RULES = "";

export const DEFAULT_MEMORY = `# 长期记忆
`;

export function botDirOf(dataDir: string, botId: string): string {
  return path.join(dataDir, "bots", botId);
}

export function botJsonPath(botDir: string): string {
  return path.join(botDir, "bot.json");
}

export function readBotJson(botDir: string): StoredBot | null {
  const bot = readJsonFile<StoredBot | null>(botJsonPath(botDir), null);
  // 旧数据可能存已移除的「账号登录」认证方式：按 API Key 读取（凭据为空 → 需重新配置）
  for (const provider of bot?.providers ?? []) {
    if (provider && (provider as { authMethod?: string }).authMethod === "oauth") provider.authMethod = "api_key";
  }
  return bot;
}

export function writeBotJson(botDir: string, bot: StoredBot): void {
  bot.updatedAt = new Date().toISOString();
  writeJsonFile(botJsonPath(botDir), bot);
}

export function defaultBot(id: string, input: { name: string; role?: string; color: string; shape: Shape }): StoredBot {
  const now = new Date().toISOString();
  return {
    id,
    name: input.name,
    role: input.role ?? "",
    color: input.color,
    shape: input.shape,
    createdAt: now,
    updatedAt: now,
    modelRef: "",
    thinking: "low",
    compaction: { botTokens: DEFAULT_COMPACTION_BOT_TOKENS, workerTokens: DEFAULT_COMPACTION_WORKER_TOKENS },
    questionTimeout: { minutes: DEFAULT_QUESTION_TIMEOUT_MINUTES },
    providers: [],
    parentId: "",
    links: [],
    routines: [],
    attachments: {},
    routineTasks: {},
  };
}

/** 初始化 Bot 目录的默认文件（不覆盖已存在的定义文件） */
export function initBotFiles(botDir: string): void {
  ensureDir(botDir);
  ensureDir(path.join(botDir, "memory"));
  ensureDir(path.join(botDir, "skills"));
  ensureDir(path.join(botDir, "files"));
  const writeIfMissing = (rel: string, content: string) => {
    const file = path.join(botDir, rel);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, "utf8");
    }
  };
  writeIfMissing("AGENTS.md", DEFAULT_RULES);
  writeIfMissing(path.join("memory", "MEMORY.md"), DEFAULT_MEMORY);
}
