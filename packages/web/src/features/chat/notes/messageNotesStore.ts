/**
 * 普通消息批注的内存状态（刷新丢失，与文档批注一致）：直接在聊天界面原位批注。
 * 按 botId 保存批注（草稿/发送中/失败/已发送）、整体回复、待发附件与列表面板开关；
 * 轻量编辑器（quick）是全局单例，带 botId。不读写主聊天窗口与输入框草稿。
 */
import { create } from "zustand";
import { uid } from "../../../lib/utils";
import type { DraftDir, DraftFile, MessageView } from "../../../types";
import type { MenuAnchor } from "../../../components/ActionMenu";

export type ChatNoteStatus = "draft" | "sending" | "failed" | "sent";

/** 单条消息批注（与后端 MessageNoteItem 对应；start/end 是原文在消息正文归一文本里的偏移） */
export interface MessageNoteDraft {
  id: string;
  messageId: string;
  role: "user" | "bot";
  excerpt: string;
  comment: string;
  start: number;
  end: number;
  status: ChatNoteStatus;
  seq: number;
}

/** 带序号的消息批注视图（按对话顺序编号） */
export interface OrderedNote extends MessageNoteDraft {
  number: number;
}

/** 选文后打开的轻量编辑器 */
export interface ChatQuick {
  botId: string;
  messageId: string;
  role: "user" | "bot";
  start: number;
  end: number;
  excerpt: string;
  comment: string;
  /** 桌面贴选区摆放用的客户区矩形；触屏不用（贴底部） */
  anchor?: MenuAnchor;
}

export interface ChatNotesBotState {
  notes: MessageNoteDraft[];
  reply: string;
  replyOpen: boolean;
  files: DraftFile[];
  dirs: DraftDir[];
  panelOpen: boolean;
  /** 移动端底部弹层档位 */
  sheet: "half" | "full";
  activeId: string | null;
  /** 移动端消息批注模式（长按菜单进入，之后交给系统选字可连续选） */
  mode: boolean;
  /** 选区悬浮条放不下（不牺牲系统选字，仅模式条提示） */
  selBlocked: boolean;
  sending: boolean;
  editing: { id: string; comment: string } | null;
  lastAttempt?: { sig: string; requestId: string };
}

/** 批注状态文案（列表卡片、就地批注条共用） */
export const NOTE_STATUS_TEXT: Record<ChatNoteStatus, string> = {
  draft: "草稿",
  sending: "正在发送",
  failed: "发送失败",
  sent: "已发送",
};

export const emptyBotState = (): ChatNotesBotState => ({
  notes: [],
  reply: "",
  replyOpen: false,
  files: [],
  dirs: [],
  panelOpen: false,
  sheet: "half",
  activeId: null,
  mode: false,
  selBlocked: false,
  sending: false,
  editing: null,
});

/** 稳定引用：没改过的 bot 使用同一空状态，避免选择器每次返回新对象 */
export const EMPTY_BOT_STATE: ChatNotesBotState = emptyBotState();

export type ChatNotesPatch = Partial<ChatNotesBotState>;

interface MessageNotesState {
  bots: Record<string, ChatNotesBotState>;
  quick: ChatQuick | null;
  seq: number;

  patchBot: (botId: string, patch: ChatNotesPatch) => void;
  /** 选文入口：打开轻量编辑器（不打开列表） */
  openQuick: (input: Omit<ChatQuick, "comment">) => void;
  setQuickComment: (comment: string) => void;
  cancelQuick: () => void;
  /** 轻量编辑器点「完成」：加入草稿并收起编辑器，列表保持原来的状态 */
  addQuickDraft: (comment: string) => string | null;
  setActive: (botId: string, id: string | null) => void;
  setPanelOpen: (botId: string, open: boolean) => void;
  togglePanel: (botId: string) => void;
  setSheet: (botId: string, sheet: "half" | "full") => void;
  setMode: (botId: string, mode: boolean) => void;
  setSelBlocked: (botId: string, blocked: boolean) => void;
  startEditing: (botId: string, id: string) => void;
  setEditingComment: (botId: string, comment: string) => void;
  cancelEditing: (botId: string) => void;
  saveEditing: (botId: string, latest?: string) => void;
  removeNote: (botId: string, id: string) => void;
  setReply: (botId: string, text: string) => void;
  setReplyOpen: (botId: string, open: boolean) => void;
  addFiles: (botId: string, files: File[]) => void;
  removeFile: (botId: string, id: string) => void;
  setSending: (botId: string, sending: boolean) => void;
  setStatus: (botId: string, ids: string[], status: ChatNoteStatus) => void;
  setLastAttempt: (botId: string, sig: string, requestId: string | undefined) => void;
  /** 发送成功：本次条目标记「已发送」保留（原文高亮继续显示），整体回复与附件清空 */
  commitSent: (botId: string, sent: { ids: string[]; text: string; touch: boolean }) => void;
  /** 发送失败：本次条目置「发送失败」留在原位，整体回复与附件未被清空，供修改后重发 */
  restoreAttempt: (botId: string, sent: { ids: string[]; text: string }) => void;
}

/** 按消息在窗口中的先后 + 原文偏移 + 加入顺序排序并编号 */
export function orderNotes(notes: MessageNoteDraft[], messages: MessageView[] = []): OrderedNote[] {
  const order = new Map(messages.map((m, i) => [m.id, i]));
  return [...notes]
    .sort((a, b) => {
      const ia = order.get(a.messageId) ?? Number.MAX_SAFE_INTEGER;
      const ib = order.get(b.messageId) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib || a.start - b.start || a.seq - b.seq;
    })
    .map((note, i) => ({ ...note, number: i + 1 }));
}

