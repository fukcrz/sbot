/** 应用自定义 entry 定义与用户可见消息投影。 */
import type { JsonValue } from "@earendil-works/chord/json";
import { defineEntry } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Attachment, DocQuote, DocumentMessage, MessageNoteItem, MessageQuote, MessageView } from "@sbot/protocol";
import { ENTRY_KIND } from "./kinds.ts";
import { isTruncatedContinuationText } from "./internal-input.ts";

/** 对端 Bot 引用（Bot 间消息来源/去向） */
export interface PeerRef {
  botId: string;
  name: string;
}

/** 用户可见输入（真实用户消息、唤醒标记消息、其他 Bot 消息） */
export type UserMessageData = {
  text: string;
  time: number;
  from?: string;
  wake?: string;
  /** 来自其他 Bot 时的发送者（Bot 间消息按 peer 来源处理） */
  peer?: JsonValue;
  attachments?: JsonValue;
  /** 旧单条引用：被引用消息的 id、作者与摘要（已落库，展示时不再回查） */
  quote?: JsonValue;
  /** 多条引用快照（非空数组优先于 quote；已落库，展示时不再回查） */
  quotes?: JsonValue;
  /** 文档批注：文件与每条批注的原文、评论（已落库，展示时不再回查） */
  docQuote?: JsonValue;
  /** 消息批注：每条含来源消息 id、作者角色、原文摘录与用户意见（已落库，展示时不再回查） */
  messageNotes?: JsonValue;
  /** 发送时预分配的消息 id（与 POST /messages 返回值一致，requestId 去重时稳定） */
  messageId?: string;
  /** 该消息入队时正在运行的任务 id：显示排序时排在那一轮输出之后 */
  queuedAfter?: string;
};
export const UserMessageEntry = defineEntry<JsonValue>("sbot.user_message");

/**
 * 已准入并预投影的用户输入：调度器先写一条 `sbot.user_message` 让消息立即显示，
 * 再把同一 requestId 交给模型。这条 entry 只承载模型输入，不再投影，
 * 避免与预投影的消息重复出现（pi-durable 缺省 entry 为 `pi.user`，也会被投影）。
 */
export type AdmittedUserInputData = { from?: string; time?: number; messageId?: string };
export const AdmittedUserInputEntry = defineEntry<JsonValue>("sbot.admitted_user_input");

/** 内部输入（Worker 通信、系统唤醒等），进入模型上下文但不投影给用户 */
export type InternalInputData = {
  from?: string;
  time?: number;
  workerId?: string;
  title?: string;
  status?: string;
  /** Worker 汇报所属的原请求 Bot；存在时该轮按 peer 来源处理 */
  peerOrigin?: JsonValue;
};
export const InternalInputEntry = defineEntry<JsonValue>("sbot.internal_input");

/** Bot 主动消息（send_files 给用户，或 Bot 间回信的单行记录），不进入模型上下文 */
export type BotMessageData = {
  text: string;
  time: number;
  wake?: string;
  /** Bot 间回信的对端与方向（out） */
  peer?: JsonValue;
  messageId?: string;
  attachments?: JsonValue;
  /** 文档消息：text 仅存短显示标题，正文与图片映射在此 */
  document?: JsonValue;
};
export const BotMessageEntry = defineEntry<JsonValue>("sbot.bot_message");

/** 结构化提问 */
export type QuestionData = { question: string; choices: string[]; time: number };
export const QuestionEntry = defineEntry<JsonValue>("sbot.question");

/** 对某条提问的回答（追加式，不改旧 entry） */
export type AnswerData = { messageId: string; choice: string; time: number };
export const AnswerEntry = defineEntry<JsonValue>("sbot.answer");

/** 兼容旧版本的提问过期 entry。新运行时不再写入或使用它。 */
export type ExpiredData = { messageId: string; time: number };
export const ExpiredEntry = defineEntry<JsonValue>("sbot.question_expired");

/** 提问超时提醒已创建；不改变问题状态，之后仍可回答。 */
export type QuestionTimeoutNudgeData = { messageId: string; time: number };
export const QuestionTimeoutNudgeEntry = defineEntry<JsonValue>("sbot.question_timeout_nudge");

/** 提问超时提醒已通过 Durable input admission；与 reminder-created 分开记录。 */
export type QuestionTimeoutNudgeAdmittedData = { messageId: string; time: number; requestId: string };
export const QuestionTimeoutNudgeAdmittedEntry = defineEntry<JsonValue>("sbot.question_timeout_nudge_admitted");

