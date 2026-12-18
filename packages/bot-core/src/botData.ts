import fs from "node:fs";
import path from "node:path";
import type {
  Heartbeat,
  ProviderAuthMethod,
  ProviderHeader,
  ProviderModel,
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
  heartbeat: Heartbeat;
  providers: StoredProvider[];
  parentId: string;
  links: string[];
  overrides: string[];
  routines: StoredRoutine[];
  attachments: Record<string, StoredAttachment>;
  /** routineId -> 后台任务 id；heartbeat 任务 id 单独存 */
  routineTasks: Record<string, string>;
  heartbeatTaskId?: string;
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

export const MEMORY_CORE = ["USER.md", "MEMORY.md"] as const;

export const DEFAULT_SOUL = `# 身份

你是一个长期存在的 Bot。
`;

export const DEFAULT_RULES = `# 工作规则

- 你的每条文字回复都会直接显示给用户，工具调用对用户不可见；对话按“收到消息就先回应、再做事”推进。
- 简单问题直接回答。
- 需要读文件、调用其他工具、创建 Routine 或交给 Worker 时，先用一句话回应（例如“收到，我来看一下”），再开始调用工具；除需要用户决定/补充信息外，中间不要发消息，也不要逐个播报步骤，大部分任务只发“开始一句 + 最终结果”，不要等全部做完才第一次开口。
- 最终结果只说一次，说完就结束，不要再用 send_user_message 或另一条回复重复相同内容。
- 需要实际动手的复杂事项交给 Worker 推进。
- 一次任务期间可以连续发送多条消息，用 send_user_message 告诉用户进展和结果。
- Sbot 不提供内置扩展能力和插件系统，所有功能上的扩展性都由 Skill 承担。遇到自己做不到的需求（操控浏览器、联网搜索、接入 MCP 等），说明缺什么能力、做成 Skill 后能怎么用，并询问用户是否现在创建。
- Skill 属于 Bot 级别，写在 skills/ 目录；调度 Worker 时把要用的 Skill 文件路径给 Worker，由 Worker 读取。
- 用户希望某些任务使用特定模型时，记入 memory/USER.md 或 memory/MEMORY.md，并在调度 Worker 时选用。
- Worker 不能创建 Worker；创建、发消息、停止、删除 Worker 都用对应工具。
- 长期记忆在 memory/USER.md 与 memory/MEMORY.md；主题内容按需新建 memory/ 下的文件。
- 修改 SOUL.md、AGENTS.md、memory/、skills/、供应商与模型、Routine、心跳会在下一次模型请求生效；本地改动优先。
`;

export const DEFAULT_USER_MEMORY = `# 用户画像
`;

export const DEFAULT_MEMORY = `# 长期记忆
`;

export function botDirOf(dataDir: string, botId: string): string {
  return path.join(dataDir, "bots", botId);
}

export function botJsonPath(botDir: string): string {
  return path.join(botDir, "bot.json");
}

export function readBotJson(botDir: string): StoredBot {
  return readJsonFile<StoredBot>(botJsonPath(botDir), null as unknown as StoredBot);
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
    heartbeat: { enabled: false, minutes: 30 },
    providers: [],
    parentId: "",
    links: [],
    overrides: [],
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
  writeIfMissing("SOUL.md", DEFAULT_SOUL);
  writeIfMissing("AGENTS.md", DEFAULT_RULES);
  writeIfMissing(path.join("memory", "USER.md"), DEFAULT_USER_MEMORY);
  writeIfMissing(path.join("memory", "MEMORY.md"), DEFAULT_MEMORY);
}
