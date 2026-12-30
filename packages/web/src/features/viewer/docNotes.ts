/**
 * 文档批注的前端状态（仅内存，刷新丢失）：按 Bot + 文件路径保存批注，
 * 以及批注面板的开关、选文后的轻量编辑器与定位标记。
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
  /** 选中的原文（空白已归一、超上限已截断）；历史整篇意见为空 */
  excerpt: string;
  /** 原文在文档归一文本中的起始偏移；历史整篇意见为 -1 */
  offset: number;
  /** 原文是文档里的第几次出现（偏移失效时按它找回） */
  occurrence: number;
  comment: string;
  status: DocNoteStatus;
  /** 合并发送或独立整体回复发送后的用户消息 id */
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
  /** 选文后进入的轻量编辑器：独立于列表面板，完成即收、键盘即收 */
  quick: DocQuick | null;
  /** 每个文档的「整体回复」文字（可与选文批注合并发送，也可不选文单独发送整份文档；退出查看器保留） */
  reply: Record<string, string>;
  /** 整体回复输入框是否展开（按文档记，默认收起，避免固定区挤掉批注列表） */
  replyOpen: Record<string, boolean>;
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
  /** 点原文高亮直接弹出的单条查看层（不打开列表，不占右侧栏） */
  peekId: string | null;
  /** 只发整体回复（不选文）的发送中标记：防重复提交 */
  replySending: boolean;

  openPanel: (key: string) => void;
  closePanel: () => void;
  openPeek: (id: string) => void;
  closePeek: () => void;
  /** 单条查看层里保存意见（草稿与失败可改；历史整篇意见没有原文时不能为空） */
  setComment: (key: string, id: string, comment: string) => void;
  setReplySending: (sending: boolean) => void;
  /** 选文后打开轻量批注编辑器（不打开列表面板） */
  openQuick: (key: string, draft: DocDraft, anchor?: DocQuick["anchor"]) => void;
  setQuickComment: (comment: string) => void;
  cancelQuick: () => void;
  /** 轻量编辑器点「完成」：加入草稿列表并收起编辑器，列表保持原来的开关状态 */
  addQuickNote: (key: string, draft: DocDraft, comment: string) => void;
  setReply: (key: string, text: string) => void;
  setReplyOpen: (key: string, open: boolean) => void;
  startEditing: (key: string, id: string) => void;
  setEditingComment: (comment: string) => void;
  cancelEditing: () => void;
  saveEditing: (latest?: string) => void;
  removeNote: (key: string, id: string) => void;
  /** 短时撤销删除：按原数组位置放回原条目（保留失败态/原文/意见/id） */
  restoreNote: (key: string, note: DocNote, index: number) => void;
  setStatus: (key: string, ids: string[], status: DocNoteStatus, messageId?: string) => void;
  /** source=peek 只记当前条不改滚动（点高亮弹单条查看层时用） */
  setActive: (id: string | null, source: "doc" | "list" | "peek") => void;
  setMissing: (missing: Record<string, boolean>) => void;
  setSheet: (sheet: DocSheet) => void;
  setSheetPx: (px: number) => void;
  /** 切换文档时清掉属于上一篇文档的临时状态 */
  enterDoc: (key: string) => void;
}

export const docKey = (
  botId: string,
  item: Pick<PreviewItem, "path" | "name" | "url" | "document" | "source">,
) =>
  item.document
    ? `docmsg:${botId}:${item.source?.messageId ?? item.path ?? item.name ?? ""}`
    : `${botId}:${item.path || item.name || item.url}`;

const sameFlags = (a: Record<string, boolean>, b: Record<string, boolean>) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
};

export const useDocNotes = create<DocNotesState>()(
  immer<DocNotesState>((set) => ({
    notes: {},
    panelOpen: false,
    quick: null,
    reply: {},
    replyOpen: {},
    editing: null,
    activeId: null,
    docTick: 0,
    listTick: 0,
    missing: {},
    sheetPx: 0,
    sheet: "half",
    peekId: null,
    replySending: false,

    openPanel: () =>
      set((s) => {
        s.panelOpen = true;
        s.editing = null;
        s.peekId = null;
        // 主动打开管理面板时收起轻量编辑器（不同时占屏）
        s.quick = null;
      }),
    closePanel: () =>
      set((s) => {
        s.panelOpen = false;
        s.editing = null;
      }),
    openPeek: (id) =>
      set((s) => {
        s.peekId = id;
      }),
    closePeek: () =>
      set((s) => {
        s.peekId = null;
      }),
    setComment: (key, id, comment) =>
      set((s) => {
        const note = s.notes[key]?.find((item: DocNote) => item.id === id);
        if (!note || note.status === "sent" || note.status === "sending") return;
        const text = comment.trim();
        if (!note.excerpt && !text) return;
        note.comment = text;
      }),
    setReplySending: (sending) =>
      set((s) => {
        s.replySending = sending;
      }),
    openQuick: (key, draft, anchor) =>
      set((s) => {
        // 轻量编辑器独立出现：收起管理面板与单条查看层（若开着），不新建列表
        s.panelOpen = false;
        s.editing = null;
        s.peekId = null;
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
        const at = list.findIndex((item: DocNote) => item.offset > note.offset);
        if (at < 0) list.push(note);
        else list.splice(at, 0, note);
        s.notes[key] = list;
        s.quick = null;
        s.peekId = null;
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
    startEditing: (key, id) =>
      set((s) => {
        const note = s.notes[key]?.find((item: DocNote) => item.id === id);
        if (!note || note.status !== "draft") return;
        s.editing = { key, id, comment: note.comment };
      }),
    setEditingComment: (comment) =>
      set((s) => {
        if (s.editing) s.editing.comment = comment;
      }),
    cancelEditing: () =>
      set((s) => {
        s.editing = null;
      }),
    saveEditing: (latest) =>
      set((s) => {
        const editing = s.editing;
        const note = editing && s.notes[editing.key]?.find((item: DocNote) => item.id === editing.id);
        if (!editing || !note) return;
        const text = (latest ?? editing.comment).trim();
        // 历史整篇意见没有原文，评论不能为空；带原文的允许只选不评
        if (!note.excerpt && !text) return;
        note.comment = text;
        s.editing = null;
      }),
    removeNote: (key, id) =>
      set((s) => {
        const list = s.notes[key];
        if (!list) return;
        s.notes[key] = list.filter((item: DocNote) => item.id !== id);
        if (s.activeId === id) s.activeId = null;
        if (s.editing?.id === id) s.editing = null;
        if (s.peekId === id) s.peekId = null;
      }),
    restoreNote: (key, note, index) =>
      set((s) => {
        const list = s.notes[key] ?? [];
        if (list.some((item: DocNote) => item.id === note.id)) return;
        const next = [...list];
        next.splice(Math.max(0, Math.min(index, next.length)), 0, { ...note });
        s.notes[key] = next;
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
        // 发送成功后该条从待发列表移除，正打开的单条查看层一并收起
        if (status === "sent" && s.peekId && ids.includes(s.peekId)) s.peekId = null;
      }),
    setActive: (id, source) =>
      set((s) => {
        if (s.activeId === id) return;
        s.activeId = id;
        if (source === "doc") s.docTick += 1;
        else if (source === "list") s.listTick += 1;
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
        if (s.quick && s.quick.key !== key) s.quick = null;
        if (s.editing && s.editing.key !== key) s.editing = null;
        s.activeId = null;
        s.peekId = null;
        s.replySending = false;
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