/**
 * 运行失败提示的附加信息（写在系统状态 entry 的 data.failure 里）：
 * 旧版本写入的失败记录没有此字段，因此不会被当作可继续的当前失败。
 */
export type FailureInfo = {
  reason: string;
  recoverable: boolean;
  /** 结束该次运行的 durable 任务 id，用于核对提示与 pi.live.runFailure 是同一次失败 */
  taskId?: string;
};

/** Bot 主会话失败的系统状态消息（无 model，不进入模型上下文） */
export type SystemStatusData = { text: string; time: number; reason?: string; failure?: FailureInfo };
export const SystemStatusEntry = defineEntry<JsonValue>("sbot.system_status");

/**
 * 可由原生 continue 续跑的失败原因：上下文仍停在未回答的用户输入或工具结果上。
 * faulted / orphaned / reset 可能上下文不可靠，nothing_to_answer 没有可回答内容，均不提供继续。
 */
export const RECOVERABLE_FAILURE_REASONS: ReadonlySet<string> = new Set([
  "model_error",
  "no_model",
  "interrupted",
  "restart_limit",
  "turn_limit",
]);

export function isRecoverableFailure(reason: string | undefined): boolean {
  return typeof reason === "string" && RECOVERABLE_FAILURE_REASONS.has(reason);
}

/** 解析持久化的失败附加信息；形状不符（含旧记录）返回 undefined */
export function failureInfoOf(value: unknown): FailureInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.reason !== "string" || typeof raw.recoverable !== "boolean") return undefined;
  return {
    reason: raw.reason,
    recoverable: raw.recoverable,
    ...(typeof raw.taskId === "string" ? { taskId: raw.taskId } : {}),
  };
}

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

/** 仅在整条模型回复是占位语时静默；流式阶段暂存可能匹配的前缀。 */
export const NO_OUTPUT_MARKERS = ["（本轮无输出）", "(本轮无输出)"];

/**
 * 模型直接回复是否没有可展示内容：空白，或整条就是占位语（「（本轮无输出）」）。
 * 括号是正常正文，一律照常投影；是否免去后续生成由 Bot 自己用 `silent_finish`（工具结果
 * `control.terminate`）或派工工具的 `endTurn` 决定，不在这里按内容形状推断。
 */
export function isPlaceholderOnlyText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "" || NO_OUTPUT_MARKERS.includes(trimmed);
}

/** 流式阶段是否还不能确定这是可见正文：空白或占位语前缀先暂存，出现其他正文即放出。 */
export function mayBePlaceholderText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return NO_OUTPUT_MARKERS.some((marker) => marker.startsWith(trimmed));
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

/** 解析持久化的文档消息；旧消息没有该字段，形状不符视为无文档 */
function documentFrom(value: JsonValue | undefined): DocumentMessage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, JsonValue>;
  if (typeof raw.markdown !== "string") return undefined;
  let images: Record<string, string> | undefined;
  if (raw.images && typeof raw.images === "object" && !Array.isArray(raw.images)) {
    const entries = Object.entries(raw.images).filter((entry): entry is [string, string] => typeof entry[1] === "string");
    if (entries.length > 0) images = Object.fromEntries(entries);
  }
  return { markdown: raw.markdown, ...(images ? { images } : {}) };
}

/** 解析持久化的对端 Bot 引用；形状不符返回 null */
export function peerRefFrom(value: JsonValue | undefined): PeerRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, JsonValue>;
  if (typeof raw.botId !== "string" || raw.botId === "") return null;
  const name = typeof raw.name === "string" && raw.name !== "" ? raw.name : raw.botId;
  return { botId: raw.botId, name };
}

/** 输入类 entry 携带的其他 Bot 来源（有则为 peer 来源，无则为用户/普通内部通道） */
export function inputPeerOriginOf(entry: EntryRecord): PeerRef | null {
  if (entry.kind === UserMessageEntry.kind) {
    const data = entryData<UserMessageData>(entry);
    return data?.from === "bot" ? peerRefFrom(data?.peer) : null;
  }
  if (entry.kind === InternalInputEntry.kind) {
    const data = entryData<InternalInputData>(entry);
    return peerRefFrom(data?.peerOrigin);
  }
  return null;
}

function isInputEntry(entry: EntryRecord): boolean {
  return (
    entry.kind === UserMessageEntry.kind ||
    entry.kind === AdmittedUserInputEntry.kind ||
    entry.kind === InternalInputEntry.kind ||
    entry.kind === ENTRY_KIND.user
  );
}

