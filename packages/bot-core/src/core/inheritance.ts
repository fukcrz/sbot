/** 继承：定义指纹、向子 Bot 发同步通知、继承关系读写、导出与导入、并入定义 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BotArchiveManifest, ImportArchiveOptions, ImportDefinitionResult, InheritanceView, ProviderDefinition, SaveInheritanceRequest } from "@sbot/protocol";
import { compactionOf, readBotJson, writeBotJson, type StoredBot, type StoredProvider } from "../botData.ts";
import { inheritItemsOf, MEMORY_KEY, providerKey, RULES_KEY, skillKey, type InheritItem } from "../inherit.ts";
import { badRequest, copyDirRecursive, ensureDir, isDirectory, isFile, listFilesRecursive, logJson, notFound, resolveInside, writeTextFileAtomic } from "../util.ts";
import type { Core } from "./types.ts";
import { cloneProvider, mergeProviderInto, providerFromDefinition, providerToDefinition } from "./providerFields.ts";
import { decodeBotArchive, encodeBotArchive, type BotArchive, type BotArchiveSkill } from "./archive.ts";

/** Bot 私有的继承约定文件：不参与继承复制/导出/指纹计算，由 Bot 自己在记忆里维护 */
const INHERIT_MEMORY_FILE = "继承.md";

function shortHash(input: string): string {
  return createHash("sha1").update(input).digest("hex").slice(0, 16);
}

/** 稳定 JSON：对象键排序，避免属性顺序不同导致指纹误判 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

function dirStamp(dir: string, excludeFile?: string): string {
  if (!isDirectory(dir)) return "absent";
  const parts = listFilesRecursive(dir)
    .filter((rel) => rel !== excludeFile)
    .sort()
    .map((rel) => `${rel}:${createHash("sha1").update(fs.readFileSync(path.join(dir, ...rel.split("/")))).digest("hex")}`);
  return shortHash(parts.join("\n"));
}

function rulesStamp(dir: string): string {
  const file = path.join(dir, "AGENTS.md");
  return shortHash(isFile(file) ? fs.readFileSync(file, "utf8") : "");
}

function providerStamp(provider: StoredProvider): string {
  return shortHash(stableJson(provider));
}

function fallbackLabel(key: string): string {
  if (key === RULES_KEY) return "工作规则 · AGENTS.md";
  if (key === MEMORY_KEY) return "记忆 · memory/";
  if (key.startsWith("providers:")) return `供应商 · ${key.slice("providers:".length)}`;
  if (key.startsWith("skills:")) return `Skill · ${key.slice("skills:".length)}`;
  return key;
}

/** 读取目录下全部文件为原始字节（压缩包按真实文件存放，不做文本/base64 区分） */
function readDirFiles(dir: string, excludeFile?: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  if (!isDirectory(dir)) return files;
  for (const rel of listFilesRecursive(dir)) {
    if (rel === excludeFile) continue;
    files[rel] = new Uint8Array(fs.readFileSync(path.join(dir, ...rel.split("/"))));
  }
  return files;
}

/** 按相对路径把文件字节写入目录（校验路径后统一落盘；跳过继承约定本地文件） */
function writeDirFiles(rootDir: string, files: Record<string, Uint8Array>, keepLocal?: string): void {
  for (const [rel, data] of Object.entries(files)) {
    if (rel === keepLocal) continue;
    const file = resolveInside(rootDir, rel);
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, data);
  }
}

function uniqueKeys(keys: string[]): string[] {
  return Array.from(new Set(keys.filter((key) => key.trim() !== "")));
}

