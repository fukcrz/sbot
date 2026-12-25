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
/** 输入框失焦后多久让弹层回落（毫秒）：要晚于手指抬起触发的那次点击 */
const TYPING_SETTLE_MS = 350;
/** 桌面面板宽度 */
const PANEL_WIDTH = 340;
/** 键盘弹起时查看器局部高度（clientHeight）低于该值视为极矮，收起非必要区域保证输入区完整可见 */
const COMPACT_LOCAL_H = 320;

/**
 * 移动端把 <dialog id="viewer"> 精确贴合 visual viewport（top 对齐可视区顶部、底边贴键盘上沿）。
 * 浏览器在键盘弹起时会缩 visualViewport 并平移 offsetTop（不同浏览器平移量不同），且 body 带 zoom，
 * 单纯写 calc(var(--app-top)/var(--scale)) 很容易算错。这里用 getBoundingClientRect 实测偏差线性修正内联 top/height，
 * 不管浏览器平移多少、zoom 是多少都收敛到可视区。
 */
let dialogSlope: { key: string; top: number; height: number } | null = null;

function calibrateDialog(dialog: HTMLElement) {
  const zoomKey = getComputedStyle(document.documentElement).getPropertyValue("--scale") || "1";
  if (dialogSlope && dialogSlope.key === zoomKey) return;
  const prev = {
    top: dialog.style.top,
    height: dialog.style.height,
    bottom: dialog.style.bottom,
    margin: dialog.style.margin,
  };
  dialog.style.position = "fixed";
  dialog.style.margin = "0px";
  dialog.style.bottom = "auto";
  dialog.style.top = "0px";
  dialog.style.height = "100px";
  const r0 = dialog.getBoundingClientRect();
  dialog.style.top = "100px";
  dialog.style.height = "200px";
  const r1 = dialog.getBoundingClientRect();
  dialog.style.top = prev.top;
  dialog.style.height = prev.height;
  dialog.style.bottom = prev.bottom;
  dialog.style.margin = prev.margin;
  dialogSlope = {
    key: zoomKey,
    top: Math.abs(r1.top - r0.top) > 1 ? (r1.top - r0.top) / 100 : 1,
    height: Math.abs(r1.height - r0.height) > 1 ? (r1.height - r0.height) / 100 : 1,
  };
}

function fitDialogToVisualViewport(dialog: HTMLElement) {
  calibrateDialog(dialog);
  const slope = dialogSlope!;
  dialog.style.position = "fixed";
  dialog.style.margin = "0px";
  dialog.style.bottom = "auto";
  for (let i = 0; i < 2; i++) {
    const vv = window.visualViewport;
    const targetH = vv ? vv.height : window.innerHeight;
    // 目标是 visual viewport 的顶部与高度（vv.offsetTop 是相对布局视口的平移量），而不是布局视口的 0
    const targetTop = vv ? vv.offsetTop : 0;
    const r = dialog.getBoundingClientRect();
    const curTop = parseFloat(dialog.style.top) || 0;
    const curH = parseFloat(dialog.style.height) || targetH / slope.height;
    const nextTop = curTop + (targetTop - r.top) / slope.top;
    const nextH = curH + (targetH - r.height) / slope.height;
    dialog.style.top = `${Math.round(nextTop * 100) / 100}px`;
    dialog.style.height = `${Math.round(nextH * 100) / 100}px`;
  }
}

