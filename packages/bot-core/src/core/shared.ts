/** core 内部共享常量与纯函数 */
import fs from "node:fs";
import path from "node:path";
import type { Attachment, CompactionThresholds, DocQuote, ProviderAuthMethod, QuestionTimeout } from "@sbot/protocol";
import { MEMORY_CORE } from "../botData.ts";
import { badRequest, listFilesRecursive } from "../util.ts";

export const PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
export const AUTH_METHODS: ProviderAuthMethod[] = ["api_key", "oauth", "none"];
/** 提问超时时长（分钟）允许范围 */
export const QUESTION_TIMEOUT_MINUTES_MIN = 1;
export const QUESTION_TIMEOUT_MINUTES_MAX = 10080;
/** 引用回复保存的原文快照上限（字符），超出部分截断加省略号 */
export const QUOTE_MAX_CHARS = 2000;
/** 侧栏最后消息预览上限（字符），超出部分截断加省略号 */
export const PREVIEW_MAX_CHARS = 200;
/** 文档批注：单条原文、单条评论与单次条数上限（超出部分截断，不拒绝） */
export const DOC_QUOTE_EXCERPT_MAX_CHARS = 2000;
export const DOC_QUOTE_COMMENT_MAX_CHARS = 4000;
export const DOC_QUOTE_MAX_ITEMS = 50;

/** 统一相对路径写法：反斜杠转 /、去掉开头 ./、去首尾空白 */
export function normalizeRel(input: string): string {
  return String(input ?? "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

export function isCoreMemory(name: string): boolean {
  return (MEMORY_CORE as readonly string[]).includes(name);
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 递归比较两个目录的文件清单与字节内容（不存在即不相等） */
export function dirsEqual(a: string, b: string): boolean {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  const filesA = listFilesRecursive(a).sort();
  const filesB = listFilesRecursive(b).sort();
  if (filesA.length !== filesB.length) return false;
  for (let i = 0; i < filesA.length; i++) {
    if (filesA[i] !== filesB[i]) return false;
    const bufA = fs.readFileSync(path.join(a, ...filesA[i].split("/")));
    const bufB = fs.readFileSync(path.join(b, ...filesB[i].split("/")));
    if (!bufA.equals(bufB)) return false;
  }
  return true;
}

/** 压缩阈值的唯一校验点（保存压缩设置、bot_config_update 共用） */
export function validateCompaction(input: CompactionThresholds): CompactionThresholds {
  const botTokens = Number(input?.botTokens);
  const workerTokens = Number(input?.workerTokens);
  if (!Number.isSafeInteger(botTokens) || botTokens <= 0) throw badRequest("Bot 压缩阈值必须是正整数");
  if (!Number.isSafeInteger(workerTokens) || workerTokens <= 0) throw badRequest("Worker 压缩阈值必须是正整数");
  return { botTokens, workerTokens };
}

/** 提问超时的唯一校验点（保存设置、bot_config_update 共用） */
export function validateQuestionTimeout(input: QuestionTimeout): QuestionTimeout {
  const minutes = Number(input?.minutes);
  if (!Number.isInteger(minutes) || minutes < QUESTION_TIMEOUT_MINUTES_MIN || minutes > QUESTION_TIMEOUT_MINUTES_MAX) {
    throw badRequest(`提问超时必须是 ${QUESTION_TIMEOUT_MINUTES_MIN} 到 ${QUESTION_TIMEOUT_MINUTES_MAX} 的整数分钟`);
  }
  return { minutes };
}

/**
 * 文档批注入参校验与归一：文件名必填、至少一条批注；原文、评论与条数按上限截断。
 * 原文与评论都可以为空（整篇意见没有原文，只选不评没有评论），但不能同时为空。
 */
export function normalizeDocQuote(value: unknown): DocQuote {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest("docQuote 必须是对象", "doc_quote_invalid");
  const raw = value as { path?: unknown; name?: unknown; items?: unknown };
  if (typeof raw.name !== "string" || raw.name.trim() === "") throw badRequest("docQuote.name 必须是非空字符串", "doc_quote_invalid");
  if (raw.path !== undefined && typeof raw.path !== "string") throw badRequest("docQuote.path 必须是字符串", "doc_quote_invalid");
  if (!Array.isArray(raw.items) || raw.items.length === 0) throw badRequest("docQuote.items 不能为空", "doc_quote_invalid");
  const items = raw.items.slice(0, DOC_QUOTE_MAX_ITEMS).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw badRequest("docQuote.items 必须是对象数组", "doc_quote_invalid");
    const entry = item as { excerpt?: unknown; comment?: unknown };
    if (typeof entry.excerpt !== "string" || typeof entry.comment !== "string") {
      throw badRequest("docQuote.items 的 excerpt 与 comment 必须是字符串", "doc_quote_invalid");
    }
    const excerpt = entry.excerpt.slice(0, DOC_QUOTE_EXCERPT_MAX_CHARS);
    const comment = entry.comment.slice(0, DOC_QUOTE_COMMENT_MAX_CHARS);
    if (excerpt.trim() === "" && comment.trim() === "") throw badRequest("批注的原文与评论不能同时为空", "doc_quote_invalid");
    return { excerpt, comment };
  });
  return { path: typeof raw.path === "string" ? raw.path : "", name: raw.name, items };
}

/** 侧栏消息预览：正文为空时退回附件文件名，文档批注退回「批注：文件名」 */
export function messagePreview(text: string, attachments?: Attachment[], docQuote?: DocQuote): string {
  if (text.trim() !== "") return text;
  if (docQuote) return `批注：${docQuote.name}`;
  return (attachments ?? []).map((item) => item.name).join("、");
}
