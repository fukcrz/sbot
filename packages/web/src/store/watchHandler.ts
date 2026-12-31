import type { AppState, StoreGet, StoreSet } from "./types";
import type { BotSummary, MessageView, Server, WatchEvent } from "../types";
import {
  applyProviderView,
  locateBot,
  mergeSummary,
  newBot,
  normalizeMessage,
  refreshBotSummary,
  removeProviderFromBot,
  normalizeTurnOrder,
  updateLastMessage,
  upsertLiveMessage,
  upsertMessage,
  upsertOwnMessage,
} from "./helpers";
import { applyBotOrder, removeBotFromServer } from "./serverState";
import { notifyBotMessage } from "../lib/notify";

interface EventCtx {
  s: AppState;
  srv: Server;
  serverId: string;
}

type WatchEventOf<T extends WatchEvent["type"]> = Extract<WatchEvent, { type: T }>;

function upsertBotSummary(srv: Server, summary: BotSummary): void {
  const existing = srv.bots.find((b) => b.id === summary.id);
  if (existing) mergeSummary(existing, summary);
  else srv.bots.push(newBot(summary));
}

function findInServer(srv: Server, botId: string) {
  return srv.bots.find((b) => b.id === botId);
}

/** Bot 间协作记录（收信或回信）：照常单行展示，但不计未读、不触发通知、不更新侧栏预览 */
function isPeerBotMessage(message: MessageView): boolean {
  return message.role === "bot" && (!!message.peer || !!message.wake);
}

/** 每个 watch 事件对 store 的就地修改（immer draft 上执行） */
const EVENT_APPLIERS: {
  [K in WatchEvent["type"]]: (ctx: EventCtx, event: WatchEventOf<K>) => void;
} = {
  "bot.created": ({ srv }, event) => upsertBotSummary(srv, event.bot),
  "bot.updated": ({ s, srv, serverId }, event) => {
    upsertBotSummary(srv, event.bot);
    if (event.bot.archivedAt && srv.active === event.bot.id) {
      srv.active = srv.bots.find((bot) => !bot.archivedAt)?.id || "";
      if (s.currentServerId === serverId) s.panelPath = [];
    }
  },
  "bot.deleted": ({ srv }, event) => {
    removeBotFromServer(srv, event.botId);
  },
  "bots.reordered": ({ srv }, event) => {
    applyBotOrder(srv, event.order);
  },
  "bot.status": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    bot.status = event.status;
    bot.workers = event.workers;
    // 继续成功把 run 跑起来了：解除继续操作的在途锁（失败时由发起动作自行解除）
    if (event.status === "running" && bot.continuingFailure) delete bot.continuingFailure;
  },
  "message.append": ({ s, srv, serverId }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    const message = normalizeMessage(srv, event.message);
    // 新消息到达说明失败提示已不是最新：解除继续操作的在途锁
    if (!message.streaming && bot.continuingFailure) delete bot.continuingFailure;
    // 正在看搜索跳转得到的旧窗口时，新消息不属于这个窗口，等回到最新时一并拉取；
    // 拦下的实时消息记一笔，界面据此提示「有新消息」，回到最新时用最新快照补齐
    if (bot.messagesLoaded && !bot.hasNewer) {
      if (!message.streaming && message.role === "user") upsertOwnMessage(bot, message);
      else upsertLiveMessage(bot, message);
    } else {
      bot.unseenMessages = true;
      bot.droppedLive = (bot.droppedLive ?? 0) + 1;
    }
    // 流式占位可能被撤回，预览和未读等有可见结果再更新。
    if (message.streaming || isPeerBotMessage(message)) return;
    updateLastMessage(bot, message);
    const isCurrent = s.currentServerId === serverId && srv.active === event.botId;
    if (!isCurrent && message.role === "bot") bot.unread = true;
  },
  "message.delta": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    const message = bot?.messages.find((m) => m.id === event.messageId);
    if (!message) return;
    message.text = `${message.text}${event.delta}`;
    message.streaming = true;
  },
  "message.done": ({ s, srv, serverId }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    const message = normalizeMessage(srv, event.message);
    // 空 done 只撤回占位（此时两个 id 相同），不能插入一条空消息。
    const cleared =
      message.role === "bot" && message.kind === "message" && !message.text.trim() && !message.attachments?.length;
    const replaced = event.messageId !== message.id;
    // 流式占位换正式 id：沿用占位原位置，回复不因换 id 在列表里跳位
    const placeholderAt = replaced ? bot.messages.findIndex((m) => m.id === event.messageId) : -1;
    if (cleared || replaced) {
      bot.messages = bot.messages.filter((m) => m.id !== event.messageId);
    }
    if (cleared) return;
    if (bot.continuingFailure) delete bot.continuingFailure;
    if (bot.messagesLoaded && !bot.hasNewer) {
      if (placeholderAt >= 0 && !bot.messages.some((m) => m.id === message.id)) {
        bot.messages.splice(Math.min(placeholderAt, bot.messages.length), 0, message);
        normalizeTurnOrder(bot);
      } else if (bot.messages.some((m) => m.id === message.id)) {
        upsertMessage(bot, message);
      } else {
        upsertLiveMessage(bot, message);
      }
    }
    if (isPeerBotMessage(message)) return;
    // 同 message.append：历史窗口里拦下的最终回复也要留下痕迹，回到最新时补齐
    if (!(bot.messagesLoaded && !bot.hasNewer)) {
      bot.unseenMessages = true;
      bot.droppedLive = (bot.droppedLive ?? 0) + 1;
    }
    updateLastMessage(bot, message);
    const isCurrent = s.currentServerId === serverId && srv.active === event.botId;
    if (replaced && !isCurrent && message.role === "bot") bot.unread = true;
  },
  "message.answered": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    const message = bot?.messages.find((m) => m.id === event.messageId);
    if (message?.question) message.question.answered = true;
  },
  // 旧版事件仅保留类型兼容；提问不再因等待时间失效。
  "message.expired": () => {},
  "definition.changed": () => {
    // 需要重新拉取面板数据，由调用方在 set 之后按 scope 刷新
  },
  "provider.updated": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    applyProviderView(bot, event.provider);
  },
  "provider.deleted": ({ s, srv }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    removeProviderFromBot(bot, event.providerId);
    if (s.providerId === event.providerId) s.providerId = null;
  },
  "routine.updated": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    if (!bot) return;
    if (bot.routinesLoaded) bot.routines = event.routines;
    bot.counts = { ...bot.counts, routines: event.routines.length };
  },
  "compaction.updated": ({ srv }, event) => {
    const bot = findInServer(srv, event.botId);
    if (bot) bot.compactionStatus = event.status;
  },
  "frp.updated": ({ s, srv }, event) => {
    // 内网穿透配置与进程属于直连后端自身；远程后端的事件不覆盖本机设置页
    if (srv.local) s.frp = event.frp;
  },
};

