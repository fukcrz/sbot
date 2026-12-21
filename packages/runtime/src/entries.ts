/** 应用自定义 entry 定义与用户可见消息投影。 */
import type { JsonValue } from "@earendil-works/chord/json";
import { defineEntry } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Attachment, MessageQuote, MessageView } from "@sbot/protocol";
import { ENTRY_KIND } from "./kinds.ts";

/** 用户可见输入（真实用户消息、唤醒标记消息、其他 Bot 消息） */
export type UserMessageData = {
  text: string;
  time: number;
  from?: string;
  wake?: string;
  attachments?: JsonValue;
  /** 引用回复：被引用消息的 id、作者与摘要（已落库，展示时不再回查） */
  quote?: JsonValue;
  /** 发送时预分配的消息 id（与 POST /messages 返回值一致，requestId 去重时稳定） */
  messageId?: string;
};
export const UserMessageEntry = defineEntry<JsonValue>("sbot.user_message");

/** 内部输入（Worker 通信、系统唤醒等），进入模型上下文但不投影给用户 */
export type InternalInputData = {
  from?: string;
  time?: number;
  workerId?: string;
  title?: string;
  status?: string;
};
export const InternalInputEntry = defineEntry<JsonValue>("sbot.internal_input");

/** Bot 主动发给用户的可见消息（send_files），不进入模型上下文 */
export type BotMessageData = { text: string; time: number; wake?: string; attachments?: JsonValue };
export const BotMessageEntry = defineEntry<JsonValue>("sbot.bot_message");

/** 结构化提问 */
export type QuestionData = { question: string; choices: string[]; time: number };
export const QuestionEntry = defineEntry<JsonValue>("sbot.question");

/** 对某条提问的回答（追加式，不改旧 entry） */
export type AnswerData = { messageId: string; choice: string; time: number };
export const AnswerEntry = defineEntry<JsonValue>("sbot.answer");

/** Bot 主会话失败的系统状态消息（无 model，不进入模型上下文） */
export type SystemStatusData = { text: string; time: number; reason?: string };
export const SystemStatusEntry = defineEntry<JsonValue>("sbot.system_status");

export interface PiMessageLike {
  role?: string;
  content?: unknown;
  timestamp?: number;
  stopReason?: string;
}

export function firstModelMessage(entry: EntryRecord): PiMessageLike | undefined {
  const model = entry.model;
  if (!Array.isArray(model) || model.length === 0) return undefined;
  return model[0] as PiMessageLike;
}

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("");
}

/** 从一条 assistant 消息（模型输出）中取文本内容 */
export function extractAssistantText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  return extractText((message as { content?: unknown }).content);
}

export function entryData<T>(entry: EntryRecord): T | undefined {
  const data = entry.data;
  if (data && typeof data === "object" && !Array.isArray(data)) return data as unknown as T;
  return undefined;
}

const isoFrom = (ms: number | undefined) =>
  new Date(typeof ms === "number" && Number.isFinite(ms) ? ms : Date.now()).toISOString();

function attachmentsFrom(value: JsonValue | undefined): Attachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value as unknown as Attachment[];
}

/**
 * 把一条 transcript entry 投影为用户可见消息；不产生消息时返回 null。
 * answers 用于把提问条目的 answered 标志与回答 entry 合并起来。
 */
export function projectEntry(entry: EntryRecord, answers: Map<string, string>): MessageView | null {
  const id = String(entry.id);
  switch (entry.kind) {
    case UserMessageEntry.kind: {
      const data = entryData<UserMessageData>(entry);
      const from = data?.from ?? "user";
      const role = from === "wake" ? "system" : from === "bot" ? "bot" : "user";
      const text = data?.text ?? extractText(firstModelMessage(entry)?.content);
      const attachments = attachmentsFrom(data?.attachments);
      const viewId = typeof data?.messageId === "string" && data.messageId !== "" ? data.messageId : String(entry.id);
      return {
        id: viewId,
        time: isoFrom(data?.time ?? firstModelMessage(entry)?.timestamp),
        role,
        kind: "message",
        text,
        ...(data?.wake ? { wake: data.wake } : {}),
        ...(attachments ? { attachments } : {}),
        ...(data?.quote && !Array.isArray(data.quote) ? { quote: data.quote as unknown as MessageQuote } : {}),
      };
    }
    case ENTRY_KIND.user: {
      const msg = firstModelMessage(entry);
      const text = extractText(msg?.content);
      return { id, time: isoFrom(msg?.timestamp), role: "user", kind: "message", text };
    }
    case BotMessageEntry.kind: {
      const data = entryData<BotMessageData>(entry);
      const attachments = attachmentsFrom(data?.attachments);
      return {
        id,
        time: isoFrom(data?.time),
        role: "bot",
        kind: "message",
        text: data?.text ?? "",
        ...(data?.wake ? { wake: data.wake } : {}),
        ...(attachments ? { attachments } : {}),
      };
    }
    case QuestionEntry.kind: {
      const data = entryData<QuestionData>(entry);
      const choices = Array.isArray(data?.choices) ? data!.choices.map(String) : [];
      return {
        id,
        time: isoFrom(data?.time),
        role: "bot",
        kind: "question",
        text: data?.question ?? "",
        question: { choices, answered: answers.has(id) },
      };
    }
    case AnswerEntry.kind:
      return null;
    case SystemStatusEntry.kind: {
      const data = entryData<SystemStatusData>(entry);
      return { id, time: isoFrom(data?.time), role: "system", kind: "message", text: data?.text ?? "" };
    }
    case ENTRY_KIND.assistant: {
      const msg = firstModelMessage(entry);
      if (!msg) return null;
      const stopReason = msg.stopReason ?? "stop";
      // Bot 的文字输出在任意一步都直接面向用户：不仅最终回复，工具调用前的进度说明也投影为 Bot 消息；失败/中止的输出不投影。
      if (stopReason === "error" || stopReason === "aborted") return null;
      const text = extractText(msg.content);
      if (!text.trim()) return null;
      return {
        id,
        time: isoFrom(msg.timestamp),
        role: "bot",
        kind: "message",
        text,
        ...(stopReason === "length" ? { truncated: true } : {}),
      };
    }
    case InternalInputEntry.kind:
      return null;
    default:
      return null;
  }
}

export function answerMapOf(entries: readonly EntryRecord[]): Map<string, string> {
  const answers = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== AnswerEntry.kind) continue;
    const data = entryData<AnswerData>(entry);
    if (data && typeof data.messageId === "string" && typeof data.choice === "string") {
      answers.set(data.messageId, data.choice);
    }
  }
  return answers;
}

/** 从完整 transcript 投影全部用户可见消息（升序）。 */
export function projectAll(entries: readonly EntryRecord[]): MessageView[] {
  const answers = answerMapOf(entries);
  const out: MessageView[] = [];
  for (const entry of entries) {
    const view = projectEntry(entry, answers);
    if (view) out.push(view);
  }
  return out;
}
