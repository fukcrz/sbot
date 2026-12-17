import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** packages/bot-core/knowledge 目录（tsx 直接运行时 here 为 src/） */
export const KNOWLEDGE_DIR = path.resolve(here, "..", "knowledge");

let cache: Array<{ name: string; content: string; summary: string }> | null = null;

export function loadKnowledge(): Array<{ name: string; content: string; summary: string }> {
  if (cache) return cache;
  const dir = KNOWLEDGE_DIR;
  const items: Array<{ name: string; content: string; summary: string }> = [];
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir).sort()) {
      if (!entry.endsWith(".md")) continue;
      const content = fs.readFileSync(path.join(dir, entry), "utf8");
      const first = content.split(/\r?\n/).find((line) => line.trim().startsWith("# "));
      items.push({ name: entry, content, summary: first ? first.replace(/^#\s*/, "").trim() : entry });
    }
  }
  cache = items;
  return items;
}

export function knowledgeIndexText(): string {
  const items = loadKnowledge();
  if (items.length === 0) return "";
  const lines = items.map((item) => `- knowledge/${item.name}：${item.summary}`);
  return [
    "系统内置说明文档（只读，位于 knowledge/ 下）。需要时用 bot_read 读取具体文件，不要凭空猜测工具名和参数：",
    ...lines,
  ].join("\n");
}
