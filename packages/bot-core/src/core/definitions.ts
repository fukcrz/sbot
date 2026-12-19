/** 定义文件与记忆/Skill/Routine/心跳的读取 */
import fs from "node:fs";
import path from "node:path";
import type { Heartbeat, MemoryFileView, RoutineView, SkillView } from "@sbot/protocol";
import { writeBotJson } from "../botData.ts";
import { RULES_KEY, SOUL_KEY } from "../inherit.ts";
import { badRequest, conflict, isFile, notFound, resolveInside, writeTextFileAtomic } from "../util.ts";
import type { Core } from "./types.ts";
import { normalizeRel, isCoreMemory } from "./shared.ts";

export function createDefinitions(core: Core) {
  return {
    async getDefinition(botId: string, key: "soul" | "rules"): Promise<{ key: "soul" | "rules"; content: string }> {
      if (key !== "soul" && key !== "rules") throw badRequest(`未知定义项：${key}`);
      core.readBot(botId);
      const file = path.join(core.botDirOf(botId), key === "soul" ? "SOUL.md" : "AGENTS.md");
      const content = isFile(file) ? fs.readFileSync(file, "utf8") : "";
      return { key, content };
    },

    async saveDefinition(botId: string, key: "soul" | "rules", content: string): Promise<void> {
      if (key !== "soul" && key !== "rules") throw badRequest(`未知定义项：${key}`);
      if (typeof content !== "string") throw badRequest("content 必须是字符串");
      await core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const fileName = key === "soul" ? "SOUL.md" : "AGENTS.md";
        writeTextFileAtomic(path.join(core.botDirOf(botId), fileName), content);
        if (core.markOverride(bot, key === "soul" ? SOUL_KEY : RULES_KEY)) writeBotJson(core.botDirOf(botId), bot);
        core.emitDefinition(botId, key);
        core.emitDefinition(botId, "inheritance");
        core.emitBotUpdated(botId);
        await core.syncDescendantsUnlocked(botId);
      });
    },

    async listMemory(botId: string): Promise<MemoryFileView[]> {
      core.readBot(botId);
      return core.memoryViews(botId);
    },

    validateMemoryName(input: string): string {
      const name = normalizeRel(input);
      if (name === "") throw badRequest("文件名不能为空", "invalid_path");
      if (name.includes("\0")) throw badRequest("文件名包含非法字符", "invalid_path");
      if (path.isAbsolute(name) || /^[a-zA-Z]:/.test(name) || name.startsWith("/")) throw badRequest("只接受相对路径", "invalid_path");
      const parts = name.split("/");
      if (parts.some((part) => part === "" || part === "." || part === "..")) throw badRequest("文件名不合法", "invalid_path");
      if (!name.endsWith(".md")) throw badRequest("记忆文件必须以 .md 结尾", "invalid_path");
      return name;
    },

    memoryAbs(botId: string, name: string): string {
      return resolveInside(path.join(core.botDirOf(botId), "memory"), name);
    },

    async saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]> {
      return core.withDefsLock(async () => {
        core.readBot(botId);
        const name = core.validateMemoryName(input.name);
        if (typeof input.content !== "string") throw badRequest("content 必须是字符串");
        const target = core.memoryAbs(botId, name);
        if (input.oldName !== undefined) {
          const oldName = core.validateMemoryName(input.oldName);
          if (oldName !== name) {
            if (isCoreMemory(oldName)) throw badRequest("核心记忆不能改名", "core_memory");
            const source = core.memoryAbs(botId, oldName);
            if (!isFile(source)) throw notFound(`记忆文件不存在：${oldName}`);
            if (fs.existsSync(target)) throw conflict(`目标文件已存在：${name}`);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.renameSync(source, target);
          }
        }
        writeTextFileAtomic(target, input.content);
        core.emitDefinition(botId, "memory");
        core.emitBotUpdated(botId);
        return core.memoryViews(botId);
      });
    },

    async deleteMemory(botId: string, name: string): Promise<MemoryFileView[]> {
      return core.withDefsLock(async () => {
        core.readBot(botId);
        const normalized = core.validateMemoryName(name);
        if (isCoreMemory(normalized)) throw badRequest("核心记忆不能删除", "core_memory");
        const abs = core.memoryAbs(botId, normalized);
        if (!isFile(abs)) throw notFound(`记忆文件不存在：${normalized}`);
        fs.unlinkSync(abs);
        core.emitDefinition(botId, "memory");
        core.emitBotUpdated(botId);
        return core.memoryViews(botId);
      });
    },

    async listSkills(botId: string): Promise<SkillView[]> {
      core.readBot(botId);
      return core.skillViews(botId);
    },

    async listRoutines(botId: string): Promise<RoutineView[]> {
      return core.routineViews(core.readBot(botId));
    },

    async getHeartbeat(botId: string): Promise<Heartbeat> {
      return { ...core.readBot(botId).heartbeat };
    },
  };
}
