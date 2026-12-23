import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function badRequest(message: string, code = "bad_request"): HttpError {
  return new HttpError(400, message, code);
}

export function notFound(message: string, code = "not_found"): HttpError {
  return new HttpError(404, message, code);
}

export function conflict(message: string, code = "conflict"): HttpError {
  return new HttpError(409, message, code);
}

export function newId(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJsonFile<T>(file: string, fallback: T): T {
  try {
    const text = fs.readFileSync(file, "utf8");
    return JSON.parse(text) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

export function writeJsonFile(file: string, value: unknown): void {
  writeTextFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeTextFileAtomic(file: string, text: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

export function copyDirRecursive(src: string, dest: string, skip?: (rel: string) => boolean): void {
  const walk = (from: string, to: string, rel: string): void => {
    ensureDir(to);
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (skip?.(childRel)) continue;
      const srcPath = path.join(from, entry.name);
      const destPath = path.join(to, entry.name);
      if (entry.isDirectory()) walk(srcPath, destPath, childRel);
      else if (entry.isFile()) fs.copyFileSync(srcPath, destPath);
    }
  };
  walk(src, dest, "");
}

/** 列出目录下所有文件（相对路径，/ 分隔），忽略不存在 */
export function listFilesRecursive(root: string, prefix = ""): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(abs, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** Skill 运行期数据（顶层 data/ 与 tmp* 项）不属于 Skill 定义，读取、导出与继承都跳过 */
export function isSkillRuntimeData(rel: string): boolean {
  const top = rel.split("/")[0];
  return top === "data" || top.startsWith("tmp");
}

/** 列出 Skill 目录里的定义文件（相对路径，/ 分隔），跳过运行期数据 */
export function listSkillFiles(root: string): string[] {
  return listFilesRecursive(root).filter((rel) => !isSkillRuntimeData(rel));
}

/**
 * 将相对路径解析到 root 内。拒绝绝对路径、盘符、UNC、`..`、NUL 与指向外部的 symlink。
 * 不依赖 conversation cwd。
 */
export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== "string" || rel.trim() === "") throw badRequest("路径为空", "invalid_path");
  if (rel.includes("\0")) throw badRequest("路径包含非法字符", "invalid_path");
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\\\") || rel.startsWith("//")) {
    throw badRequest("只接受相对路径", "invalid_path");
  }
  const parts = rel.split(/[\\/]+/).filter((part) => part.length > 0);
  if (parts.length === 0) throw badRequest("路径为空", "invalid_path");
  if (parts.some((part) => part === "..")) throw badRequest("路径不能包含 ..", "invalid_path");
  if (parts.some((part) => part === ".")) throw badRequest("路径不能包含 .", "invalid_path");
  const rootAbs = path.resolve(root);
  ensureDir(rootAbs);
  const target = path.resolve(rootAbs, ...parts);
  // 找最近存在的祖先做 realpath 校验
  let probe = target;
  while (!fs.existsSync(probe) && probe !== rootAbs) probe = path.dirname(probe);
  let real: string;
  try {
    real = fs.realpathSync(probe);
  } catch {
    throw badRequest("路径不可访问", "invalid_path");
  }
  assertRealInside(fs.realpathSync(rootAbs), real);
  return target;
}

/** 把已存在的绝对路径解析为真实路径，并确认仍在 root 内；越界时报 path_escape */
export function resolveRealInside(root: string, target: string, message = "路径越界"): string {
  const rootReal = fs.realpathSync(root);
  const real = fs.realpathSync(target);
  assertRealInside(rootReal, real, message);
  return real;
}

function assertRealInside(rootReal: string, real: string, message = "路径越界"): void {
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw badRequest(message, "path_escape");
  }
}

export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();

  } catch {
    // 不存在或不可访问：按「不是目录」处理
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();

  } catch {
    // 不存在或不可访问：按「不是文件」处理
    return false;
  }
}

const TEXT_EXT_RE = /\.(md|markdown|mdx|txt|log|json|jsonc|json5|csv|tsv|ya?ml|toml|xml|ini|conf|cfg|env|properties|html?|css|scss|less|m?js|cjs|jsx|tsx?|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|bat|cmd|ps1|sql|graphql|gql|vue|svelte|diff|patch)$/i;
const TEXT_NAME_RE = /^(dockerfile|makefile|license|authors|changelog)$/i;

/** 文本类文件：Markdown、纯文本、配置与源码等，供前端直接预览内容 */
export function isTextFileName(name: string): boolean {
  const base = path.basename(name);
  return TEXT_EXT_RE.test(base) || TEXT_NAME_RE.test(base) || /^\.(gitignore|gitattributes|editorconfig|env)$/i.test(base);
}

export function classifyKind(name: string, mime?: string): string {
  const ext = path.extname(name).toLowerCase();
  if (mime?.startsWith("image/")) return "image";
  if (mime?.startsWith("video/")) return "video";
  if (mime?.startsWith("audio/")) return "audio";
  if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".gif" || ext === ".webp" || ext === ".bmp" || ext === ".svg") {
    return "image";
  }
  if (ext === ".mp4" || ext === ".webm" || ext === ".mov" || ext === ".mkv") return "video";
  if (ext === ".mp3" || ext === ".wav" || ext === ".ogg" || ext === ".m4a" || ext === ".flac") return "audio";
  if (ext === ".pdf") return "pdf";
  if (isTextFileName(name) || mime?.startsWith("text/")) return "text";
  return "file";
}

/** 清理上传文件名：去掉路径分隔与控制字符 */
export function sanitizeFileName(name: string): string {
  const base = name.replace(/[\\/]+/g, "_").replace(/[\x00-\x1f\x7f]/g, "").replace(/^\.+/, "").trim();
  return base.length > 0 ? base.slice(0, 200) : "file";
}

export function errMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function logJson(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: nowIso(), level, event, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
