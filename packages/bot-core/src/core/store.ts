/** Bot 存储访问：目录、读写 bot.json、runtime 句柄 */
import fs from "node:fs";
import path from "node:path";
import { type BotRuntime } from "@sbot/runtime";
import { botDirOf as makeBotDir, readBotJson, writeBotJson, type StoredBot } from "../botData.ts";
import { conflict, errMessage, logJson, notFound } from "../util.ts";
import type { Core } from "./types.ts";

export function createStore(core: Core) {
  return {
    assertActive(botId: string): StoredBot {
      const bot = core.readBot(botId);
      if (bot.archivedAt) throw conflict("Bot 已归档，仅可查看历史或恢复", "bot_archived");
      return bot;
    },

    botDirOf(botId: string): string {
      return makeBotDir(core.dataDir, botId);
    },

    readBot(botId: string): StoredBot {
      const bot = readBotJson(core.botDirOf(botId));
      if (!bot || !bot.id) throw notFound(`Bot 不存在：${botId}`, "bot_not_found");
      return bot;
    },

    readBotOrNull(botId: string): StoredBot | null {
      try {
        return core.readBot(botId);
      } catch (error) {
        if ((error as { code?: string }).code !== "bot_not_found") {
          logJson("warn", "core.read_bot_failed", { botId, error: errMessage(error) });
        }
        return null;
      }
    },

    saveBot(botId: string, bot: StoredBot): void {
      writeBotJson(core.botDirOf(botId), bot);
    },

    runtimeOf(botId: string): BotRuntime {
      const handle = core.handles.get(botId);
      if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
      return handle.runtime;
    },

    allBotIds(): string[] {
      const botsRoot = path.join(core.dataDir, "bots");
      if (!fs.existsSync(botsRoot)) return [];
      return fs
        .readdirSync(botsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    },
  };
}
