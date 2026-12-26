import type { BotSummary, ThinkingLevel } from "../types";
import type { ProfileFields } from "./types";
import type { BotEnv } from "./botContext";
import { findBot, findServer, locateBot, mergeSummary, newBot, serverRef } from "./helpers";
import { removeBotFromServer } from "./serverState";
import * as api from "../api/client";
import { uid } from "../lib/utils";

/** Bot 的创建、资料、删除、定义文件与记忆文件 */
export function createBotProfileActions(env: BotEnv) {
  const { set, get, fail, ctx } = env;

  /** 新建 Bot 成功后的客户端登记：入列表、切到该 Bot、关弹窗 */
  const registerCreatedBot = (serverId: string, summary: BotSummary): BotSummary => {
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
  };

  return {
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
        return registerCreatedBot(serverId, summary);
      } catch (error) {
        fail(error);
        return undefined;
      }
    },

    createBotFromArchiveOnServer: async (
      serverId: string,
      input: Parameters<typeof api.createBotFromArchive>[1],
    ): Promise<BotSummary | undefined> => {
      const server = findServer(get(), serverId);
      if (!server) {
        get().showToast("请选择服务器");
        return undefined;
      }
      try {
        const summary = await api.createBotFromArchive(serverRef(server), input);
        return registerCreatedBot(serverId, summary);
      } catch (error) {
        fail(error);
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

    archiveBot: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const summary = await api.archiveBot(serverRef(located.server), botId);
        let nextId = "";
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) {
            mergeSummary(bot, summary);
            bot.unread = false;
            bot.draft = "";
          }
          delete s.inheritDrafts[botId];
          delete s.exportDrafts[botId];
          const srv = findServer(s, located.serverId);
          if (srv && srv.active === botId) {
            nextId = srv.bots.find((item) => !item.archivedAt)?.id || "";
            srv.active = nextId;
            if (s.currentServerId === located.serverId) s.panelPath = [];
          }
        });
        if (nextId) get().selectBot(nextId);
      } catch (error) {
        fail(error);
      }
    },

    restoreBot: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const summary = await api.restoreBot(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) mergeSummary(bot, summary);
        });
        get().selectBot(botId);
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
        if (srv) nextId = removeBotFromServer(srv, botId);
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

    saveDefinition: async (key: "rules", value: string) => {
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

    saveQuestionTimeout: async (minutes: number) => {
      const c = ctx();
      if (!c) return;
      try {
        const questionTimeout = await api.saveQuestionTimeout(
          serverRef(c.server),
          c.bot.id,
          { minutes },
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) bot.questionTimeout = questionTimeout;
        });
        get().showToast("已保存");
      } catch (error) {
        fail(error);
      }
    },

    saveCompaction: async (botTokens: number, workerTokens: number) => {
      const c = ctx();
      if (!c) return;
      try {
        const compaction = await api.saveCompaction(
          serverRef(c.server),
          c.bot.id,
          { botTokens, workerTokens },
        );
        set((s) => {
          const bot = findBot(s, c.serverId, c.bot.id);
          if (bot) bot.compaction = compaction;
        });
        get().showToast("已保存");
      } catch (error) {
        fail(error);
      }
    },

    loadCompactionStatus: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      try {
        const status = await api.getCompactionStatus(serverRef(located.server), botId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (bot) bot.compactionStatus = status;
        });
      } catch (error) {
        fail(error);
      }
    },

    runCompaction: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const requestId = located.bot.compactionRequestId ?? uid();
      set((s) => {
        const bot = findBot(s, located.serverId, botId);
        if (bot) bot.compactionRequestId = requestId;
      });
      try {
        const result = await api.runCompaction(serverRef(located.server), botId, requestId);
        set((s) => {
          const bot = findBot(s, located.serverId, botId);
          if (!bot) return;
          bot.compactionStatus = result.status;
          const settled = result.operation.state !== "running" && result.operation.state !== "awaiting_apply";
          if (settled || result.merged) bot.compactionRequestId = undefined;
        });
      } catch (error) {
        // 网络或服务失败：保留 requestId，重试沿用同一个，避免重复压缩
        fail(error);
      }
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
          ...(originalPath && originalPath !== nextPath ? { oldName: originalPath } : {}),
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

    setSkillId: (id: string | null) => {
      set((s) => {
        s.skillId = id;
      });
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
  };
}