function clearDialogFit(dialog: HTMLElement) {
  dialog.style.top = "";
  dialog.style.height = "";
  dialog.style.bottom = "";
  dialog.style.margin = "";
}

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
  onSubmit: (latest: string) => void;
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
          onKeyDown={(e) => submitOnEnter(e, () => onSubmit(ref.current?.value ?? value))}
        />
      </div>
      <div className="docNoteActions">
        <button
          type="button"
          className="secondary"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            // 先读输入框最新文字再收起键盘（避免组合输入最后一字还没进 state）与点击落空
            ref.current?.blur();
            onCancel();
          }}
        >
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={!canSubmit}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            const latest = ref.current?.value ?? value;
            ref.current?.blur();
            onSubmit(latest);
          }}
        >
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
            onSubmit={(latest) => saveEditing(latest)}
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
  const notes = useResolvedNotes(docKey);
  const closePanel = useDocNotes((s) => s.closePanel);
  const setPendingComment = useDocNotes((s) => s.setPendingComment);
  const cancelPending = useDocNotes((s) => s.cancelPending);
  const addNote = useDocNotes((s) => s.addNote);
  const setStatus = useDocNotes((s) => s.setStatus);
  const setActive = useDocNotes((s) => s.setActive);
  const setSheet = useDocNotes((s) => s.setSheet);
  const sendDocQuote = useAppStore((s) => s.sendDocQuote);
  const showToast = useAppStore((s) => s.showToast);
  const listRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; moved: boolean; prevClientY?: number } | null>(null);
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

  // 把弹层与查看器贴到 visual viewport：直接读写 DOM 样式（打字与键盘动画期间不走 React 重渲染，光标与草稿不受影响）
  const layoutArgs = useRef({ panelOpen, touch, typing, sheet });
  layoutArgs.current = { panelOpen, touch, typing, sheet };
  const dragHeight = useRef<number | null>(null);
  const applyLayoutRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const root = document.documentElement;
    const sheetEl = sheetRef.current;
    const dialog = sheetEl?.closest<HTMLElement>("dialog") ?? null;
    const stage = stageRef.current;

    if (!panelOpen || !touch || !sheetEl || !dialog) {
      applyLayoutRef.current = () => {};
      root.style.removeProperty("--doc-sheet");
      if (stage) stage.style.paddingBottom = "";
      if (dialog) clearDialogFit(dialog);
      return;
    }

    applyLayoutRef.current = apply;
    function apply() {
      if (!sheetEl || !dialog) return;
      const { typing: requestedTyping, sheet: mode } = layoutArgs.current;
      const vvNow = window.visualViewport;
      // 视觉上的输入态同时取决于输入框聚焦（requestedTyping）与可视视口确实被键盘压缩；
      // 手势收起键盘但焦点仍在输入框时自动回落弹层；不改写 React typing 状态，避免键盘动画首帧把它误关掉。
      const viewportShrunk = !vvNow || vvNow.height < window.innerHeight - 80;
      const isTyping = requestedTyping && viewportShrunk;
      fitDialogToVisualViewport(dialog);
      const parentLocalH = dialog.clientHeight || Math.round(window.innerHeight);

      if (isTyping) {
        // 输入态：弹层铺满键盘上方整个可视区域，输入区与添加/取消固定在底部贴键盘上沿
        sheetEl.style.top = "4px";
        sheetEl.style.bottom = "0px";
        sheetEl.style.height = "auto";
      } else {
      sheetEl.style.top = "auto";
        sheetEl.style.bottom = "0px";
        let h = dragHeight.current ?? Math.round(parentLocalH * (mode === "full" ? SHEET_FULL : SHEET_HALF));
        // 非键盘态下展开列表内联编辑时：弹层高度尽量容纳编辑器与「取消/保存」，键盘收起后也能直接点按
        const inlineEditor = sheetEl.querySelector<HTMLElement>(".docNotesList .docNoteEditor");
        if (inlineEditor) {
          const headH = sheetEl.querySelector<HTMLElement>(".docNotesHead")?.offsetHeight ?? 46;
          const footH = (sheetEl.querySelector<HTMLElement>(".docNotesFoot") as HTMLElement | null)?.offsetHeight ?? 0;
          h = Math.min(Math.round(parentLocalH * SHEET_FULL), Math.max(h, inlineEditor.offsetHeight + headH + footH + 28));
        }
        sheetEl.style.height = `${h}px`;
      }

      sheetEl.classList.toggle("typing", isTyping);
      sheetEl.dataset.compact = parentLocalH < COMPACT_LOCAL_H ? "true" : "false";
      root.style.setProperty("--doc-sheet", `${sheetEl.offsetHeight}px`);
      if (stage) {
        stage.style.paddingBottom = isTyping
          ? ""
          : `${Math.round(sheetEl.getBoundingClientRect().height)}px`;
      }

      // 键盘高度变化后兜底：列表内联编辑的编辑器若被键盘挡住，只调整列表自身的 scrollTop（不滚动外层对话框）
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && sheetEl.contains(active) && isTyping) {
        const box = active.closest<HTMLElement>(".docNoteEditor") ?? active;
        const listEl = box.closest<HTMLElement>(".docNotesList");
        if (listEl && listEl.contains(box)) {
          const lr = listEl.getBoundingClientRect();
          const br = box.getBoundingClientRect();
          if (br.top < lr.top + 6) listEl.scrollTop -= Math.ceil(lr.top + 6 - br.top);
          else if (br.bottom > lr.bottom - 6) listEl.scrollTop += Math.ceil(br.bottom - (lr.bottom - 6));
        }
      } else if (active instanceof HTMLTextAreaElement && sheetEl.contains(active)) {
        const box = active.closest<HTMLElement>(".docNoteEditor") ?? active;
        const listEl = box.closest<HTMLElement>(".docNotesList");
        if (listEl && listEl.contains(box)) {
          const lr = listEl.getBoundingClientRect();
          const br = box.getBoundingClientRect();
          if (br.top < lr.top + 4) listEl.scrollTop -= Math.ceil(lr.top + 4 - br.top);
          if (br.bottom > lr.bottom - 4) listEl.scrollTop += Math.ceil(br.bottom - (lr.bottom - 4));
        }
      }
    }

    apply();
    let raf = 0;
    const schedule = () => {
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          apply();
        });
      }
    };
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      applyLayoutRef.current = () => {};
      root.style.removeProperty("--doc-sheet");
      if (stage) stage.style.paddingBottom = "";
      clearDialogFit(dialog);
    };
  }, [panelOpen, touch, typing, sheet, stageRef]);

  // 面板关闭或切到非触屏时立即收起输入态并让聚焦的输入框失焦，键盘自然收起
  useEffect(() => {
    if (panelOpen && touch) return;
    if (typingTimer.current) {
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".docNotes")) active.blur();
    if (typing) setTyping(false);
  }, [panelOpen, touch, typing]);

  // 桌面打开右侧固定面板时文档舞台右侧让出 340px，卡片变窄不被遮（移动端底部留白由上方布局 effect 管理）
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.style.paddingRight = panelOpen && !touch ? `${PANEL_WIDTH}px` : "";
    return () => {
      stage.style.paddingRight = "";
    };
  }, [panelOpen, touch, stageRef]);

  // 没有在写也没有在编辑时立即让弹层回落（不等失焦延时）
  useEffect(() => {
    if (pending || editing) return;
    if (typingTimer.current) {
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
    if (typing) setTyping(false);
  }, [pending, editing, typing]);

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

  const submitPending = (latest: string) => {
    if (!pendingHere) return;
    addNote(docKey, pendingHere.draft, latest.trim());
  };

  // 弹层把手：上滑到近全屏、下滑收起、轻点切换（拖拽中直接写 DOM 高度，松手后按档位吸附）
  const onHandleDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, moved: false };
    dragHeight.current = sheetRef.current?.offsetHeight ?? null;
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const sheetEl = sheetRef.current;
    if (!d || !sheetEl) return;
    const delta = e.clientY - d.y;
    if (!d.moved && Math.abs(delta) < DRAG_SLOP) return;
    d.moved = true;
    const parentH = sheetEl.closest<HTMLElement>("dialog")?.clientHeight || sheetEl.offsetHeight || 600;
    // 用自上次移动以来的位移增量推高/拉低，平滑跟手
    const step = d.prevClientY !== undefined ? d.prevClientY - e.clientY : delta;
    d.prevClientY = e.clientY;
    const h = Math.max(SHEET_PEEK, Math.min(Math.round(parentH * SHEET_FULL), (dragHeight.current ?? sheetEl.offsetHeight) + step));
    dragHeight.current = h;
    sheetEl.style.height = `${h}px`;
    if (stageRef.current) stageRef.current.style.paddingBottom = `${sheetEl.getBoundingClientRect().height}px`;
    document.documentElement.style.setProperty("--doc-sheet", `${sheetEl.offsetHeight}px`);
  };
  const onHandleUp = () => {
    const d = drag.current;
    drag.current = null;
    dragHeight.current = null;
    const parentH = sheetRef.current?.closest<HTMLElement>("dialog")?.clientHeight || sheetRef.current?.offsetHeight || 600;
    const h = sheetRef.current?.offsetHeight ?? parentH * SHEET_HALF;
    if (!d?.moved) {
      setSheet(useDocNotes.getState().sheet === "full" ? "half" : "full");
      requestAnimationFrame(() => applyLayoutRef.current());
      return;
    }
    if (h < parentH * SHEET_HALF * 0.6) closePanel();
    else setSheet(h > parentH * ((SHEET_FULL + SHEET_HALF) / 2) ? "full" : "half");
    requestAnimationFrame(() => applyLayoutRef.current());
  };

  return (
    <aside
      className={`docNotes${touch ? " sheet" : ""}${touch && typing ? " typing" : ""}`}
      ref={sheetRef}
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
          // 焦点落到了面板内另一个输入框（比如切换编辑另一条）时不退出输入态
          const active = document.activeElement;
          if (active instanceof HTMLTextAreaElement && sheetRef.current?.contains(active)) return;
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
      {(pendingHere || !editing) && (
      <div className="docNotesInput">
        {pendingHere ? (
          <NoteEditor
            key={`${pendingHere.draft.offset}:${pendingHere.draft.excerpt.length}`}
            excerpt={pendingHere.draft.excerpt}
            value={pendingHere.comment}
            autoFocus={pendingHere.focus !== false}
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
      )}
      {(!typing || draftNotes.length > 0) && (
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
      )}
    </aside>
  );
}

/** 整篇意见：不带原文 */
export const WHOLE_DOC: DocDraft = { excerpt: "", offset: -1, occurrence: 0 };
