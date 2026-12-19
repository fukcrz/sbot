/** 继承、定义导出与导入、子级同步 */
import fs from "node:fs";
import path from "node:path";
import type { BotDefinitionExport, ImportDefinitionRequest, ImportDefinitionResult, InheritanceView, ProviderDefinition, SaveInheritanceRequest } from "@sbot/protocol";
import { readBotJson, writeBotJson, type StoredBot, type StoredProvider } from "../botData.ts";
import type { DefinitionScope } from "../host.ts";
import { inheritItemsOf, providerKey, RULES_KEY, skillKey, SOUL_KEY } from "../inherit.ts";
import { badRequest, copyDirRecursive, ensureDir, isFile, listFilesRecursive, logJson, notFound, resolveInside, writeTextFileAtomic } from "../util.ts";
import type { Core } from "./types.ts";
import { normalizeRel, jsonEqual, dirsEqual } from "./shared.ts";
import { cloneProvider, mergeProviderInto, providerFromDefinition, providerToDefinition } from "./providerFields.ts";

/** 导出/导入时二进制 Skill 文件的编码前缀；纯文本文件原样保存 */
const BASE64_PREFIX = "base64:";

/** 读取 Skill 目录下全部文件用于导出：二进制文件编码为 base64 */
function readSkillFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const rel of listFilesRecursive(dir)) {
    const buffer = fs.readFileSync(path.join(dir, ...rel.split("/")));
    files[rel] = buffer.includes(0) ? `${BASE64_PREFIX}${buffer.toString("base64")}` : buffer.toString("utf8");
  }
  return files;
}

/** 先解析并校验 Skill 内全部文件路径，再统一落盘 */
function planSkillFiles(skillDir: string, files: Record<string, string>): Array<{ file: string; content: string }> {
  return Object.entries(files).map(([rel, content]) => ({ file: resolveInside(skillDir, rel), content: String(content) }));
}

function writeSkillFiles(plan: Array<{ file: string; content: string }>): void {
  for (const { file, content } of plan) {
    if (content.startsWith(BASE64_PREFIX)) {
      ensureDir(path.dirname(file));
      fs.writeFileSync(file, Buffer.from(content.slice(BASE64_PREFIX.length), "base64"));
    } else {
      writeTextFileAtomic(file, content);
    }
  }
}

