import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import type { PreviewItem } from "../../types";
import {
  COMMENT_MAX_CHARS,
  NOTES_SEND_MAX,
  isTouchLayout,
  useDocNotes,
  useResolvedNotes,
  type DocDraft,
  type DocNoteView,
} from "./docNotes";

/** 移动端弹层：收起态外露的把手高度，默认高度与上滑后高度占可视高度的比例 */
const SHEET_PEEK = 64;
const SHEET_HALF = 0.4;
const SHEET_FULL = 0.86;
/** 拖动超过这个距离（px）才算拖拽而不是点击 */
const DRAG_SLOP = 6;
/** 软键盘弹起时弹层顶离可视区上沿的距离（px） */
const SHEET_KEYBOARD_GAP = 8;
/** 输入框失焦后多久让弹层回落（毫秒）：要晚于手指抬起触发的那次点击 */
const TYPING_SETTLE_MS = 350;
/** 桌面面板宽度 */
const PANEL_WIDTH = 340;

const STATUS_TEXT: Record<string, string> = {
  draft: "草稿",
  sending: "正在发送",
  sent: "已发送",
  replied: "已回复",
  failed: "发送失败",
};

const statusOf = (note: DocNoteView) =>
  note.missing ? "原文已变化" : STATUS_TEXT[note.replied ? "replied" : note.status] ?? "";

/** 桌面 Enter 提交、Shift+Enter 换行；移动端 Enter 只换行，提交走按钮 */
function submitOnEnter(e: ReactKeyboardEvent<HTMLTextAreaElement>, submit: () => void) {
  if (isTouchLayout()) return;
  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
    e.preventDefault();
    submit();
  }
}

