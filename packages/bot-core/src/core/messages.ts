/** 消息、引用、附件与用量 */
import fs from "node:fs";
import path from "node:path";
import type { AnswerQuestionRequest, Attachment, DocQuote, MessageNoteItem, MessageQuote, MessagesPage, MessageView, SendMessageRequest, SendMessageResponse, UsageRange, UsageSourceFilter, UsageSummary } from "@sbot/protocol";
import { messageIdFor, type BotInputDraft } from "@sbot/runtime";
import { writeBotJson, type StoredBot } from "../botData.ts";
import type { UploadFileInput, RegisterDirectoryRequest, RegisterFileRequest } from "../service.ts";
import { badRequest, classifyKind, ensureDir, isFile, newId, notFound, resolveInside, resolveRealInside, sanitizeFileName } from "../util.ts";
import type { Core } from "./types.ts";
import { QUOTE_MAX_CHARS, isAnnotatableSource, normalizeDocQuote, normalizeMessageNotes } from "./shared.ts";
import { SCHEDULER_PRIORITY, type SchedulerPriority } from "../tasks.ts";
import { withArchivedHistory } from "./archivedHistory.ts";

function schedulerEventId(requestId: string): string {
  return `scheduler:${requestId}`;
}

export type SchedulerPayload = {
  text: string;
  attachments?: Attachment[];
  quote?: MessageQuote;
  docQuote?: DocQuote;
  /** 普通消息批注（多条合并发送），与 docQuote 互斥；role 已按来源消息回填 */
  messageNotes?: MessageNoteItem[];
  wake?: string;
  visible?: boolean;
  from?: "user" | "wake";
  peerOrigin?: BotInputDraft["peer"];
};

/** 批处理字符口径：正文 + 文档批注 + 消息批注（批注消息正文可以为空，不能只按正文算体积） */
function payloadChars(payload: SchedulerPayload): number {
  return (
    payload.text.length +
    (payload.docQuote ? JSON.stringify(payload.docQuote).length : 0) +
    (payload.messageNotes ? JSON.stringify(payload.messageNotes).length : 0)
  );
}