export function createInheritance(core: Core) {
  return {
    inheritKeysOf(bot: StoredBot): string[] {
      const skills = core.skillDirsOf(bot.id)
        .map(({ id, dir }) => ({ id, name: core.skillMeta(dir, id).name }));
      return inheritItemsOf(bot.providers, skills).map((item) => item.key);
    },

    canBeParent(botId: string, candidateId: string): boolean {
      if (candidateId === botId) return false;
      let cursor: StoredBot | null = core.readBotOrNull(candidateId);
      const seen = new Set<string>();
      while (cursor) {
        if (cursor.id === botId) return false;
        if (seen.has(cursor.id)) return false;
        seen.add(cursor.id);
        cursor = cursor.parentId ? core.readBotOrNull(cursor.parentId) : null;
      }
      return true;
    },

    async applyRuntimeAfterDefinitionChange(botId: string, changed: ReadonlySet<string>): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
      const bot = core.readBot(botId);
      if (changed.has("providers") || changed.has("models")) {
        handle.runtime.updateProviders(core.toRuntimeProviders(bot));
        await handle.runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
      }
    },

    /** 把父级当前定义按未覆盖的 links 同步到该 Bot；返回发生变化的 scope 集合 */
    async reconcileChildUnlocked(childId: string): Promise<Set<DefinitionScope>> {
      const changed = new Set<DefinitionScope>();
      const childDir = core.botDirOf(childId);
      const child = readBotJson(childDir);
      if (!child || !child.id || !child.parentId) return changed;
      const parentDir = core.botDirOf(child.parentId);
      const parent = readBotJson(parentDir);
      if (!parent || !parent.id) return changed;
      let childDirty = false;
      for (const key of [...child.links]) {
        if (child.overrides.includes(key)) continue;
        if (key === SOUL_KEY || key === RULES_KEY) {
          const fileName = key === SOUL_KEY ? "SOUL.md" : "AGENTS.md";
          const parentFile = path.join(parentDir, fileName);
          if (!isFile(parentFile)) continue;
          const parentText = fs.readFileSync(parentFile, "utf8");
          const childFile = path.join(childDir, fileName);
          const childText = isFile(childFile) ? fs.readFileSync(childFile, "utf8") : "";
          if (childText !== parentText) {
            writeTextFileAtomic(childFile, parentText);
            changed.add(key === SOUL_KEY ? "soul" : "rules");
          }
        } else if (key.startsWith("providers:")) {
          const providerId = key.slice("providers:".length);
          const parentProvider = parent.providers.find((item) => item.id === providerId);
          const index = child.providers.findIndex((item) => item.id === providerId);
          if (!parentProvider) {
            if (index >= 0) {
              child.providers.splice(index, 1);
              childDirty = true;
              changed.add("providers");
              if (child.modelRef && !core.findModel(child, child.modelRef)) {
                child.modelRef = "";
                changed.add("models");
              }
            }
            continue;
          }
          const clone = cloneProvider(parentProvider);
          if (index < 0) {
            child.providers.push(clone);
            childDirty = true;
            changed.add("providers");
          } else if (!jsonEqual(child.providers[index], clone)) {
            child.providers[index] = clone;
            childDirty = true;
            changed.add("providers");
          }
          if (child.modelRef && !core.findModel(child, child.modelRef)) {
            child.modelRef = "";
            childDirty = true;
            changed.add("models");
          }
        } else if (key.startsWith("skills:")) {
          const skillId = key.slice("skills:".length);
          const parentSkillDir = path.join(parentDir, "skills", ...skillId.split("/"));
          const childSkillDir = path.join(childDir, "skills", ...skillId.split("/"));
          const parentHasSkill = isFile(path.join(parentSkillDir, "SKILL.md"));
          if (!parentHasSkill) {
            if (fs.existsSync(childSkillDir)) {
              fs.rmSync(childSkillDir, { recursive: true, force: true });
              changed.add("skills");
            }
            continue;
          }
          if (!dirsEqual(parentSkillDir, childSkillDir)) {
            fs.rmSync(childSkillDir, { recursive: true, force: true });
            copyDirRecursive(parentSkillDir, childSkillDir);
            changed.add("skills");
          }
        }
      }
      const prunedOverrides = child.overrides.filter((key) => child.links.includes(key));
      if (prunedOverrides.length !== child.overrides.length) {
        child.overrides = prunedOverrides;
        childDirty = true;
      }
      if (childDirty) writeBotJson(childDir, child);
      return changed;
    },

    /** 沿继承链向下逐级同步（不含自身） */
    async syncDescendantsUnlocked(botId: string): Promise<void> {
      const children = core.allBotIds().filter((id) => {
        const bot = core.readBotOrNull(id);
        return !!bot && bot.parentId === botId;
      });
      for (const childId of children) {
        const changed = await core.reconcileChildUnlocked(childId);
        if (changed.size > 0) {
          await core.applyRuntimeAfterDefinitionChange(childId, changed);
          for (const scope of changed) core.emitDefinition(childId, scope);
          core.emitBotUpdated(childId);
        }
        await core.syncDescendantsUnlocked(childId);
      }
    },

    inheritanceViewOf(bot: StoredBot): InheritanceView {
      const parent = bot.parentId ? core.readBotOrNull(bot.parentId) : null;
      const items = parent
        ? inheritItemsOf(
            parent.providers,
            core.skillDirsOf(parent.id).map(({ id, dir }) => ({ id, name: core.skillMeta(dir, id).name })),
          ).map((item) => ({ key: item.key, label: item.label, overridden: bot.overrides.includes(item.key) }))
        : [];
      const candidates = core.allBotIds()
        .filter((id) => id !== bot.id && core.canBeParent(bot.id, id))
        .map((id) => core.readBotOrNull(id))
        .filter((item): item is StoredBot => !!item)
        .map((item) => ({ id: item.id, name: item.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { parentId: bot.parentId, links: [...bot.links], overrides: [...bot.overrides], candidates, items };
    },

    async getInheritance(botId: string): Promise<InheritanceView> {
      return core.inheritanceViewOf(core.readBot(botId));
    },

    async saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView> {
      return core.withDefsLock(async () => {
        const dir = core.botDirOf(botId);
        const bot = core.readBot(botId);
        const parentId = (req.parentId ?? "").trim();
        if (parentId === botId) throw badRequest("不能继承自己", "cycle");
        if (parentId === "") {
          bot.parentId = "";
          bot.links = [];
          bot.overrides = [];
          writeBotJson(dir, bot);
          core.emitDefinition(botId, "inheritance");
          core.emitBotUpdated(botId);
          return core.inheritanceViewOf(core.readBot(botId));
        }
        const parent = core.readBotOrNull(parentId);
        if (!parent) throw notFound(`父 Bot 不存在：${parentId}`, "parent_not_found");
        if (!core.canBeParent(botId, parentId)) throw badRequest("继承链不能成环", "cycle");
        const parentKeys = core.inheritKeysOf(parent);
        const links = Array.from(new Set((req.links ?? []).filter((key) => parentKeys.includes(key))));
        const parentChanged = bot.parentId !== parentId;
        bot.parentId = parentId;
        bot.links = links;
        bot.overrides = parentChanged ? [] : bot.overrides.filter((key) => links.includes(key));
        writeBotJson(dir, bot);
        const changed = await core.reconcileChildUnlocked(botId);
        await core.applyRuntimeAfterDefinitionChange(botId, changed);
        for (const scope of changed) core.emitDefinition(botId, scope);
        core.emitDefinition(botId, "inheritance");
        core.emitBotUpdated(botId);
        await core.syncDescendantsUnlocked(botId);
        return core.inheritanceViewOf(core.readBot(botId));
      });
    },

    async resetInheritanceItem(botId: string, key: string): Promise<InheritanceView> {
      return core.withDefsLock(async () => {
        const dir = core.botDirOf(botId);
        const bot = core.readBot(botId);
        if (!bot.links.includes(key)) throw badRequest("该项未处于继承中", "not_inherited");
        const changed = new Set<DefinitionScope>();
        if (bot.overrides.includes(key)) {
          bot.overrides = bot.overrides.filter((item) => item !== key);
          writeBotJson(dir, bot);
          for (const scope of await core.reconcileChildUnlocked(botId)) changed.add(scope);
          await core.applyRuntimeAfterDefinitionChange(botId, changed);
        }
        for (const scope of changed) core.emitDefinition(botId, scope);
        core.emitDefinition(botId, "inheritance");
        core.emitBotUpdated(botId);
        await core.syncDescendantsUnlocked(botId);
        return core.inheritanceViewOf(core.readBot(botId));
      });
    },

    markOverride(bot: StoredBot, key: string): boolean {
      if (!bot.links.includes(key)) return false;
      if (bot.overrides.includes(key)) return false;
      bot.overrides.push(key);
      return true;
    },

    skillIdForPath(botId: string, relPath: string): string | undefined {
      const rest = relPath.slice("skills/".length);
      const ids = core.skillDirsOf(botId).map((item) => item.id);
      let best: string | undefined;
      for (const id of ids) {
        if (rest.startsWith(`${id}/`) && (!best || id.length > best.length)) best = id;
      }
      if (best) return best;
      const first = rest.split("/")[0];
      return first || undefined;
    },

    async afterDefinitionFileChange(botId: string, relPath: string): Promise<void> {
      await core.withDefsLock(async () => {
        const normalized = normalizeRel(relPath);
        const bot = core.readBot(botId);
        let key: string | undefined;
        let scope: DefinitionScope = "memory";
        if (normalized === "SOUL.md") {
          key = SOUL_KEY;
          scope = "soul";
        } else if (normalized === "AGENTS.md") {
          key = RULES_KEY;
          scope = "rules";
        } else if (normalized.startsWith("skills/")) {
          scope = "skills";
          const skillId = core.skillIdForPath(botId, normalized);
          if (skillId) key = skillKey(skillId);
        }
        if (key && core.markOverride(bot, key)) writeBotJson(core.botDirOf(botId), bot);
        core.emitDefinition(botId, scope);
        await core.syncDescendantsUnlocked(botId);
        core.emitBotUpdated(botId);
      });
    },

    copySelectedDefinition(
      sourceId: string,
      source: StoredBot,
      destId: string,
      dest: StoredBot,
      keys: string[],
      keepApiKey: boolean,
    ): void {
      const destDir = core.botDirOf(destId);
      const sourceDir = core.botDirOf(sourceId);
      for (const key of keys) {
        if (key === SOUL_KEY || key === RULES_KEY) {
          const fileName = key === SOUL_KEY ? "SOUL.md" : "AGENTS.md";
          const sourceFile = path.join(sourceDir, fileName);
          if (isFile(sourceFile)) writeTextFileAtomic(path.join(destDir, fileName), fs.readFileSync(sourceFile, "utf8"));
        } else if (key.startsWith("providers:")) {
          const providerId = key.slice("providers:".length);
          const provider = source.providers.find((item) => item.id === providerId);
          if (!provider) continue;
          const clone = cloneProvider(provider);
          if (!keepApiKey) clone.apiKey = "";
          dest.providers = dest.providers.filter((item) => item.id !== clone.id);
          dest.providers.push(clone);
        } else if (key.startsWith("skills:")) {
          const skillId = key.slice("skills:".length);
          const sourceSkill = path.join(sourceDir, "skills", ...skillId.split("/"));
          if (!isFile(path.join(sourceSkill, "SKILL.md"))) continue;
          const destSkill = path.join(destDir, "skills", ...skillId.split("/"));
          fs.rmSync(destSkill, { recursive: true, force: true });
          copyDirRecursive(sourceSkill, destSkill);
        }
      }
    },

    applyImportDefinition(destId: string, dest: StoredBot, definition: BotDefinitionExport): void {
      if (!definition || definition.format !== "sbot-bot-definition") throw badRequest("导入内容不是 Bot 定义", "invalid_definition");
      if (definition.version !== 1) throw badRequest(`不支持的导出版本：${String(definition.version)}`, "invalid_definition");
      const destDir = core.botDirOf(destId);
      const skillsRoot = path.join(destDir, "skills");
      // 先校验并解析全部内容，再落盘，避免中途失败留下半写状态
      const providers = (definition.providers ?? []).map((raw) => core.storedProviderOf(raw));
      const skillPlans = (definition.skills ?? [])
        .filter((skill) => skill && typeof skill.id === "string" && skill.id.trim() !== "")
        .map((skill) => planSkillFiles(resolveInside(skillsRoot, skill.id), skill.files ?? {}));
      writeTextFileAtomic(path.join(destDir, "SOUL.md"), definition.soul ?? "");
      writeTextFileAtomic(path.join(destDir, "AGENTS.md"), definition.rules ?? "");
      dest.providers = providers;
      ensureDir(skillsRoot);
      for (const plan of skillPlans) writeSkillFiles(plan);
    },

    async exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<BotDefinitionExport> {
      const bot = core.readBot(botId);
      const allKeys = core.inheritKeysOf(bot);
      const keys = options.keys && options.keys.length > 0 ? options.keys.filter((key) => allKeys.includes(key)) : allKeys;
      const def = await core.definitionItemsOf(botId, keys, options.includeKey === true);
      return {
        format: "sbot-bot-definition",
        version: 1,
        name: bot.name,
        role: bot.role,
        color: bot.color,
        shape: bot.shape,
        soul: def.soul,
        rules: def.rules,
        providers: def.providers,
        skills: def.skills,
        memory: [],
      };
    },

    async importDefinition(botId: string, req: ImportDefinitionRequest): Promise<ImportDefinitionResult> {
      const definition = req.definition;
      if (!definition || definition.format !== "sbot-bot-definition" || definition.version !== 1) {
        throw badRequest("导入内容不是有效的 Bot 定义", "invalid_definition");
      }
      const wanted = Array.isArray(req.keys) ? req.keys.map((key) => String(key)) : [];
      if (wanted.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
      const keys = wanted;
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const dir = core.botDirOf(botId);
        const imported: string[] = [];
        if (keys.includes(SOUL_KEY) && definition.soul) {
          writeTextFileAtomic(path.join(dir, "SOUL.md"), definition.soul);
          core.markOverride(bot, SOUL_KEY);
          imported.push(SOUL_KEY);
        }
        if (keys.includes(RULES_KEY) && definition.rules) {
          writeTextFileAtomic(path.join(dir, "AGENTS.md"), definition.rules);
          core.markOverride(bot, RULES_KEY);
          imported.push(RULES_KEY);
        }
        for (const raw of definition.providers ?? []) {
          if (!keys.includes(providerKey(raw.id))) continue;
          const provider = core.storedProviderOf(raw);
          // 同名即视为同一供应商：整块用来源配置替换，包括凭据与模型清单
          const sameName = bot.providers.find((item) => item.name === provider.name);
          if (sameName) {
            provider.id = sameName.id;
            mergeProviderInto(sameName, provider);
          } else {
            // 保留来源 id，两个 Bot 从同一来源导入时仍然指向同一个供应商
            bot.providers = bot.providers.filter((item) => item.id !== provider.id);
            bot.providers.push(provider);
          }
          core.markOverride(bot, providerKey(provider.id));
          imported.push(providerKey(provider.id));
        }
        const skillsRoot = path.join(dir, "skills");
        for (const skill of definition.skills ?? []) {
          if (!keys.includes(skillKey(skill.id))) continue;
          const sameName = core.skillDirsOf(botId).find(
            (item) => core.skillMeta(item.dir, item.id).name === skill.name,
          );
          const targetId = sameName ? sameName.id : skill.id;
          const skillDir = resolveInside(skillsRoot, targetId);
          const plan = planSkillFiles(skillDir, skill.files ?? {});
          // 同名 Skill 直接替换，先清空避免残留旧文件
          fs.rmSync(skillDir, { recursive: true, force: true });
          writeSkillFiles(plan);
          core.markOverride(bot, skillKey(targetId));
          imported.push(skillKey(targetId));
        }
        if (req.applyModel) {
          bot.modelRef = req.applyModel.modelRef && core.findModel(bot, req.applyModel.modelRef) ? req.applyModel.modelRef : "";
          bot.thinking = req.applyModel.thinking;
        }
        writeBotJson(dir, bot);
        await core.afterProvidersChangedUnlocked(botId);
        if (imported.includes(SOUL_KEY)) core.emitDefinition(botId, "soul");
        if (imported.includes(RULES_KEY)) core.emitDefinition(botId, "rules");
        if ((definition.skills ?? []).length > 0) core.emitDefinition(botId, "skills");
        core.emitDefinition(botId, "inheritance");
        logJson("info", "core.import_definition", { botId, keys: imported });
        const updated = core.readBot(botId);
        return {
          imported,
          providers: updated.providers.map((provider) => core.providerView(updated, provider)),
          skills: await core.skillViews(botId),
        };
      });
    },

    /** 按 keys 读取定义内容；includeKey=false 时清空供应商 API Key */
    async definitionItemsOf(
      botId: string,
      keys: string[],
      includeKey: boolean,
    ): Promise<Pick<BotDefinitionExport, "soul" | "rules" | "providers" | "skills">> {
      const bot = core.readBot(botId);
      const dir = core.botDirOf(botId);
      const readFile = (fileName: string): string => {
        const file = path.join(dir, fileName);
        return isFile(file) ? fs.readFileSync(file, "utf8") : "";
      };
      const skills = core
        .skillDirsOf(botId)
        .filter(({ id }) => keys.includes(skillKey(id)))
        .map(({ id, dir }) => {
          const meta = core.skillMeta(dir, id);
          return { id, name: meta.name, description: meta.description, files: readSkillFiles(dir) };
        });
      const providers = bot.providers
        .filter((provider) => keys.includes(providerKey(provider.id)))
        .map((provider) => providerToDefinition(provider, includeKey));
      return {
        soul: keys.includes(SOUL_KEY) ? readFile("SOUL.md") : "",
        rules: keys.includes(RULES_KEY) ? readFile("AGENTS.md") : "",
        providers,
        skills,
      };
    },

    /** 导入的供应商定义 → 存储形状（未提供的字段用既有默认值） */
    storedProviderOf(raw: ProviderDefinition): StoredProvider {
      return providerFromDefinition(raw);
    },
  };
}
