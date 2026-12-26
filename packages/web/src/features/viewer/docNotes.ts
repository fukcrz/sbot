/**
 * 文档批注的前端状态（仅内存，刷新丢失）：按 Bot + 文件路径保存批注，
 * 以及批注面板的开关、正在写的批注与定位标记。
 */
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useRef } from "react";
import { currentBot, useAppStore } from "../../store/appStore";
import { plainText, uid } from "../../lib/utils";
import type { MessageView, PreviewItem } from "../../types";
import {
  COMMENT_MAX_CHARS,
  EXCERPT_MAX_CHARS,
  NOTES_SEND_MAX,
  isTouchLayout,
} from "../notes/noteShared";

export { COMMENT_MAX_CHARS, EXCERPT_MAX_CHARS, NOTES_SEND_MAX, isTouchLayout };

export type DocNoteStatus = "draft" | "sending" | "sent" | "failed";

export interface DocNote {
  id: string;
  /** 选中的原文（空白已归一、超上限已截断）；整篇意见为空 */
  excerpt: string;
  /** 原文在文档归一文本中的起始偏移；整篇意见为 -1 */
  offset: number;
  /** 原文是文档里的第几次出现（偏移失效时按它找回） */
  occurrence: number;
  comment: string;
  status: DocNoteStatus;
  /** 合并发送后的用户消息 id */
  messageId?: string;
}

/** 一次定位得到的原文：文本、偏移与出现次数 */
export interface DocDraft {
  excerpt: string;
  offset: number;
  occurrence: number;
}

export interface DocNoteView extends DocNote {
  replied: boolean;
  replyId?: string;
  /** Bot 回复首行（完整回复在对话里看） */
  replyPreview?: string;
  /** 当前文档里找不到原文（文件被改写） */
  missing: boolean;
}

export type DocSheet = "half" | "full";

/** 选文后弹出的轻量批注草稿（尚未加入列表）：完成后立即收掉编辑器与键盘，不打开列表 */
export interface DocQuick {
  key: string;
  draft: DocDraft;
  comment: string;
  /** 桌面贴选区摆放用的客户区矩形；触屏不用 */
  anchor?: { left: number; right: number; top: number; bottom: number };
}

interface DocNotesState {
  notes: Record<string, DocNote[]>;
  panelOpen: boolean;
  /** 正在写的新批注（尚未加入列表，不留高亮） */
  pending: { key: string; draft: DocDraft; comment: string; focus?: boolean } | null;
  /** 选文后进入的轻量编辑器：独立于列表面板，完成即收、键盘即收 */
  quick: DocQuick | null;
  /** 每个文档的「整体回复」文字（随批注合并发送，退出查看器保留） */
  reply: Record<string, string>;
  /** 整体回复输入框是否展开（按文档记，默认收起，避免固定区挤掉批注列表） */
  replyOpen: Record<string, boolean>;
  /** 暂存的新批注：去编辑已有草稿时先把没写完的新批注收起来，编辑完恢复，不丢草稿 */
  stashedPending: { key: string; draft: DocDraft; comment: string } | null;
  /** 正在编辑的草稿 */
  editing: { key: string; id: string; comment: string } | null;
  /** 面板与文档互相定位的当前批注 */
  activeId: string | null;
  /** 面板条目 → 文档定位的计数 */
  docTick: number;
  /** 文档高亮 → 面板定位的计数 */
  listTick: number;
  /** 当前文档里找不到原文的批注 id */
  missing: Record<string, boolean>;
  /** 移动端弹层当前高度（px）；桌面为 0 */
  sheetPx: number;
  sheet: DocSheet;

  openPanel: (key: string, draft?: DocDraft) => void;
  closePanel: () => void;
  /** 选文后打开轻量批注编辑器（不打开列表面板） */
  openQuick: (key: string, draft: DocDraft, anchor?: DocQuick["anchor"]) => void;
  setQuickComment: (comment: string) => void;
  cancelQuick: () => void;
  /** 轻量编辑器点「完成」：加入草稿列表并收起编辑器，列表保持原来的开关状态 */
  addQuickNote: (key: string, draft: DocDraft, comment: string) => void;
  setReply: (key: string, text: string) => void;
  setReplyOpen: (key: string, open: boolean) => void;
  setPendingComment: (comment: string) => void;
  cancelPending: () => void;
  addNote: (key: string, draft: DocDraft, comment: string) => void;
  startEditing: (key: string, id: string) => void;
  setEditingComment: (comment: string) => void;
  cancelEditing: () => void;
  saveEditing: (latest?: string) => void;
  removeNote: (key: string, id: string) => void;
  setStatus: (key: string, ids: string[], status: DocNoteStatus, messageId?: string) => void;
  setActive: (id: string | null, source: "doc" | "list") => void;
  setMissing: (missing: Record<string, boolean>) => void;
  setSheet: (sheet: DocSheet) => void;
  setSheetPx: (px: number) => void;
  /** 切换文档时清掉属于上一篇文档的临时状态 */
  enterDoc: (key: string) => void;
}

