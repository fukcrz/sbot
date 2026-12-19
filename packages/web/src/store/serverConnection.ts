import type { SettingsPrefs, ThemeMode } from "../types";
import type { StoreGet, StoreSet } from "./types";
import type { ServerView } from "@sbot/protocol";
import type { WatchEvent } from "../types";
import { findBot, findServer, serverRef } from "./helpers";
import { mergeServerBots, pickStartupBot, toServer } from "./serverState";
import * as api from "../api/client";
import { openWatch, type WatchHandle, type WatchHandlers } from "../api/watch";
import { DEFAULT_THEME, loadUi, prefsPayload, saveUi, uiStateOf } from "../lib/persist";

export type WatchEventHandler = (serverId: string, event: WatchEvent) => void;

/** watch 连接、服务器列表与 Bot 摘要的加载/重试；状态（seq/连接句柄/在途请求）封装在本闭包内 */
export function createServerConnection(
  set: StoreSet,
  get: StoreGet,
  handleWatchEvent: WatchEventHandler,
) {
  let watch: WatchHandle | null = null;
  let seq = 0;
  let started = false;
  const inflight = new Set<string>();

  /** 只保存纯前端状态；服务器列表与偏好由后端持有 */
  const persistUi = () => {
    saveUi(uiStateOf(get()));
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
    if (server && server.bots.length && !server.active) {
      const target = server.bots[0]?.id;
      if (target) get().selectBot(target);
    }
  };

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

  const connect = async () => {
    if (watch) return;
    watch = openWatch(seq, handlers);
    await refreshAll();
    try {
      const prefs = await api.loadPrefs();
      if (prefs?.theme) {
        set((s) => {
          s.theme = (prefs.theme as ThemeMode) || DEFAULT_THEME;
          if (prefs.settings)
            s.settings = {
              ...s.settings,
              ...(prefs.settings as Partial<SettingsPrefs>),
            };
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
    const target = pickStartupBot(server, state.settings.startup);
    if (target) get().selectBot(target);
  };

  return {
    bootstrap,
    connect,
    loadBots,
    resyncServer,
    applyServers,
    refreshAll,
  };
}

export type ServerConnection = ReturnType<typeof createServerConnection>;
