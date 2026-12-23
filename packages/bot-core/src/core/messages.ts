/** 消息、引用、附件与用量 */
import fs from "node:fs";
import path from "node:path";
import type { AnswerQuestionRequest, Attachment, MessageQuote, MessagesPage, MessageView, SendMessageRequest, SendMessageResponse, UsageRange, UsageSummary } from "@sbot/protocol";
import { writeBotJson, type StoredBot } from "../botData.ts";
import type { UploadFileInput, RegisterFileRequest } from "../service.ts";
import { badRequest, classifyKind, ensureDir, isFile, newId, notFound, resolveInside, resolveRealInside, sanitizeFileName } from "../util.ts";
import type { Core } from "./types.ts";
import { QUOTE_MAX_CHARS } from "./shared.ts";

export function createMessages(core: Core) {
  return {
    async listMessages(botId: string, options: { before?: string; around?: string; limit?: number }): Promise<MessagesPage> {
      return core.runtimeOf(botId).listMessages(options ?? {});
    },

    async searchMessages(botId: string, options: { query: string; limit?: number }): Promise<MessageView[]> {
      return core.runtimeOf(botId).searchMessages(options);
    },

    async sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse> {
      const bot = core.readBot(botId);
      const text = typeof req.text === "string" ? req.text : "";
      const inputs = req.attachments ?? [];
      if (text.trim() === "" && inputs.length === 0) throw badRequest("消息内容为空");
      const attachments: Attachment[] = [];
      for (const input of inputs) {
        attachments.push(await core.resolveAttachmentInput(bot, input));
      }
      const quote = await core.resolveQuote(botId, req.quoteMessageId, req.quoteAttachmentPath);
      const result = await core.runtimeOf(botId).submitInput({
        text,
        attachments,
        quote,
        visible: true,
        from: "user",
        requestId: req.requestId ?? newId("req_"),
      });
      return { accepted: true, messageId: result.messageId ?? "" };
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
        url: `/api/bots/${botId}/files/${record.id}`,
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

    async queryUsage(botId: string, range: UsageRange): Promise<UsageSummary> {
      return core.runtimeOf(botId).queryUsage(range);
    },
  };
}