export function createInheritance(core: Core) {
  const itemsOf = (bot: StoredBot): InheritItem[] =>
    inheritItemsOf(
      bot.providers,
      core.skillDirsOf(bot.id).map(({ id, dir }) => ({ id, name: core.skillMeta(dir, id).name })),
    );

  const labelsFor = (parent: StoredBot | null, keys: string[], fallbackBot?: StoredBot): string[] => {
    const items = parent ? itemsOf(parent) : [];
    const fallbackItems = fallbackBot ? itemsOf(fallbackBot) : [];
    return keys.map(
      (key) =>
        items.find((item) => item.key === key)?.label ??
        fallbackItems.find((item) => item.key === key)?.label ??
        fallbackLabel(key),
    );
  };

  const stampsOf = (bot: StoredBot, dir: string): Record<string, string> => {
    const out: Record<string, string> = {};
    out[RULES_KEY] = rulesStamp(dir);
    out[MEMORY_KEY] = dirStamp(path.join(dir, "memory"), INHERIT_MEMORY_FILE);
    for (const provider of bot.providers) out[providerKey(provider.id)] = providerStamp(provider);
    for (const { id, dir: skillDir } of core.findSkillDirs(path.join(dir, "skills"))) {
      out[skillKey(id)] = dirStamp(skillDir);
    }
    return out;
  };

  /** 给目标 Bot 主会话提交一条隐藏的继承同步通知（进入模型上下文带系统事件标记，不投影给用户） */
  const submitNotice = async (
    target: StoredBot,
    parent: StoredBot,
    keys: string[],
    mode: "change" | "sync",
    requestId: string,
    droppedKeys: string[] = [],
  ): Promise<void> => {
    const handle = core.handles.get(target.id);
    if (!handle) {
      logJson("warn", "core.inherit_notify_skipped", { targetId: target.id, parentId: parent.id, reason: "bot_not_open" });
      return;
    }
    const parentDir = core.botDirOf(parent.id);
    const childDir = core.botDirOf(target.id);
    const parentKeys = new Set(itemsOf(parent).map((item) => item.key));
    const missingInParent = keys.filter((key) => !parentKeys.has(key));
    const keyLabels = labelsFor(parent, keys, target);
    const keyList = keys.join("、");
    const intro =
      mode === "change"
        ? `父 Bot「${parent.name}」（id: ${parent.id}，目录：${parentDir}）的定义发生变更：${keyLabels.join("、")}（key：${keyList}）。`
        : keys.length > 0
          ? `需要从父 Bot「${parent.name}」（id: ${parent.id}，目录：${parentDir}）同步以下继承项：${keyLabels.join("、")}（key：${keyList}）。`
          : `与父 Bot「${parent.name}」（id: ${parent.id}，目录：${parentDir}）的继承关系发生变更。`;
    const lines = [
      intro,
      "",
      `你「${target.name}」（id: ${target.id}，目录：${childDir}）当前继承中的项：${labelsFor(parent, target.links, target).join("、") || "（无）"}。`,
    ];
    if (missingInParent.length > 0) {
      lines.push(`父级已不存在的项：${labelsFor(parent, missingInParent, target).join("、")}（key：${missingInParent.join("、")}）。`);
    }
    if (droppedKeys.length > 0) {
      lines.push(`已不再继承的项：${labelsFor(parent, droppedKeys, target).join("、")}（key：${droppedKeys.join("、")}）。`);
    }
    lines.push("", "处理方式：");
    const steps: string[] = [];
    if (keys.length > 0) {
      steps.push(`派一个 Worker 处理上述继承项，任务里说明先读父级目录 ${parentDir} 和你自己的 ${path.join(childDir, "memory", INHERIT_MEMORY_FILE)}。`);
      steps.push(
        `先读自己的 memory/${INHERIT_MEMORY_FILE}（不存在则视为无记录）：只有其中记录了用户明确要求某项保留自身版本、不跟随父级时，才按记录保留并在完成时简短说明；没有记录的项一律照父级当前内容整项同步，不自行改写或发挥。AGENTS.md 整份、memory/（父级文件覆盖同名文件；保留你自己的 memory/${INHERIT_MEMORY_FILE}，不复制父级的同名文件）、Skill 整目录、供应商整份（含 API Key 与模型清单）同步到自己；可直接读父目录的 AGENTS.md、memory/、skills/、bot.json（providers 含真实 API Key），写到自己的目录并通过 bot_config_update 更新供应商与模型（供应商与模型保留原 id；自己还没有这个 id 时可带 id 新建）。`,
      );
      if (missingInParent.length > 0) {
        steps.push(`父级已不存在的项（${missingInParent.join("、")}）删除自己对应项；若 memory/${INHERIT_MEMORY_FILE} 记录了用户要求保留，则保留为本地项。`);
      }
    }
    if (droppedKeys.length > 0) {
      steps.push(`已不再继承的项（${droppedKeys.join("、")}）保留为你自己的本地项，或按用户要求处理；无需再与父级比较。`);
    }
    steps.push(`改完调用 bot_reload({ botId: "${target.id}", scopes: ["identity", "memory", "skills", "providers", "models"] })。`);
    steps.push(
      `用户明确要求保留某项差异、不跟随父级，或对继承关系有处理要求时，安排 Worker 把要求记入自己的 memory/${INHERIT_MEMORY_FILE}（本 Bot 私有，不参与继承同步与导出，之后以该记录为准）；用户取消要求时同步改回。`,
    );
    steps.push("处理顺利时不要向用户输出任何消息；失败或与用户明确要求冲突时，用 ask_user 简短说明并询问。");
    for (let i = 0; i < steps.length; i += 1) lines.push(`${i + 1}. ${steps[i]}`);
    const text = lines.join("\n");
    try {
      await handle.runtime.submitInput({
        text,
        visible: false,
        from: "bot",
        internalLabel: `继承更新 · 父 Bot「${parent.name}」`,
        requestId,
      });
      logJson("info", "core.inherit_notified", { targetId: target.id, parentId: parent.id, keys, droppedKeys, mode });
    } catch (error) {
      logJson("error", "core.inherit_notify_failed", { targetId: target.id, parentId: parent.id, keys, mode, error: String(error) });
    }
  };

  return {
    inheritKeysOf(bot: StoredBot): string[] {
      return itemsOf(bot).map((item) => item.key);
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
        await handle.runtime.configureCompaction(compactionOf(bot));
      }
    },

    /** 重算本 Bot 可继承项指纹；有变化时更新 bot.json 并通知命中 links 的直接子 Bot 自行同步 */
    async notifyInheritChangeUnlocked(botId: string): Promise<void> {
      const bot = core.readBot(botId);
      const dir = core.botDirOf(botId);
      const previous = bot.stamps ?? {};
      const next = stampsOf(bot, dir);
      const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
      const changed = [...keys].filter((key) => previous[key] !== next[key]);
      const stampsChanged = keys.size !== Object.keys(previous).length || changed.length > 0;
      if (stampsChanged) {
        bot.stamps = next;
        writeBotJson(dir, bot);
      }
      if (changed.length === 0) return;
      for (const otherId of core.allBotIds()) {
        if (otherId === botId) continue;
        const child = core.readBotOrNull(otherId);
        if (!child || child.parentId !== botId) continue;
        // 归档子 Bot 保留原继承关系与 links，不同步、不修剪；恢复后由用户手动触发同步。
        if (child.archivedAt) continue;
        const related = changed.filter((key) => child.links.includes(key));
        if (related.length === 0) continue;
        // 父级已消失的项从 links 移除（仍通过本次通知告知子 Bot 删除或按记忆保留）
        const missing = related.filter((key) => !Object.hasOwn(next, key));
        if (missing.length > 0) {
          child.links = child.links.filter((key) => !missing.includes(key));
          writeBotJson(core.botDirOf(otherId), child);
          core.emitDefinition(otherId, "inheritance");
        }
        const fingerprint = shortHash(related.map((key) => `${key}=${next[key] ?? ""}`).join("|"));
        await submitNotice(child, bot, related, "change", `inherit:${botId}:${otherId}:${fingerprint}:${randomUUID().slice(0, 8)}`);
      }
    },

    /** 给目标 Bot 发一条「从父级同步这些项」的内部通知；droppedKeys 为不再继承的旧项 */
    async notifyInheritSyncUnlocked(targetId: string, parentId: string, keys: string[], droppedKeys: string[] = []): Promise<void> {
      const target = core.readBotOrNull(targetId);
      const parent = core.readBotOrNull(parentId);
      if (!target || !parent) return;
      if (target.archivedAt) return;
      const wanted = uniqueKeys(keys).filter((key) => target.links.includes(key));
      const dropped = uniqueKeys(droppedKeys);
      if (wanted.length === 0 && dropped.length === 0) return;
      await submitNotice(
        target,
        parent,
        wanted,
        "sync",
        `inherit-sync:${parentId}:${targetId}:${Date.now()}:${randomUUID().slice(0, 8)}`,
        dropped,
      );
    },

    /** 解除继承或删除父级后，告知直接继承者当前定义保留为本地 */
    async notifyInheritanceEndedUnlocked(
      targetId: string,
      parentId: string,
      parentName: string,
      reason: "detached" | "parent_deleted",
    ): Promise<void> {
      const target = core.readBotOrNull(targetId);
      if (!target) return;
      const handle = core.handles.get(target.id);
      if (!handle) {
        logJson("warn", "core.inherit_notify_skipped", { targetId, parentId, reason: "bot_not_open" });
        return;
      }
      const childDir = core.botDirOf(target.id);
      const intro =
        reason === "detached"
          ? `你「${target.name}」（id: ${target.id}，目录：${childDir}）与父 Bot「${parentName}」（id: ${parentId}）的继承关系已解除。`
          : `父 Bot「${parentName}」（id: ${parentId}）已被删除；你「${target.name}」（id: ${target.id}，目录：${childDir}）与它的继承关系也随之解除。`;
      const text = [
        intro,
        "",
        "当前继承中的项已清空；你现有的 AGENTS.md、memory/、skills/ 与供应商/模型定义保留为本地内容，不会自动删除。",
        "",
        "处理方式：",
        `1. 若用户曾对旧继承内容的清理、保留或后续跟随方式有要求，安排 Worker 把要求记入自己的 memory/${INHERIT_MEMORY_FILE}（本 Bot 私有，不参与继承同步与导出）。`,
        "2. 没有需要处理的事项时不要向用户输出；本地保留内容可能与用户预期不一致时，用 ask_user 简短确认。",
      ].join("\n");
      try {
        await handle.runtime.submitInput({
          text,
          visible: false,
          from: "bot",
          internalLabel: "继承变化 · 继承关系已解除",
          requestId: `inherit-ended:${parentId}:${targetId}:${reason}:${Date.now()}:${randomUUID().slice(0, 8)}`,
        });
        logJson("info", "core.inherit_notified", { targetId, parentId, reason });
      } catch (error) {
        logJson("error", "core.inherit_notify_failed", { targetId, parentId, reason, error: String(error) });
      }
    },

    describeInheritance(botId: string): string {
      const bot = core.readBot(botId);
      const lines: string[] = [];
      if (!bot.parentId) {
        lines.push("继承：独立 Bot（无父级）");
      } else {
        const parent = core.readBotOrNull(bot.parentId);
        if (!parent) {
          lines.push(`继承：父 Bot 已不存在（${bot.parentId}）`);
        } else {
          const labels = labelsFor(parent, bot.links);
          lines.push(`继承：父 Bot「${parent.name}」（id: ${parent.id}，目录：${core.botDirOf(parent.id)}）`);
          lines.push(`继承中的项：${labels.length > 0 ? labels.join("、") : "（无）"}`);
        }
      }
      const children = core
        .allBotIds()
        .filter((id) => id !== botId)
        .map((id) => core.readBotOrNull(id))
        .filter((item): item is StoredBot => !!item && item.parentId === botId)
        .map((item) => `「${item.name}」（${item.id}）`);
      lines.push(`直接子 Bot：${children.length > 0 ? children.join("、") : "（无）"}`);
      return lines.join("\n");
    },

    inheritanceViewOf(bot: StoredBot): InheritanceView {
      const parent = bot.parentId ? core.readBotOrNull(bot.parentId) : null;
      const items = parent ? itemsOf(parent).map((item) => ({ key: item.key, label: item.label })) : [];
      const candidates = core.allBotIds()
        .filter((id) => id !== bot.id && core.canBeParent(bot.id, id))
        .map((id) => core.readBotOrNull(id))
        .filter((item): item is StoredBot => !!item && !item.archivedAt)
        .map((item) => ({ id: item.id, name: item.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { parentId: bot.parentId, links: [...bot.links], candidates, items };
    },

    async getInheritance(botId: string): Promise<InheritanceView> {
      return core.inheritanceViewOf(core.readBot(botId));
    },

    async saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView> {
      return core.withDefsLock(async () => {
        const dir = core.botDirOf(botId);
        const bot = core.assertActive(botId);
        const previousParent = bot.parentId;
        const previousLinks = [...bot.links];
        const previousParentBot = previousParent ? core.readBotOrNull(previousParent) : null;
        const parentId = (req.parentId ?? "").trim();
        if (parentId === botId) throw badRequest("不能继承自己", "cycle");
        if (parentId === "") {
          bot.parentId = "";
          bot.links = [];
          writeBotJson(dir, bot);
          core.emitDefinition(botId, "inheritance");
          core.emitBotUpdated(botId);
          if (previousParent) {
            await core.notifyInheritanceEndedUnlocked(botId, previousParent, previousParentBot?.name ?? previousParent, "detached");
          }
          return core.inheritanceViewOf(core.readBot(botId));
        }
        const parent = core.readBotOrNull(parentId);
        if (!parent) throw notFound(`父 Bot 不存在：${parentId}`, "parent_not_found");
        if (parent.archivedAt && previousParent !== parentId) throw badRequest("不能新继承已归档的 Bot", "parent_archived");
        if (!core.canBeParent(botId, parentId)) throw badRequest("继承链不能成环", "cycle");
        const parentKeys = core.inheritKeysOf(parent);
        const links = uniqueKeys(req.links ?? []).filter((key) => parentKeys.includes(key));
        const parentChanged = previousParent !== parentId;
        bot.parentId = parentId;
        bot.links = links;
        writeBotJson(dir, bot);
        core.emitDefinition(botId, "inheritance");
        core.emitBotUpdated(botId);
        // 换父或新增继承项：通知该 Bot 自己派 Worker 按父级当前内容同步；不再继承的旧项只保留本地并告知
        const toSync = parentChanged ? links : links.filter((key) => !previousLinks.includes(key));
        const dropped = previousLinks.filter((key) => !links.includes(key));
        if (toSync.length > 0 || dropped.length > 0) {
          await core.notifyInheritSyncUnlocked(botId, parentId, toSync, dropped);
        }
        return core.inheritanceViewOf(core.readBot(botId));
      });
    },

    /** 用户或接口触发的「从父级同步」：给该 Bot 发一条同步通知，由 Bot 自己执行 */
    async syncInheritance(botId: string, keys?: string[]): Promise<InheritanceView> {
      return core.withDefsLock(async () => {
        const bot = core.assertActive(botId);
        if (!bot.parentId) throw badRequest("该 Bot 没有父级", "no_parent");
        const parent = core.readBotOrNull(bot.parentId);
        if (!parent) throw notFound(`父 Bot 不存在：${bot.parentId}`, "parent_not_found");
        const wanted = keys && keys.length > 0 ? uniqueKeys(keys) : [...bot.links];
        await core.notifyInheritSyncUnlocked(botId, bot.parentId, wanted);
        core.emitDefinition(botId, "inheritance");
        return core.inheritanceViewOf(core.readBot(botId));
      });
    },

    copySelectedDefinition(
      sourceId: string,
      source: StoredBot,
      destId: string,
      dest: StoredBot,
      keys: string[],
    ): void {
      const destDir = core.botDirOf(destId);
      const sourceDir = core.botDirOf(sourceId);
      for (const key of keys) {
        if (key === RULES_KEY) {
          const sourceFile = path.join(sourceDir, "AGENTS.md");
          if (isFile(sourceFile)) writeTextFileAtomic(path.join(destDir, "AGENTS.md"), fs.readFileSync(sourceFile, "utf8"));
        } else if (key === MEMORY_KEY) {
          const sourceMemory = path.join(sourceDir, "memory");
          const destMemory = path.join(destDir, "memory");
          fs.rmSync(destMemory, { recursive: true, force: true });
          ensureDir(destMemory);
          if (isDirectory(sourceMemory)) copyDirRecursive(sourceMemory, destMemory);
          fs.rmSync(path.join(destMemory, INHERIT_MEMORY_FILE), { force: true });
        } else if (key.startsWith("providers:")) {
          const providerId = key.slice("providers:".length);
          const provider = source.providers.find((item) => item.id === providerId);
          if (!provider) continue;
          const clone = cloneProvider(provider);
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

    applyImportArchive(destId: string, dest: StoredBot, archive: BotArchive, keys: string[]): void {
      const allowed = new Set(archive.manifest.keys);
      const active = keys.filter((key) => allowed.has(key));
      const destDir = core.botDirOf(destId);
      const skillsRoot = path.join(destDir, "skills");
      // 先校验并解析全部内容，再落盘，避免中途失败留下半写状态
      const providers = archive.manifest.providers
        .filter((raw) => active.includes(providerKey(raw.id)))
        .map((raw) => core.storedProviderOf(raw));
      const skills: BotArchiveSkill[] = archive.skills.filter((skill) => active.includes(skillKey(skill.id)));
      if (active.includes(RULES_KEY)) writeTextFileAtomic(path.join(destDir, "AGENTS.md"), archive.rules);
      if (active.includes(MEMORY_KEY)) {
        const memoryDir = path.join(destDir, "memory");
        fs.rmSync(memoryDir, { recursive: true, force: true });
        ensureDir(memoryDir);
        writeDirFiles(memoryDir, archive.memory, INHERIT_MEMORY_FILE);
      }
      dest.providers = providers;
      ensureDir(skillsRoot);
      for (const skill of skills) {
        const skillDir = resolveInside(skillsRoot, skill.id);
        fs.rmSync(skillDir, { recursive: true, force: true });
        writeDirFiles(skillDir, skill.files);
      }
    },

    /** 导出为 `.sbot.zip` 字节包：manifest.json + AGENTS.md + memory/ + skills/ 原始文件 */
    async exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<Buffer> {
      const bot = core.readBot(botId);
      const dir = core.botDirOf(botId);
      const allKeys = core.inheritKeysOf(bot);
      const keys = options.keys && options.keys.length > 0 ? options.keys.filter((key) => allKeys.includes(key)) : allKeys;
      const includeRules = keys.includes(RULES_KEY);
      const includeMemory = keys.includes(MEMORY_KEY);
      const skills: BotArchiveSkill[] = core
        .skillDirsOf(botId)
        .filter(({ id }) => keys.includes(skillKey(id)))
        .map(({ id, dir: skillDir }) => ({
          ...core.skillMeta(skillDir, id),
          files: readDirFiles(skillDir),
        }));
      const manifest: BotArchiveManifest = {
        format: "sbot-bot-archive",
        version: 1,
        name: bot.name,
        role: bot.role,
        color: bot.color,
        shape: bot.shape,
        keys: [...keys],
        providers: bot.providers
          .filter((provider) => keys.includes(providerKey(provider.id)))
          .map((provider) => providerToDefinition(provider, options.includeKey !== false)),
        skills: skills.map(({ id, name, description }) => ({ id, name, description })),
      };
      const rulesFile = path.join(dir, "AGENTS.md");
      return encodeBotArchive({
        manifest,
        rules: includeRules && isFile(rulesFile) ? fs.readFileSync(rulesFile, "utf8") : "",
        memory: includeMemory ? readDirFiles(path.join(dir, "memory"), INHERIT_MEMORY_FILE) : {},
        skills,
      });
    },

    /** 把压缩包内选中的定义项并入已有 Bot：同名供应商 / Skill 整块替换，记忆逐文件覆盖并追加 */
    async importDefinition(botId: string, archiveBuffer: Buffer, options: ImportArchiveOptions): Promise<ImportDefinitionResult> {
      const archive = decodeBotArchive(archiveBuffer);
      const manifest = archive.manifest;
      const allowed = new Set(manifest.keys);
      const keys = options.keys.filter((key) => allowed.has(key));
      if (keys.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        const dir = core.botDirOf(botId);
        const imported: string[] = [];
        if (keys.includes(RULES_KEY)) {
          writeTextFileAtomic(path.join(dir, "AGENTS.md"), archive.rules);
          imported.push(RULES_KEY);
        }
        if (keys.includes(MEMORY_KEY)) {
          // 记忆逐文件合并：同路径以来源覆盖，新文件追加，目标其它记忆文件保留
          const memoryDir = path.join(dir, "memory");
          ensureDir(memoryDir);
          writeDirFiles(memoryDir, archive.memory, INHERIT_MEMORY_FILE);
          imported.push(MEMORY_KEY);
        }
        for (const raw of manifest.providers) {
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
          imported.push(providerKey(provider.id));
        }
        const skillsRoot = path.join(dir, "skills");
        for (const skill of archive.skills) {
          if (!keys.includes(skillKey(skill.id))) continue;
          const sameName = core.skillDirsOf(botId).find(
            (item) => core.skillMeta(item.dir, item.id).name === skill.name,
          );
          const targetId = sameName ? sameName.id : skill.id;
          const skillDir = resolveInside(skillsRoot, targetId);
          // 同名 Skill 直接替换，先清空避免残留旧文件
          fs.rmSync(skillDir, { recursive: true, force: true });
          writeDirFiles(skillDir, skill.files);
          imported.push(skillKey(targetId));
        }
        if (options.applyModel) {
          bot.modelRef = options.applyModel.modelRef && core.findModel(bot, options.applyModel.modelRef) ? options.applyModel.modelRef : "";
          bot.thinking = options.applyModel.thinking;
        }
        writeBotJson(dir, bot);
        await core.afterProvidersChangedUnlocked(botId);
        if (imported.includes(RULES_KEY)) core.emitDefinition(botId, "rules");
        if (imported.includes(MEMORY_KEY)) core.emitDefinition(botId, "memory");
        if (imported.some((key) => key.startsWith("skills:"))) core.emitDefinition(botId, "skills");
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

    /** 导入的供应商定义 → 存储形状（未提供的字段用既有默认值） */
    storedProviderOf(raw: ProviderDefinition): StoredProvider {
      return providerFromDefinition(raw);
    },
  };
}