/** 单条 watch 事件到达后的处理：先改 store，再按需后台刷新对应面板数据 */
export function createWatchEventHandler(set: StoreSet, get: StoreGet) {
  const reloadScope = async (serverId: string, botId: string, scope: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    const { bot } = located;
    try {
      switch (scope) {
        case "rules":
          await get().loadDefinition(botId, "rules");
          break;
        case "memory":
          if (bot.memoryLoaded) await get().loadMemory(botId);
          else await refreshBotSummary(get, set, serverId, botId);
          break;
        case "skills":
          if (bot.skillsLoaded) await get().loadSkills(botId);
          break;
        case "providers":
        case "models":
          if (bot.providersLoaded) await get().loadProviders(botId);
          break;
        case "routines":
          if (bot.routinesLoaded) await get().loadRoutines(botId);
          break;
        case "inheritance":
          if (bot.inheritanceLoaded) await get().loadInheritance(botId);
          if (bot.providersLoaded) await get().loadProviders(botId);
          if (bot.skillsLoaded) await get().loadSkills(botId);
          break;
      }
    } catch {
      // 后台刷新失败不打断界面
    }
  };

  return (serverId: string, event: WatchEvent) => {
    if (!get().servers.some((server) => server.id === serverId)) return;
    set((s) => {
      const srv = s.servers.find((server) => server.id === serverId);
      if (!srv) return;
      applyWatchEvent({ s, srv, serverId }, event);
    });
    if (event.type === "definition.changed") {
      void reloadScope(serverId, event.botId, event.scope);
    }
    if (event.type === "bot.updated" && event.bot.archivedAt) {
      const state = get();
      if (state.currentServerId !== serverId) return;
      const srv = state.servers.find((server) => server.id === serverId);
      if (srv?.active && srv.active !== event.bot.id) void get().selectBot(srv.active);
    }
    // 工具调用前的进度说明（interim）照常展示，但只有该轮的最终回复才触发通知，避免一次任务多次提醒。
    const notification =
      event.type === "message.done" &&
      event.message.role === "bot" &&
      !isPeerBotMessage(event.message) &&
      !event.message.interim
        ? { message: event.message, botId: event.botId, failure: false }
        : event.type === "message.append" &&
            event.message.role === "system" &&
            event.message.text.startsWith("Bot 运行失败：")
          ? { message: event.message, botId: event.botId, failure: true }
          : null;
    if (notification) {
      const { message, botId, failure } = notification;
      const state = get();
      const srv = state.servers.find((server) => server.id === serverId);
      const bot = srv?.bots.find((item) => item.id === botId);
      const hasContent = !!message.text.trim() || (message.attachments?.length ?? 0) > 0;
      // 完成时检查焦点；失败只取安全摘要，不把详情/堆栈送入 toast。
      if (bot && hasContent && !document.hasFocus()) {
        const failurePrefix = "Bot 运行失败：";
        const failureText = failure ? message.text : "";
        const failureSummary = failureText.startsWith(failurePrefix)
          ? failureText.slice(failurePrefix.length).split("（", 1)[0].trim()
          : "";
        notifyBotMessage({
          serverId,
          botId,
          botName: bot.name,
          text: failureSummary ? `运行失败：${failureSummary}` : message.text,
          attachments: message.attachments?.map((attachment) => ({ name: attachment.name })),
          prefs: state.settings,
          open: () => get().selectBot(botId),
        });
      }
    }
  };
}

/** 用事件类型取对应处理函数；表按事件类型穷尽定义，类型参数由此处收窄 */
function applyWatchEvent(ctx: EventCtx, event: WatchEvent): void {
  (EVENT_APPLIERS[event.type] as (ctx: EventCtx, event: WatchEvent) => void)(ctx, event);
}
