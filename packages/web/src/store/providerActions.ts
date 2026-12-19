import type { ProviderAuthMethod, ProviderView } from "../types";
import type { ModelFields, ProviderDraft, ProviderEditFields } from "./types";
import type { BotEnv, LoginAction } from "./botContext";
import { findBot, mergeSummary, serverRef } from "./helpers";
import * as api from "../api/client";

/** 供应商、模型与登录流程（全部作用于当前选中的 Bot） */
export function createProviderActions(env: BotEnv) {
  const { set, get, fail, ctx, replaceProvider, applyLoginResult } = env;

  const runLoginAction = async (
    providerId: string,
    action: LoginAction,
    body?: { code?: string },
  ) => {
    const c = ctx();
    if (!c) return;
    try {
      const result = await api.providerLogin(
        serverRef(c.server),
        c.bot.id,
        providerId,
        action,
        body,
      );
      applyLoginResult(c.serverId, c.bot.id, providerId, action, result);
    } catch (error) {
      fail(error);
    }
  };

  return {
    saveProvider: async (fields: ProviderDraft): Promise<ProviderView | undefined> => {
      const c = ctx();
      if (!c) return undefined;
      try {
        const provider = await api.createProvider(serverRef(c.server), c.bot.id, fields);
        set((s) => {
          s.providerId = provider.id;
          s.modal = null;
        });
        await get().loadProviders(c.bot.id);
        return provider;
      } catch (error) {
        fail(error);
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
            if (bot.modelRef.startsWith("model:") && modelIds.has(bot.modelRef.slice(6)))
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

    startProviderLogin: (providerId: string) => runLoginAction(providerId, "start"),

    finishProviderLogin: (providerId: string, code?: string) =>
      runLoginAction(providerId, "finish", code?.trim() ? { code: code.trim() } : undefined),

    cancelProviderLogin: (providerId: string) => runLoginAction(providerId, "cancel"),

    logoutProvider: (providerId: string) => runLoginAction(providerId, "logout"),

    saveProviderModel: async (
      providerId: string,
      modelId: string | undefined,
      fields: ModelFields,
    ): Promise<boolean> => {
      const c = ctx();
      if (!c) return false;
      try {
        const provider = modelId
          ? await api.updateProviderModel(serverRef(c.server), c.bot.id, providerId, modelId, {
              ...fields,
              id: modelId,
            })
          : await api.addProviderModel(serverRef(c.server), c.bot.id, providerId, fields);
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
        const summary = await api.setBotModel(serverRef(c.server), c.bot.id, { modelRef: ref });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) mergeSummary(bot, summary);
          s.modal = null;
        });
      } catch (error) {
        fail(error);
      }
    },
  };
}
