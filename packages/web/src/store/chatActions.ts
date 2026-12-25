import type { Attachment, AttachmentInput, DocQuote, MessageNoteItem, MessageQuote, MessageView } from "@sbot/protocol";
import type { Bot, DraftDir, Server } from "../types";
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

/** 消息分页大小：加载最新一页、加载更早与释放历史都按这一页保留 */
const MESSAGE_PAGE_SIZE = 50;

/** 在途消息加载：命中同一 Bot 的请求时返回同一个 Promise，调用方 await 到真实结果 */
const loadingMessages = new Map<string, Promise<void>>();

/** 消息窗口代次：切窗口（加载/回到最新、搜索跳转、释放历史）时递增，旧窗口迟到的响应按代次丢弃 */
const windowGenerations = new Map<string, number>();
/** 在途窗口替换计数：替换未完成时不让上翻分页按旧锚点发起 */
const windowSwitches = new Map<string, number>();

const windowKey = (serverId: string, botId: string) => `${serverId}:${botId}`;
const windowGeneration = (key: string) => windowGenerations.get(key) ?? 0;
const windowSwitching = (key: string) => (windowSwitches.get(key) ?? 0) > 0;
const bumpWindowGeneration = (key: string): number => {
  const next = (windowGenerations.get(key) ?? 0) + 1;
  windowGenerations.set(key, next);
  return next;
};
/** 开始一次窗口替换：返回本次代次，结束后必须配对 endWindowSwitch */
const beginWindowSwitch = (key: string): number => {
  windowSwitches.set(key, (windowSwitches.get(key) ?? 0) + 1);
  return bumpWindowGeneration(key);
};
const endWindowSwitch = (key: string) => {
  const left = (windowSwitches.get(key) ?? 0) - 1;
  if (left > 0) windowSwitches.set(key, left);
  else windowSwitches.delete(key);
};
/** 重拉快照时带走本地的流式占位：只有 Bot 仍在运行时才算活跃，漏掉 done 的旧占位不再常驻 */
function keepStreaming(bot: Bot, items: MessageView[]): MessageView[] {
  if (bot.status !== "running") return [];
  return bot.messages.filter((m) => m.streaming && !items.some((item) => item.id === m.id));
}

