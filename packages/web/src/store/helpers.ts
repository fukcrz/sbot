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

export function serverRef(server: Pick<Server, "url" | "secret">): ServerRef {
  return { url: server.url, secret: server.secret };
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
  server: Pick<Server, "url" | "secret">,
  attachment: Attachment,
): Attachment {
  return {
    ...attachment,
    url: absoluteUrl(server, attachment.url),
  };
}

export function normalizeMessage(
  server: Pick<Server, "url" | "secret">,
  message: MessageView,
): MessageView {
  if (!message.attachments?.length) return message;
  return {
    ...message,
    attachments: message.attachments.map((a) => normalizeAttachment(server, a)),
  };
}

export function upsertMessage(bot: Bot, message: MessageView): void {
  const index = bot.messages.findIndex((m) => m.id === message.id);
  if (index >= 0) bot.messages[index] = message;
  else bot.messages.push(message);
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
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "操作失败";
}

export function shouldToast(error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 0);
}
