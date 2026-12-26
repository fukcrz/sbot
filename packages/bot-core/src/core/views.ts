/** 视图与事件：BotSummary、Provider/Skill/Memory/Routine 视图与广播 */
import fs from "node:fs";
import path from "node:path";
import { type RuntimeProviderInput } from "@sbot/runtime";
import type { BotSummary, MemoryFileView, ProviderView, RoutineView, SkillView } from "@sbot/protocol";
import { type StoredBot, type StoredProvider, compactionOf, questionTimeoutOf } from "../botData.ts";
import type { DefinitionScope } from "../host.ts";
import { parseSkillMeta } from "../skillMeta.ts";
import { errMessage, isDirectory, isFile, listFilesRecursive, logJson } from "../util.ts";
import { providerBaseFields, inputModalitiesOf } from "./providerFields.ts";
import type { Core } from "./types.ts";

export function createViews(core: Core) {
  return {
    skillDirsOf(botId: string): Array<{ id: string; dir: string }> {
      return core.findSkillDirs(path.join(core.botDirOf(botId), "skills"));
    },

    findSkillDirs(root: string): Array<{ id: string; dir: string }> {
      const out: Array<{ id: string; dir: string }> = [];
      if (!isDirectory(root)) return out;
      // Skill 目录可以是符号链接/目录联接（与其它工具共享同一份），Dirent.isDirectory() 对它们返回 false
      const isDirEntry = (entry: fs.Dirent, full: string): boolean =>
        entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(full));
      const walk = (dir: string, rel: string, depth: number): void => {
        if (depth > 4) return;
        if (isFile(path.join(dir, "SKILL.md"))) {
          out.push({ id: rel, dir });
          return;
        }
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (error) {
          logJson("warn", "core.skill_scan_failed", { dir, error: errMessage(error) });
          return;
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (!isDirEntry(entry, full) || entry.name.startsWith(".")) continue;
          walk(full, rel ? `${rel}/${entry.name}` : entry.name, depth + 1);
        }
      };
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const full = path.join(root, entry.name);
        if (!isDirEntry(entry, full) || entry.name.startsWith(".")) continue;
        walk(full, entry.name, 0);
      }
      return out.sort((a, b) => a.id.localeCompare(b.id));
    },

    skillMeta(dir: string, id: string): { id: string; name: string; description: string } {
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
      } catch (error) {
        logJson("warn", "core.skill_meta_read_failed", { id, error: errMessage(error) });
        return { id, name: id, description: "" };
      }
      return parseSkillMeta(text, id);
    },

    memoryNames(botId: string): string[] {
      return listFilesRecursive(path.join(core.botDirOf(botId), "memory"))
        .filter((file) => file.endsWith(".md"))
        .sort();
    },

    memoryViews(botId: string): MemoryFileView[] {
      const dir = path.join(core.botDirOf(botId), "memory");
      return core.memoryNames(botId).map((name) => ({
        name,
        content: fs.readFileSync(path.join(dir, ...name.split("/")), "utf8"),
      }));
    },

    routineViews(bot: StoredBot): RoutineView[] {
      return bot.routines.map((routine) => ({
        id: routine.id,
        name: routine.name,
        schedule: routine.schedule,
        prompt: routine.prompt,
        enabled: routine.enabled,
        lastRun: routine.lastRun,
        nextRun: routine.nextRun,
      }));
    },

    listRoutineViews(botId: string): RoutineView[] {
      return core.routineViews(core.readBot(botId));
    },

    providerLoginOf(
      botId: string,
      providerId: string,
    ): { loginState: ProviderView["loginState"]; loginHint?: ProviderView["loginHint"]; loginRevision: number } {
      const handle = core.handles.get(botId);
      if (!handle?.runtime) return { loginState: "idle", loginRevision: 0 };
      try {
        return handle.runtime.getProviderLogin(providerId);
      } catch (error) {
        logJson("warn", "core.provider_login_failed", { botId, providerId, error: errMessage(error) });
        return { loginState: "idle", loginRevision: 0 };
      }
    },

    providerView(bot: StoredBot, provider: StoredProvider): ProviderView {
      const login =
        provider.authMethod === "oauth"
          ? core.providerLoginOf(bot.id, provider.id)
          : { loginState: "idle" as const, loginRevision: 0 };
      return {
        ...providerBaseFields(provider),
        hasApiKey: provider.apiKey.trim().length > 0,
        loginState: login.loginState,
        ...(login.loginHint ? { loginHint: login.loginHint } : {}),
        loginRevision: login.loginRevision,
        models: provider.models.map((model) => ({ ...model, inputModalities: inputModalitiesOf(model) })),
      };
    },

    async providerViews(botId: string): Promise<ProviderView[]> {
      const bot = core.readBot(botId);
      return bot.providers.map((provider) => core.providerView(bot, provider));
    },

    async skillViews(botId: string): Promise<SkillView[]> {
      return core.skillDirsOf(botId).map(({ id, dir }) => {
        const meta = core.skillMeta(dir, id);
        const files: Record<string, string> = {};
        for (const rel of listFilesRecursive(dir)) {
          const abs = path.join(dir, ...rel.split("/"));
          const buffer = fs.readFileSync(abs);
          const isBinary = buffer.includes(0);
          files[rel] = isBinary ? `（二进制文件，${buffer.length} 字节）` : buffer.toString("utf8");
        }
        return { id, name: meta.name, description: meta.description, files };
      });
    },

    toRuntimeProviders(bot: StoredBot): RuntimeProviderInput[] {
      return bot.providers.map((provider) => ({
        ...providerBaseFields(provider),
        apiKey: provider.apiKey,
        models: provider.models,
      }));
    },

    summaryOf(bot: StoredBot): BotSummary {
      const handle = core.handles.get(bot.id);
      let status: BotSummary["status"] = "idle";
      let workers = 0;
      if (handle?.runtime) {
        try {
          const value = handle.runtime.getStatus();
          status = value.status;
          workers = value.workers;
        } catch (error) {
          logJson("warn", "core.bot_status_failed", { botId: bot.id, error: errMessage(error) });
        }
      }
      const models = bot.providers.reduce((count, provider) => count + provider.models.length, 0);
      const parent = bot.parentId ? core.readBotOrNull(bot.parentId) : null;
      const hasArchivedChild = core.allBotIds().some((id) => {
        if (id === bot.id) return false;
        const other = core.readBotOrNull(id);
        return !!other?.archivedAt && other.parentId === bot.id;
      });
      const archivedRelation: BotSummary["archivedRelation"] = parent?.archivedAt ? "parent" : hasArchivedChild ? "child" : undefined;
      const inheritPending = !!parent && bot.links.some((key) => (parent.stamps ?? {})[key] !== (bot.stamps ?? {})[key]);
      return {
        id: bot.id,
        name: bot.name,
        role: bot.role ?? "",
        color: bot.color,
        shape: bot.shape,
        status,
        workers,
        modelRef: bot.modelRef,
        thinking: bot.thinking,
        parentId: bot.parentId,
        links: [...bot.links],
        ...(bot.archivedAt ? { archivedAt: bot.archivedAt } : {}),
        ...(archivedRelation ? { archivedRelation } : {}),
        ...(inheritPending ? { inheritPending } : {}),
        compaction: compactionOf(bot),
        questionTimeout: questionTimeoutOf(bot),
        counts: {
          memory: core.memoryNames(bot.id).length,
          skills: core.skillDirsOf(bot.id).length,
          routines: bot.routines.length,
          models,
        },
        lastMessage: core.lastMessages.get(bot.id),
      };
    },

    emitBotUpdated(botId: string): void {
      const bot = core.readBotOrNull(botId);
      if (!bot) return;
      try {
        core.bus.emit({ type: "bot.updated", bot: core.summaryOf(bot) });
      } catch (error) {
        logJson("warn", "core.emit_bot_updated_failed", { botId, error: errMessage(error) });
      }
    },

    emitDefinition(botId: string, scope: DefinitionScope): void {
      core.bus.emit({ type: "definition.changed", botId, scope });
    },

    emitRoutines(botId: string): void {
      const bot = core.readBotOrNull(botId);
      if (!bot) return;
      core.bus.emit({ type: "routine.updated", botId, routines: core.routineViews(bot) });
    },
  };
}
