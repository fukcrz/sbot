/** core 内部共享常量与纯函数 */
import fs from "node:fs";
import path from "node:path";
import type { Attachment, CompactionThresholds, Heartbeat, ProviderAuthMethod, QuestionTimeout } from "@sbot/protocol";
import { MEMORY_CORE } from "../botData.ts";
import { badRequest, listFilesRecursive } from "../util.ts";

export const PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
export const AUTH_METHODS: ProviderAuthMethod[] = ["api_key", "oauth", "none"];
/** 心跳间隔（分钟）允许范围 */
export const HEARTBEAT_MINUTES_MIN = 1;
export const HEARTBEAT_MINUTES_MAX = 10080;
/** 提问超时时长（分钟）允许范围 */
export const QUESTION_TIMEOUT_MINUTES_MIN = 1;
export const QUESTION_TIMEOUT_MINUTES_MAX = 10080;
/** 引用回复保存的原文快照上限（字符），超出部分截断加省略号 */
export const QUOTE_MAX_CHARS = 2000;
/** 侧栏最后消息预览上限（字符），超出部分截断加省略号 */
export const PREVIEW_MAX_CHARS = 200;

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

export function personHeartbeat(heartbeat: Heartbeat): string {
  return heartbeat.enabled ? `开启，每 ${heartbeat.minutes} 分钟` : "关闭";
}

/** 心跳参数的唯一校验点（保存心跳、bot_config_update 共用） */
export function validateHeartbeat(heartbeat: Heartbeat): void {
  if (typeof heartbeat?.enabled !== "boolean") throw badRequest("heartbeat.enabled 必须是布尔值");
  if (!Number.isInteger(heartbeat.minutes) || heartbeat.minutes < HEARTBEAT_MINUTES_MIN || heartbeat.minutes > HEARTBEAT_MINUTES_MAX) {
    throw badRequest(`heartbeat.minutes 必须是 ${HEARTBEAT_MINUTES_MIN} 到 ${HEARTBEAT_MINUTES_MAX} 的整数`);
  }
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

/** 侧栏消息预览：正文为空时退回附件文件名 */
export function messagePreview(text: string, attachments?: Attachment[]): string {
  return text.trim() !== "" ? text : (attachments ?? []).map((item) => item.name).join("、");
}
