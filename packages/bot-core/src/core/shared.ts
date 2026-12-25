/** core 内部共享常量与纯函数 */
import fs from "node:fs";
import path from "node:path";
import type { Attachment, CompactionThresholds, DocQuote, MessageNoteItem, MessageView, ProviderAuthMethod, QuestionTimeout } from "@sbot/protocol";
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
/** 消息批注：与文档批注同一套上限，但超出直接拒绝，不静默截断丢条 */
export const MESSAGE_NOTE_EXCERPT_MAX_CHARS = DOC_QUOTE_EXCERPT_MAX_CHARS;
export const MESSAGE_NOTE_COMMENT_MAX_CHARS = DOC_QUOTE_COMMENT_MAX_CHARS;
export const MESSAGE_NOTE_MAX_ITEMS = DOC_QUOTE_MAX_ITEMS;

/**
 * 可以被批注的来源消息：用户或 Bot 的普通文本消息
 * （排除系统/唤醒行、Bot 间协作折叠行、提问卡、流式占位、纯附件及批注汇总消息本身）。
 */
export function isAnnotatableSource(message: MessageView): boolean {
  return (
    (message.role === "user" || message.role === "bot") &&
    message.kind === "message" &&
    !message.peer &&
    !message.wake &&
    !message.streaming &&
    !message.id.startsWith("stream:") &&
    !message.docQuote &&
    !message.messageNotes?.length &&
    !message.question &&
    message.text.trim() !== ""
  );
}

/**
 * 消息批注入参校验（只校验结构与长度，来源消息是否存在、角色由 sendMessage 按 id 批量回填）。
 * excerpt（可见文字快照）必填且不能为空白；comment 可为空（只选不评）；超限直接 400，不静默截断。
 */
export function normalizeMessageNotes(value: unknown): MessageNoteItem[] {
  if (!Array.isArray(value) || value.length === 0) throw badRequest("messageNotes 不能为空", "message_note_invalid");
  if (value.length > MESSAGE_NOTE_MAX_ITEMS) {
    throw badRequest(`一次最多批注 ${MESSAGE_NOTE_MAX_ITEMS} 处`, "message_note_too_many");
  }
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw badRequest(`第 ${index + 1} 条批注格式不正确`, "message_note_invalid");
    }
    const entry = item as { messageId?: unknown; excerpt?: unknown; comment?: unknown };
    if (typeof entry.messageId !== "string" || entry.messageId.trim() === "") {
      throw badRequest(`第 ${index + 1} 条批注缺少原消息`, "message_note_invalid");
    }
    if (typeof entry.excerpt !== "string" || typeof entry.comment !== "string") {
      throw badRequest(`第 ${index + 1} 条批注需包含原文与意见文本`, "message_note_invalid");
    }
    const excerpt = entry.excerpt;
    const comment = entry.comment;
    if (excerpt.trim() === "") {
      throw badRequest(`第 ${index + 1} 条批注的原文不能为空`, "message_note_invalid");
    }
    if (excerpt.length > MESSAGE_NOTE_EXCERPT_MAX_CHARS) {
      throw badRequest(`第 ${index + 1} 条批注原文超过 ${MESSAGE_NOTE_EXCERPT_MAX_CHARS} 字`, "message_note_invalid");
    }
    if (comment.length > MESSAGE_NOTE_COMMENT_MAX_CHARS) {
      throw badRequest(`第 ${index + 1} 条批注意见超过 ${MESSAGE_NOTE_COMMENT_MAX_CHARS} 字`, "message_note_invalid");
    }
    return { messageId: entry.messageId.trim(), excerpt, comment };
  });
}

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

/** 侧栏消息预览：正文为空时先看批注，再退回附件文件名 */
export function messagePreview(
  text: string,
  attachments?: Attachment[],
  docQuote?: DocQuote,
  messageNotes?: MessageNoteItem[],
): string {
  if (text.trim() !== "") return text;
  if (docQuote) return `批注：${docQuote.name}`;
  if (messageNotes?.length) return `批注：${messageNotes[0].excerpt}`;
  return (attachments ?? []).map((item) => item.name).join("、");
}
