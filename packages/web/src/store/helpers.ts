import type { BotSummary, MessageView, ProviderView, Server } from "../types";
import type { Bot, Attachment } from "../types";
import type { StoreGet, StoreSet } from "./types";
import { absoluteUrl, ApiError, getBot, type ServerRef } from "../api/client";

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

/** BotSummary → Bot 的字段搬运器；`Record<keyof BotSummary, …>` 保证上游新增字段时编译报错，不会静默漏拷 */
const SUMMARY_SETTERS: Record<keyof BotSummary, (bot: Bot, summary: BotSummary) => void> = {
  id: (bot, s) => { bot.id = s.id; },
  name: (bot, s) => { bot.name = s.name; },
  role: (bot, s) => { bot.role = s.role; },
  color: (bot, s) => { bot.color = s.color; },
  shape: (bot, s) => { bot.shape = s.shape; },
  status: (bot, s) => { bot.status = s.status; },
  workers: (bot, s) => { bot.workers = s.workers; },
  modelRef: (bot, s) => { bot.modelRef = s.modelRef; },
  thinking: (bot, s) => { bot.thinking = s.thinking; },
  parentId: (bot, s) => { bot.parentId = s.parentId; },
  links: (bot, s) => { bot.links = s.links; },
  heartbeat: (bot, s) => { bot.heartbeat = s.heartbeat; },
  compaction: (bot, s) => { bot.compaction = s.compaction; },
  questionTimeout: (bot, s) => { bot.questionTimeout = s.questionTimeout; },
  counts: (bot, s) => { bot.counts = s.counts; },
  lastMessage: (bot, s) => { bot.lastMessage = s.lastMessage; },
};

export function mergeSummary(bot: Bot, summary: BotSummary): void {
  for (const key of Object.keys(SUMMARY_SETTERS) as (keyof BotSummary)[]) {
    SUMMARY_SETTERS[key](bot, summary);
  }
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
  return error instanceof ApiError && error.message ? error.message : "操作失败";
}

function shouldToast(error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 0);
}

/** 统一失败提示：网络不可达时静默（离线角标已提示），其余弹出错误文案 */
export function toastError(showToast: (message: string) => void, error: unknown): void {
  if (shouldToast(error)) showToast(errorText(error));
}

/** 登录状态与提示的唯一写入点：本地 action 与 watch 事件共用 */
export function applyProviderLogin(
  bot: Bot,
  providerId: string,
  loginState: ProviderView["loginState"],
  hints?: { authUrl?: string; instructions?: string },
): void {
  const provider = bot.providers.find((p) => p.id === providerId);
  if (provider) provider.loginState = loginState;
  const existing = bot.loginHints?.[providerId];
  const authUrl = hints?.authUrl || existing?.authUrl;
  const instructions = hints?.instructions || existing?.instructions;
  if (authUrl || instructions) {
    bot.loginHints ||= {};
    bot.loginHints[providerId] = { providerId, botId: bot.id, authUrl, instructions };
  }
  if (loginState !== "waiting" && bot.loginHints?.[providerId]) delete bot.loginHints[providerId];
}

/** 从 Bot 移除供应商，清掉登录提示与属于该供应商的主模型选择 */
export function removeProviderFromBot(bot: Bot, providerId: string): void {
  const removed = bot.providers.find((p) => p.id === providerId);
  bot.providers = bot.providers.filter((p) => p.id !== providerId);
  if (bot.loginHints) delete bot.loginHints[providerId];
  if (!removed) return;
  const modelRefs = new Set(removed.models.map((m) => `model:${m.id}`));
  if (modelRefs.has(bot.modelRef)) bot.modelRef = "";
}

/** 从后端拉取最新摘要写入 store；失败时保留现有数据 */
export async function refreshBotSummary(
  get: StoreGet,
  set: StoreSet,
  serverId: string,
  botId: string,
): Promise<void> {
  const server = findServer(get(), serverId);
  if (!server) return;
  try {
    const summary = await getBot(serverRef(server), botId);
    set((s) => {
      const bot = findBot(s, serverId, botId);
      if (bot) mergeSummary(bot, summary);
    });
  } catch {
    // 摘要刷新失败保留现有数据，下次 watch 事件或重连会纠正
  }
}