export function encodeSchedulerPayload(source: string, payload: SchedulerPayload): string {
  return `${source}|payload:${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

export function decodeSchedulerPayload(source: string): { source: string } & SchedulerPayload | null {
  const marker = "|payload:";
  const index = source.indexOf(marker);
  if (index < 0) return null;
  try {
    const payload = JSON.parse(Buffer.from(source.slice(index + marker.length), "base64url").toString("utf8")) as {
      text?: unknown; attachments?: unknown; quote?: unknown; docQuote?: unknown; messageNotes?: unknown; wake?: unknown; visible?: unknown; from?: unknown;
      peerOrigin?: { botId?: unknown; name?: unknown };
    };
    if (typeof payload.text !== "string") return null;
    const peer = payload.peerOrigin;
    return {
      source: source.slice(0, index),
      text: payload.text,
      ...(Array.isArray(payload.attachments) ? { attachments: payload.attachments as Attachment[] } : {}),
      ...(payload.quote && typeof payload.quote === "object" ? { quote: payload.quote as MessageQuote } : {}),
      ...(payload.docQuote && typeof payload.docQuote === "object" && !Array.isArray(payload.docQuote) ? { docQuote: payload.docQuote as DocQuote } : {}),
      ...(Array.isArray(payload.messageNotes) ? { messageNotes: payload.messageNotes as MessageNoteItem[] } : {}),
      ...(typeof payload.wake === "string" ? { wake: payload.wake } : {}),
      ...(typeof payload.visible === "boolean" ? { visible: payload.visible } : {}),
      ...(payload.from === "user" || payload.from === "wake" ? { from: payload.from } : {}),
      ...(payload.visible === false && typeof peer?.botId === "string" && peer.botId && typeof peer.name === "string"
        ? { peerOrigin: { botId: peer.botId, name: peer.name } }
        : {}),
    };
  } catch {
    return null;
  }
}

async function recordSchedulerEvent(core: Core, botId: string, input: { requestId: string; type: string; source: string; priority: SchedulerPriority; payload: SchedulerPayload }): Promise<string> {
  const event = await core.appendMatterEvent(botId, {
    id: schedulerEventId(input.requestId),
    type: input.type,
    source: encodeSchedulerPayload(input.source, input.payload),
    priority: input.priority,
  });
  return event.id;
}

const USER_BATCH_WINDOW_MS = 300;
const USER_BATCH_MAX_COUNT = 8;
const USER_BATCH_MAX_CHARS = 12_000;

type SchedulerAdmission = {
  botId: string;
  eventId: string;
  requestId: string;
};

export function createMessages(core: Core) {
  const drainTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const draining = new Set<string>();
  const drainAgain = new Set<string>();

  const pendingEvents = (botId: string) => core.listMatterEvents(botId)
    .filter((event) => event?.handledStatus === "pending" && typeof event.id === "string" && typeof event.source === "string" && decodeSchedulerPayload(event.source))
    .sort((a, b) => (SCHEDULER_PRIORITY[a.priority] - SCHEDULER_PRIORITY[b.priority]) || (a.sequence - b.sequence));

  const drain = async (botId: string): Promise<void> => {
    if (core.readBotOrNull(botId)?.archivedAt) return;
    if (!core.handles.has(botId) || retryTimers.has(botId)) return;
    if (draining.has(botId)) {
      drainAgain.add(botId);
      return;
    }
    draining.add(botId);
    let hasMore = false;
    try {
      // Select a bounded batch, but submit each message separately so message identity and order remain visible.
      const pending = pendingEvents(botId);
      const selected: typeof pending = [];
      let userChars = 0;
      for (const event of pending) {
        const payload = decodeSchedulerPayload(event.source);
        if (!payload) continue;
        const isUser = event.priority === "user";
        if (isUser && selected.some((item) => item.priority !== "user")) continue;
        const chars = payloadChars(payload);
        if (isUser && (selected.length >= USER_BATCH_MAX_COUNT || (selected.length > 0 && userChars + chars > USER_BATCH_MAX_CHARS))) break;
        selected.push(event);
        if (isUser) userChars += chars;
        if (selected.length >= USER_BATCH_MAX_COUNT || userChars >= USER_BATCH_MAX_CHARS) break;
      }
      hasMore = pending.length > selected.length;
      const admitted: Array<{ eventId: string; input: BotInputDraft; requestId: string }> = [];
      for (const event of selected) {
        const payload = decodeSchedulerPayload(event.source);
        if (!payload) continue;
        const requestId = event.id.startsWith("scheduler:") ? event.id.slice("scheduler:".length) : event.id;
        if (payload.visible !== false) {
          await core.runtimeOf(botId).admitUserMessage({
            text: payload.text,
            ...(payload.attachments ? { attachments: payload.attachments } : {}),
            ...(payload.quote ? { quote: payload.quote } : {}),
            ...(payload.docQuote ? { docQuote: payload.docQuote } : {}),
            ...(payload.messageNotes ? { messageNotes: payload.messageNotes } : {}),
            visible: true,
            from: payload.from,
            wake: payload.wake,
            requestId,
          });
        }
        admitted.push({
          eventId: event.id,
          requestId,
          input: {
            text: payload.text,
            ...(payload.attachments ? { attachments: payload.attachments } : {}),
            ...(payload.quote ? { quote: payload.quote } : {}),
            ...(payload.docQuote ? { docQuote: payload.docQuote } : {}),
            ...(payload.messageNotes ? { messageNotes: payload.messageNotes } : {}),
            visible: payload.visible ?? true,
            from: payload.from ?? (payload.visible === false ? "wake" : "user"),
            ...(payload.wake ? { wake: payload.wake } : {}),
            ...(payload.peerOrigin ? { peer: payload.peerOrigin } : {}),
            requestId,
            ...(payload.visible !== false ? { admitted: true } : {}),
          },
        });
      }
      if (admitted.length > 0) {
        await core.runtimeOf(botId).submitInputBatch(admitted.map((item) => item.input));
        for (const item of admitted) await core.updateMatterEvent(botId, item.eventId, "handled");
      }
    } catch {
      if (!retryTimers.has(botId)) {
        retryTimers.set(botId, setTimeout(() => {
          retryTimers.delete(botId);
          scheduleDrain(botId, true);
        }, 1_000));
      }
    } finally {
      draining.delete(botId);
      // 失败由 retryTimer 负责，不能在 finally 同步重入并绕过退避。
      if ((drainAgain.delete(botId) || hasMore) && !retryTimers.has(botId)) scheduleDrain(botId, true);
    }
  };

  const scheduleDrain = (botId: string, immediate = false): void => {
    if (immediate) {
      void drain(botId);
      return;
    }
    if (drainTimers.has(botId)) return;
    drainTimers.set(botId, setTimeout(() => {
      drainTimers.delete(botId);
      void drain(botId);
    }, USER_BATCH_WINDOW_MS));
  };

  const admitSchedulerEvent = async (input: SchedulerAdmission): Promise<void> => {
    const pending = pendingEvents(input.botId);
    const event = pending.find((item) => item.id === input.eventId);
    const payload = event ? decodeSchedulerPayload(event.source) : null;
    let userCharsThroughEvent = 0;
    let userCountThroughEvent = 0;
    for (const item of pending) {
      if (item.priority !== "user") continue;
      const itemPayload = decodeSchedulerPayload(item.source);
      if (!itemPayload) continue;
      userCharsThroughEvent += payloadChars(itemPayload);
      userCountThroughEvent += 1;
      if (item.id === input.eventId) break;
    }
    const immediate = event?.priority !== "user" || pending.some((item) => item.priority !== "user") ||
      userCountThroughEvent >= USER_BATCH_MAX_COUNT || userCharsThroughEvent >= USER_BATCH_MAX_CHARS ||
      (payload ? payloadChars(payload) : 0) >= USER_BATCH_MAX_CHARS;
    scheduleDrain(input.botId, immediate);
  };

  return {
    async enqueueSchedulerEvent(botId: string, input: { requestId: string; type: string; source: string; priority: SchedulerPriority; payload: SchedulerPayload }): Promise<string> {
      return core.withAdmissionLock(async () => {
        core.assertActive(botId);
        const eventId = await recordSchedulerEvent(core, botId, input);
        const payload = input.payload;
        if (payload.visible !== false) {
          await core.runtimeOf(botId).admitUserMessage({
            text: payload.text,
            ...(payload.attachments ? { attachments: payload.attachments } : {}),
            ...(payload.quote ? { quote: payload.quote } : {}),
            ...(payload.docQuote ? { docQuote: payload.docQuote } : {}),
            ...(payload.messageNotes ? { messageNotes: payload.messageNotes } : {}),
            visible: true,
            from: payload.from,
            wake: payload.wake,
            requestId: input.requestId,
          });
        }
        await admitSchedulerEvent({ botId, eventId, requestId: input.requestId });
        return eventId;
      });
    },

    async replayPendingSchedulerEvents(botId: string): Promise<void> {
      if (core.readBotOrNull(botId)?.archivedAt) return;
      await drain(botId);
    },

    async _drainSchedulerEvents(botId: string): Promise<void> {
      await drain(botId);
    },

    async listMessages(botId: string, options: { before?: string; around?: string; after?: string; limit?: number }): Promise<MessagesPage> {
      const bot = core.readBot(botId);
      if (bot.archivedAt) {
        return core.withAdmissionLock(async () => {
          if (!core.readBot(botId).archivedAt) return core.runtimeOf(botId).listMessages(options ?? {});
          const dir = core.botDirOf(botId);
          if (!fs.existsSync(path.join(dir, "runtime.sqlite"))) return { items: [], hasMore: false, hasNewer: false };
          return withArchivedHistory(dir, (runtime) => runtime.listMessages(options ?? {}));
        });
      }
      return core.runtimeOf(botId).listMessages(options ?? {});
    },

    async searchMessages(botId: string, options: { query: string; limit?: number }): Promise<MessageView[]> {
      const bot = core.readBot(botId);
      if (bot.archivedAt) {
        return core.withAdmissionLock(async () => {
          if (!core.readBot(botId).archivedAt) return core.runtimeOf(botId).searchMessages(options);
          const dir = core.botDirOf(botId);
          if (!fs.existsSync(path.join(dir, "runtime.sqlite"))) return [];
          return withArchivedHistory(dir, (runtime) => runtime.searchMessages(options));
        });
      }
      return core.runtimeOf(botId).searchMessages(options);
    },

    async sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse> {
      const bot = core.readBot(botId);
      const text = typeof req.text === "string" ? req.text : "";
      const inputs = req.attachments ?? [];
      // 文档批注单独成一条消息：正文与附件都可以为空
      const docQuote = req.docQuote === undefined ? undefined : normalizeDocQuote(req.docQuote);
      // 普通消息批注：先校验结构与长度（在解析附件之前，不合法时不留下已上传/复制的附件）
      const rawNotes = req.messageNotes === undefined ? undefined : normalizeMessageNotes(req.messageNotes);
      if (docQuote && rawNotes) throw badRequest("文档批注与消息批注不能同时发送", "message_note_conflict");
      let messageNotes: MessageNoteItem[] | undefined;
      if (rawNotes) {
        // 一次扫描批量取来源消息，逐条校验可批注性并回填服务端权威的作者角色
        const sources = await core.runtimeOf(botId).getMessagesByIds(rawNotes.map((note) => note.messageId));
        messageNotes = rawNotes.map((note, index) => {
          const source = sources.get(note.messageId);
          if (!source || !isAnnotatableSource(source)) {
            throw badRequest(`第 ${index + 1} 条批注的原消息不存在或不可批注`, "message_note_source_invalid");
          }
          return { messageId: note.messageId, role: source.role as MessageNoteItem["role"], excerpt: note.excerpt, comment: note.comment };
        });
      }
      if (text.trim() === "" && inputs.length === 0 && !docQuote && !messageNotes) throw badRequest("消息内容为空");
      const attachments: Attachment[] = [];
      for (const input of inputs) {
        attachments.push(await core.resolveAttachmentInput(bot, input));
      }
      // 带文档批注时不解析引用回复：文件来源由 docQuote.path 承担
      const quote = docQuote ? undefined : await core.resolveQuote(botId, req.quoteMessageId, req.quoteAttachmentPath);
      const requestId = req.requestId || newId("req_");
      await this.enqueueSchedulerEvent(botId, {
        requestId,
        type: "user_message",
        source: "user",
        priority: "user",
        payload: {
          text,
          attachments,
          quote,
          ...(docQuote ? { docQuote } : {}),
          ...(messageNotes ? { messageNotes } : {}),
          visible: true,
          from: "user",
        },
      });
      return { accepted: true, messageId: messageIdFor(requestId) };
    },

    /** 引用回复：按消息 id 取被引用消息的作者、文本与附件摘要快照；给 attachmentPath 时只引用该附件。 */
    async resolveQuote(botId: string, messageId: string | undefined, attachmentPath?: string): Promise<MessageQuote | undefined> {
      if (!messageId) return undefined;
      const message = await core.runtimeOf(botId).getMessage(messageId);
      if (!message) throw notFound(`引用的消息不存在：${messageId}`, "quoted_message_not_found");
      if (message.role !== "user" && message.role !== "bot") {
        throw badRequest("只能引用用户消息或 Bot 消息", "quote_unsupported");
      }
      const all = (message.attachments ?? []).map((att) => ({
        name: att.name,
        kind: att.kind,
        path: att.path,
      }));
      const attachments = attachmentPath === undefined ? all : all.filter((att) => att.path === attachmentPath);
      if (attachmentPath !== undefined && attachments.length === 0) {
        throw badRequest("被引用的附件不存在", "quote_attachment_not_found");
      }
      if (attachmentPath === undefined && message.text.trim() === "" && attachments.length === 0) {
        throw badRequest("被引用的消息没有文字或附件", "quote_empty");
      }
      return {
        id: message.id,
        role: message.role,
        text: attachmentPath === undefined ? (message.text.length > QUOTE_MAX_CHARS ? `${message.text.slice(0, QUOTE_MAX_CHARS)}…` : message.text) : "",
        ...(attachments.length ? { attachments } : {}),
      };
    },

    attachmentFromRecord(botId: string, record: StoredBot["attachments"][string]): Attachment {
      const abs = record.external ? record.path : path.resolve(core.botDirOf(botId), ...record.path.split("/"));
      return {
        id: record.id,
        name: record.name,
        size: record.size,
        kind: record.kind,
        path: abs,
        // 目录引用没有可下载的字节流，不给文件 URL
        url: record.kind === "dir" ? "" : `/api/bots/${botId}/files/${record.id}`,
      };
    },

    async resolveAttachmentInput(bot: StoredBot, input: NonNullable<SendMessageRequest["attachments"]>[number]): Promise<Attachment> {
      if (input.type === "uploaded") {
        const record = bot.attachments?.[input.attachmentId];
        if (!record) throw notFound(`附件不存在：${input.attachmentId}`, "attachment_not_found");
        return core.attachmentFromRecord(bot.id, record);
      }
      if (input.type === "local-path") {
        return core.registerFile(bot.id, {
          path: input.path,
          copy: input.copy,
          name: input.name,
          size: input.size,
          kind: input.kind,
        });
      }
      if (input.type === "local-dir") {
        return core.registerDirectory(bot.id, { path: input.path, name: input.name });
      }
      if (input.type === "path") {
        const rel = input.path;
        let abs: string;
        if (rel.startsWith("files/")) abs = resolveInside(core.botDirOf(bot.id), rel);
        else if (path.isAbsolute(rel)) abs = resolveRealInside(core.botDirOf(bot.id), rel, "附件路径越界");
        else abs = resolveInside(core.botDirOf(bot.id), rel);
        if (!isFile(abs)) throw notFound(`文件不存在：${rel}`, "file_not_found");
        const botDir = core.botDirOf(bot.id);
        const relPath = path.relative(botDir, abs).split(path.sep).join("/");
        return core.withDefsLock(async () => {
          const fresh = core.readBot(bot.id);
          const existing = Object.values(fresh.attachments ?? {}).find((record) => record.path === relPath);
          if (existing) return core.attachmentFromRecord(bot.id, existing);
          const stat = fs.statSync(abs);
          const name = sanitizeFileName(input.name ?? path.basename(abs));
          const record = { id: newId("file_"), name, size: stat.size, kind: input.kind ?? classifyKind(name), path: relPath };
          fresh.attachments = { ...(fresh.attachments ?? {}), [record.id]: record };
          writeBotJson(core.botDirOf(bot.id), fresh);
          return core.attachmentFromRecord(bot.id, record);
        });
      }
      throw badRequest("未知的附件引用类型", "invalid_attachment");
    },

    async uploadFiles(botId: string, files: UploadFileInput[]): Promise<Attachment[]> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        bot.attachments = bot.attachments ?? {};
        const out: Attachment[] = [];
        const filesRoot = path.join(core.botDirOf(botId), "files");
        ensureDir(filesRoot);
        for (const file of files) {
          const name = sanitizeFileName(file.name || "file");
          const id = newId("file_");
          const relPath = `files/${id}__${name}`;
          const abs = path.join(filesRoot, `${id}__${name}`);
          fs.writeFileSync(abs, file.data);
          const record = {
            id,
            name,
            size: file.data.length,
            kind: classifyKind(name, file.mime),
            path: relPath,
          };
          bot.attachments[id] = record;
          out.push(core.attachmentFromRecord(botId, record));
        }
        writeBotJson(core.botDirOf(botId), bot);
        return out;
      });
    },

    async registerFile(botId: string, req: RegisterFileRequest): Promise<Attachment> {
      return core.withDefsLock(async () => {
        const rawPath = String(req.path ?? "").trim();
        if (rawPath === "" || rawPath.includes("\0")) throw badRequest("文件路径不合法", "invalid_path");
        if (!path.isAbsolute(rawPath)) throw badRequest("必须提供本机绝对路径", "invalid_path");
        let stat: fs.Stats;
        try {
          stat = fs.statSync(rawPath);
        } catch {
          throw notFound(`文件不存在：${rawPath}`, "file_not_found");
        }
        if (!stat.isFile()) throw badRequest("不是一个文件", "invalid_path");
        const bot = core.readBot(botId);
        bot.attachments = bot.attachments ?? {};
        const name = sanitizeFileName(req.name ?? path.basename(rawPath));
        const kind = req.kind ?? classifyKind(name);
        const id = newId("file_");
        let record: StoredBot["attachments"][string];
        if (req.copy) {
          if (stat.size > 200 * 1024 * 1024) throw badRequest("文件过大（上限 200MB）", "too_large");
          const filesRoot = path.join(core.botDirOf(botId), "files");
          ensureDir(filesRoot);
          const relPath = `files/${id}__${name}`;
          fs.copyFileSync(rawPath, path.join(filesRoot, `${id}__${name}`));
          record = { id, name, size: stat.size, kind, path: relPath };
        } else {
          record = { id, name, size: req.size && Number.isInteger(req.size) ? req.size : stat.size, kind, path: rawPath, external: true };
        }
        bot.attachments[id] = record;
        writeBotJson(core.botDirOf(botId), bot);
        return core.attachmentFromRecord(botId, record);
      });
    },

    async registerDirectory(botId: string, req: RegisterDirectoryRequest): Promise<Attachment> {
      return core.withDefsLock(async () => {
        const rawPath = String(req.path ?? "").trim();
        if (rawPath === "" || rawPath.includes("\0")) throw badRequest("目录路径不合法", "invalid_path");
        if (!path.isAbsolute(rawPath)) throw badRequest("必须提供本机绝对路径", "invalid_path");
        let stat: fs.Stats;
        try {
          stat = fs.statSync(rawPath);
        } catch {
          throw notFound(`目录不存在：${rawPath}`, "dir_not_found");
        }
        if (!stat.isDirectory()) throw badRequest("不是一个目录", "invalid_path");
        const bot = core.readBot(botId);
        bot.attachments = bot.attachments ?? {};
        const name = sanitizeFileName(req.name ?? path.basename(rawPath));
        const id = newId("file_");
        // 目录只登记原路径引用，不复制内容也不打包
        const record = { id, name, size: 0, kind: "dir", path: rawPath, external: true };
        bot.attachments[id] = record;
        writeBotJson(core.botDirOf(botId), bot);
        return core.attachmentFromRecord(botId, record);
      });
    },

    async resolveFile(botId: string, fileId: string): Promise<{ path: string; name: string; kind: string } | null> {
      const bot = core.readBotOrNull(botId);
      if (!bot) return null;
      const record = bot.attachments?.[fileId];
      if (!record) return null;
      const abs = record.external ? record.path : path.resolve(core.botDirOf(botId), ...record.path.split("/"));
      if (!isFile(abs)) return null;
      return { path: abs, name: record.name, kind: record.kind };
    },

    async answerQuestion(botId: string, messageId: string, req: AnswerQuestionRequest): Promise<{ ok: true }> {
      if (typeof req?.choice !== "string" || req.choice.trim() === "") throw badRequest("请选择或输入回复内容");
      await core.runtimeOf(botId).answerQuestion(messageId, req.choice);
      return { ok: true };
    },

    async abortBot(botId: string): Promise<{ ok: true }> {
      await core.runtimeOf(botId).abortRoot();
      return { ok: true };
    },

    async queryUsage(botId: string, range: UsageRange, source: UsageSourceFilter = "all", provider = ""): Promise<UsageSummary> {
      return await core.runtimeOf(botId).queryUsage(range, source, provider);
    },
  };
}
