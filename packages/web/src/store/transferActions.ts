import type { BotEnv } from "./botContext";
import { findBot, findServer, locateBot, serverRef } from "./helpers";
import * as api from "../api/client";

/** 继承关系草稿、覆盖恢复与 Bot 定义导入导出 */
export function createTransferActions(env: BotEnv) {
  const { set, get, fail, ctx, itemKey, refreshSummary } = env;

  const emptyExportDraft = () => ({ deselected: [] as string[], includeKey: false });

  return {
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
        if (draft && draft.parentId === parentId) draft.links = items.map((item) => item.key);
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
        const view = await api.saveInheritance(serverRef(c.server), c.bot.id, {
          parentId: draft.parentId,
          links: draft.links,
        });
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
            bot.defs = {};
          }
          delete s.inheritDrafts[c.bot.id];
          for (const key of Object.keys(s.definitionItems)) {
            if (key.endsWith(`:${c.bot.id}`)) delete s.definitionItems[key];
          }
        });
        await Promise.all([get().loadProviders(c.bot.id), get().loadSkills(c.bot.id)]);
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
        const view = await api.resetInheritanceItem(serverRef(c.server), c.bot.id, key);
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
        const draft = s.exportDrafts[botId] || emptyExportDraft();
        draft.deselected = deselected;
        s.exportDrafts[botId] = draft;
      }),

    setExportIncludeKey: (botId: string, includeKey: boolean) =>
      set((s) => {
        const draft = s.exportDrafts[botId] || emptyExportDraft();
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
        const definition = await api.exportBot(serverRef(sourceServer), sourceBotId, {
          includeKey: true,
        });
        const sourceBot = findBot(get(), sourceServerId, sourceBotId);
        const result = await api.importDefinition(serverRef(c.server), c.bot.id, {
          definition,
          keys,
          ...(sourceBot
            ? { applyModel: { modelRef: sourceBot.modelRef, thinking: sourceBot.thinking } }
            : {}),
        });
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (!bot) return;
          bot.providers = result.providers;
          bot.providersLoaded = true;
          bot.skills = result.skills;
          bot.skillsLoaded = true;
          bot.defs = {};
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
      const draft = get().exportDrafts[botId] || emptyExportDraft();
      const items = await get().getTransferItems(located.serverId, botId);
      if (items.length === 0) return; // 拉取定义项失败，已由 getTransferItems 提示
      const deselected = new Set(draft.deselected);
      const keys = items.map((item) => item.key).filter((key) => !deselected.has(key));
      try {
        const definition = await api.exportBot(serverRef(located.server), botId, {
          includeKey: draft.includeKey,
          keys,
        });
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
