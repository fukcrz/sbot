import type { Attachment, AttachmentInput, MessageQuote, MessageView } from "@sbot/protocol";
import type { Bot, Server } from "../types";
import type { StoreGet, StoreSet } from "./types";
import {
  currentBot,
  findBot,
  locateBot,
  normalizeAttachment,
  normalizeMessage,
  serverRef,
  toastError,
  updateLastMessage,
  upsertMessage,
} from "./helpers";
import * as api from "../api/client";
import { fileKind, kindFromName, uid } from "../lib/utils";

/** 在途消息加载：命中同一 Bot 的请求时返回同一个 Promise，调用方 await 到真实结果 */
const loadingMessages = new Map<string, Promise<void>>();

async function buildAttachments(
  server: Server,
  botId: string,
  files: File[],
  copyFiles: boolean,
): Promise<{ inputs: AttachmentInput[]; optimistic: Attachment[] }> {
  const uploads: File[] = [];
  const inputs: AttachmentInput[] = [];
  const optimistic: Attachment[] = [];
  for (const file of files) {
    const path = window.sbotDesktop?.getPathForFile?.(file);
    if (path) {
      const kind = fileKind(file) ?? kindFromName(file.name);
      inputs.push({
        type: "local-path",
        path,
        name: file.name,
        size: file.size,
        kind,
        copy: copyFiles,
      });
      optimistic.push({
        id: `local:${path}:${file.name}`,
        name: file.name,
        size: file.size,
        kind,
        path,
        url: "",
      });
    } else {
      uploads.push(file);
    }
  }
  if (uploads.length) {
    const uploaded = await api.uploadFiles(
      serverRef(server),
      botId,
      uploads,
    );
    for (const attachment of uploaded) {
      inputs.push({ type: "uploaded", attachmentId: attachment.id });
      optimistic.push(normalizeAttachment(server, attachment));
    }
  }
  return { inputs, optimistic };
}

