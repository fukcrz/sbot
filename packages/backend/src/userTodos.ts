import type { UserTodo, UserTodoAttachment, UserTodoMarkRequest, UserTodosView } from "@sbot/protocol";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { badRequest } from "./errors.ts";

const PREVIEW_MAX = 200;
const NAME_MAX = 200;
const PATH_MAX = 1024;

/**
 * 个人待办：用户自己标记的消息、文件或图片，存直连后端 dataDir/user-todos.json。
 * 不写 Bot 定义、不进继承/导出，也不参与模型上下文、事项、任务或通知；
 * 同一后端的多个客户端共享同一份，按条目里的 serverId + botId 归属到具体会话。
 */
export class UserTodoStore {
  private readonly file: string;
  private items: UserTodo[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = join(resolve(dataDir), "user-todos.json");
  }

  async start(): Promise<void> {
    try {
      const raw = await readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as { items?: unknown };
      this.items = Array.isArray(parsed?.items)
        ? parsed.items.map(normalizeStored).filter((item): item is UserTodo => item !== null)
        : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[sbot-backend] 读取 user-todos.json 失败，按空列表处理", err);
      }
      this.items = [];
    }
  }

  view(): UserTodosView {
    return { items: this.items.map((item) => ({ ...item, ...(item.attachment ? { attachment: { ...item.attachment } } : {}) })) };
  }

  /** 加入待办：按来源派生稳定 id，重复加入保持原条目不变 */
  mark(input: UserTodoMarkRequest): Promise<UserTodosView> {
    const todo = buildTodo(input);
    if (this.items.some((item) => item.id === todo.id)) return this.chain.then(() => this.view());
    const run = this.chain.then(async () => {
      if (!this.items.some((item) => item.id === todo.id)) {
        this.items = [...this.items, todo];
        await this.persist();
      }
    });
    this.chain = run.catch(() => undefined);
    return run.then(() => this.view());
  }

  /** 移除待办：只从列表删掉这一条，不动原消息与附件；条目不存在视为已移除 */
  remove(id: string): Promise<UserTodosView> {
    const run = this.chain.then(async () => {
      if (!this.items.some((item) => item.id === id)) return;
      this.items = this.items.filter((item) => item.id !== id);
      await this.persist();
    });
    this.chain = run.catch(() => undefined);
    return run.then(() => this.view());
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ version: 1, items: this.items }, null, 2)}\n`, "utf8");
    await rename(tmp, this.file);
  }
}

function buildTodo(input: UserTodoMarkRequest): UserTodo {
  if (!input || typeof input !== "object") throw badRequest("待办内容无效");
  const kind = input.kind === "attachment" ? "attachment" : input.kind === "message" ? "message" : null;
  if (!kind) throw badRequest("kind 只能是 message 或 attachment");
  const serverId = required(input.serverId, "serverId");
  const botId = required(input.botId, "botId");
  const messageId = required(input.messageId, "messageId");
  const role = input.role === "user" ? "user" : input.role === "bot" ? "bot" : null;
  if (!role) throw badRequest("role 只能是 user 或 bot");
  const preview = (typeof input.preview === "string" ? input.preview : "").trim().slice(0, PREVIEW_MAX);
  const attachment = kind === "attachment" ? parseAttachment(input.attachment) : undefined;
  if (kind === "attachment" && !attachment) throw badRequest("附件待办缺少 attachment");
  const id = "todo_" + createHash("sha1")
    .update(JSON.stringify([kind, serverId, botId, messageId, attachment?.id ?? "", attachment?.path ?? ""]))
    .digest("hex")
    .slice(0, 16);
  return {
    id,
    kind,
    serverId,
    botId,
    messageId,
    role,
    preview: preview || attachment?.name || "（无文字）",
    ...(attachment ? { attachment } : {}),
    createdAt: new Date().toISOString(),
  };
}

function parseAttachment(value: unknown): UserTodoAttachment | undefined {
  if (!value || typeof value !== "object") return undefined;
  const att = value as Partial<UserTodoAttachment>;
  const id = required(att.id, "attachment.id");
  const name = (typeof att.name === "string" ? att.name : "").trim().slice(0, NAME_MAX) || "文件";
  const kind = required(att.kind, "attachment.kind");
  if (kind === "dir") throw badRequest("目录不能加入待办");
  const path = (typeof att.path === "string" ? att.path : "").trim().slice(0, PATH_MAX);
  return { id, name, kind, path };
}

function required(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw badRequest(`${field} 不能为空`);
  return value.trim();
}

/** 读取文件里的旧条目：结构不完整或指向目录的丢弃，不因坏条目导致整个文件不可用 */
function normalizeStored(value: unknown): UserTodo | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<UserTodo>;
  if (!item.id || typeof item.id !== "string") return null;
  if (item.kind !== "message" && item.kind !== "attachment") return null;
  if (!item.serverId || !item.botId || !item.messageId) return null;
  if (item.role !== "user" && item.role !== "bot") return null;
  const attachment = item.kind === "attachment" ? parseStoredAttachment(item.attachment) : undefined;
  if (item.kind === "attachment" && !attachment) return null;
  return {
    id: item.id,
    kind: item.kind,
    serverId: item.serverId,
    botId: item.botId,
    messageId: item.messageId,
    role: item.role,
    preview: typeof item.preview === "string" ? item.preview.slice(0, PREVIEW_MAX) : "",
    ...(attachment ? { attachment } : {}),
    createdAt: typeof item.createdAt === "string" && item.createdAt ? item.createdAt : new Date(0).toISOString(),
  };
}

function parseStoredAttachment(value: unknown): UserTodoAttachment | undefined {
  if (!value || typeof value !== "object") return undefined;
  const att = value as Partial<UserTodoAttachment>;
  if (typeof att.id !== "string" || !att.id || typeof att.kind !== "string" || !att.kind) return undefined;
  if (att.kind === "dir") return undefined;
  return {
    id: att.id,
    name: typeof att.name === "string" && att.name ? att.name.slice(0, NAME_MAX) : "文件",
    kind: att.kind,
    path: typeof att.path === "string" ? att.path.slice(0, PATH_MAX) : "",
  };
}
