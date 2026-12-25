import type { UsageRange, UsageSourceFilter } from "../types";
import type { PanelKey } from "./types";
import type { BotEnv } from "./botContext";
import { findBot, findServer, locateBot, serverRef } from "./helpers";
import { transferItems } from "../lib/inherit";
import * as api from "../api/client";

/** 按需加载的面板数据与定义项列表 */
export function createLoaderActions(env: BotEnv) {
  const { set, get, fail, ctx, itemKey } = env;

  return {
    ensurePanelData: async (panelKey: PanelKey | string, botId: string): Promise<void> => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, serverId } = located;
      switch (panelKey) {
        case "rules":
          if (bot.defs.rules === undefined) await get().loadDefinition(botId, "rules");
          break;
        case "home":
          void get().loadCompactionStatus(botId);
          if (!bot.providersLoaded) await get().loadProviders(botId);
          break;
        case "models":
        case "provider":
        case "usage":
          if (!bot.providersLoaded) await get().loadProviders(botId);
          break;
        case "memory":
          if (!bot.memoryLoaded) await get().loadMemory(botId);
          break;
        case "skills":
        case "skillFiles":
          if (!bot.skillsLoaded) await get().loadSkills(botId);
          break;
        case "routines":
          if (!bot.routinesLoaded) await get().loadRoutines(botId);
          break;
        case "inherit": {
          if (!bot.inheritanceLoaded) await get().loadInheritance(botId);
          const parentId = bot.parentId || bot.inheritance?.parentId || "";
          if (parentId) await get().getTransferItems(serverId, parentId);
          break;
        }
        case "transfer":
          await get().getTransferItems(serverId, botId);
          break;
        case "compaction":
          if (!bot.compactionStatus) await get().loadCompactionStatus(botId);
          break;
        case "questionTimeout":
          break;
      }
    },

    getTransferItems: async (serverId: string, botId: string) => {
      const key = itemKey(serverId, botId);
      const cached = get().definitionItems[key];
      if (cached) return cached;
      const server = findServer(get(), serverId);
      if (!server) return [];
      try {
        const [providers, skills] = await Promise.all([
          api.listProviders(serverRef(server), botId),
          api.listSkills(serverRef(server), botId),
        ]);
        const items = transferItems({ providers, skills });
        set((s) => {
          s.definitionItems[key] = items;
          const bot = findBot(s, serverId, botId);
          if (bot) {
            bot.providers = providers;
            bot.providersLoaded = true;
            bot.skills = skills;
            bot.skillsLoaded = true;
          }
        });
        return items;
      } catch (error) {
        fail(error);
        return [];
      }
    },

    loadDefinition: async (botId: string, key: "rules") => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const result = await api.getDefinition(serverRef(located.server), botId, key);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) bot.defs[key] = result.content;
        });
      } catch (error) {
        fail(error);
      }
    },

    loadProviders: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const providers = await api.listProviders(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            bot.providers = providers;
            bot.providersLoaded = true;
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    loadSkills: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const skills = await api.listSkills(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            bot.skills = skills;
            bot.skillsLoaded = true;
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    loadMemory: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const memory = await api.listMemory(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            bot.memory = memory;
            bot.memoryLoaded = true;
            bot.counts = { ...bot.counts, memory: memory.length };
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    loadRoutines: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const routines = await api.listRoutines(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            bot.routines = routines;
            bot.routinesLoaded = true;
            bot.counts = { ...bot.counts, routines: routines.length };
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    loadInheritance: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const view = await api.getInheritance(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (!bot) return;
          bot.inheritance = view;
          bot.inheritanceLoaded = true;
          bot.parentId = view.parentId;
          bot.links = view.links;
        });
        if (view.parentId) void get().getTransferItems(located.serverId, view.parentId);
      } catch (error) {
        fail(error);
      }
    },

    loadUsage: async (botId: string, range: UsageRange, source: UsageSourceFilter = "all", provider = "") => {
      const located = locateBot(get(), botId);
      if (!located) return;
      set((s) => {
        const bot = findBot(s, located.serverId, botId);
        if (bot) bot.usageLoading = true;
      });
      try {
        const data = await api.queryUsage(serverRef(located.server), botId, range, source, provider);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          // 期间切换了范围、来源或供应商：丢弃旧响应，避免把界面改回旧筛选
          if (!bot || (bot.usageRange !== undefined && bot.usageRange !== range)) return;
          if (bot.usageSource !== undefined && bot.usageSource !== source) return;
          if (bot.usageProvider !== undefined && bot.usageProvider !== provider) return;
          bot.usage = { range, data };
          bot.usageRange = range;
          bot.usageSource = source;
          bot.usageProvider = provider;
          bot.usageLoading = false;
        });
      } catch (error) {
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) bot.usageLoading = false;
        });
        fail(error);
      }
    },

    updateBotUsageRange: (range: UsageRange) => {
      const c = ctx();
      if (!c) return;
      set((s) => {
        const bot = findBot(s, c.serverId, c.bot.id);
        if (bot) bot.usageRange = range;
        s.panelPath = ["usage"];
      });
    },

    updateBotUsageSource: (source: UsageSourceFilter) => {
      const c = ctx();
      if (!c) return;
      set((s) => {
        const bot = findBot(s, c.serverId, c.bot.id);
        if (bot) bot.usageSource = source;
        s.panelPath = ["usage"];
      });
    },

    updateBotUsageProvider: (provider: string) => {
      const c = ctx();
      if (!c) return;
      set((s) => {
        const bot = findBot(s, c.serverId, c.bot.id);
        if (bot) bot.usageProvider = provider;
        s.panelPath = ["usage"];
      });
    },
  };
}
