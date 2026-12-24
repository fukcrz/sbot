import type { LoginAction, ProviderAuthMethod, ProviderView } from "../types";
import type { ModelFields, ProviderDraft, ProviderEditFields } from "./types";
import type { BotEnv } from "./botContext";
import { findBot, mergeSummary, removeProviderFromBot, serverRef } from "./helpers";
import * as api from "../api/client";

/** 供应商与模型（全部作用于当前选中的 Bot） */
export function createProviderActions(env: BotEnv) {
  const { set, fail, ctx, replaceProvider } = env;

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
        replaceProvider(c.serverId, c.bot.id, provider);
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
      try {
        await api.deleteProvider(serverRef(c.server), c.bot.id, providerId);
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) removeProviderFromBot(bot, providerId);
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

    providerLogin: async (
      providerId: string,
      action: LoginAction,
      code?: string,
    ): Promise<boolean> => {
      const c = ctx();
      if (!c) return false;
      try {
        const trimmed = code?.trim();
        const provider = await api.providerLogin(
          serverRef(c.server),
          c.bot.id,
          providerId,
          action,
          trimmed ? { code: trimmed } : undefined,
        );
        replaceProvider(c.serverId, c.bot.id, provider);
        return true;
      } catch (error) {
        fail(error);
        return false;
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
          ? await api.updateProviderModel(serverRef(c.server), c.bot.id, providerId, modelId, {
              ...fields,
              id: modelId,
            })
          : await api.addProviderModel(serverRef(c.server), c.bot.id, providerId, fields);
        replaceProvider(c.serverId, c.bot.id, provider);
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
