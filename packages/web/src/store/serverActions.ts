import type {
  BotSummary,
  Server,
  SettingsPrefs,
  StoredServer,
  ThemeMode,
  WatchEvent,
} from "../types";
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
import { normalizeServerUrl } from "../api/client";
import { openWatch, type WatchHandle, type WatchHandlers } from "../api/watch";
import { loadJson, persistClient, PERSIST_KEY } from "../lib/persist";
import { uid } from "../lib/utils";

interface PersistedClient {
  servers: StoredServer[];
  currentServerId: string;
  theme: ThemeMode;
  settings: SettingsPrefs;
}

function defaultServerUrl(): string {
  const { protocol, hostname, port, origin } = window.location;
  // Vite 开发服务固定 127.0.0.1:37458，后端默认 127.0.0.1:37459；生产由后端同源托管
  if (port === "37458") return "http://127.0.0.1:37459";
  if (protocol === "http:" || protocol === "https:") return origin;
  return "http://127.0.0.1:37459";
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
  const watches = new Map<string, WatchHandle>();
  const lastSeq = new Map<string, number>();
  let started = false;

  const persist = () => {
    persistClient(get());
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

  const watchHandlers = (serverId: string): WatchHandlers => ({
    onEvent: (event) => {
      if (typeof event.seq === "number") {
        lastSeq.set(serverId, Math.max(lastSeq.get(serverId) ?? 0, event.seq));
      }
      handleWatchEvent(serverId, event);
    },
    onResync: () => {
      watches.get(serverId)?.setSince(0);
      lastSeq.delete(serverId);
      void resyncServer(serverId);
    },
    onOnline: (online) => {
      set((s) => {
        const srv = findServer(s, serverId);
        if (srv) srv.online = online;
      });
    },
  });

  const resyncServer = async (serverId: string) => {
    const server = findServer(get(), serverId);
    if (!server) return;
    let summaries: BotSummary[];
    try {
      summaries = await api.listBots(serverRef(server));
    } catch {
      set((s) => {
        const srv = findServer(s, serverId);
        if (srv) srv.online = false;
      });
      return;
    }
    set((s) => {
      const srv = findServer(s, serverId);
      if (!srv) return;
      srv.online = true;
      mergeServerBots(srv, summaries);
    });
    const current = get();
    const srv = findServer(current, serverId);
    if (!srv) return;
    const botId = srv.id === current.currentServerId ? srv.active : "";
    if (!botId) return;
    await get().loadMessages(botId);
    const bot = findBot(get(), serverId, botId);
    if (!bot) return;
    if (bot.providersLoaded) await get().loadProviders(botId);
    else void get().loadProviders(botId);
    if (bot.skillsLoaded) await get().loadSkills(botId);
    if (bot.memoryLoaded) await get().loadMemory(botId);
    if (bot.routinesLoaded) await get().loadRoutines(botId);
    if (bot.inheritanceLoaded) await get().loadInheritance(botId);
    if (bot.defs.soul !== undefined) await get().loadDefinition(botId, "soul");
    if (bot.defs.rules !== undefined) await get().loadDefinition(botId, "rules");
  };

  const connectServer = async (serverId: string) => {
    const server = findServer(get(), serverId);
    if (!server) return;
    const ref = serverRef(server);
    let summaries: BotSummary[];
    try {
      await api.checkHealth(ref);
      summaries = await api.listBots(ref);
    } catch {
      watches.get(serverId)?.close();
      watches.delete(serverId);
      set((s) => {
        const srv = findServer(s, serverId);
        if (srv) srv.online = false;
      });
      return;
    }
    set((s) => {
      const srv = findServer(s, serverId);
      if (!srv) return;
      srv.online = true;
      mergeServerBots(srv, summaries);
    });
    watches.get(serverId)?.close();
    const handle = openWatch(ref, lastSeq.get(serverId) ?? 0, watchHandlers(serverId));
    watches.set(serverId, handle);
    const current = get();
    const srv = findServer(current, serverId);
    if (!srv) return;
    if (srv.id === current.currentServerId && srv.active) {
      const botId = srv.active;
      void get().loadProviders(botId);
      const bot = findBot(get(), serverId, botId);
      if (bot && !bot.messagesLoaded) void get().loadMessages(botId);
    }
  };

  const bootstrap = async () => {
    if (started) return;
    started = true;
    const stored = loadJson<PersistedClient>(PERSIST_KEY, {
      servers: [],
      currentServerId: "",
      theme: "dark",
      settings: get().settings,
    });
    const servers: StoredServer[] = stored.servers.length
      ? stored.servers
      : [{ id: uid(), name: "本机服务", url: defaultServerUrl(), secret: "" }];
    set((s) => {
      s.theme = stored.theme || "dark";
      s.settings = { ...s.settings, ...(stored.settings || {}) };
      s.servers = servers.map((server) => ({
        ...server,
        online: undefined,
        active: "",
        bots: [],
      }));
      s.currentServerId =
        servers.find((server) => server.id === stored.currentServerId)?.id ||
        servers[0].id;
    });
    await Promise.all(servers.map((server) => connectServer(server.id)));
    const current = get();
    const server =
      findServer(current, current.currentServerId) || current.servers[0];
    if (!server) return;
    const startup = current.settings.startup;
    const target =
      (startup && server.bots.find((bot) => bot.id === startup)?.id) ||
      server.active ||
      server.bots[0]?.id ||
      "";
    if (target) get().selectBot(target);
  };

  return {
    bootstrap,
    connectServer,
    resyncServer,
    saveServer: (
      serverId: string | undefined,
      fields: { name: string; url: string; secret?: string },
    ) => {
      const url = normalizeServerUrl(fields.url);
      const name = fields.name.trim() || url || "服务器";
      const secret = fields.secret?.trim() || undefined;
      let targetId = serverId;
      if (serverId) {
        set((s) => {
          const srv = findServer(s, serverId);
          if (!srv) return;
          srv.name = name;
          srv.url = url;
          srv.secret = secret;
        });
        watches.get(serverId)?.close();
        watches.delete(serverId);
        lastSeq.delete(serverId);
      } else {
        targetId = uid();
        set((s) => {
          s.servers.push({
            id: targetId!,
            name,
            url,
            secret,
            online: false,
            active: "",
            bots: [],
          });
          if (!s.currentServerId) s.currentServerId = targetId!;
        });
      }
      persist();
      get().closeModal();
      if (targetId) void connectServer(targetId);
    },
    deleteServer: (serverId: string) => {
      watches.get(serverId)?.close();
      watches.delete(serverId);
      lastSeq.delete(serverId);
      set((s) => {
        const index = s.servers.findIndex((server) => server.id === serverId);
        if (index < 0) return;
        s.servers.splice(index, 1);
        if (s.currentServerId === serverId) {
          s.currentServerId = s.servers[0]?.id || "";
          s.panelPath = [];
        }
      });
      persist();
      get().closeModal();
    },
    moveServer: (serverId: string, direction: -1 | 1) => {
      set((s) => {
        const index = s.servers.findIndex((server) => server.id === serverId);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= s.servers.length) return;
        const [item] = s.servers.splice(index, 1);
        s.servers.splice(target, 0, item);
      });
      persist();
    },
    updatePrefs: (patch: Partial<SettingsPrefs>) => {
      set((s) => {
        Object.assign(s.settings, patch);
      });
      persist();
    },
  };
}

export type ServerActions = ReturnType<typeof createServerActions>;
