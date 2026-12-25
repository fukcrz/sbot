/**
 * 普通消息批注的内存草稿与阅读页状态（刷新丢失，与文档批注一致）：
 * 按 Bot 保存待发送批注、整体回复与待发附件；阅读页只用草稿与当前选择，不改主聊天页的状态。
 */
import { create } from "zustand";
import { uid } from "../../../lib/utils";
import type { DraftDir, DraftFile } from "../../../types";
import type { MenuAnchor } from "../../../components/ActionMenu";

/** 单条消息批注草稿（与后端 MessageNoteItem 对应；role 由来源消息决定，发送前由服务端复核） */
export interface MessageNoteDraft {
  id: string;
  messageId: string;
  role: "user" | "bot";
  excerpt: string;
  comment: string;
  status: "draft" | "sending" | "failed";
}

/** 选文后打开的轻量编辑器草稿 */
export interface ReaderQuick {
  botId: string;
  messageId: string;
  role: "user" | "bot";
  excerpt: string;
  comment: string;
  /** 桌面贴选区摆放用的客户区矩形；触屏不用 */
  anchor?: MenuAnchor;
}

/** 阅读页（独立只读批注界面）开关：只有用户主动点菜单「批注」才打开 */
export interface NotesReaderState {
  botId: string;
  anchorMessageId: string;
  /** 管理列表/整体回复/发送面板：只有用户点顶栏角标或已批注标记才展开 */
  panelOpen: boolean;
  /** 面板里当前定位/高亮的草稿 */
  activeId: string | null;
}

interface MessageNotesState {
  /** 按 botId 保存尚未发送的批注草稿 */
  drafts: Record<string, MessageNoteDraft[]>;
  /** 按 botId 保存整体回复文字 */
  reply: Record<string, string>;
  /** 按 botId 保存阅读页里待发的附件（文件与目录） */
  files: Record<string, DraftFile[]>;
  dirs: Record<string, DraftDir[]>;
  /** 正在阅读页写的一条新批注（未加入列表） */
  quick: ReaderQuick | null;
  /** 面板内编辑已有草稿 */
  editing: { botId: string; id: string; comment: string } | null;
  reader: NotesReaderState | null;
  /** 合并发送中（防重入） */
  sending: boolean;
  /** 最近一次发送失败时的快照签名与 requestId：内容不变时重试复用同一 requestId（服务端幂等） */
  lastAttempt: Record<string, { sig: string; requestId: string } | undefined>;

  openReader: (botId: string, anchorMessageId: string) => void;
  closeReader: () => void;
  setPanelOpen: (open: boolean) => void;
  setActiveDraft: (id: string | null) => void;
  /** 选文入口：打开轻量编辑器（不打开列表） */
  openQuick: (input: Omit<ReaderQuick, "comment">) => void;
  setQuickComment: (comment: string) => void;
  cancelQuick: () => void;
  /** 轻量编辑器点「完成」：加入草稿并收起编辑器，列表保持原来的状态 */
  addQuickDraft: (comment: string) => string | null;
  startEditing: (botId: string, id: string) => void;
  setEditingComment: (comment: string) => void;
  cancelEditing: () => void;
  saveEditing: (latest?: string) => void;
  removeDraft: (botId: string, id: string) => void;
  setReply: (botId: string, text: string) => void;
  addFiles: (botId: string, files: File[]) => void;
  removeFile: (botId: string, id: string) => void;
  clearAttachments: (botId: string) => void;
  setDraftStatus: (botId: string, ids: string[], status: MessageNoteDraft["status"]) => void;
  /** 发送成功：只移除本次发走的条目，期间新增的草稿与改写过的整体回复保留 */
  commitSent: (botId: string, sent: { ids: string[]; text: string; files: string[] }) => void;
  setSending: (sending: boolean) => void;
  setLastAttempt: (botId: string, sig: string, requestId: string | undefined) => void;
  /** 发送失败：本次发走的批注标为失败保留在原位，整体回复与附件未被清空，供修改后重发 */
  restoreAttempt: (botId: string, sent: { notes: MessageNoteDraft[]; text: string }) => void;
}

