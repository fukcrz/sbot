import type { BotSummary, MessageView, Server } from "../types";
import type { Bot, Attachment } from "../types";
import { absoluteUrl, ApiError, type ServerRef } from "../api/client";

export interface Located {
  serverId: string;
  server: Server;
  bot: Bot;
}

export function currentServer(
  state: { servers: Server[]; currentServerId: string },
): Server | undefined {
  return state.servers.find((s) => s.id === state.currentServerId);
}

export function currentBot(state: {
  servers: Server[];
  currentServerId: string;
}): Bot | undefined {
  const server = currentServer(state);
  return server?.bots.find((b) => b.id === server.active);
}

export function findServer(
  state: { servers: Server[] },
  serverId: string,
): Server | undefined {
  return state.servers.find((s) => s.id === serverId);
}

export function findBot(
  state: { servers: Server[] },
  serverId: string,
  botId: string,
): Bot | undefined {
  return findServer(state, serverId)?.bots.find((b) => b.id === botId);
}

export function locateBot(
  state: { servers: Server[] },
  botId: string,
): Located | undefined {
  for (const server of state.servers) {
    const bot = server.bots.find((b) => b.id === botId);
    if (bot) return { serverId: server.id, server, bot };
  }
  return undefined;
}

export function serverRef(server: Pick<Server, "id" | "local">): ServerRef {
  return { id: server.id, local: server.local };
}

export function newBot(summary: BotSummary): Bot {
  return {
    ...summary,
    defs: {},
    providers: [],
    skills: [],
    memory: [],
    routines: [],
    messages: [],
  };
}

export function mergeSummary(bot: Bot, summary: BotSummary): void {
  bot.id = summary.id;
  bot.name = summary.name;
  bot.role = summary.role;
  bot.color = summary.color;
  bot.shape = summary.shape;
  bot.status = summary.status;
  bot.workers = summary.workers;
  bot.modelRef = summary.modelRef;
  bot.thinking = summary.thinking;
  bot.parentId = summary.parentId;
  bot.links = summary.links;
  bot.overrides = summary.overrides;
  bot.heartbeat = summary.heartbeat;
  bot.counts = summary.counts;
  bot.lastMessage = summary.lastMessage;
}

export function normalizeAttachment(
  server: Pick<Server, "id" | "local">,
  attachment: Attachment,
): Attachment {
  return {
    ...attachment,
    url: absoluteUrl(server, attachment.url),
  };
}

export function normalizeMessage(
  server: Pick<Server, "id" | "local">,
  message: MessageView,
): MessageView {
  if (!message.attachments?.length) return message;
  return {
    ...message,
    attachments: message.attachments.map((a) => normalizeAttachment(server, a)),
  };
}

/**
 * 按 id 写入消息并保持时间顺序：新消息插到时间正确的位置，历史快照合并后不会把新消息挤到末尾。
 * 同一毫秒的消息按插入先后稳定排序，流式占位与最终消息因此不会互换。
 */
export function upsertMessage(bot: Bot, message: MessageView): void {
  const index = bot.messages.findIndex((m) => m.id === message.id);
  if (index >= 0) {
    bot.messages[index] = message;
    return;
  }
  let at = bot.messages.length;
  while (at > 0 && bot.messages[at - 1].time > message.time) at--;
  bot.messages.splice(at, 0, message);
}

export function updateLastMessage(bot: Bot, message: MessageView): void {
  if (message.role === "system") return;
  bot.lastMessage = {
    text: message.text.slice(0, 80),
    time: message.time,
    out: message.role === "user",
  };
}

export function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "操作失败";
}

function shouldToast(error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 0);
}

/** 统一失败提示：网络不可达时静默（离线角标已提示），其余弹出错误文案 */
export function toastError(showToast: (message: string) => void, error: unknown): void {
  if (shouldToast(error)) showToast(errorText(error));
}