/** 一轮输入是否全部来自其他 Bot（含原请求来自其他 Bot 的 Worker 汇报） */
export class RunSourceTracker {
  private peer = 0;
  private user = 0;
  private truncatedPeer = false;

  reset(): void {
    this.peer = 0;
    this.user = 0;
    this.truncatedPeer = false;
  }

  peerOnly(): boolean {
    return this.peer > 0 && this.user === 0;
  }

  /** 观察一条 entry；assistant 返回该轮是否仅由 peer 来源输入触发 */
  observe(entry: EntryRecord): boolean {
    if (isInputEntry(entry)) {
      // 预投影没有 model；真正进入该轮的输入由 admitted_user_input 记录。
      if (entry.kind === UserMessageEntry.kind && !entry.model?.length && !inputPeerOriginOf(entry)) return false;
      // onYield 追加的内部提示继续原轮次，不是新的用户输入。
      if (entry.kind === ENTRY_KIND.user && isTruncatedContinuationText(extractText(firstModelMessage(entry)?.content))) {
        if (this.truncatedPeer) this.peer += 1;
        this.truncatedPeer = false;
        return false;
      }
      this.truncatedPeer = false;
      if (inputPeerOriginOf(entry)) this.peer += 1;
      else this.user += 1;
      return false;
    }
    if (entry.kind === SystemStatusEntry.kind) {
      this.reset();
      return false;
    }
    if (entry.kind === ENTRY_KIND.assistant) {
      const peerOnly = this.peerOnly();
      const stopReason = firstModelMessage(entry)?.stopReason ?? "stop";
      if (stopReason !== "toolUse") {
        this.reset();
        this.truncatedPeer = peerOnly && stopReason === "length";
      }
      return peerOnly;
    }
    return false;
  }
}

/**
 * 把一条 transcript entry 投影为用户可见消息；不产生消息时返回 null。
 * answers 用于把提问条目的 answered 标志与回答 entry 合并起来。
 * suppressAssistant 为 true 时该轮 assistant 文本不投影（仅由 Bot 间消息触发的轮次）。
 */
function projectEntryRaw(
  entry: EntryRecord,
  answers: Map<string, string>,
  options?: { suppressAssistant?: boolean; expired?: ReadonlySet<string> },
): MessageView | null {
  const id = String(entry.id);
  switch (entry.kind) {
    case UserMessageEntry.kind: {
      const data = entryData<UserMessageData>(entry);
      const from = data?.from ?? "user";
      const role = from === "wake" ? "system" : from === "bot" ? "bot" : "user";
      const text = data?.text ?? extractText(firstModelMessage(entry)?.content);
      const attachments = attachmentsFrom(data?.attachments);
      const peer = from === "bot" ? peerRefFrom(data?.peer) : null;
      const viewId = typeof data?.messageId === "string" && data.messageId !== "" ? data.messageId : String(entry.id);
      return {
        id: viewId,
        time: isoFrom(data?.time ?? firstModelMessage(entry)?.timestamp),
        role,
        kind: "message",
        text,
        ...(data?.wake ? { wake: data.wake } : {}),
        ...(peer ? { peer: { direction: "in" as const, botId: peer.botId, name: peer.name } } : {}),
        ...(attachments ? { attachments } : {}),
        ...(data?.quote && !Array.isArray(data.quote) ? { quote: data.quote as unknown as MessageQuote } : {}),
        ...(Array.isArray(data?.quotes) && data.quotes.length > 0 ? { quotes: data.quotes as unknown as MessageQuote[] } : {}),
        ...(data?.docQuote && !Array.isArray(data.docQuote) ? { docQuote: data.docQuote as unknown as DocQuote } : {}),
        ...(Array.isArray(data?.messageNotes) ? { messageNotes: data.messageNotes as unknown as MessageNoteItem[] } : {}),
        ...(typeof data?.queuedAfter === "string" && data.queuedAfter !== "" ? { queuedAfter: data.queuedAfter } : {}),
      };
    }
    case ENTRY_KIND.user: {
      const msg = firstModelMessage(entry);
      const text = extractText(msg?.content);
      if (isTruncatedContinuationText(text)) return null;
      return { id, time: isoFrom(msg?.timestamp), role: "user", kind: "message", text };
    }
    case BotMessageEntry.kind: {
      const data = entryData<BotMessageData>(entry);
      const attachments = attachmentsFrom(data?.attachments);
      const document = documentFrom(data?.document);
      const peer = peerRefFrom(data?.peer);
      const viewId = typeof data?.messageId === "string" && data.messageId !== "" ? data.messageId : id;
      return {
        id: viewId,
        time: isoFrom(data?.time),
        role: "bot",
        kind: "message",
        text: data?.text ?? "",
        ...(document ? { document } : {}),
        ...(data?.wake ? { wake: data.wake } : {}),
        ...(peer ? { peer: { direction: "out" as const, botId: peer.botId, name: peer.name } } : {}),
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
        question: {
          choices,
          answered: answers.has(id),
          ...(answers.has(id) ? { choice: answers.get(id) } : {}),
        },
      };
    }
    case AnswerEntry.kind:
      return null;
    case SystemStatusEntry.kind: {
      const data = entryData<SystemStatusData>(entry);
      const failure = failureInfoOf(data?.failure);
      return {
        id,
        time: isoFrom(data?.time),
        role: "system",
        kind: "message",
        text: data?.text ?? "",
        ...(failure ? { failure: { reason: failure.reason, recoverable: failure.recoverable } } : {}),
      };
    }
    case ENTRY_KIND.assistant: {
      if (options?.suppressAssistant) return null;
      const msg = firstModelMessage(entry);
      if (!msg) return null;
      const stopReason = msg.stopReason ?? "stop";
      // Bot 的文字输出在用户轮次面向用户：不仅最终回复，工具调用前的进度说明也投影为 Bot 消息；失败/中止的输出不投影。
      if (stopReason === "error" || stopReason === "aborted") return null;
      const text = extractText(msg.content);
      // 空白与精确占位语不投影（无内容气泡）；其余文本含括号一律投影，静默由 silent_finish 决定。
      if (isPlaceholderOnlyText(text)) return null;
      return {
        id,
        time: isoFrom(msg.timestamp),
        role: "bot",
        kind: "message",
        text,
        ...(stopReason === "length" ? { truncated: true } : {}),
        ...(stopReason === "toolUse" ? { interim: true } : {}),
      };
    }
    case InternalInputEntry.kind:
      return null;
    case AdmittedUserInputEntry.kind:
      // 已由预投影的 sbot.user_message 展示，这里只是模型输入
      return null;
    default:
      return null;
  }
}

