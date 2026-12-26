import type { SettingsPrefs, ThemeMode } from "../types";
import type { StoreGet, StoreSet } from "./types";
import type { ServerView } from "@sbot/protocol";
import type { WatchEvent } from "../types";
import { findBot, findServer, serverRef } from "./helpers";
import { mergeServerBots, pickStartupBot, toServer } from "./serverState";
import * as api from "../api/client";
import { openWatch, type WatchHandle, type WatchHandlers } from "../api/watch";
import { DEFAULT_THEME, loadUi, prefsPayload, sanitizePrefs, saveUi, uiStateOf } from "../lib/persist";
import { syncDownloadPrefs } from "../lib/downloadPrefs";
import { syncWindowPrefs } from "../lib/desktopWindowPrefs";

export type WatchEventHandler = (serverId: string, event: WatchEvent) => void;

/** watch 连接、服务器列表与 Bot 摘要的加载/重试；状态（seq/连接句柄/在途请求）封装在本闭包内 */
export function createServerConnection(
  set: StoreSet,
  get: StoreGet,
  handleWatchEvent: WatchEventHandler,
) {
  let watch: WatchHandle | null = null;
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
      const target = server.bots.find((bot) => !bot.archivedAt)?.id;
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
        srv.botsLoaded = true;
        mergeServerBots(srv, summaries);
      });
      persistUi();
      const state = get();
      const srv = findServer(state, serverId);
      if (srv && srv.id === state.currentServerId) {
        if (!srv.active) {
          const target = srv.bots.find((bot) => !bot.archivedAt)?.id;
          if (target) get().selectBot(target);
        } else {
          const bot = findBot(state, serverId, srv.active);
          if (bot && !bot.messagesLoaded) void get().loadMessages(srv.active);
        }
      }
    } catch {
      set((s) => {
        const srv = findServer(s, serverId);
        if (srv) {
          srv.online = false;
          srv.botsLoaded = true;
        }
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

  /** 重新拉取服务器列表与当前服务器的已加载数据；不动 watch 的续传游标 */
  const resyncCurrent = async () => {
    await refreshAll();
    const current = get().currentServerId;
    if (current) await resyncServer(current);
  };

  const handlers: WatchHandlers = {
    onEvent: (serverId, event) => {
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
      if (serverId) void resyncServer(serverId);
      else void resyncCurrent();
    },
    onReconnect: () => {
      void resyncCurrent();
    },
    onOnline: (online) => {
      if (!online) {
        set((s) => {
          for (const srv of s.servers) if (!srv.local) srv.online = false;
        });
      }
    },
    onUnauthorized: () => {
      window.dispatchEvent(new CustomEvent("sbot-auth-required"));
    },
  };

  const connect = async () => {
    if (watch) return;
    watch = openWatch(0, handlers);
    await refreshAll();
    try {
      const prefs = await api.loadPrefs();
      if (prefs?.theme) {
        set((s) => {
          s.theme = (prefs.theme as ThemeMode) || DEFAULT_THEME;
          if (prefs.settings)
            s.settings = {
              ...s.settings,
              ...sanitizePrefs(prefs.settings as Partial<SettingsPrefs>),
            };
        });
        if (prefs.settings) syncWindowPrefs(get().settings);
      }
    } catch {
      // 读取失败时只在界面沿用默认值，不覆盖桌面壳已恢复的窗口与登录项设置。
    }
    syncDownloadPrefs(get().settings);
    void get().loadTodos();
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
