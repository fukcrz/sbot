import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** 打包态由宿主通过 SBOT_KNOWLEDGE_DIR 指定；源码态位于 packages/bot-core/knowledge */
export const KNOWLEDGE_DIR = process.env.SBOT_KNOWLEDGE_DIR
  ? path.resolve(process.env.SBOT_KNOWLEDGE_DIR)
  : path.resolve(here, "..", "knowledge");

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

/** 内置说明文档全文，直接进系统提示（文档量小，不需要模型自己读取）。 */
export function knowledgeText(): string | undefined {
  const items = loadKnowledge();
  if (items.length === 0) return undefined;
  const head = "系统内置说明（只读）：Sbot 的结构、运行机制、可用能力与约定。";
  const body = items.map((item) => `## ${item.name}\n${item.content.trim()}`).join("\n\n");
  return `${head}\n\n${body}`;
}