function NoteEditor({
  excerpt,
  value,
  autoFocus,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  excerpt: string;
  value: string;
  autoFocus?: boolean;
  submitLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  // 整篇意见没有原文，评论必填；带原文的允许只选不评
  const required = !excerpt;
  const canSubmit = !required || !!value.trim();
  return (
    <div className="docNoteEditor">
      {excerpt ? (
        <div className="quote docNoteExcerpt">
          <span className="quoteWho">原文</span>
          <span className="quoteText">{excerpt}</span>
        </div>
      ) : (
        <div className="docNoteWhole">整篇</div>
      )}
      <div className="docNoteField">
        <label className="docNoteLabel" htmlFor={id}>
          意见
        </label>
        <textarea
          ref={ref}
          id={id}
          rows={2}
          required={required}
          placeholder="写下你的意见或问题"
          maxLength={COMMENT_MAX_CHARS}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => submitOnEnter(e, onSubmit)}
        />
      </div>
      <div className="docNoteActions">
        <button type="button" className="secondary" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="primary" disabled={!canSubmit} onClick={onSubmit}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

function NoteItem({
  note,
  botId,
  docKey,
  active,
  onLocate,
  onRetry,
}: {
  note: DocNoteView;
  botId: string;
  docKey: string;
  active: boolean;
  onLocate: (id: string) => void;
  onRetry: () => void;
}) {
  const editing = useDocNotes((s) => s.editing);
  const setEditingComment = useDocNotes((s) => s.setEditingComment);
  const cancelEditing = useDocNotes((s) => s.cancelEditing);
  const saveEditing = useDocNotes((s) => s.saveEditing);
  const startEditing = useDocNotes((s) => s.startEditing);
  const removeNote = useDocNotes((s) => s.removeNote);
  const confirmDelete = useAppStore((s) => s.confirmDelete);
  const closeViewer = useAppStore((s) => s.closeViewer);
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const isEditing = editing?.id === note.id;
  const jump = (messageId: string | undefined) => {
    if (!messageId) return;
    closeViewer();
    void jumpToMessage(botId, messageId);
  };

  return (
    <div className={`docNote${active ? " active" : ""}`} data-note={note.id} onClick={() => onLocate(note.id)}>
      <div className="docNoteHead">
        <span className={`docNoteStatus${note.status === "failed" || note.missing ? " bad" : ""}`}>
          {statusOf(note)}
        </span>
        <span className="grow" />
        {note.status === "draft" && !isEditing && (
          <>
            <button
              type="button"
              className="ib"
              title="编辑"
              aria-label="编辑"
              onClick={(e) => {
                e.stopPropagation();
                startEditing(docKey, note.id);
              }}
            >
              <Icon name="pencil" />
            </button>
            <button
              type="button"
              className="ib"
              title="删除"
              aria-label="删除"
              onClick={(e) => {
                e.stopPropagation();
                confirmDelete("删除批注", "", () => removeNote(docKey, note.id), "删除");
              }}
            >
              <Icon name="trash-2" />
            </button>
          </>
        )}
        {note.status === "failed" && (
          <button
            type="button"
            className="secondary"
            onClick={(e) => {
              e.stopPropagation();
              onRetry();
            }}
          >
            重试
          </button>
        )}
      </div>
      {isEditing ? (
        <div onClick={(e) => e.stopPropagation()}>
          <NoteEditor
            excerpt={note.excerpt}
            value={editing?.comment ?? ""}
            autoFocus
            submitLabel="保存"
            onChange={setEditingComment}
            onSubmit={saveEditing}
            onCancel={cancelEditing}
          />
        </div>
      ) : (
        <>
          {note.excerpt ? (
            <div className="quote docNoteExcerpt">
              <span className="quoteText">{note.excerpt}</span>
            </div>
          ) : (
            <div className="docNoteWhole">整篇</div>
          )}
          {note.comment && <div className="docNoteComment">{note.comment}</div>}
          {note.replied && (
            <div className="docNoteReply">
              <span className="docNoteReplyText">{note.replyPreview}</span>
              <div className="docNoteLinks">
                <button
                  type="button"
                  className="quiet"
                  onClick={(e) => {
                    e.stopPropagation();
                    jump(note.replyId);
                  }}
                >
                  查看回复
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={(e) => {
                    e.stopPropagation();
                    jump(note.messageId);
                  }}
                >
                  在对话中查看
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * 批注面板：桌面是查看器右侧的固定面板，移动端是底部弹层。
 * 上半是批注列表（按原文在文档中的先后排序），下半是输入区，底部「发送 N 条」把草稿合并成一条消息。
 */
export function DocNotesPanel({
  botId,
  docKey,
  item,
  stageRef,
}: {
  botId: string;
  docKey: string;
  item: PreviewItem;
  stageRef: RefObject<HTMLElement | null>;
}) {
  const panelOpen = useDocNotes((s) => s.panelOpen);
  const pending = useDocNotes((s) => s.pending);
  const editing = useDocNotes((s) => s.editing);
  const activeId = useDocNotes((s) => s.activeId);
  const sheet = useDocNotes((s) => s.sheet);
  const sheetPx = useDocNotes((s) => s.sheetPx);
  const notes = useResolvedNotes(docKey);
  const closePanel = useDocNotes((s) => s.closePanel);
  const setPendingComment = useDocNotes((s) => s.setPendingComment);
  const cancelPending = useDocNotes((s) => s.cancelPending);
  const addNote = useDocNotes((s) => s.addNote);
  const setStatus = useDocNotes((s) => s.setStatus);
  const setActive = useDocNotes((s) => s.setActive);
  const setSheet = useDocNotes((s) => s.setSheet);
  const setSheetPx = useDocNotes((s) => s.setSheetPx);
  const sendDocQuote = useAppStore((s) => s.sendDocQuote);
  const showToast = useAppStore((s) => s.showToast);
  const listRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; moved: boolean } | null>(null);
  const [touch, setTouch] = useState(() => isTouchLayout());
  // 弹层里的输入框聚焦时（软键盘弹起）：弹层升到可视高度，列表让位给输入区
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => setTouch(isTouchLayout());
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, []);

  // 可视高度换算到查看器内的 CSS 像素（body 上有界面缩放）
  const visibleHeight = () => {
    const style = getComputedStyle(document.documentElement);
    const height = parseFloat(style.getPropertyValue("--app-height")) || window.innerHeight;
    const scale = parseFloat(style.getPropertyValue("--scale")) || 1;
    return height / scale;
  };
  const heightFor = useCallback(
    (mode: "half" | "full") => Math.round(visibleHeight() * (mode === "full" ? SHEET_FULL : SHEET_HALF)),
    [],
  );

  // 弹层高度跟随可视视口（键盘弹起时变矮），输入区始终贴可视底部
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!panelOpen || !touch) {
      setSheetPx(0);
      root.style.removeProperty("--doc-sheet");
      return;
    }
    const apply = () => {
      const px = typing
        ? Math.max(SHEET_PEEK + 150, visibleHeight() - SHEET_KEYBOARD_GAP)
        : heightFor(useDocNotes.getState().sheet);
      setSheetPx(px);
      root.style.setProperty("--doc-sheet", `${px}px`);
    };
    apply();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", apply);
    vv?.addEventListener("scroll", apply);
    return () => {
      vv?.removeEventListener("resize", apply);
      vv?.removeEventListener("scroll", apply);
      root.style.removeProperty("--doc-sheet");
    };
  }, [panelOpen, touch, sheet, typing, setSheetPx, heightFor]);

  // 面板打开时文档舞台让出空间：桌面卡片变窄不被遮，移动端底部留出弹层高度
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.style.paddingRight = panelOpen && !touch ? `${PANEL_WIDTH}px` : "";
    stage.style.paddingBottom = panelOpen && touch ? `${sheetPx}px` : "";
    return () => {
      stage.style.paddingRight = "";
      stage.style.paddingBottom = "";
    };
  }, [panelOpen, touch, sheetPx, stageRef]);

  // 没有在写也没有在编辑时立即让弹层回落（不等失焦延时）
  useEffect(() => {
    if (pending || editing) return;
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = null;
    setTyping(false);
  }, [pending, editing]);

  // 条目进入编辑时把它滚进可视区
  useEffect(() => {
    if (!editing) return;
    listRef.current
      ?.querySelector<HTMLElement>(`.docNote[data-note="${editing.id}"] .docNoteEditor`)
      ?.scrollIntoView({ block: "nearest" });
  }, [editing?.id]);

  // 文档高亮 → 面板滚到该条
  const listTick = useDocNotes((s) => s.listTick);
  useEffect(() => {
    if (!listTick) return;
    const id = useDocNotes.getState().activeId;
    const row = id ? listRef.current?.querySelector<HTMLElement>(`.docNote[data-note="${id}"]`) : null;
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [listTick]);

  // Esc 先收输入区，再收面板；不往下触发「关闭查看器」
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 确认弹窗等顶层对话框或选区工具条打开时，Esc 归它们
      if (document.querySelector("#dialog[open], #settingsModal[open], .docSelectMenu:popover-open")) return;
      e.stopPropagation();
      e.preventDefault();
      const s = useDocNotes.getState();
      if (s.pending) s.cancelPending();
      else if (s.editing) s.cancelEditing();
      else s.closePanel();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [panelOpen]);

  const send = useCallback(
    async (list: DocNoteView[]) => {
      if (!list.length || list.some((note) => note.status === "sending")) return;
      if (list.length > NOTES_SEND_MAX) {
        showToast(`一次最多发送 ${NOTES_SEND_MAX} 条`);
        return;
      }
      const ids = list.map((note) => note.id);
      setStatus(docKey, ids, "sending");
      try {
        const messageId = await sendDocQuote(botId, {
          path: item.path || "",
          name: item.name || "文档",
          items: list.map((note) => ({ excerpt: note.excerpt, comment: note.comment })),
        });
        setStatus(docKey, ids, "sent", messageId);
        showToast("已发送");
      } catch {
        setStatus(docKey, ids, "failed");
        showToast("发送失败");
      }
    },
    [botId, docKey, item, sendDocQuote, setStatus, showToast],
  );

  if (!panelOpen) return null;

  const draftNotes = notes.filter((note) => note.status === "draft");
  const sending = notes.some((note) => note.status === "sending");
  const pendingHere = pending && pending.key === docKey ? pending : null;

  const submitPending = () => {
    if (!pendingHere) return;
    addNote(docKey, pendingHere.draft, pendingHere.comment.trim());
  };

  // 弹层把手：上滑到近全屏、下滑收起、轻点切换
  const onHandleDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, moved: false };
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const delta = e.clientY - d.y;
    if (!d.moved && Math.abs(delta) < DRAG_SLOP) return;
    d.moved = true;
    const current = sheetRef.current?.offsetHeight ?? 0;
    setSheetPx(Math.max(SHEET_PEEK, Math.min(heightFor("full"), current - delta)));
    d.y = e.clientY;
  };
  const onHandleUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) {
      setSheet(useDocNotes.getState().sheet === "full" ? "half" : "full");
      return;
    }
    const h = sheetRef.current?.offsetHeight ?? 0;
    const full = heightFor("full");
    const half = heightFor("half");
    if (h > (full + half) / 2) setSheet("full");
    else if (h < half * 0.6) closePanel();
    else setSheet("half");
  };

  return (
    <aside
      className={`docNotes${touch ? " sheet" : ""}`}
      ref={sheetRef}
      style={touch ? { height: `${sheetPx}px` } : undefined}
      aria-label="批注"
      onFocusCapture={(e) => {
        // 只认输入框的聚焦：点按钮也会聚焦，不能因此改变弹层高度（布局一动，按下的按钮会从手指下移开）
        if (!(e.target instanceof HTMLTextAreaElement)) return;
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = null;
        setTyping(true);
      }}
      onBlurCapture={(e) => {
        if (e.relatedTarget instanceof HTMLTextAreaElement) return;
        // 输入框失焦多半是因为手指按在按钮上：等这次点击完成再让弹层回落，否则按钮会从手指下移开
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => {
          typingTimer.current = null;
          setTyping(false);
        }, TYPING_SETTLE_MS);
      }}
    >
      {touch && (
        <button
          type="button"
          className="docSheetHandle"
          aria-label={sheet === "full" ? "收起批注" : "展开批注"}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={() => {
            drag.current = null;
          }}
        >
          <span />
        </button>
      )}
      <div className="docNotesHead">
        <strong className="grow">批注</strong>
        <button type="button" className="ib" title="收起批注" aria-label="收起批注" onClick={closePanel}>
          <Icon name="x" />
        </button>
      </div>
      <div className="docNotesList" ref={listRef}>
        {!notes.length && !pendingHere && <div className="docNotesEmpty">还没有批注</div>}
        {notes.map((note) => (
          <NoteItem
            key={note.id}
            note={note}
            botId={botId}
            docKey={docKey}
            active={activeId === note.id}
            onLocate={(id) => setActive(id, "list")}
            onRetry={() => void send(notes.filter((item) => item.status === "failed"))}
          />
        ))}
      </div>
      <div className="docNotesInput">
        {pendingHere ? (
          <NoteEditor
            key={`${pendingHere.draft.offset}:${pendingHere.draft.excerpt.length}`}
            excerpt={pendingHere.draft.excerpt}
            value={pendingHere.comment}
            autoFocus
            submitLabel="添加"
            onChange={setPendingComment}
            onSubmit={submitPending}
            onCancel={cancelPending}
          />
        ) : (
          <button
            type="button"
            className="secondary full"
            onClick={() => useDocNotes.getState().openPanel(docKey, WHOLE_DOC)}
          >
            <Icon name="pencil" />
            <span>整篇意见</span>
          </button>
        )}
      </div>
      <div className="docNotesFoot">
        <button
          type="button"
          className="primary full"
          disabled={!draftNotes.length || sending}
          onClick={() => void send(draftNotes)}
        >
          {sending ? "正在发送" : `发送 ${draftNotes.length} 条`}
        </button>
      </div>
    </aside>
  );
}

/** 整篇意见：不带原文 */
export const WHOLE_DOC: DocDraft = { excerpt: "", offset: -1, occurrence: 0 };
