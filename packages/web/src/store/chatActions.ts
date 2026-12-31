import type { Attachment, AttachmentInput, DocQuote, MessageNoteItem, MessageQuote, MessageView } from "@sbot/protocol";
import { MULTI_QUOTE_MAX_ITEMS, mergeQuoteSelections, quoteSelectionKey } from "@sbot/protocol";
import type { Bot, DraftDir, DraftQuote, Server } from "../types";
import type { StoreGet, StoreSet } from "./types";
import {
  currentBot,
  findBot,
  locateBot,
  mergeSummary,
  normalizeAttachment,
  normalizeTurnOrder,
  normalizeMessage,
  serverRef,
  toastError,
  updateLastMessage,
  upsertMessage,
  upsertOwnMessage,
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
/**
 * 快照按服务器顺序整体覆盖时，保留快照之外本地更新的消息：已乐观插入但快照未包含的本人消息、
 * 仍在运行的流式占位（漏掉 done 的旧占位不再常驻），按当前相对顺序接在快照末尾。
 * 比快照首条更早的本地消息是已加载的更早历史或旧窗口残留，不随最新快照保留。
 */
function localTail(bot: Bot, items: MessageView[]): MessageView[] {
  const known = new Set(items.map((m) => m.id));
  let lastKnown = -1;
  for (let i = bot.messages.length - 1; i >= 0; i -= 1) {
    if (known.has(bot.messages[i].id)) {
      lastKnown = i;
      break;
    }
  }
  const keepable = (m: MessageView) => !m.streaming || bot.status === "running";
  const runningStream = (m: MessageView) => m.streaming && bot.status === "running" && !known.has(m.id);
  // 本地与快照没有交集：快照为空时保留本地（首条乐观消息尚未落库），否则本地是别的窗口，不并入最新窗口
  if (lastKnown < 0) return items.length === 0 ? bot.messages.filter(keepable) : [];
  // 保留：本地已知消息之后的尾部项（乐观消息、流式占位）+ 夹在已知消息之间仍在运行的流式占位
  // （入队用户消息排到回合输出之后，占位可能落在快照内消息之前）；夹在中间的其它本地项是更早历史。
  // 顺序交给 normalizeTurnOrder 归组。
  const tail = bot.messages.slice(lastKnown + 1).filter(keepable);
  const streamBetween = bot.messages.slice(0, lastKnown).filter(runningStream);
  return [...streamBetween, ...tail];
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

/**
 * 仅「当前可恢复失败」可操作：最新一条消息就是该失败提示、处于最新窗口、Bot 空闲且无在途继续请求。
 * 旧版本写入的失败提示没有 failure 字段，不会显示操作入口。
 */
function canContinueFailure(bot: Bot | undefined, messageId: string): boolean {
  if (!bot || bot.continuingFailure) return false;
  if (bot.hasNewer || bot.status === "running") return false;
  const last = bot.messages[bot.messages.length - 1];
  return (
    !!last &&
    last.id === messageId &&
    last.role === "system" &&
    last.kind === "message" &&
    last.failure?.recoverable === true
  );
}

export function createChatActions(set: StoreSet, get: StoreGet) {
  const fail = (error: unknown) => toastError((message) => get().showToast(message), error);
  /** 标记/解除某条失败提示上的继续操作在途（禁用按钮，防连点与切换模型重入） */
  const setContinuing = (botId: string, messageId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    set((s) => {
      const bot = findBot(s, located.serverId, botId);
      if (bot) bot.continuingFailure = messageId;
    });
  };
  const clearContinuing = (botId: string, messageId: string) => {
    const located = locateBot(get(), botId);
    if (!located) return;
    set((s) => {
      const bot = findBot(s, located.serverId, botId);
      if (bot && bot.continuingFailure === messageId) delete bot.continuingFailure;
    });
  };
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
        // 快照顺序即服务器顺序；按本地相对位置区分快照外的本地消息：
        // 位于本地首个快照内消息之前的是已加载的更早历史（放前面），位于最后一个快照内消息之后的是
        // 乐观消息/流式占位（接末尾）；夹在中间的不属于最新窗口，不再保留。不能按 time 判断：
        // 排队回复的 time 早于其后发送的本人消息，按 time 会把更早历史里的旧消息误搬到末尾。
        const known = new Set(latest.map((m) => m.id));
        const msgs = bot.messages;
        let firstKnown = -1;
        let lastKnown = -1;
        for (let i = 0; i < msgs.length; i += 1) {
          if (!known.has(msgs[i].id)) continue;
          if (firstKnown < 0) firstKnown = i;
          lastKnown = i;
        }
        if (firstKnown < 0) {
          const keepable = (m: MessageView) => !m.streaming || bot.status === "running";
          bot.messages = latest.length === 0 ? msgs.filter(keepable) : [...latest];
        } else {
          const older = msgs.slice(0, firstKnown).filter((m) => !known.has(m.id));
          // 夹在快照已知消息之间仍在运行的流式占位（回合输出排在排队用户消息之前）不能丢；其它夹心本地项是更早历史
          const runningStream = (m: MessageView) =>
            m.streaming && bot.status === "running" && !known.has(m.id);
          const streamBetween = msgs.slice(firstKnown, lastKnown + 1).filter(runningStream);
          const newer = msgs
            .slice(lastKnown + 1)
            .filter((m) => !known.has(m.id) && (!m.streaming || bot.status === "running"));
          bot.messages = [...older, ...latest, ...streamBetween, ...newer];
        }
        normalizeTurnOrder(bot);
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
    // 切窗期间到达的推送仍会被窗口门槛拦下（hasNewer 尚未清除），记下起点用于切完后补一次快照
    const droppedBefore = findBot(get(), serverId, botId)?.droppedLive ?? 0;
    try {
      const page = await api.listMessages(serverRef(server), botId, {
        limit: MESSAGE_PAGE_SIZE,
      });
      const items = page.items.map((m) => normalizeMessage(server, m));
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (!b || windowGeneration(key) !== generation) return;
        b.messages = [...items, ...localTail(b, items)];
        normalizeTurnOrder(b);
        b.hasMore = page.hasMore;
        b.hasNewer = false;
        b.messagesLoaded = true;
        b.loadingMore = false;
        delete b.unseenMessages;
      });
    } finally {
      endWindowSwitch(key);
    }
    // 切窗途中被拦下的实时消息没有随快照落进界面：再用一次最新快照补齐，避免「回复要等下一条才出现」
    const droppedNow = findBot(get(), serverId, botId)?.droppedLive ?? 0;
    if (droppedNow !== droppedBefore) void mergeLatest(serverId, botId);
  };

  /** 发送成功后清空输入草稿内容；发送期间草稿一直保留，失败时无需按空字段拼回 */
  const clearDraftContent = (serverId: string, botId: string) =>
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      b.draft = "";
      b.draftFiles = [];
      b.draftDirs = [];
      b.draftQuotes = undefined;
    });

  /** 目标服务器是否声明某项能力：未知或请求失败按不支持处理，由调用方保留草稿并提示 */
  const serverSupportsFeature = async (server: Server, feature: string): Promise<boolean> => {
    try {
      const health = await api.getServerHealth(serverRef(server));
      return Array.isArray(health.features) && health.features.includes(feature);
    } catch {
      return false;
    }
  };

  /** 草稿引用转发送选择：attachmentPath 缺省为整条，不从正文或附件数量反推 */
  const selectionOf = (quote: DraftQuote): { messageId: string; attachmentPath?: string } => ({
    messageId: quote.id,
    ...(quote.attachmentPath !== undefined ? { attachmentPath: quote.attachmentPath } : {}),
  });

  /** 去掉草稿专属字段，按服务端快照形状回显 */
  const snapshotOf = (quote: DraftQuote): MessageQuote => ({
    id: quote.id,
    role: quote.role,
    text: quote.text,
    ...(quote.attachments?.length ? { attachments: quote.attachments } : {}),
  });

  /**
   * 发送前先回到最新窗口：历史窗口（hasNewer）重拉最新一页，首屏尚未加载完成时等这一次加载。
   * 发送必然要在最新窗口里呈现本人消息与回复，所以不跟用户当前的浏览位置走。
   */
  const returnToLatestWindow = (serverId: string, botId: string): Promise<unknown> => {
    const located = locateBot(get(), botId);
    if (!located) return Promise.resolve();
    const bot = located.bot;
    if (bot.hasNewer) return fetchLatest(located.server, serverId, botId).catch(() => undefined);
    if (!bot.messagesLoaded) return get().loadMessages(botId).catch(() => undefined);
    return Promise.resolve();
  };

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
    const quotes = bot.draftQuotes ?? [];
    // 只引用不发送：仍要求正文、当前附件或批注至少一项
    if (!text && !files.length && !dirs.length) return;
    const multi = quotes.length > 1;
    // 多条引用在清草稿与上传前检查目标服能力；未知或不支持则原样保留并提示
    if (multi && !(await serverSupportsFeature(server, "multiQuote"))) {
      get().showToast("当前服务器版本不支持多条引用");
      return;
    }
    // 整条引用已发送的批注消息（docQuote / messageNotes）需要新快照能力：旧服未声明时保留草稿并提示
    const quoteAnnotated = quotes.some((q) => q.annotated && q.attachmentPath === undefined);
    if (quoteAnnotated && !(await serverSupportsFeature(server, "quoteAnnotated"))) {
      get().showToast("当前服务器版本不支持引用批注消息");
      return;
    }
    const requestId = uid();
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (!b) return;
      b.sending = true;
      b.uploading = files.length > 0;
    });
    // 切窗在发送的同时就开始，不让上传/请求把用户的可视结果一再推后
    const returning = returnToLatestWindow(serverId, botId);
    try {
      const { inputs, optimistic } = await buildAttachments(
        server,
        botId,
        files.map((item) => item.file),
        dirs,
        get().settings.copyFiles,
      );
      const base = {
        text,
        attachments: inputs.length ? inputs : undefined,
        requestId,
      };
      const response = multi
        ? await api.sendMultiQuoteMessage(serverRef(server), botId, {
            ...base,
            quotes: quotes.map(selectionOf),
          })
        : await api.sendMessage(serverRef(server), botId, {
            ...base,
            ...(quotes.length ? { quoteMessageId: quotes[0].id } : {}),
            ...(quotes[0]?.attachmentPath !== undefined ? { quoteAttachmentPath: quotes[0].attachmentPath } : {}),
          });
      const message: MessageView = {
        id: response.messageId,
        time: new Date().toISOString(),
        role: "user",
        kind: "message",
        text,
        ...(quotes.length > 1 ? { quotes: quotes.map(snapshotOf) } : quotes.length ? { quote: snapshotOf(quotes[0]) } : {}),
        attachments: optimistic.length ? optimistic : undefined,
      };
      // 窗口已经回到最新后再插入本人消息：历史窗口里插不进去，会让人以为消息没发出去
      await returning;
      set((s) => {
        const b = findBot(s, serverId, botId);
        if (b && b.messagesLoaded && !b.hasNewer) {
          upsertOwnMessage(b, message);
          updateLastMessage(b, message);
        }
      });
      if (findBot(get(), serverId, botId)?.hasNewer) {
        void fetchLatest(server, serverId, botId).catch(() => {});
      } else {
        void mergeLatest(serverId, botId);
      }
      clearDraftContent(serverId, botId);
    } catch (error) {
      // 发送失败保留整份草稿（含引用与附件），不按空字段拼回；结果不明也不自动重发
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
    const returning = returnToLatestWindow(serverId, botId);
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
    await returning;
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (b && b.messagesLoaded && !b.hasNewer) {
        upsertOwnMessage(b, message);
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
   * `notes` 为空表示只发整体回复（不带 messageNotes 的普通消息）。
   * 独立于主输入框草稿（不清 bot.draft / draftQuotes / draftFiles），发送成功后本地先插入这条消息。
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
    const returning = returnToLatestWindow(serverId, botId);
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
      ...(payload.notes.length ? { messageNotes: payload.notes } : {}),
      requestId: payload.requestId,
    });
    const message: MessageView = {
      id: response.messageId,
      time: new Date().toISOString(),
      role: "user",
      kind: "message",
      text: payload.text,
      ...(payload.notes.length ? { messageNotes: payload.notes } : {}),
      ...(optimistic.length ? { attachments: optimistic } : {}),
    };
    await returning;
    set((s) => {
      const b = findBot(s, serverId, botId);
      if (b && b.messagesLoaded && !b.hasNewer) {
        upsertOwnMessage(b, message);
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

    addBotQuote: (botId: string, quote: DraftQuote) => {
      const located = locateBot(get(), botId);
      if (!located) return "duplicate";
      const bot = located.bot;
      if (bot.sending) return "locked";
      const current = bot.draftQuotes ?? [];
      const merged = mergeQuoteSelections(current.map(selectionOf), selectionOf(quote));
      if (merged.outcome === "added") {
        const existing = new Map(current.map((item) => [quoteSelectionKey(selectionOf(item)), item] as const));
        const addedKey = quoteSelectionKey(selectionOf(quote));
        const next = merged.selections.map((selection) => {
          const key = quoteSelectionKey(selection);
          const prior = existing.get(key);
          return prior && key !== addedKey ? prior : { ...quote };
        });
        set((s) => {
          const locatedNow = locateBot(s, botId);
          if (locatedNow) locatedNow.bot.draftQuotes = next;
        });
      } else if (merged.outcome === "limit") {
        get().showToast(`一次最多引用 ${MULTI_QUOTE_MAX_ITEMS} 条`);
      }
      return merged.outcome;
    },

    removeBotQuote: (botId: string, index: number) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (!located || located.bot.sending) return;
        located.bot.draftQuotes = (located.bot.draftQuotes ?? []).filter((_, i) => i !== index);
      }),

    clearBotQuotes: (botId: string) =>
      set((s) => {
        const located = locateBot(s, botId);
        if (!located || located.bot.sending) return;
        located.bot.draftQuotes = undefined;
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
            bot.messages = [...items, ...localTail(bot, items)];
            normalizeTurnOrder(bot);
            bot.hasMore = page.hasMore;
            bot.hasNewer = false;
            bot.messagesLoaded = true;
            bot.loadingMore = false;
            bot.loadingNewer = false;
            delete bot.unseenMessages;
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

    continueFailedRun: async (botId: string, messageId: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { server, serverId } = located;
      if (!canContinueFailure(findBot(get(), serverId, botId), messageId)) {
        get().showToast("没有可继续的运行失败");
        return;
      }
      setContinuing(botId, messageId);
      try {
        await api.continueRun(serverRef(server), botId, messageId);
        // 请求已受理；待运行状态或新消息到达后按钮自然隐藏，超时仅作兜底解锁
        window.setTimeout(() => clearContinuing(botId, messageId), 10000);
      } catch (error) {
        clearContinuing(botId, messageId);
        fail(error);
      }
    },

    switchModelAndContinue: async (botId: string, messageId: string, ref: string) => {
      const located = locateBot(get(), botId);
      if (!located) return;
      const { server, serverId } = located;
      if (!canContinueFailure(findBot(get(), serverId, botId), messageId)) {
        get().showToast("没有可继续的运行失败");
        return;
      }
      setContinuing(botId, messageId);
      let switched = false;
      try {
        const summary = await api.setBotModel(serverRef(server), botId, { modelRef: ref });
        switched = true;
        set((s) => {
          const bot = findBot(s, serverId, botId);
          if (bot) mergeSummary(bot, summary);
          s.modal = null;
        });
        await api.continueRun(serverRef(server), botId, messageId);
        window.setTimeout(() => clearContinuing(botId, messageId), 10000);
      } catch (error) {
        clearContinuing(botId, messageId);
        if (switched) set((s) => { s.modal = null; });
        fail(error);
      }
    },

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
