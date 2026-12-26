/** Bot 资料与增删 */
import fs from "node:fs";
import type { BotSummary, CreateBotRequest, UpdateBotProfileRequest } from "@sbot/protocol";
import { defaultBot, initBotFiles, SHAPES, writeBotJson, type StoredBot } from "../botData.ts";
import { badRequest, conflict, errMessage, logJson, newId } from "../util.ts";
import { decodeBotArchive } from "./archive.ts";
import type { Core } from "./types.ts";

export function createBots(core: Core) {
  /** 新建 Bot 目录初始化后的共同收尾：写定义、打开运行时、算指纹、广播 */
  const openNewBot = async (botId: string, dir: string, bot: StoredBot): Promise<BotSummary> => {
    writeBotJson(dir, bot);
    try {
      await core.openBot(botId);
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    // 初始化可继承项指纹（无子 Bot，不会产生通知）
    await core.notifyInheritChangeUnlocked(botId);
    const updated = core.readBot(botId);
    const summary = core.summaryOf(updated);
    core.bus.emit({ type: "bot.created", bot: summary });
    core.emitDefinition(botId, "inheritance");
    return summary;
  };

  return {
    listBots(includeArchived = false): BotSummary[] {
      return core.allBotIds()
        .map((id) => core.readBotOrNull(id))
        .filter((bot): bot is StoredBot => !!bot && (includeArchived || !bot.archivedAt))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((bot) => core.summaryOf(bot));
    },

    getBot(botId: string): BotSummary {
      return core.summaryOf(core.readBot(botId));
    },

    validateBotBase(input: { name?: string; color?: string; shape?: string }): void {
      if (input.name !== undefined && input.name.trim() === "") throw badRequest("Bot 名称不能为空");
      if (input.color !== undefined && (typeof input.color !== "string" || input.color.trim() === "")) throw badRequest("颜色不能为空");
      if (input.shape !== undefined && !(SHAPES as readonly string[]).includes(input.shape)) throw badRequest(`不支持的外观：${input.shape}`);
    },

    async createBot(req: CreateBotRequest): Promise<BotSummary> {
      return core.withDefsLock(async () => {
        const name = (req.name ?? "").trim();
        if (name === "") throw badRequest("Bot 名称不能为空");
        core.validateBotBase({ color: req.color, shape: req.shape });
        const mode = req.mode ?? "blank";
        if (!["blank", "copy", "inherit"].includes(mode)) throw badRequest(`不支持的创建方式：${String(mode)}`);
        const botId = newId("bot_");
        const dir = core.botDirOf(botId);
        let bot = defaultBot(botId, { name, role: req.role ?? "", color: req.color, shape: req.shape });
        let source: StoredBot | null = null;
        let selectedKeys: string[] = [];
        if (mode === "copy" || mode === "inherit") {
          if (!req.sourceBotId) throw badRequest("缺少来源 Bot", "source_required");
          source = core.readBot(req.sourceBotId);
          if (mode === "inherit" && source.archivedAt) throw conflict("不能新继承已归档的 Bot", "parent_archived");
          const sourceKeys = core.inheritKeysOf(source);
          selectedKeys = req.selectedKeys && req.selectedKeys.length > 0 ? req.selectedKeys.filter((key) => sourceKeys.includes(key)) : sourceKeys;
        }
        initBotFiles(dir);
        if (mode === "copy" || mode === "inherit") {
          core.copySelectedDefinition(source!.id, source!, botId, bot, selectedKeys);
          bot.thinking = source!.thinking;
          bot.modelRef = source!.modelRef && core.findModel(bot, source!.modelRef) ? source!.modelRef : "";
          if (mode === "inherit") {
            bot.parentId = source!.id;
            bot.links = [...selectedKeys];
          }
        }
        return openNewBot(botId, dir, bot);
      });
    },

    /** 从 `.sbot.zip` 压缩包创建新 Bot：按选中项写入规则、记忆、供应商与 Skill */
    async createBotFromArchive(req: {
      name: string;
      role: string;
      color: string;
      shape: string;
      archive: Buffer;
      keys: string[];
    }): Promise<BotSummary> {
      return core.withDefsLock(async () => {
        const name = (req.name ?? "").trim();
        if (name === "") throw badRequest("Bot 名称不能为空");
        core.validateBotBase({ color: req.color, shape: req.shape });
        const archive = decodeBotArchive(req.archive);
        const botId = newId("bot_");
        const dir = core.botDirOf(botId);
        const bot = defaultBot(botId, { name, role: req.role ?? "", color: req.color, shape: req.shape as StoredBot["shape"] });
        initBotFiles(dir);
        core.applyImportArchive(botId, bot, archive, req.keys);
        return openNewBot(botId, dir, bot);
      });
    },

    async updateBotProfile(botId: string, req: UpdateBotProfileRequest): Promise<BotSummary> {
      return core.withDefsLock(async () => {
        core.validateBotBase({ name: req.name, color: req.color, shape: req.shape });
        const bot = core.assertActive(botId);
        if (req.name !== undefined) bot.name = req.name.trim();
        if (req.role !== undefined) bot.role = req.role;
        if (req.color !== undefined) bot.color = req.color.trim();
        if (req.shape !== undefined) bot.shape = req.shape;
        writeBotJson(core.botDirOf(botId), bot);
        core.emitBotUpdated(botId);
        return core.summaryOf(core.readBot(botId));
      });
    },

    async deleteBot(botId: string): Promise<void> {
      await core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        if (bot.archivedAt) throw conflict("请先恢复 Bot 再删除", "bot_archived");
        const deletedName = bot.name;
        const deletedId = bot.id;
        for (const otherId of core.allBotIds()) {
          if (otherId === botId) continue;
          const other = core.readBotOrNull(otherId);
          if (!other || other.parentId !== botId) continue;
          // 归档子 Bot 不可写：保留原样，父不存在时由继承视图按“父已不存在”展示。
          if (other.archivedAt) continue;
          other.parentId = "";
          other.links = [];
          writeBotJson(core.botDirOf(otherId), other);
          core.emitDefinition(otherId, "inheritance");
          core.emitBotUpdated(otherId);
          await core.notifyInheritanceEndedUnlocked(otherId, deletedId, deletedName, "parent_deleted");
        }
        const handle = core.handles.get(botId);
        if (handle) {
          try {
            await handle.runtime.close();
          } catch (error) {
            logJson("error", "core.close_bot_failed", { botId, error: errMessage(error) });
          }
          core.handles.delete(botId);
        }
        core.lastMessages.delete(botId);
        fs.rmSync(core.botDirOf(botId), { recursive: true, force: true });
        core.bus.emit({ type: "bot.deleted", botId });
        logJson("info", "core.bot_deleted", { botId });
      });
    },
  };
}
