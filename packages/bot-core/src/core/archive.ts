/** Bot 压缩包 `.sbot.zip` 的读写：manifest.json + AGENTS.md + memory/ + skills/ 原始文件 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { BotArchiveManifest } from "@sbot/protocol";
import { badRequest } from "../util.ts";

export interface BotArchiveSkill {
  id: string;
  name: string;
  description: string;
  /** 相对 Skill 目录的路径 -> 文件字节 */
  files: Record<string, Uint8Array>;
}

export interface BotArchive {
  manifest: BotArchiveManifest;
  rules: string;
  /** 相对 memory/ 的路径 -> 文件字节 */
  memory: Record<string, Uint8Array>;
  skills: BotArchiveSkill[];
}

const MANIFEST = "manifest.json";
const RULES = "AGENTS.md";
const MEMORY_PREFIX = "memory/";
const SKILLS_PREFIX = "skills/";

/** 压缩包内路径校验：拒绝绝对路径、反斜杠与 `..` 段 */
function unsafeRel(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.includes("\\")) return true;
  return rel.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

export function encodeBotArchive(archive: BotArchive): Buffer {
  const entries: Record<string, Uint8Array> = {
    [MANIFEST]: strToU8(JSON.stringify(archive.manifest, null, 2)),
  };
  if (archive.manifest.keys.includes("rules")) entries[RULES] = strToU8(archive.rules);
  for (const [rel, data] of Object.entries(archive.memory)) {
    if (unsafeRel(rel)) throw badRequest(`记忆文件路径不合法：${rel}`, "invalid_archive");
    entries[`${MEMORY_PREFIX}${rel}`] = data;
  }
  for (const skill of archive.skills) {
    if (unsafeRel(skill.id)) throw badRequest(`Skill 路径不合法：${skill.id}`, "invalid_archive");
    for (const [rel, data] of Object.entries(skill.files)) {
      if (unsafeRel(rel)) throw badRequest(`Skill 文件路径不合法：${rel}`, "invalid_archive");
      entries[`${SKILLS_PREFIX}${skill.id}/${rel}`] = data;
    }
  }
  return Buffer.from(zipSync(entries, { level: 6 }));
}

export function decodeBotArchive(buffer: Buffer): BotArchive {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(new Uint8Array(buffer));
  } catch {
    throw badRequest("导入文件不是有效的压缩包", "invalid_archive");
  }
  const manifestRaw = unzipped[MANIFEST];
  if (!manifestRaw) throw badRequest("压缩包缺少 manifest.json", "invalid_archive");
  let manifest: BotArchiveManifest;
  try {
    manifest = JSON.parse(strFromU8(manifestRaw)) as BotArchiveManifest;
  } catch {
    throw badRequest("manifest.json 不是有效的 JSON", "invalid_archive");
  }
  if (!manifest || manifest.format !== "sbot-bot-archive") throw badRequest("导入内容不是 Bot 压缩包", "invalid_archive");
  if (manifest.version !== 1) throw badRequest(`不支持的导出版本：${String(manifest.version)}`, "invalid_archive");

  const memory: Record<string, Uint8Array> = {};
  const skillFiles = new Map<string, Record<string, Uint8Array>>();
  for (const skill of manifest.skills ?? []) skillFiles.set(skill.id, {});
  for (const [entryPath, data] of Object.entries(unzipped)) {
    if (entryPath === MANIFEST || entryPath === RULES || entryPath.endsWith("/")) continue;
    if (entryPath.startsWith(MEMORY_PREFIX)) {
      const rel = entryPath.slice(MEMORY_PREFIX.length);
      if (unsafeRel(rel)) throw badRequest(`记忆文件路径不合法：${rel}`, "invalid_archive");
      memory[rel] = data;
    } else if (entryPath.startsWith(SKILLS_PREFIX)) {
      const rest = entryPath.slice(SKILLS_PREFIX.length);
      // Skill id 可能含路径分隔符：取 manifest 中匹配的最长 id
      const owner = (manifest.skills ?? [])
        .map((skill) => skill.id)
        .filter((id) => rest.startsWith(`${id}/`))
        .sort((a, b) => b.length - a.length)[0];
      if (!owner) {
        if (unsafeRel(rest)) throw badRequest(`Skill 文件路径不合法：${rest}`, "invalid_archive");
        continue;
      }
      const rel = rest.slice(owner.length + 1);
      if (unsafeRel(rel)) throw badRequest(`Skill 文件路径不合法：${rel}`, "invalid_archive");
      skillFiles.get(owner)![rel] = data;
    }
  }
  const skills: BotArchiveSkill[] = (manifest.skills ?? []).map((skill) => ({
    ...skill,
    files: skillFiles.get(skill.id) ?? {},
  }));
  return {
    manifest,
    rules: unzipped[RULES] ? strFromU8(unzipped[RULES]) : "",
    memory,
    skills,
  };
}