export async function buildAttachments(
  server: Server,
  botId: string,
  files: File[],
  dirs: DraftDir[],
  copyFiles: boolean,
): Promise<{ inputs: AttachmentInput[]; optimistic: Attachment[] }> {
  const uploads: File[] = [];
  const inputs: AttachmentInput[] = [];
  const optimistic: Attachment[] = [];
  for (const dir of dirs) {
    inputs.push({ type: "local-dir", path: dir.path, name: dir.name });
    optimistic.push({
      id: `localdir:${dir.path}`,
      name: dir.name,
      size: 0,
      kind: "dir",
      path: dir.path,
      url: "",
    });
  }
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
    const key = windowKey(serverId, botId);
    const generation = windowGeneration(key);
    try {
      const page = await api.listMessages(
        serverRef(located.server),
        botId,
        { limit: MESSAGE_PAGE_SIZE },
      );
      const latest = page.items.map((m) =>
        normalizeMessage(located.server, m),
      );
      set((s) => {
        const bot = findBot(s, serverId, botId);
        if (!bot || !bot.messagesLoaded || bot.hasNewer) return;
        // 期间已切到别的窗口：快照属于旧窗口，不再合并
        if (windowGeneration(key) !== generation) return;
        // 已加载的更早消息按 id 保留，快照只用来补齐与更新，不重排本地已有顺序
        const known = new Set(latest.map((m) => m.id));
        const local = bot.messages.filter((m) => !known.has(m.id));
        bot.messages = local;
        for (const m of latest) upsertMessage(bot, m);
      });
    } catch {
      // 静默失败：watch 事件或下次加载会补齐
    }
  };

  /** 丢弃脱离的旧窗口，重新拉取最新一页 */
  const fetchLatest = async (
    server: Server,
    serverId: string,
    botId: string,
  ): Promise<void> => {
    const key = windowKey(serverId, botId);
    const generation = beginWindowSwitch(key);
    try {
      const page = await api.listMessages(serverRef(server), botId, {
        limit: MESSAGE_PAGE_SIZE,
      });
      const items = page.items.map((m) => normalizeMessage(server, m));
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (!b || windowGeneration(key) !== generation) return;
        b.messages = [...items, ...keepStreaming(b, items)];
        b.hasMore = page.hasMore;
        b.hasNewer = false;
        b.messagesLoaded = true;
        b.loadingMore = false;
      });
    } finally {
      endWindowSwitch(key);
    }
  };

  const clearDraft = (serverId: string, botId: string, uploading: boolean) =>
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      b.draft = "";
      b.draftFiles = [];
      b.draftDirs = [];
      b.draftQuote = undefined;
      b.sending = true;
      b.uploading = uploading;
    });

  const restoreDraft = (
    serverId: string,
    botId: string,
    snapshot: {
      text: string;
      files: NonNullable<Bot["draftFiles"]>;
      dirs: NonNullable<Bot["draftDirs"]>;
      quote: MessageQuote | null;
    },
  ) =>
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      if (!b.draft) b.draft = snapshot.text;
      if (!b.draftFiles?.length && snapshot.files.length) b.draftFiles = snapshot.files;
      if (!b.draftDirs?.length && snapshot.dirs.length) b.draftDirs = snapshot.dirs;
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
    const dirs = bot.draftDirs || [];
    const quote = bot.draftQuote ?? null;
    if (!text && !files.length && !dirs.length) return;
    clearDraft(serverId, botId, files.length > 0);
    try {
      const { inputs, optimistic } = await buildAttachments(
        server,
        botId,
        files.map((item) => item.file),
        dirs,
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
        if (b && b.messagesLoaded && !b.hasNewer) {
          upsertMessage(b, message);
          updateLastMessage(b, message);
        }
      });
      if (findBot(get(), serverId, botId)?.hasNewer) {
        void fetchLatest(server, serverId, botId).catch(() => {});
      } else {
        void mergeLatest(serverId, botId);
      }
    } catch (error) {
      restoreDraft(serverId, botId, { text, files, dirs, quote });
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

  /** 文档批注：一条消息只带 docQuote 与可选的整体回复（text），发送成功后本地先插入这条消息 */
  const sendDocQuote = async (botId: string, docQuote: DocQuote, text = ""): Promise<string> => {
    const located = locateBot(get(), botId);
    if (!located) throw new Error("Bot 不存在");
    const { server, serverId } = located;
    const response = await api.sendMessage(serverRef(server), botId, {
      text,
      docQuote,
      requestId: uid(),
    });
    const message: MessageView = {
      id: response.messageId,
      time: new Date().toISOString(),
      role: "user",
      kind: "message",
      text,
      docQuote,
    };
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (b && b.messagesLoaded && !b.hasNewer) {
        upsertMessage(b, message);
        updateLastMessage(b, message);
      }
    });
    if (findBot(get(), serverId, botId)?.hasNewer) {
      void fetchLatest(server, serverId, botId).catch(() => {});
    } else {
      void mergeLatest(serverId, botId);
    }
    return response.messageId;
  };

  /**
   * 普通消息批注合并发送：批注（可跨多条消息）+ 可选整体回复 + 可选附件合成一条消息。
   * 独立于主输入框草稿（不清 bot.draft / draftQuote / draftFiles），发送成功后本地先插入这条消息。
   */
  const sendMessageNotes = async (
    botId: string,
    payload: {
      text: string;
      notes: MessageNoteItem[];
      files: File[];
      dirs: DraftDir[];
      requestId: string;
    },
  ): Promise<string> => {
    const located = locateBot(get(), botId);
    if (!located) throw new Error("Bot 不存在");
    const { server, serverId } = located;
    const { inputs, optimistic } = await buildAttachments(
      server,
      botId,
      payload.files,
      payload.dirs,
      get().settings.copyFiles,
    );
    const response = await api.sendMessage(serverRef(server), botId, {
      text: payload.text,
      attachments: inputs.length ? inputs : undefined,
      messageNotes: payload.notes,
      requestId: payload.requestId,
    });
    const message: MessageView = {
      id: response.messageId,
      time: new Date().toISOString(),
      role: "user",
      kind: "message",
      text: payload.text,
      messageNotes: payload.notes,
      ...(optimistic.length ? { attachments: optimistic } : {}),
    };
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (b && b.messagesLoaded && !b.hasNewer) {
        upsertMessage(b, message);
        updateLastMessage(b, message);
      }
    });
    if (findBot(get(), serverId, botId)?.hasNewer) {
      void fetchLatest(server, serverId, botId).catch(() => {});
    } else {
      void mergeLatest(serverId, botId);
    }
    return response.messageId;
  };

  return {
    sendDocQuote,
    sendMessageNotes,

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

    addBotDirs: (botId: string, dirs: { name: string; path: string }[]) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (!located) return;
        const list = (located.bot.draftDirs ||= []);
        for (const dir of dirs) {
          if (!dir.path || list.some((item) => item.path === dir.path)) continue;
          list.push({ id: uid(), name: dir.name, path: dir.path });
        }
      }),

    removeBotDir: (botId: string, index: number) =>
      set((s) => {
        const located = locateBot(s, botId);
        located?.bot.draftDirs?.splice(index, 1);
      }),

    loadMessages: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { server, serverId } = located;
      const key = windowKey(serverId, botId);
      const existing = loadingMessages.get(key);
      if (existing) return existing;
      const generation = beginWindowSwitch(key);
      const task = (async () => {
        try {
          const page = await api.listMessages(serverRef(server), botId, {
            limit: MESSAGE_PAGE_SIZE,
          });
          const items = page.items.map((m) => normalizeMessage(server, m));
          set((s) => {
            const bot = findBot(s, serverId, botId);
            if (!bot || windowGeneration(key) !== generation) return;
            bot.messages = [...items, ...keepStreaming(bot, items)];
            bot.hasMore = page.hasMore;
            bot.hasNewer = false;
            bot.messagesLoaded = true;
            bot.loadingMore = false;
            bot.loadingNewer = false;
          });
        } catch (error) {
          fail(error);
        } finally {
          endWindowSwitch(key);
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
      const key = windowKey(serverId, botId);
      if (loadingMessages.has(key)) return;
      // 正在切窗口（回到最新/搜索跳转）时不按旧窗口的锚点分页
      if (windowSwitching(key)) return;
      const generation = windowGeneration(key);
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b) b.loadingMore = true;
      });
      const task = (async () => {
        try {
          const page = await api.listMessages(serverRef(server), botId, {
            before: bot.messages[0].id,
            limit: MESSAGE_PAGE_SIZE,
          });
          const items = page.items.map((m) => normalizeMessage(server, m));
          set((s) => {
            const b = findBot(s, serverId, botId);
            if (!b) return;
            // 迟到分页：窗口已换代，不能拼进新窗口，也不能改它的 hasMore
            if (windowGeneration(key) !== generation) {
              b.loadingMore = false;
              return;
            }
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

    jumpToMessage: async (botId: string, messageId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, server, serverId } = located;
      if (bot.messages.some((m) => m.id === messageId)) {
        set((s) => {
          const b = findBot(s, serverId, botId);
          if (b) b.pendingJumpId = messageId;
        });
        return;
      }
      const key = windowKey(serverId, botId);
      const generation = beginWindowSwitch(key);
      try {
        const page = await api.listMessages(serverRef(server), botId, {
          around: messageId,
          limit: MESSAGE_PAGE_SIZE,
        });
        const items = page.items.map((m) => normalizeMessage(server, m));
        // 期间已切到别的窗口：迟到的 around 响应不再覆盖当前窗口
        if (windowGeneration(key) !== generation) return;
        if (!items.some((m) => m.id === messageId)) {
          get().showToast("原消息不存在或已删除");
          return;
        }
        set((s) => {
          const b = findBot(s, serverId, botId);
          if (!b || windowGeneration(key) !== generation) return;
          // 历史窗口不带最新窗口的流式占位：流式内容属于最新窗口，回来时再拉
          b.messages = items;
          b.hasMore = page.hasMore;
          b.hasNewer = page.hasNewer;
          b.messagesLoaded = true;
          b.loadingMore = false;
          b.pendingJumpId = messageId;
        });
      } catch (error) {
        fail(error);
      } finally {
        endWindowSwitch(key);
      }
    },

    clearPendingJump: (botId: string) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (located) located.bot.pendingJumpId = undefined;
      }),

    returnToLatest: async (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, server, serverId } = located;
      if (bot.loadingNewer) return;
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b) b.loadingNewer = true;
      });
      try {
        await fetchLatest(server, serverId, botId);
      } catch (error) {
        fail(error);
      } finally {
        set((s) => {
          const b = findBot(s, serverId, botId);
          if (b) b.loadingNewer = false;
        });
      }
    },

    releaseHistory: (botId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { bot, serverId } = located;
      if (bot.hasNewer || bot.messages.length <= MESSAGE_PAGE_SIZE) return;
      // 释放后是新窗口：在途的旧分页响应作废
      bumpWindowGeneration(windowKey(serverId, botId));
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (!b || b.hasNewer || b.messages.length <= MESSAGE_PAGE_SIZE) return;
        b.messages = b.messages.slice(-MESSAGE_PAGE_SIZE);
        b.hasMore = true;
      });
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