export const docKey = (botId: string, item: Pick<PreviewItem, "path" | "name" | "url">) =>
  `${botId}:${item.path || item.name || item.url}`;

const sameFlags = (a: Record<string, boolean>, b: Record<string, boolean>) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
};

export const useDocNotes = create<DocNotesState>()(
  immer<DocNotesState>((set) => ({
    notes: {},
    panelOpen: false,
    pending: null,
    quick: null,
    reply: {},
    replyOpen: {},
    stashedPending: null,
    editing: null,
    activeId: null,
    docTick: 0,
    listTick: 0,
    missing: {},
    sheetPx: 0,
    sheet: "half",

    openPanel: (key, draft) =>
      set((s) => {
        s.panelOpen = true;
        s.editing = null;
        s.stashedPending = null;
        // 主动打开管理面板时收起轻量编辑器（不同时占屏）
        s.quick = null;
        if (!draft) {
          s.pending = null;
          return;
        }
        // 同一处原文重新点「批注」时保留写到一半的评论（比如收起键盘后重新选中）
        const prev =
          s.pending &&
          s.pending.key === key &&
          s.pending.draft.offset === draft.offset &&
          s.pending.draft.excerpt === draft.excerpt
            ? s.pending.comment
            : "";
        s.pending = { key, draft, comment: prev, focus: true };
      }),
    closePanel: () =>
      set((s) => {
        s.panelOpen = false;
        s.pending = null;
        s.stashedPending = null;
        s.editing = null;
      }),
    openQuick: (key, draft, anchor) =>
      set((s) => {
        // 轻量编辑器独立出现：收起管理面板（若开着），不新建列表
        s.panelOpen = false;
        s.editing = null;
        s.stashedPending = null;
        s.pending = null;
        const prev =
          s.quick &&
          s.quick.key === key &&
          s.quick.draft.offset === draft.offset &&
          s.quick.draft.excerpt === draft.excerpt
            ? s.quick.comment
            : "";
        s.quick = { key, draft, comment: prev, ...(anchor ? { anchor } : {}) };
      }),
    setQuickComment: (comment) =>
      set((s) => {
        if (s.quick) s.quick.comment = comment;
      }),
    cancelQuick: () =>
      set((s) => {
        s.quick = null;
      }),
    addQuickNote: (key, draft, comment) =>
      set((s) => {
        const note: DocNote = { id: uid(), ...draft, comment, status: "draft" };
        const list = s.notes[key] ?? [];
        const at = list.findIndex((item) => item.offset > note.offset);
        if (at < 0) list.push(note);
        else list.splice(at, 0, note);
        s.notes[key] = list;
        s.quick = null;
        s.activeId = note.id;
      }),
    setReply: (key, text) =>
      set((s) => {
        if (s.reply[key] === text) return;
        s.reply[key] = text;
      }),
    setReplyOpen: (key, open) =>
      set((s) => {
        s.replyOpen[key] = open;
      }),
    setPendingComment: (comment) =>
      set((s) => {
        if (s.pending) s.pending.comment = comment;
      }),
    cancelPending: () =>
      set((s) => {
        s.pending = null;
      }),
    addNote: (key, draft, comment) =>
      set((s) => {
        const note: DocNote = { id: uid(), ...draft, comment, status: "draft" };
        const list = s.notes[key] ?? [];
        // 按原文在文档中的先后排序，方便对照阅读
        const at = list.findIndex((item) => item.offset > note.offset);
        if (at < 0) list.push(note);
        else list.splice(at, 0, note);
        s.notes[key] = list;
        s.pending = null;
        s.activeId = note.id;
      }),
    startEditing: (key, id) =>
      set((s) => {
        const note = s.notes[key]?.find((item) => item.id === id);
        if (!note || note.status !== "draft") return;
        if (s.pending && s.pending.key === key) s.stashedPending = s.pending;
        s.pending = null;
        s.editing = { key, id, comment: note.comment };
      }),
    setEditingComment: (comment) =>
      set((s) => {
        if (s.editing) s.editing.comment = comment;
      }),
    cancelEditing: () =>
      set((s) => {
        s.editing = null;
        if (s.stashedPending) {
          s.pending = { ...s.stashedPending, focus: false };
          s.stashedPending = null;
        }
      }),
    saveEditing: (latest) =>
      set((s) => {
        const editing = s.editing;
        const note = editing && s.notes[editing.key]?.find((item) => item.id === editing.id);
        if (!editing || !note) return;
        const text = (latest ?? editing.comment).trim();
        // 整篇意见没有原文，评论不能为空；带原文的允许只选不评
        if (!note.excerpt && !text) return;
        note.comment = text;
        s.editing = null;
        if (s.stashedPending) {
          s.pending = { ...s.stashedPending, focus: false };
          s.stashedPending = null;
        }
      }),
    removeNote: (key, id) =>
      set((s) => {
        const list = s.notes[key];
        if (!list) return;
        s.notes[key] = list.filter((item) => item.id !== id);
        if (s.activeId === id) s.activeId = null;
        if (s.editing?.id === id) s.editing = null;
      }),
    setStatus: (key, ids, status, messageId) =>
      set((s) => {
        const list = s.notes[key];
        if (!list) return;
        for (const note of list) {
          if (!ids.includes(note.id)) continue;
          note.status = status;
          if (messageId) note.messageId = messageId;
        }
      }),
    setActive: (id, source) =>
      set((s) => {
        if (s.activeId === id) return;
        s.activeId = id;
        if (source === "doc") s.docTick += 1;
        else s.listTick += 1;
      }),
    setMissing: (missing) =>
      set((s) => {
        if (sameFlags(s.missing, missing)) return;
        s.missing = missing;
      }),
    setSheet: (sheet) =>
      set((s) => {
        s.sheet = sheet;
      }),
    setSheetPx: (px) =>
      set((s) => {
        if (s.sheetPx === px) return;
        s.sheetPx = px;
      }),
    enterDoc: (key) =>
      set((s) => {
        if (s.pending && s.pending.key !== key) s.pending = null;
        if (s.quick && s.quick.key !== key) s.quick = null;
        if (s.editing && s.editing.key !== key) s.editing = null;
      if (s.stashedPending && s.stashedPending.key !== key) s.stashedPending = null;
        s.activeId = null;
        s.missing = {};
      }),
  })),
);

