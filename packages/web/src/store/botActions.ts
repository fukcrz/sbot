import type {
  BotSummary,
  ProviderAuthMethod,
  ProviderView,
  ThinkingLevel,
  UsageRange,
} from "../types";
import type {
  PanelKey,
  ProfileFields,
  ProviderDraft,
  ProviderEditFields,
  ModelFields,
  StoreGet,
  StoreSet,
} from "./types";
import {
  currentBot,
  errorText,
  findBot,
  findServer,
  locateBot,
  mergeSummary,
  newBot,
  serverRef,
  shouldToast,
} from "./helpers";
import * as api from "../api/client";
import { transferItems } from "../lib/inherit";

export function createBotActions(set: StoreSet, get: StoreGet) {
  const itemKey = (serverId: string, botId: string) => `${serverId}:${botId}`;

  const fail = (error: unknown) => {
    if (shouldToast(error)) get().showToast(errorText(error));
  };

  const ctx = () => {
    const state = get();
    const bot = currentBot(state);
    if (!bot) return undefined;
    const located = locateBot(state, bot.id);
    if (!located) return undefined;
    return { serverId: located.serverId, server: located.server, bot };
  };

  const replaceProvider = (
    serverId: string,
    botId: string,
    provider: ProviderView,
  ) => {
    set((s) => {
      const bot = findBot(s, serverId, botId);
      if (!bot) return;
      const index = bot.providers.findIndex((p) => p.id === provider.id);
      if (index >= 0) bot.providers[index] = provider;
      else bot.providers.push(provider);
    });
  };

  const refreshSummary = async (serverId: string, botId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    try {
      const summary = await api.getBot(serverRef(located.server), botId);
      set((s) => {
        const bot = findBot(s, serverId, botId);
        if (bot) mergeSummary(bot, summary);
      });
    } catch {
      // 摘要刷新失败保留现有数据
    }
  };

  return {
    ensurePanelData: async (panelKey: PanelKey | string, botId: string): Promise<void> => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, serverId } = located;
      switch (panelKey) {
        case "soul":
          if (bot.defs.soul === undefined)
            await get().loadDefinition(botId, "soul");
          break;
        case "rules":
          if (bot.defs.rules === undefined)
            await get().loadDefinition(botId, "rules");
          break;
        case "home":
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
        case "heartbeat":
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

    createBotOnServer: async (
      serverId: string,
      request: Parameters<typeof api.createBot>[1],
    ): Promise<BotSummary | undefined> => {
      const server = findServer(get(), serverId);
      if (!server) {
        get().showToast("请选择服务器");
        return undefined;
      }
      try {
        const summary = await api.createBot(serverRef(server), request);
        set((s) => {
          const srv = findServer(s, serverId);
          if (!srv) return;
          const existing = srv.bots.find((b) => b.id === summary.id);
          if (existing) mergeSummary(existing, summary);
          else srv.bots.push(newBot(summary));
          srv.active = summary.id;
          s.currentServerId = serverId;
        });
        get().closeModal();
        get().selectBot(summary.id);
        return summary;
      } catch (error) {
        get().showToast(errorText(error));
        return undefined;
      }
    },

    updateProfile: async (botId: string, fields: ProfileFields) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const summary = await api.updateBotProfile(
          serverRef(located.server),
          botId,
          fields,
        );
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) mergeSummary(bot, summary);
        });
      } catch (error) {
        fail(error);
      }
    },

    deleteBot: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        await api.deleteBot(serverRef(located.server), botId);
      } catch (error) {
        fail(error);
        return;
      }
      let nextId = "";
      set((s) => {
        const srv = findServer(s, located.serverId);
        if (srv) {
          const index = srv.bots.findIndex((b) => b.id === botId);
          if (index >= 0) srv.bots.splice(index, 1);
          if (srv.active === botId)
            srv.active =
              srv.bots[Math.min(index, srv.bots.length - 1)]?.id || "";
          nextId = srv.active;
        }
        delete s.inheritDrafts[botId];
        delete s.exportDrafts[botId];
        for (const key of Object.keys(s.definitionItems)) {
          if (key.endsWith(`:${botId}`)) delete s.definitionItems[key];
        }
        s.modal = null;
        s.panelPath = [];
      });
      if (nextId) get().selectBot(nextId);
    },

    saveDefinition: async (key: "soul" | "rules", value: string) => {
      const c = ctx();
      if (!c) return;
      try {
        await api.saveDefinition(serverRef(c.server), c.bot.id, key, value);
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) {
            bot.defs[key] = value;
            s.panelPath.pop();
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    saveProvider: async (fields: ProviderDraft): Promise<ProviderView | undefined> => {
      const c = ctx();
      if (!c) return undefined;
      try {
        const provider = await api.createProvider(
          serverRef(c.server),
          c.bot.id,
          fields,
        );
        set((s) => {
          s.providerId = provider.id;
          s.modal = null;
        });
        await get().loadProviders(c.bot.id);
        return provider;
      } catch (error) {
        get().showToast(errorText(error));
        return undefined;
      }
    },

    fetchProviderModels: async (providerId: string) => {
      const c = ctx();
      if (!c) return [];
      return api.fetchProviderModels(serverRef(c.server), c.bot.id, providerId);
    },

    updateProvider: async (providerId: string, fields: ProviderEditFields) => {
      const c = ctx();
      if (!c) return;
      try {
        const provider = await api.updateProvider(
          serverRef(c.server),
          c.bot.id,
          providerId,
          fields,
        );
        replaceProvider(c.serverId, c.bot.id, provider);
      } catch (error) {
        fail(error);
      }
    },

    deleteProvider: async (providerId: string) => {
      const c = ctx();
      if (!c) return;
      const removed = c.bot.providers.find((p) => p.id === providerId);
      try {
        await api.deleteProvider(serverRef(c.server), c.bot.id, providerId);
        const modelIds = new Set((removed?.models || []).map((m) => m.id));
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) {
            bot.providers = bot.providers.filter((p) => p.id !== providerId);
            if (
              bot.modelRef.startsWith("model:") &&
              modelIds.has(bot.modelRef.slice(6))
            )
              bot.modelRef = "";
          }
          if (s.providerId === providerId) s.providerId = null;
          s.modal = null;
          s.panelPath = s.panelPath.filter((key) => key !== "provider");
        });
      } catch (error) {
        fail(error);
      }
    },

    setProviderAuth: async (providerId: string, method: ProviderAuthMethod) => {
      const c = ctx();
      if (!c) return;
      try {
        const provider = await api.setProviderAuth(
          serverRef(c.server),
          c.bot.id,
          providerId,
          method,
        );
        replaceProvider(c.serverId, c.bot.id, provider);
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot?.loginHints) delete bot.loginHints[providerId];
        });
      } catch (error) {
        fail(error);
      }
    },

    setProviderApiKey: async (providerId: string, apiKey: string) => {
      const c = ctx();
      if (!c) return false;
      try {
        const provider = await api.setProviderApiKey(
          serverRef(c.server),
          c.bot.id,
          providerId,
          apiKey,
        );
        replaceProvider(c.serverId, c.bot.id, provider);
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },

    startProviderLogin: async (providerId: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const result = await api.providerLogin(
          serverRef(c.server),
          c.bot.id,
          providerId,
          "start",
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          const provider = bot.providers.find((p) => p.id === providerId);
          if (provider) provider.loginState = result.loginState;
          if (result.authUrl || result.instructions) {
            bot.loginHints ||= {};
            bot.loginHints[providerId] = {
              providerId,
              botId: c.bot.id,
              authUrl: result.authUrl,
              instructions: result.instructions,
            };
          }
        });
      } catch (error) {
        fail(error);
      }
    },

    finishProviderLogin: async (providerId: string, code?: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const result = await api.providerLogin(
          serverRef(c.server),
          c.bot.id,
          providerId,
          "finish",
          code?.trim() ? { code: code.trim() } : undefined,
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          const provider = bot.providers.find((p) => p.id === providerId);
          if (provider) provider.loginState = result.loginState;
          if (result.loginState !== "waiting" && bot.loginHints)
            delete bot.loginHints[providerId];
        });
      } catch (error) {
        fail(error);
      }
    },

    cancelProviderLogin: async (providerId: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const result = await api.providerLogin(
          serverRef(c.server),
          c.bot.id,
          providerId,
          "cancel",
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          const provider = bot.providers.find((p) => p.id === providerId);
          if (provider) provider.loginState = result.loginState;
          if (bot.loginHints) delete bot.loginHints[providerId];
        });
      } catch (error) {
        fail(error);
      }
    },

    logoutProvider: async (providerId: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const result = await api.providerLogin(
          serverRef(c.server),
          c.bot.id,
          providerId,
          "logout",
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          const provider = bot.providers.find((p) => p.id === providerId);
          if (provider) provider.loginState = result.loginState;
          if (bot.loginHints) delete bot.loginHints[providerId];
        });
      } catch (error) {
        fail(error);
      }
    },

    saveProviderModel: async (
      providerId: string,
      modelId: string | undefined,
      fields: ModelFields,
    ): Promise<boolean> => {
      const c = ctx();
      if (!c) return false;
      try {
        const provider = modelId
          ? await api.updateProviderModel(
              serverRef(c.server),
              c.bot.id,
              providerId,
              modelId,
              { ...fields, id: modelId },
            )
          : await api.addProviderModel(
              serverRef(c.server),
              c.bot.id,
              providerId,
              fields,
            );
        replaceProvider(c.serverId, c.bot.id, provider);
        set((s) => {
          s.modal = null;
        });
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },

    deleteProviderModel: async (providerId: string, modelId: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const provider = await api.deleteProviderModel(
          serverRef(c.server),
          c.bot.id,
          providerId,
          modelId,
        );
        replaceProvider(c.serverId, c.bot.id, provider);
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot && bot.modelRef === `model:${modelId}`) bot.modelRef = "";
          s.modal = null;
        });
      } catch (error) {
        fail(error);
      }
    },

    setBotModelRef: async (ref: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const summary = await api.setBotModel(serverRef(c.server), c.bot.id, {
          modelRef: ref,
        });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) mergeSummary(bot, summary);
          s.modal = null;
        });
      } catch (error) {
        fail(error);
      }
    },

    setBotThinking: async (level: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const summary = await api.setBotModel(serverRef(c.server), c.bot.id, {
          thinking: level as ThinkingLevel,
        });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) mergeSummary(bot, summary);
          s.modal = null;
        });
      } catch (error) {
        fail(error);
      }
    },

    setSkillId: (id: string | null) => {
      set((s) => {
        s.skillId = id;
      });
    },

    saveMemoryFile: async (
      originalPath: string,
      nextPath: string,
      content: string,
    ): Promise<boolean> => {
      const c = ctx();
      if (!c) return false;
      try {
        const memory = await api.saveMemory(serverRef(c.server), c.bot.id, {
          name: nextPath,
          content,
          ...(originalPath && originalPath !== nextPath
            ? { oldName: originalPath }
            : {}),
        });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) {
            bot.memory = memory;
            bot.memoryLoaded = true;
            bot.counts = { ...bot.counts, memory: memory.length };
          }
          s.modal = null;
        });
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },

    deleteMemoryFile: async (path: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const memory = await api.deleteMemory(serverRef(c.server), c.bot.id, path);
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) {
            bot.memory = memory;
            bot.memoryLoaded = true;
            bot.counts = { ...bot.counts, memory: memory.length };
          }
          s.modal = null;
        });
      } catch (error) {
        fail(error);
      }
    },

    saveHeartbeat: async (enabled: boolean, minutes: number) => {
      const c = ctx();
      if (!c) return;
      try {
        const heartbeat = await api.saveHeartbeat(
          serverRef(c.server),
          c.bot.id,
          { enabled, minutes },
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) bot.heartbeat = heartbeat;
        });
        get().showToast("已保存");
      } catch (error) {
        fail(error);
      }
    },

    // ---- loaders ----
    loadDefinition: async (botId: string, key: "soul" | "rules") => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const result = await api.getDefinition(
          serverRef(located.server),
          botId,
          key,
        );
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
        const providers = await api.listProviders(
          serverRef(located.server),
          botId,
        );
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
          bot.overrides = view.overrides;
        });
        if (view.parentId)
          void get().getTransferItems(located.serverId, view.parentId);
      } catch (error) {
        fail(error);
      }
    },

    loadUsage: async (botId: string, range: UsageRange) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      set((s) => {
        const bot = findBot(s, located.serverId, botId);
        if (bot) bot.usageLoading = true;
      });
      try {
        const data = await api.queryUsage(
          serverRef(located.server),
          botId,
          range,
        );
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            bot.usage = { range, data };
            bot.usageRange = range;
            bot.usageLoading = false;
          }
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
      void get().loadUsage(c.bot.id, range);
    },

    // ---- inherit & transfer ----
    setInheritDraftParent: async (parentId: string) => {
      const c = ctx();
      if (!c) return;
      set((s) => {
        s.inheritDrafts[c.bot.id] = { parentId, links: [] };
      });
      if (!parentId) return;
      const items = await get().getTransferItems(c.serverId, parentId);
      set((s) => {
        const draft = s.inheritDrafts[c.bot.id];
        if (draft && draft.parentId === parentId)
          draft.links = items.map((item) => item.key);
      });
    },

    setInheritDraftLinks: (links: string[]) => {
      const c = ctx();
      if (!c) return;
      set((s) => {
        const draft = s.inheritDrafts[c.bot.id] || {
          parentId: c.bot.parentId || "",
          links: [...(c.bot.links || [])],
        };
        draft.links = links;
        s.inheritDrafts[c.bot.id] = draft;
        s.modal = null;
      });
    },

    saveInherit: async () => {
      const c = ctx();
      if (!c) return;
      const draft = get().inheritDrafts[c.bot.id] || {
        parentId: c.bot.parentId || "",
        links: [...(c.bot.links || [])],
      };
      try {
        const view = await api.saveInheritance(
          serverRef(c.server),
          c.bot.id,
          { parentId: draft.parentId, links: draft.links },
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) {
            bot.inheritance = view;
            bot.inheritanceLoaded = true;
            bot.parentId = view.parentId;
            bot.links = view.links;
            bot.overrides = view.overrides;
            bot.providersLoaded = false;
            bot.skillsLoaded = false;
            bot.providers = [];
            bot.skills = [];
          }
          delete s.inheritDrafts[c.bot.id];
          for (const key of Object.keys(s.definitionItems)) {
            if (key.endsWith(`:${c.bot.id}`)) delete s.definitionItems[key];
          }
        });
        await Promise.all([
          get().loadProviders(c.bot.id),
          get().loadSkills(c.bot.id),
        ]);
        void refreshSummary(c.serverId, c.bot.id);
        get().showToast("继承关系已保存");
      } catch (error) {
        fail(error);
      }
    },

    resetOverride: async (key: string) => {
      const c = ctx();
      if (!c) return;
      try {
        const view = await api.resetInheritanceItem(
          serverRef(c.server),
          c.bot.id,
          key,
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          bot.inheritance = view;
          bot.inheritanceLoaded = true;
          bot.parentId = view.parentId;
          bot.links = view.links;
          bot.overrides = view.overrides;
        });
        await Promise.all([
          get().loadProviders(c.bot.id),
          get().loadSkills(c.bot.id),
          c.bot.defs.soul !== undefined
            ? get().loadDefinition(c.bot.id, "soul")
            : Promise.resolve(),
          c.bot.defs.rules !== undefined
            ? get().loadDefinition(c.bot.id, "rules")
            : Promise.resolve(),
        ]);
        void refreshSummary(c.serverId, c.bot.id);
        get().showToast("已恢复继承内容");
      } catch (error) {
        fail(error);
      }
    },

    setExportDeselected: (botId: string, deselected: string[]) =>
      set((s) => {
        const draft = s.exportDrafts[botId] || {
          deselected: [],
          includeKey: false,
        };
        draft.deselected = deselected;
        s.exportDrafts[botId] = draft;
      }),

    setExportIncludeKey: (botId: string, includeKey: boolean) =>
      set((s) => {
        const draft = s.exportDrafts[botId] || {
          deselected: [],
          includeKey: false,
        };
        draft.includeKey = includeKey;
        s.exportDrafts[botId] = draft;
      }),

    importIntoBot: async (sourceServerId: string, sourceBotId: string, keys: string[]) => {
      const c = ctx();
      if (!c) return false;
      if (c.bot.id === sourceBotId && c.serverId === sourceServerId) {
        get().showToast("不能从自身导入");
        return false;
      }
      const sourceServer = findServer(get(), sourceServerId);
      if (!sourceServer) return false;
      if (keys.length === 0) {
        get().showToast("请选择要导入的内容");
        return false;
      }
      try {
        const definition = await api.exportBot(
          serverRef(sourceServer),
          sourceBotId,
          { includeKey: true },
        );
        const sourceBot = findBot(get(), sourceServerId, sourceBotId);
        const result = await api.importDefinition(serverRef(c.server), c.bot.id, {
          definition,
          keys,
          applyModel: {
            modelRef: sourceBot?.modelRef ?? "",
            thinking: sourceBot?.thinking ?? "low",
          },
        });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          bot.providers = result.providers;
          bot.providersLoaded = true;
          bot.skills = result.skills;
          bot.skillsLoaded = true;
          delete s.definitionItems[itemKey(c.serverId, c.bot.id)];
        });
        void get().getTransferItems(c.serverId, c.bot.id);
        void refreshSummary(c.serverId, c.bot.id);
        get().closeModal();
        get().showToast(`已导入 ${result.imported.length} 项`);
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },

    exportBot: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const draft = get().exportDrafts[botId] || {
        deselected: [],
        includeKey: false,
      };
      const items = await get().getTransferItems(located.serverId, botId);
      const deselected = new Set(draft.deselected);
      const keys = items
        .map((item) => item.key)
        .filter((key) => !deselected.has(key));
      try {
        const definition = await api.exportBot(
          serverRef(located.server),
          botId,
          { includeKey: draft.includeKey, keys },
        );
        const blob = new Blob([JSON.stringify(definition, null, 2)], {
          type: "application/json",
        });
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(blob);
        anchor.download = `${definition.name || located.bot.name}.sbot.json`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
        get().showToast("已导出 Bot 定义");
      } catch (error) {
        fail(error);
      }
    },
  };
}