export const pendingNotes = (notes: MessageNoteDraft[]) =>
  notes.filter((n) => n.status !== "sent");

export const useMessageNotes = create<MessageNotesState>()((set, get) => ({
  bots: {},
  quick: null,
  seq: 1,

  patchBot: (botId, patch) =>
    set((s) => {
      const cur = s.bots[botId] ?? EMPTY_BOT_STATE;
      return { bots: { ...s.bots, [botId]: { ...cur, ...patch } } };
    }),
  openQuick: (input) =>
    set((s) => {
      const cur = s.bots[input.botId] ?? EMPTY_BOT_STATE;
      return {
        quick: { ...input, comment: "" },
        bots: { ...s.bots, [input.botId]: { ...cur, panelOpen: false, editing: null } },
      };
    }),
  setQuickComment: (comment) =>
    set((s) => (s.quick ? { quick: { ...s.quick, comment } } : {})),
  cancelQuick: () => set({ quick: null }),
  addQuickDraft: (comment) => {
    const s = get();
    const q = s.quick;
    if (!q) return null;
    const id = uid();
    const cur = s.bots[q.botId] ?? EMPTY_BOT_STATE;
    const note: MessageNoteDraft = {
      id,
      messageId: q.messageId,
      role: q.role,
      excerpt: q.excerpt,
      comment: comment.trim(),
      start: q.start,
      end: q.end,
      status: "draft",
      seq: s.seq,
    };
    return (
      set({
        seq: s.seq + 1,
        quick: null,
        bots: {
          ...s.bots,
          [q.botId]: { ...cur, notes: [...cur.notes, note], activeId: id },
        },
      }),
      id
    );
  },
  setActive: (botId, id) => get().patchBot(botId, { activeId: id }),
  setPanelOpen: (botId, open) =>
    get().patchBot(botId, {
      panelOpen: open,
      editing: open ? (get().bots[botId]?.editing ?? null) : null,
      ...(open ? { sheet: "half" as const } : {}),
    }),
  togglePanel: (botId) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    get().setPanelOpen(botId, !cur.panelOpen);
  },
  setSheet: (botId, sheet) => get().patchBot(botId, { sheet }),
  setMode: (botId, mode) => get().patchBot(botId, { mode, selBlocked: false }),
  setSelBlocked: (botId, selBlocked) =>
    set((s) => {
      const cur = s.bots[botId] ?? EMPTY_BOT_STATE;
      if (cur.selBlocked === selBlocked) return {};
      return { bots: { ...s.bots, [botId]: { ...cur, selBlocked } } };
    }),
  startEditing: (botId, id) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    const note = cur.notes.find((n) => n.id === id);
    if (!note || note.status === "sending" || note.status === "sent") return;
    get().patchBot(botId, { editing: { id, comment: note.comment }, activeId: id });
  },
  setEditingComment: (botId, comment) =>
    set((s) => {
      const cur = s.bots[botId] ?? EMPTY_BOT_STATE;
      if (!cur.editing) return {};
      return { bots: { ...s.bots, [botId]: { ...cur, editing: { ...cur.editing, comment } } } };
    }),
  cancelEditing: (botId) => get().patchBot(botId, { editing: null }),
  saveEditing: (botId, latest) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    const editing = cur.editing;
    if (!editing) return;
    const notes = cur.notes.map((n) =>
      n.id === editing.id ? { ...n, comment: (latest ?? editing.comment).trim() } : n,
    );
    get().patchBot(botId, { notes, editing: null });
  },
  removeNote: (botId, id) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    get().patchBot(botId, {
      notes: cur.notes.filter((n) => n.id !== id),
      editing: cur.editing?.id === id ? null : cur.editing,
      activeId: cur.activeId === id ? null : cur.activeId,
    });
  },
  setReply: (botId, text) => get().patchBot(botId, { reply: text }),
  setReplyOpen: (botId, replyOpen) => get().patchBot(botId, { replyOpen }),
  addFiles: (botId, files) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    get().patchBot(botId, {
      files: [...cur.files, ...files.map((file) => ({ id: uid(), file }))],
    });
  },
  removeFile: (botId, id) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    get().patchBot(botId, { files: cur.files.filter((f) => f.id !== id) });
  },
  setSending: (botId, sending) => get().patchBot(botId, { sending }),
  setStatus: (botId, ids, status) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    get().patchBot(botId, {
      notes: cur.notes.map((n) => (ids.includes(n.id) ? { ...n, status } : n)),
    });
  },
  setLastAttempt: (botId, sig, requestId) =>
    get().patchBot(botId, { lastAttempt: requestId ? { sig, requestId } : undefined }),
  commitSent: (botId, sent) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    const ids = new Set(sent.ids);
    get().patchBot(botId, {
      notes: cur.notes.map((n) => (ids.has(n.id) ? { ...n, status: "sent" } : n)),
      reply: cur.reply.trim() === sent.text ? "" : cur.reply,
      replyOpen: false,
      files: [],
      dirs: [],
      sending: false,
      lastAttempt: undefined,
      activeId: null,
      editing: null,
      ...(sent.touch ? { panelOpen: false } : {}),
    });
  },
  restoreAttempt: (botId, sent) => {
    const cur = get().bots[botId] ?? EMPTY_BOT_STATE;
    const ids = new Set(sent.ids);
    get().patchBot(botId, {
      notes: cur.notes.map((n) => (ids.has(n.id) ? { ...n, status: "failed" } : n)),
      reply: cur.reply.trim() === "" ? sent.text : cur.reply,
      sending: false,
    });
  },
}));
