import type { BotSummary, Server, SettingsPrefs, ThemeMode, WatchEvent } from "../types";
import type { ServerView } from "@sbot/protocol";
import type { StoreGet, StoreSet } from "./types";
import {
  findBot,
  findServer,
  locateBot,
  mergeSummary,
  newBot,
  normalizeMessage,
  serverRef,
  updateLastMessage,
  upsertMessage,
} from "./helpers";
import * as api from "../api/client";
import { errorText } from "./helpers";
import { openWatch, type WatchHandle, type WatchHandlers } from "../api/watch";
import { loadUi, prefsPayload, saveUi } from "../lib/persist";

/** 后端下发的服务器条目 → 客户端 Server。bots 由连接后加载，纯 UI 状态（active/collapsed）留在浏览器。 */
function toServer(view: ServerView, previous: Server | undefined, ui: { active: Record<string, string> }): Server {
  return {
    id: view.id,
    name: view.name,
    url: view.url,
    local: view.local,
    online: view.online,
    hostname: view.hostname,
    version: view.version,
    active: previous?.active || ui.active[view.id] || "",
    bots: previous?.bots || [],
  };
}

function mergeServerBots(server: Server, summaries: BotSummary[]): void {
  const existing = new Map(server.bots.map((bot) => [bot.id, bot]));
  server.bots = summaries.map((summary) => {
    const current = existing.get(summary.id);
    if (current) {
      mergeSummary(current, summary);
      return current;
    }
    return newBot(summary);
  });
  if (!server.bots.some((bot) => bot.id === server.active)) {
    server.active = server.bots[0]?.id || "";
  }
}