export function createChatActions(set: StoreSet, get: StoreGet) {
  const fail = (error: unknown) => toastError((message) => get().showToast(message), error);
  const mergeLatest = async (serverId: string, botId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    try {
      const page = await api.listMessages(
        serverRef(located.server),
        botId,
        { limit: 50 },
      );
      const latest = page.items.map((m) =>
        normalizeMessage(located.server, m),
      );
      set((s) => {
        const bot = findBot(s, serverId, botId);
        if (!bot || !bot.messagesLoaded) return;
        // 已加载的更早消息按 id 保留，快照只用来补齐与更新，不重排本地已有顺序
        const known = new Set(latest.map((m) => m.id));
        const local = bot.messages.filter((m) => !known.has(m.id));
        bot.messages = local;
        for (const m of latest) upsertMessage(bot, m);
        bot.hasMore = page.hasMore;
      });
    } catch {
      // 静默失败：watch 事件或下次加载会补齐
    }
  };

  const clearDraft = (serverId: string, botId: string, uploading: boolean) =>
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      b.draft = "";
      b.draftFiles = [];
      b.draftQuote = undefined;
      b.sending = true;
      b.uploading = uploading;
    });

  const restoreDraft = (
    serverId: string,
    botId: string,
    snapshot: { text: string; files: NonNullable<Bot["draftFiles"]>; quote: MessageQuote | null },
  ) =>
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      if (!b.draft) b.draft = snapshot.text;
      if (!b.draftFiles?.length && snapshot.files.length) b.draftFiles = snapshot.files;
      if (!b.draftQuote && snapshot.quote) b.draftQuote = snapshot.quote;
    });

  const doSend = async () => {
    const state = get();
    const bot = currentBot(state);
    if (!bot || bot.sending) return;
    const located = locateBot(state, bot.id);
    if (!located) return;
    const { server, serverId } = located;
    const botId = bot.id;
    const text = (bot.draft || "").trim();
    const files = bot.draftFiles || [];
    const quote = bot.draftQuote ?? null;
    if (!text && !files.length) return;
    clearDraft(serverId, botId, files.length > 0);
    try {
      const { inputs, optimistic } = await buildAttachments(
        server,
        botId,
        files.map((item) => item.file),
        get().settings.copyFiles,
      );
      const response = await api.sendMessage(serverRef(server), botId, {
        text,
        attachments: inputs.length ? inputs : undefined,
        ...(quote ? { quoteMessageId: quote.id } : {}),
        ...(quote && !quote.text && quote.attachments?.length === 1
          ? { quoteAttachmentPath: quote.attachments[0].path }
          : {}),
        requestId: uid(),
      });
      const message: MessageView = {
        id: response.messageId,
        time: new Date().toISOString(),
        role: "user",
        kind: "message",
        text,
        ...(quote ? { quote } : {}),
        attachments: optimistic.length ? optimistic : undefined,
      };
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b && b.messagesLoaded) {
          upsertMessage(b, message);
          updateLastMessage(b, message);
        }
      });
      void mergeLatest(serverId, botId);
    } catch (error) {
      restoreDraft(serverId, botId, { text, files, quote });
      fail(error);
    } finally {
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b) {
          b.sending = false;
          b.uploading = false;
        }
      });
    }
  };

  return {
    setBotDraft: (botId: string, draft: string) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (located) located.bot.draft = draft;
      }),

    setBotQuote: (botId: string, quote: MessageQuote | null) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (located) located.bot.draftQuote = quote ?? undefined;
      }),

    addBotFiles: (botId: string, files: File[]) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (!located) return;
        located.bot.draftFiles ||= [];
        located.bot.draftFiles.push(
          ...files.map((file) => ({ id: uid(), file })),
        );
      }),

    removeBotFile: (botId: string, index: number) =>
      set((s) => {
        const located = locateBot(s, botId);
        located?.bot.draftFiles?.splice(index, 1);
      }),

    loadMessages: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { server, serverId } = located;
      const key = `${serverId}:${botId}`;
      const existing = loadingMessages.get(key);
      if (existing) return existing;
      const task = (async () => {
        try {
          const page = await api.listMessages(serverRef(server), botId, {
            limit: 50,
          });
          const items = page.items.map((m) => normalizeMessage(server, m));
          set((s) => {
            const bot = findBot(s, serverId, botId);
            if (!bot) return;
            const streaming = bot.messages.filter(
              (m) => m.streaming && !items.some((item) => item.id === m.id),
            );
            bot.messages = [...items, ...streaming];
            bot.hasMore = page.hasMore;
            bot.messagesLoaded = true;
            bot.loadingMore = false;
          });
        } catch (error) {
          fail(error);
        }
      })();
      loadingMessages.set(key, task);
      try {
        await task;
      } finally {
        loadingMessages.delete(key);
      }
    },

    loadMoreMessages: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, server, serverId } = located;
      if (!bot.hasMore || bot.loadingMore || !bot.messages.length) return;
      const key = `${serverId}:${botId}`;
      if (loadingMessages.has(key)) return;
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b) b.loadingMore = true;
      });
      const task = (async () => {
        try {
          const page = await api.listMessages(serverRef(server), botId, {
            before: bot.messages[0].id,
            limit: 50,
          });
          const items = page.items.map((m) => normalizeMessage(server, m));
          set((s) => {
            const b = findBot(s, serverId, botId);
            if (!b) return;
            const known = new Set(b.messages.map((m) => m.id));
            b.messages = [
              ...items.filter((m) => !known.has(m.id)),
              ...b.messages,
            ];
            b.hasMore = page.hasMore;
            b.loadingMore = false;
          });
        } catch (error) {
          set((s) => {
            const b = findBot(s, serverId, botId);
            if (b) b.loadingMore = false;
          });
          fail(error);
        }
      })();
      loadingMessages.set(key, task);
      try {
        await task;
      } finally {
        loadingMessages.delete(key);
      }
    },

    sendMessage: doSend,

    chooseAnswer: async (botId: string, messageId: string, choice: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { server, serverId } = located;
      set((s) => {
        const bot = findBot(s, serverId, botId);
        const message = bot?.messages.find((m) => m.id === messageId);
        if (message?.question) message.question.answered = true;
      });
      try {
        await api.answerQuestion(serverRef(server), botId, messageId, {
          choice,
          requestId: uid(),
        });
        void mergeLatest(serverId, botId);
      } catch (error) {
        set((s) => {
          const bot = findBot(s, serverId, botId);
          const message = bot?.messages.find((m) => m.id === messageId);
          if (message?.question) message.question.answered = false;
        });
        fail(error);
      }
    },
  };
}