/**
 * 「已回复」判定：发送成功时记下返回的消息 id，在已加载消息里找它之后第一条
 * Bot 消息（非流式、非 interim）。局限：Bot 一轮回多条或中间夹了别的消息时会错位。
 */
export function replyOf(messages: MessageView[], messageId: string | undefined): MessageView | null {
  if (!messageId) return null;
  const index = messages.findIndex((m) => m.id === messageId);
  if (index < 0) return null;
  for (let i = index + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "bot" && !message.streaming && !message.interim && message.text.trim()) return message;
  }
  return null;
}

/** 回复首行：去 Markdown 的第一行非空文字 */
function firstLine(text: string): string {
  const line = plainText(text)
    .split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? "";
}

export function resolveNotes(
  notes: DocNote[],
  missing: Record<string, boolean>,
  replies: (MessageView | null)[],
): DocNoteView[] {
  return notes.map((note, index) => {
    const reply = replies[index] ?? null;
    return {
      ...note,
      replied: !!reply,
      ...(reply ? { replyId: reply.id, replyPreview: firstLine(reply.text) } : {}),
      missing: !!missing[note.id],
    };
  });
}

/**
 * 当前文档的批注（带已回复与原文失效状态）。
 * 列表引用只在批注、失效标记或对应回复变化时更新：Bot 流式回复期间不反复重画高亮、不打断正在进行的选区。
 */
export function useResolvedNotes(key: string): DocNoteView[] {
  const notes = useDocNotes((s) => s.notes[key]);
  const missing = useDocNotes((s) => s.missing);
  const messages = useAppStore((s) => currentBot(s)?.messages);
  const list = notes ?? [];
  const replies = list.map((note) =>
    note.status === "sent" ? replyOf(messages ?? [], note.messageId) : null,
  );
  const sig = list
    .map((note, index) =>
      [
        note.id,
        note.status,
        note.offset,
        note.occurrence,
        note.excerpt.length,
        note.comment,
        note.messageId ?? "",
        missing[note.id] ? 1 : 0,
        replies[index]?.id ?? "",
        replies[index]?.text.length ?? 0,
      ].join("|"),
    )
    .join("\n");
  const cache = useRef<{ sig: string; value: DocNoteView[] }>({ sig: "", value: [] });
  if (cache.current.sig !== sig) {
    cache.current = { sig, value: resolveNotes(list, missing, replies) };
  }
  return cache.current.value;
}