/**
 * 提问的已回答表：只认显式 answer entry。用户发文字不一定是在回答该提问，
 * 是否算答复由 Bot 结合上下文判断，不在这里猜。
 */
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

/** 已超时过期的提问 id 集合 */
export function expiredSetOf(entries: readonly EntryRecord[]): Set<string> {
  const expired = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== ExpiredEntry.kind) continue;
    const data = entryData<ExpiredData>(entry);
    if (data && typeof data.messageId === "string") expired.add(data.messageId);
  }
  return expired;
}

/** 投影一条 entry，并附上它所属的运行（产出它的任务）；客户端按这个把排队用户消息排到该轮输出之后 */
export function projectEntry(
  entry: EntryRecord,
  answers: Map<string, string>,
  options?: { suppressAssistant?: boolean; expired?: ReadonlySet<string> },
): MessageView | null {
  const view = projectEntryRaw(entry, answers, options);
  if (view && entry.byTaskId !== undefined) return { ...view, turn: String(entry.byTaskId) };
  return view;
}

/**
 * 显示顺序：运行进行中入队的用户消息（queuedAfter=T）排在任务 T 产出的消息之后。
 * 其余保持原有顺序；输入已按 transcript 顺序排列，结果稳定可重复。
 */
export function orderByTurn(messages: readonly MessageView[]): MessageView[] {
  const out: MessageView[] = [];
  const used = new Set<number>();
  for (let i = 0; i < messages.length; i += 1) {
    if (used.has(i)) continue;
    const queued = messages[i].queuedAfter;
    if (queued) {
      for (let j = 0; j < messages.length; j += 1) {
        if (used.has(j) || messages[j].turn !== queued) continue;
        used.add(j);
        out.push(messages[j]);
      }
    }
    if (used.has(i)) continue;
    used.add(i);
    out.push(messages[i]);
  }
  return out;
}

/** 从完整 transcript 投影全部用户可见消息（升序，已按回合归组排队消息）。 */
export function projectAll(entries: readonly EntryRecord[]): MessageView[] {
  const answers = answerMapOf(entries);
  const expired = expiredSetOf(entries);
  const tracker = new RunSourceTracker();
  const out: MessageView[] = [];
  for (const entry of entries) {
    const peerOnly = tracker.observe(entry);
    const view = projectEntry(entry, answers, { suppressAssistant: peerOnly, expired });
    if (view) out.push(view);
  }
  return orderByTurn(out);
}