export function createServerActions(set: StoreSet, get: StoreGet) {
  let watch: WatchHandle | null = null;
  let seq = 0;
  let started = false;
  const inflight = new Set<string>();

  /** 只保存纯前端状态；服务器列表与偏好由后端持有 */
  const persistUi = () => {
    const state = get();
    saveUi({
      currentServerId: state.currentServerId,
      active: Object.fromEntries(state.servers.map((server) => [server.id, server.active])),
      collapsed: state.collapsed,
    });
  };

  const refreshBotSummary = async (serverId: string, botId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    try {
      const summary = await api.getBot(serverRef(located.server), botId);
      set((s) => {
        const bot = findBot(s, serverId, botId);
        if (bot) mergeSummary(bot, summary);
      });
    } catch {
      // 摘要刷新失败时保留现有数据，下次 watch 事件或重连会纠正
    }
  };

  const reloadScope = async (
    serverId: string,
    botId: string,
    scope: string,
  ) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    const { bot } = located;
    try {
      switch (scope) {
        case "soul":
          await get().loadDefinition(botId, "soul");
          break;
        case "rules":
          await get().loadDefinition(botId, "rules");
          break;
        case "memory":
          if (bot.memoryLoaded) await get().loadMemory(botId);
          else await refreshBotSummary(serverId, botId);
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
        case "heartbeat":
          await refreshBotSummary(serverId, botId);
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

  const handleWatchEvent = (serverId: string, event: WatchEvent) => {
    const state = get();
    const server = findServer(state, serverId);
    if (!server) return;

    set((s) => {
      const srv = findServer(s, serverId);
      if (!srv) return;
      switch (event.type) {
        case "bot.created": {
          const existing = srv.bots.find((b) => b.id === event.bot.id);
          if (existing) mergeSummary(existing, event.bot);
          else srv.bots.push(newBot(event.bot));
          break;
        }
        case "bot.updated": {
          const bot = srv.bots.find((b) => b.id === event.bot.id);
          if (bot) mergeSummary(bot, event.bot);
          else srv.bots.push(newBot(event.bot));
          break;
        }
        case "bot.deleted": {
          srv.bots = srv.bots.filter((b) => b.id !== event.botId);
          if (srv.active === event.botId) {
            srv.active = srv.bots[0]?.id || "";
          }
          break;
        }
        case "bot.status": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (bot) {
            bot.status = event.status;
            bot.workers = event.workers;
          }
          break;
        }
        case "message.append": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          const message = normalizeMessage(srv, event.message);
          if (bot.messagesLoaded) upsertMessage(bot, message);
          updateLastMessage(bot, message);
          const isCurrent =
            s.currentServerId === serverId && srv.active === event.botId;
          if (!isCurrent && message.role === "bot") bot.unread = true;
          break;
        }
        case "message.delta": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          const message = bot?.messages.find((m) => m.id === event.messageId);
          if (message) {
            message.text = `${message.text}${event.delta}`;
            message.streaming = true;
          }
          break;
        }
        case "message.done": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          const message = normalizeMessage(srv, event.message);
          // 流式占位换成真实 entry id 后，旧占位不再有人更新，留着会出现两条同文本消息
          if (event.messageId !== message.id) {
            bot.messages = bot.messages.filter((m) => m.id !== event.messageId);
          }
          if (bot.messagesLoaded) upsertMessage(bot, message);
          updateLastMessage(bot, message);
          break;
        }
        case "message.answered": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          const message = bot?.messages.find((m) => m.id === event.messageId);
          if (message?.question) message.question.answered = true;
          break;
        }
        case "definition.changed":
          break;
        case "provider.login": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          const provider = bot.providers.find(
            (p) => p.id === event.providerId,
          );
          if (provider) provider.loginState = event.loginState;
          if (event.authUrl || event.instructions) {
            bot.loginHints ||= {};
            bot.loginHints[event.providerId] = {
              authUrl: event.authUrl || bot.loginHints[event.providerId]?.authUrl,
              instructions:
                event.instructions ||
                bot.loginHints[event.providerId]?.instructions,
              providerId: event.providerId,
              botId: event.botId,
            };
          }
          if (event.loginState !== "waiting" && bot.loginHints?.[event.providerId]) {
            delete bot.loginHints[event.providerId];
          }
          break;
        }
        case "provider.updated": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          const index = bot.providers.findIndex(
            (p) => p.id === event.provider.id,
          );
          if (index >= 0) bot.providers[index] = event.provider;
          else if (bot.providersLoaded) bot.providers.push(event.provider);
          break;
        }
        case "provider.deleted": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          bot.providers = bot.providers.filter(
            (p) => p.id !== event.providerId,
          );
          if (s.providerId === event.providerId) s.providerId = null;
          break;
        }
        case "routine.updated": {
          const bot = srv.bots.find((b) => b.id === event.botId);
          if (!bot) break;
          if (bot.routinesLoaded) bot.routines = event.routines;
          bot.counts = { ...bot.counts, routines: event.routines.length };
          break;
        }
      }
    });

    if (event.type === "definition.changed") {
      void reloadScope(serverId, event.botId, event.scope);
    }
    if (event.type === "bot.deleted") {
      const current = get();
      const srv = findServer(current, serverId);
      if (
        srv &&
        srv.id === current.currentServerId &&
        srv.active &&
        !srv.bots.some((b) => b.id === srv.active)
      ) {
        srv.active = srv.bots[0]?.id || "";
      }
    }
  };

  const handlers: WatchHandlers = {
    onEvent: (serverId, event) => {
      if (typeof event.seq === "number") seq = Math.max(seq, event.seq);
      handleWatchEvent(serverId, event);
    },
    onServers: (views) => applyServers(views),
    onServerStatus: (serverId, online) => {
      set((s) => {
        const srv = findServer(s, serverId);
        if (!srv) return;
        srv.online = online;
      });
      if (online) void loadBots(serverId);
    },
    onResync: (serverId) => {
      if (!serverId) {
        seq = 0;
        watch?.setSince(0);
        void refreshAll();
        return;
      }
      void resyncServer(serverId);
    },
    onOnline: (online) => {
      if (!online) {
        set((s) => {
          for (const srv of s.servers) if (!srv.local) srv.online = false;
        });
      }
    },
  };

  /** 服务器列表以后端为准，合并已有的 Bot 与 UI 状态 */
  const applyServers = (views: ServerView[]) => {
    const ui = loadUi();
    set((s) => {
      const previous = new Map(s.servers.map((server) => [server.id, server]));
      s.servers = views.map((view) => toServer(view, previous.get(view.id), ui));
      if (!s.servers.some((server) => server.id === s.currentServerId)) {
        s.currentServerId = (s.servers.find((server) => server.local) || s.servers[0])?.id || "";
      }
    });
    persistUi();
    for (const view of views) {
      if (!findServer(get(), view.id)?.bots.length && view.online) void loadBots(view.id);
    }
    const current = get();
    const server = findServer(current, current.currentServerId);
    if (server && server.bots.length && !currentBotId(current)) {
      const target = server.bots[0]?.id;
      if (target) get().selectBot(target);
    }
  };

  const currentBotId = (state: { servers: Server[]; currentServerId: string }): string =>
    findServer(state, state.currentServerId)?.active || "";

  const loadBots = async (serverId: string) => {
    const server = findServer(get(), serverId);
    if (!server) return;
    if (inflight.has(serverId)) return;
    inflight.add(serverId);
    try {
      const summaries = await api.listBots(serverRef(server));
      set((s) => {
        const srv = findServer(s, serverId);
        if (!srv) return;
        srv.online = true;
        mergeServerBots(srv, summaries);
      });
      persistUi();
      const state = get();
      const srv = findServer(state, serverId);
      if (srv && srv.id === state.currentServerId && !srv.active) {
        const target = srv.bots[0]?.id;
        if (target) get().selectBot(target);
      }
    } catch {
      set((s) => {
        const srv = findServer(s, serverId);
        if (srv) srv.online = false;
      });
    } finally {
      inflight.delete(serverId);
    }
  };

  const resyncServer = async (serverId: string) => {
    await loadBots(serverId);
    const state = get();
    const server = findServer(state, serverId);
    if (!server || server.id !== state.currentServerId || !server.active) return;
    const botId = server.active;
    await get().loadMessages(botId);
    const bot = findBot(get(), serverId, botId);
    if (!bot) return;
    if (bot.providersLoaded) await get().loadProviders(botId);
    if (bot.skillsLoaded) await get().loadSkills(botId);
    if (bot.memoryLoaded) await get().loadMemory(botId);
    if (bot.routinesLoaded) await get().loadRoutines(botId);
    if (bot.inheritanceLoaded) await get().loadInheritance(botId);
    if (bot.defs.soul !== undefined) await get().loadDefinition(botId, "soul");
    if (bot.defs.rules !== undefined) await get().loadDefinition(botId, "rules");
  };

  const refreshAll = async () => {
    try {
      applyServers(await api.listServers());
    } catch {
      set((s) => {
        for (const server of s.servers) server.online = false;
      });
    }
  };

  const connect = async () => {
    if (watch) return;
    watch = openWatch(seq, handlers);
    await refreshAll();
    try {
      const prefs = await api.loadPrefs();
      if (prefs?.theme) {
        set((s) => {
          s.theme = (prefs.theme as ThemeMode) || "dark";
          if (prefs.settings) s.settings = { ...s.settings, ...(prefs.settings as Partial<SettingsPrefs>) };
        });
      }
    } catch {
      // 偏好读取失败时沿用默认值
    }
  };

  const bootstrap = async () => {
    if (started) return;
    started = true;
    const ui = loadUi();
    set((s) => {
      s.currentServerId = ui.currentServerId;
      s.collapsed = ui.collapsed;
    });
    await connect();
    const state = get();
    const server = findServer(state, state.currentServerId) || state.servers[0];
    if (!server) return;
    const startup = state.settings.startup;
    const target =
      (startup && server.bots.find((bot) => bot.id === startup)?.id) ||
      server.active ||
      server.bots[0]?.id ||
      "";
    if (target) get().selectBot(target);
  };

  return {
    bootstrap,
    connectServer: async (serverId?: string) => {
      if (serverId) await loadBots(serverId);
      else await refreshAll();
    },
    resyncServer,
    saveServer: async (
      serverId: string | undefined,
      fields: { name: string; url: string; secret?: string },
    ) => {
      try {
        if (serverId) await api.updateServer(serverId, fields);
        else
          await api.addServer({
            name: fields.name,
            url: fields.url,
            secret: fields.secret,
          });
        get().closeModal();
        applyServers(await api.listServers());
      } catch (error) {
        get().showToast(errorText(error));
      }
    },
    deleteServer: async (serverId: string) => {
      try {
        await api.deleteServer(serverId);
        applyServers(await api.listServers());
      } catch (error) {
        get().showToast(errorText(error));
      }
      get().closeModal();
    },
    moveServer: async (serverId: string, direction: -1 | 1) => {
      try {
        applyServers(await api.moveServer(serverId, direction));
      } catch (error) {
        get().showToast(errorText(error));
      }
    },
    updatePrefs: (patch: Partial<SettingsPrefs>) => {
      set((s) => {
        Object.assign(s.settings, patch);
      });
      void api.savePrefs(prefsPayload(get().theme, get().settings)).catch(() => undefined);
    },
  };
}

export type ServerActions = ReturnType<typeof createServerActions>;
