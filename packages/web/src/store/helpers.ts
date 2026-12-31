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
  archivedAt: (bot, s) => { if (s.archivedAt) bot.archivedAt = s.archivedAt; else delete bot.archivedAt; },
  archivedRelation: (bot, s) => { if (s.archivedRelation) bot.archivedRelation = s.archivedRelation; else delete bot.archivedRelation; },
  inheritPending: (bot, s) => { if (s.inheritPending) bot.inheritPending = s.inheritPending; else delete bot.inheritPending; },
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
  const images = message.document?.images;
  const hasImages = !!images && Object.keys(images).length > 0;
  if (!message.attachments?.length && !hasImages) return message;
  return {
    ...message,
    ...(message.attachments?.length
      ? { attachments: message.attachments.map((a) => normalizeAttachment(server, a)) }
      : {}),
    ...(hasImages
      ? {
          document: {
            ...message.document!,
            images: Object.fromEntries(
              Object.entries(images).map(([target, url]) => [target, absoluteUrl(server, url)]),
            ),
          },
        }
      : {}),
  };
}

/**
 * 按 id 写入消息：已存在就原地替换（位置不变），不存在只追加到末尾。
 * 顺序以服务器列表与到达顺序为准，不按 time 重排：排队消息的回复 time 可能早于其后发送的本人消息，
 * 按 time 排序会让同一条消息在快照与实时事件之间来回跳位。
 */
export function upsertMessage(bot: Bot, message: MessageView): void {
  const index = bot.messages.findIndex((m) => m.id === message.id);
  if (index >= 0) bot.messages[index] = message;
  else bot.messages.push(message);
  normalizeTurnOrder(bot);
}

/**
 * 显示顺序：运行进行中入队的用户消息（queuedAfter=T）排在任务 T 产出的消息之后，其余保持到达/快照顺序。
 * 只动带排队归属的消息，没有这类消息时不做任何事；结果稳定，快照与实时事件同一口径。
 */
export function normalizeTurnOrder(bot: Bot): void {
  const msgs = bot.messages;
  if (!msgs.some((m) => m.queuedAfter)) return;
  const out: MessageView[] = [];
  const used = new Set<number>();
  for (let i = 0; i < msgs.length; i += 1) {
    if (used.has(i)) continue;
    const queued = msgs[i].queuedAfter;
    if (queued) {
      for (let j = 0; j < msgs.length; j += 1) {
        if (used.has(j) || msgs[j].turn !== queued) continue;
        used.add(j);
        out.push(msgs[j]);
      }
    }
    if (used.has(i)) continue;
    used.add(i);
    out.push(msgs[i]);
  }
  if (out.some((m, i) => m !== msgs[i])) bot.messages = out;
}

/**
 * 写入实时事件带来的消息：已存在原地替换；不存在时若是比本地窗口起点更早的旧消息（重放的窗口外旧事件），
 * 直接忽略，不能把它追加到对话末尾；其余才追加到末尾。
 */
export function upsertLiveMessage(bot: Bot, message: MessageView): void {
  if (bot.messages.some((m) => m.id === message.id)) {
    upsertMessage(bot, message);
    return;
  }
  const windowStart = bot.messages[0];
  if (windowStart && message.time < windowStart.time) return;
  upsertMessage(bot, message);
}

/**
 * 写入本人新消息：先追加到末尾（新消息只追加末尾，不插进正在进行的回复中间）；
 * 若它在运行中入队（queuedAfter），normalizeTurnOrder 会把该轮输出排到它前面。
 */
export function upsertOwnMessage(bot: Bot, message: MessageView): void {
  const index = bot.messages.findIndex((m) => m.id === message.id);
  if (index >= 0) bot.messages[index] = message;
  else bot.messages.push(message);
  normalizeTurnOrder(bot);
}

export function updateLastMessage(bot: Bot, message: MessageView): void {
  if (message.role === "system") return;
  bot.lastMessage = {
    text: (
      message.text ||
      (message.docQuote
        ? `批注：${message.docQuote.name}`
        : message.messageNotes?.length
          ? `批注：${message.messageNotes[0].excerpt}`
          : "")
    ).slice(0, 80),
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

/**
 * 写入供应商视图：登录态与登录提示按 loginRevision 取较新的一份。
 * HTTP 响应与 watch 事件走不同通道可能乱序到达，较旧的响应不能覆盖较新的登录提示。
 */
export function applyProviderView(bot: Bot, provider: ProviderView): void {
  const index = bot.providers.findIndex((p) => p.id === provider.id);
  if (index < 0) {
    if (bot.providersLoaded) bot.providers.push(provider);
    return;
  }
  const existing = bot.providers[index];
  if (provider.authMethod === "oauth" && existing.loginRevision > provider.loginRevision) {
    bot.providers[index] = {
      ...provider,
      loginState: existing.loginState,
      loginHint: existing.loginHint,
      loginRevision: existing.loginRevision,
    };
    return;
  }
  bot.providers[index] = provider;
}

/** 从 Bot 移除供应商，清掉属于该供应商的主模型选择 */
export function removeProviderFromBot(bot: Bot, providerId: string): void {
  const removed = bot.providers.find((p) => p.id === providerId);
  bot.providers = bot.providers.filter((p) => p.id !== providerId);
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