export const useMessageNotes = create<MessageNotesState>()((set, get) => ({
  drafts: {},
  reply: {},
  files: {},
  dirs: {},
  quick: null,
  editing: null,
  reader: null,
  sending: false,
  lastAttempt: {},

  openReader: (botId, anchorMessageId) =>
    set({
      reader: { botId, anchorMessageId, panelOpen: false, activeId: null },
      quick: null,
      editing: null,
    }),
  closeReader: () => set({ reader: null, quick: null, editing: null }),
  setPanelOpen: (open) =>
    set((s) => (s.reader ? { reader: { ...s.reader, panelOpen: open }, editing: null } : {})),
  setActiveDraft: (id) => set((s) => (s.reader ? { reader: { ...s.reader, activeId: id } } : {})),
  openQuick: (input) =>
    set((s) => {
      const prev =
        s.quick &&
        s.quick.botId === input.botId &&
        s.quick.messageId === input.messageId &&
        s.quick.excerpt === input.excerpt
          ? s.quick.comment
          : "";
      // 轻量编辑器打开时收起管理面板（若开着）
      return {
        quick: { ...input, comment: prev },
        editing: null,
        ...(s.reader ? { reader: { ...s.reader, panelOpen: false } } : {}),
      };
    }),
  setQuickComment: (comment) =>
    set((s) => (s.quick ? { quick: { ...s.quick, comment } } : {})),
  cancelQuick: () => set({ quick: null }),
  addQuickDraft: (comment) => {
    const s = get();
    const quick = s.quick;
    if (!quick) return null;
    const id = uid();
    const draft: MessageNoteDraft = {
      id,
      messageId: quick.messageId,
      role: quick.role,
      excerpt: quick.excerpt,
      comment: comment.trim(),
      status: "draft",
    };
    const list = s.drafts[quick.botId] ?? [];
    set({
      drafts: { ...s.drafts, [quick.botId]: [...list, draft] },
      quick: null,
      reader: s.reader ? { ...s.reader, activeId: id } : s.reader,
    });
    return id;
  },
  startEditing: (botId, id) => {
    const note = (get().drafts[botId] ?? []).find((item) => item.id === id);
    if (!note || note.status === "sending") return;
    set({ editing: { botId, id, comment: note.comment }, quick: null });
  },
  setEditingComment: (comment) =>
    set((s) => (s.editing ? { editing: { ...s.editing, comment } } : {})),
  cancelEditing: () => set({ editing: null }),
  saveEditing: (latest) =>
    set((s) => {
      const editing = s.editing;
      if (!editing) return {};
      const list = (s.drafts[editing.botId] ?? []).map((item) =>
        item.id === editing.id
          ? { ...item, comment: (latest ?? editing.comment).trim() }
          : item,
      );
      return { drafts: { ...s.drafts, [editing.botId]: list }, editing: null };
    }),
  removeDraft: (botId, id) =>
    set((s) => {
      const list = (s.drafts[botId] ?? []).filter((item) => item.id !== id);
      return {
        drafts: { ...s.drafts, [botId]: list },
        editing: s.editing?.botId === botId && s.editing.id === id ? null : s.editing,
        reader: s.reader?.activeId === id ? { ...s.reader, activeId: null } : s.reader,
      };
    }),
  setReply: (botId, text) =>
    set((s) => {
      if ((s.reply[botId] ?? "") === text) return {};
      return { reply: { ...s.reply, [botId]: text } };
    }),
  addFiles: (botId, files) =>
    set((s) => ({
      files: {
        ...s.files,
        [botId]: [...(s.files[botId] ?? []), ...files.map((file) => ({ id: uid(), file }))],
      },
    })),
  removeFile: (botId, id) =>
    set((s) => ({ files: { ...s.files, [botId]: (s.files[botId] ?? []).filter((item) => item.id !== id) } })),
  clearAttachments: (botId) =>
    set((s) => ({ files: { ...s.files, [botId]: [] }, dirs: { ...s.dirs, [botId]: [] } })),
  setDraftStatus: (botId, ids, status) =>
    set((s) => ({
      drafts: {
        ...s.drafts,
        [botId]: (s.drafts[botId] ?? []).map((item) =>
          ids.includes(item.id) ? { ...item, status } : item,
        ),
      },
    })),
  commitSent: (botId, sent) =>
    set((s) => {
      const drafts = (s.drafts[botId] ?? []).filter((item) => !sent.ids.includes(item.id));
      const files = (s.files[botId] ?? []).filter((item) => !sent.files.includes(item.id));
      const reply = s.reply[botId] ?? "";
      const nextReply = reply.trim() === sent.text ? "" : reply;
      return {
        drafts: { ...s.drafts, [botId]: drafts },
        files: { ...s.files, [botId]: files },
        reply: { ...s.reply, [botId]: nextReply },
        sending: false,
        lastAttempt: { ...s.lastAttempt, [botId]: undefined },
      };
    }),
  setSending: (sending) => set({ sending }),
  setLastAttempt: (botId, sig, requestId) =>
    set((s) => ({
      lastAttempt: {
        ...s.lastAttempt,
        [botId]: requestId ? { sig, requestId } : undefined,
      },
    })),
  restoreAttempt: (botId, sent) =>
    set((s) => {
      const sentIds = new Set(sent.notes.map((item) => item.id));
      const drafts = (s.drafts[botId] ?? []).map((item) =>
        sentIds.has(item.id) ? { ...item, status: "failed" as const } : item,
      );
      const reply = s.reply[botId] ?? "";
      const nextReply = reply.trim() === "" ? sent.text : reply;
      return {
        drafts: { ...s.drafts, [botId]: drafts },
        reply: { ...s.reply, [botId]: nextReply },
        sending: false,
      };
    }),
}));
