import type {
  Bot,
  BotStatus,
  ProviderModel,
  ProviderView,
} from "../types";

export function uid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return crypto.getRandomValues(new Uint32Array(4)).join("-") + Date.now();
}

export const BOT_STATUS_LABEL: Record<BotStatus, string> = {
  running: "运行中",
  idle: "空闲",
};

export const modelLabel = (
  m: Pick<ProviderModel, "name" | "model">,
  providerName?: string,
) => `${providerName || "未指定供应商"}/${m.name || m.model || "未命名模型"}`;

export interface ModelEntry {
  provider: ProviderView;
  model: ProviderModel;
}

export const allModels = (providers: ProviderView[]): ModelEntry[] =>
  providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );

export const providerReady = (provider: ProviderView) => {
  if (provider.authMethod === "none") return true;
  if (provider.authMethod === "api_key") return provider.hasApiKey;
  return provider.loginState === "connected";
};

export const usableModels = (providers: ProviderView[]): ModelEntry[] =>
  allModels(providers).filter(({ provider }) => providerReady(provider));

export const findModel = (providers: ProviderView[], modelId: string) =>
  allModels(providers).find((item) => item.model.id === modelId);

/** Bot 主模型的供应商名/模型名；modelRef 为空或引用失效时返回 undefined */
export function modelPartsForRef(
  bot: Pick<Bot, "modelRef" | "providers">,
): { provider: string; model: string } | undefined {
  if (!bot.modelRef.startsWith("model:")) return undefined;
  const entry = findModel(bot.providers, bot.modelRef.slice(6));
  if (!entry) return undefined;
  return {
    provider: entry.provider.name || "未指定供应商",
    model: entry.model.name || entry.model.model || "未命名模型",
  };
}

export function hasUsableModelNotice(bot: Pick<Bot, "providers" | "providersLoaded">) {
  return !!bot.providersLoaded && usableModels(bot.providers).length === 0;
}

/** 从拖拽或剪贴板数据中取出文件，跳过文件夹 */
export function filesFromTransfer(dt: DataTransfer): File[] {
  const items = [...dt.items].filter((i) => i.kind === "file");
  if (!items.length) return [...dt.files];
  const files: File[] = [];
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

export interface DroppedDir {
  name: string;
  /** 桌面壳桥接拿到的原始路径；浏览器端为空 */
  path: string;
}

/** 拆开拖入内容：普通文件与目录（目录路径仅在桌面壳可取到） */
export function splitTransfer(dt: DataTransfer): { files: File[]; dirs: DroppedDir[] } {
  const items = [...dt.items].filter((i) => i.kind === "file");
  if (!items.length) return { files: [...dt.files], dirs: [] };
  const files: File[] = [];
  const dirs: DroppedDir[] = [];
  // dt.files 里同一项也带 File，用于补目录取不到 File 对象时的路径
  const pathByName = new Map<string, string>();
  for (const f of [...dt.files]) {
    const p = f ? window.sbotDesktop?.getPathForFile?.(f) : "";
    if (p) pathByName.set(f.name, p);
  }
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile();
    if (entry?.isDirectory) {
      const name = entry.name || file?.name || "";
      const path = (file ? window.sbotDesktop?.getPathForFile?.(file) : "") || pathByName.get(name) || "";
      dirs.push({ name, path });
      continue;
    }
    if (file) files.push(file);
  }
  return { files, dirs };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

const TEXT_EXT_RE = /\.(md|markdown|mdx|txt|log|json|jsonc|json5|csv|tsv|ya?ml|toml|xml|ini|conf|cfg|env|properties|html?|css|scss|less|m?js|cjs|jsx|tsx?|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|bat|cmd|ps1|sql|graphql|gql|vue|svelte|diff|patch)$/i;
const TEXT_NAME_RE = /^(dockerfile|makefile|license|authors|changelog)$/i;

/** 文本类文件：Markdown、纯文本、配置与源码等，发送前和消息里都可直接预览 */
export function isTextFileName(name: string): boolean {
  const base = name.split(/[\\/]/).pop() || name;
  return (
    TEXT_EXT_RE.test(base) ||
    TEXT_NAME_RE.test(base) ||
    /^\.(gitignore|gitattributes|editorconfig|env)$/i.test(base)
  );
}

export function fileKind(f: File): string | null {
  if (f.type.startsWith("image/")) return "image";
  if (f.type.startsWith("video/")) return "video";
  if (f.type.startsWith("audio/")) return "audio";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  if (f.type.startsWith("text/") || isTextFileName(f.name)) return "text";
  return null;
}

export function kindFromName(name: string): string {
  if (/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(name)) return "image";
  if (/\.(mp4|webm|mov|mkv|m4v)$/i.test(name)) return "video";
  if (/\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(name)) return "audio";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (isTextFileName(name)) return "text";
  return "file";
}

const urls = new WeakMap<File, string>();
export function fileURL(f: File): string {
  let url = urls.get(f);
  if (!url) {
    url = URL.createObjectURL(f);
    urls.set(f, url);
  }
  return url;
}

/** 消息预览：把 markdown 折成单行纯文本 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|.*\|\s*$/gm, (row) => row.replace(/\|/g, " "))
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^\s{0,3}([-*_])\s*(\1\s*){2,}$/gm, "")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/\*(?=\S)([^*\n]*?\S)\*/g, "$1")
    .replace(/(?<![\w])_(?=\S)([^_\n]*?\S)_(?![\w])/g, "$1")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return formatTime(iso);
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString([], {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function dayStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const startOf = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(date)) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString([], {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "numeric",
    day: "numeric",
  });
}
