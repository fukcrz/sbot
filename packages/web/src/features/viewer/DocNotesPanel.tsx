import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import type { PreviewItem } from "../../types";
import {
  isTouchLayout,
  useDocNotes,
  useResolvedNotes,
  type DocNoteView,
} from "./docNotes";
import { sendDocNotes, sendDocReplyOnly } from "./docNotesSend";
import { NoteEditor } from "../notes/NoteEditor";
import { QuickNoteEditor } from "../notes/QuickNoteEditor";
import { clearDialogFit, fitDialogToVisualViewport } from "../notes/noteViewport";
import { toastNoteDeleted } from "../notes/noteDelete";

/** 移动端弹层：收起态外露的把手高度，默认高度（方案 A 清单式一次看全 80%）与上滑后高度占可视高度的比例 */
const SHEET_PEEK = 64;
const SHEET_HALF = 0.8;
const SHEET_FULL = 0.92;
/** 拖动超过这个距离（px）才算拖拽而不是点击 */
const DRAG_SLOP = 6;
/** 输入框失焦后多久让弹层回落（毫秒）：要晚于手指抬起触发的那次点击 */
const TYPING_SETTLE_MS = 350;
/** 桌面面板宽度 */
const PANEL_WIDTH = 340;
/** 键盘弹起时查看器局部高度（clientHeight）低于该值视为极矮，收起非必要区域保证输入区完整可见 */
const COMPACT_LOCAL_H = 320;

/** 弹层与键盘贴合的公共实现见 features/notes/noteViewport（文档与消息批注共用） */
const STATUS_TEXT: Record<string, string> = {
  draft: "草稿",
  sending: "正在发送",
  sent: "已发送",
  replied: "已回复",
  failed: "发送失败",
};

const statusOf = (note: DocNoteView) =>
  note.missing ? "原文已变化" : STATUS_TEXT[note.replied ? "replied" : note.status] ?? "";

/** 小编辑器、Enter 提交与上限常量见 features/notes（文档与消息批注共用） */

function NoteItem({
  note,
  number,
  botId,
  docKey,
  active,
  expanded,
  onExpand,
  onLocate,
  onRetry,
  touch,
}: {
  note: DocNoteView;
  /** 在待发列表中的序号（移动端清单式条目的角标） */
  number: number;
  botId: string;
  docKey: string;
  active: boolean;
  expanded: boolean;
  onExpand: () => void;
  onLocate: (id: string) => void;
  onRetry: () => void;
  touch: boolean;
}) {
  const editing = useDocNotes((s) => s.editing);
  const setEditingComment = useDocNotes((s) => s.setEditingComment);
  const cancelEditing = useDocNotes((s) => s.cancelEditing);
  const saveEditing = useDocNotes((s) => s.saveEditing);
  const startEditing = useDocNotes((s) => s.startEditing);
  const closeViewer = useAppStore((s) => s.closeViewer);
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const isEditing = editing?.id === note.id;
  const jump = (messageId: string | undefined) => {
    if (!messageId) return;
    closeViewer();
    void jumpToMessage(botId, messageId);
  };

  // 草稿与发送失败的批注都可在列表里直接删（与单条查看层一致）；只有草稿可编辑
  const draftActions =
    (note.status === "draft" || note.status === "failed") &&
    !isEditing && (
      <>
        {note.status === "draft" && (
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
        )}
        <button
          type="button"
          className="ib"
          title="删除"
          aria-label="删除"
          onClick={(e) => {
            e.stopPropagation();
            const store = useDocNotes.getState();
            const list = store.notes[docKey] ?? [];
            const index = list.findIndex((item) => item.id === note.id);
            if (index < 0) return;
            const removed = { ...list[index] };
            store.removeNote(docKey, note.id);
            toastNoteDeleted(() => useDocNotes.getState().restoreNote(docKey, removed, index));
          }}
        >
          <Icon name="trash-2" />
        </button>
      </>
    );

  const editBlock = (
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
  );
  const longComment = Array.from(note.comment).length > 60;

  // 移动端方案 A：清单式条目（序号 + 两行原文 + 三行意见，右侧编辑删除，长意见按需展开）
  if (touch) {
    return (
      <div
        className={`docNote${active ? " active" : ""}`}
        data-note={note.id}
        data-status={note.status}
        data-replied={note.replied ? "true" : undefined}
        onClick={() => onLocate(note.id)}
      >
        <button
          type="button"
          className="docNoteTop"
          aria-label={`定位原文：${note.excerpt || note.comment || "整篇"}`}
          onClick={(e) => {
            e.stopPropagation();
            onLocate(note.id);
          }}
        >
          <span className="docNum">{number}</span>
          <span className="docQ">{note.excerpt || "整篇"}</span>
        </button>
        {draftActions && (
          <div className="docNoteActs" onClick={(e) => e.stopPropagation()}>
            {draftActions}
          </div>
        )}
        {isEditing ? (
          editBlock
        ) : (
          <>
            <div className={`docC${note.comment ? "" : " none"}${expanded ? " full" : ""}`}>
              {note.comment || "只选了原文，未写意见"}
            </div>
            {longComment && !expanded && (
              <button
                type="button"
                className="docMore"
                onClick={(e) => {
                  e.stopPropagation();
                  onExpand();
                }}
              >
                展开
              </button>
            )}
            {note.status === "failed" && (
              <div className="docBad">
                <span>发送失败</span>
                <button
                  type="button"
                  className="quiet"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRetry();
                  }}
                >
                  重试
                </button>
              </div>
            )}
            {note.status === "sending" && <div className="docBad muted">正在发送</div>}
            {note.missing && <div className="docBad muted">原文已变化</div>}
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

  return (
    <div
      className={`docNote${active ? " active" : ""}`}
      data-note={note.id}
      data-status={note.status}
      data-replied={note.replied ? "true" : undefined}
      onClick={() => onLocate(note.id)}
    >
      <div className="docNoteHead">
        <span className="docNum">{number}</span>
        <span className={`docNoteStatus${note.status === "failed" || note.missing ? " bad" : ""}`}>
          {statusOf(note)}
        </span>
        <span className="grow" />
        {touch && draftActions}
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
      {/* 桌面轻量阅读列表：草稿不占头行，编辑/删除以图标挂在条目右上；移动端仍用头行操作 */}
      {draftActions && !touch && (
        <div className="docNoteTools" onClick={(e) => e.stopPropagation()}>
          {draftActions}
        </div>
      )}
      {isEditing ? (
        editBlock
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
 * 上半是批注列表（按原文在文档中的先后排序），底部是唯一的「整体回复」输入与发送：
 * 有选文批注时合并成一条消息，没有选文批注时整体回复单独针对整份文档发送。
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
  const editing = useDocNotes((s) => s.editing);
  const activeId = useDocNotes((s) => s.activeId);
  const sheet = useDocNotes((s) => s.sheet);
  const notes = useResolvedNotes(docKey);
  const closePanel = useDocNotes((s) => s.closePanel);
  const openPanel = useDocNotes((s) => s.openPanel);
  const setActive = useDocNotes((s) => s.setActive);
  const setSheet = useDocNotes((s) => s.setSheet);
  const replySending = useDocNotes((s) => s.replySending);
  const peekId = useDocNotes((s) => s.peekId);
  const quick = useDocNotes((s) => s.quick);
  const reply = useDocNotes((s) => s.reply[docKey] ?? "");
  const replyOpen = useDocNotes((s) => !!s.replyOpen[docKey]);
  const setReply = useDocNotes((s) => s.setReply);
  const setReplyOpen = useDocNotes((s) => s.setReplyOpen);
  const setQuickComment = useDocNotes((s) => s.setQuickComment);
  const cancelQuick = useDocNotes((s) => s.cancelQuick);
  const addQuickNote = useDocNotes((s) => s.addQuickNote);
  const [dialogEl, setDialogEl] = useState<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; moved: boolean; prevClientY?: number } | null>(null);
  const [touch, setTouch] = useState(() => isTouchLayout());
  // 弹层里的输入框聚焦时（软键盘弹起）：弹层升到可视高度，列表让位给输入区
  const [typing, setTyping] = useState(false);
  // 失败后递增，触发列表把失败条目滚入可视区
  const [failTick, setFailTick] = useState(0);
  // 手机清单式列表：长意见按条展开（只影响展示）
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => setTouch(isTouchLayout());
    window.addEventListener("resize", onResize);
    setDialogEl(document.getElementById("viewer"));
    return () => {
      window.removeEventListener("resize", onResize);
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, []);

  // 轻量编辑器打开时 Esc 只收编辑器；不往下触发面板或关闭查看器
  const quickHere = quick && quick.key === docKey ? quick : null;
  useEffect(() => {
    if (!quickHere) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("#dialog[open], #settingsModal[open], .docSelectMenu:popover-open")) return;
      e.stopPropagation();
      e.preventDefault();
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest(".noteQuick")) active.blur();
      useDocNotes.getState().cancelQuick();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [quickHere]);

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

  // 面板关闭（或移动端弹层被切到非触屏）时收起输入态并让聚焦的输入框失焦，键盘自然收起；
  // 桌面固定面板里 typing 恒为 false，聚焦输入框不能触发这里把焦点夺走（否则两个输入框都打不进字）
  useEffect(() => {
    if (panelOpen && touch) return;
    if (typingTimer.current) {
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
    const active = document.activeElement;
    if (!panelOpen && active instanceof HTMLElement && active.closest(".docNotes")) active.blur();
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

  // 没有在编辑时立即让弹层回落（不等失焦延时）
  useEffect(() => {
    if (editing) return;
    if (typingTimer.current) {
      clearTimeout(typingTimer.current);
      typingTimer.current = null;
    }
    if (typing) setTyping(false);
    // 只在「在编辑」结束的那次切换里回落；不能把 typing 放进依赖，否则回复输入框聚焦后 setTyping(true) 会立刻被这次 effect 清掉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // 条目进入编辑时把它滚进可视区
  useEffect(() => {
    if (!editing) return;
    listRef.current
      ?.querySelector<HTMLElement>(`.docNote[data-note="${editing.id}"] .docNoteEditor`)
      ?.scrollIntoView({ block: "nearest" });
  }, [editing?.id]);

  // 发送失败后把失败条目滚进可视区（手机列表较长时失败条不在首屏）
  useEffect(() => {
    if (!failTick) return;
    listRef.current?.querySelector<HTMLElement>('.docNote[data-status="failed"]')?.scrollIntoView({ block: "nearest" });
  }, [failTick]);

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
      if (s.editing) s.cancelEditing();
      else s.closePanel();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [panelOpen]);

  const send = useCallback(
    async (list: DocNoteView[]) => {
      const res = await sendDocNotes(botId, docKey, item, list);
      if (res === "failed") setFailTick((n) => n + 1);
    },
    [botId, docKey, item],
  );

  /** 只发整体回复：不选文、不带批注条目，单独针对整份文档发一条（草稿保留） */
  const sendReplyOnly = useCallback(async () => {
    await sendDocReplyOnly(botId, docKey, item);
  }, [botId, docKey, item]);

  const quickOverlay = quickHere ? (
    <QuickNoteEditor
      excerpt={quickHere.draft.excerpt}
      value={quickHere.comment}
      onChange={setQuickComment}
      onSubmit={(latest) => addQuickNote(docKey, quickHere.draft, latest.trim())}
      onCancel={cancelQuick}
      dialog={dialogEl}
      touch={touch}
      anchor={quickHere.anchor}
    />
  ) : null;

  // 列表只列本次未发（草稿/发送中）与发送失败可重试的批注；已发送的保留原文高亮与历史消息，不再进列表
  const listedNotes = notes.filter((note) => note.status !== "sent");
  // 待发批注包含草稿与上次失败的条目：失败后主按钮与重试都重发同一批，不会把整体回复单独发出去而丢下失败批注
  const sendableNotes = notes.filter((note) => note.status === "draft" || note.status === "failed");
  const sending = replySending || notes.some((note) => note.status === "sending");
  const replyText = reply.trim();
  const canSend = !sending && (sendableNotes.length > 0 || replyText.length > 0);

  if (!panelOpen) {
    // 底部入口（列表没开时）：查看批注 (N) 与 发送 分开；一键合发全部待发 + 整体回复，不要求预览或确认。
    // 手机单条查看层占着底部时让位（与聊天一致）。
    const showDock = listedNotes.length > 0 && !(!!peekId && touch);
    return (
      <>
        {showDock && (
          <div className="docDock" id="docDock">
            <button type="button" className="secondary docDockView" onClick={() => openPanel(docKey)}>
              {`查看批注 (${listedNotes.length})`}
            </button>
            <button
              type="button"
              className="primary docDockSend"
              disabled={sending || !sendableNotes.length}
              onClick={() => void send(sendableNotes)}
            >
              发送
            </button>
          </div>
        )}
        {quickOverlay}
      </>
    );
  }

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
        // 桌面固定面板不需要让位键盘；聚焦输入框不能改 typing（否则旧逻辑会把焦点 blur 掉）
        if (!touch) return;
        // 只认输入框的聚焦：点按钮也会聚焦，不能因此改变弹层高度（布局一动，按下的按钮会从手指下移开）
        if (!(e.target instanceof HTMLTextAreaElement)) return;
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = null;
        setTyping(true);
      }}
      onBlurCapture={(e) => {
        if (!touch) return;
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
        <strong className={touch ? undefined : "grow"}>批注</strong>
        {touch && listedNotes.length > 0 && <span className="docCount">{listedNotes.length} 条</span>}
        {touch && <span className="grow" />}
        <button type="button" className="ib" title="收起批注" aria-label="收起批注" onClick={closePanel}>
          <Icon name="x" />
        </button>
      </div>
      <div className="docNotesList" ref={listRef}>
        {!listedNotes.length && <div className="docNotesEmpty">没有待发批注</div>}
        {listedNotes.map((note, index) => (
          <NoteItem
            key={note.id}
            note={note}
            number={index + 1}
            botId={botId}
            docKey={docKey}
            active={activeId === note.id}
            expanded={!!expanded[note.id]}
            onExpand={() => setExpanded((prev) => ({ ...prev, [note.id]: true }))}
            onLocate={(id) => {
              setActive(id, "list");
              // 手机点条目即回到原文看高亮位置，弹层收起；桌面固定面板保持打开
              if (touch) closePanel();
            }}
            onRetry={() => void send(notes.filter((n) => n.status === "failed"))}
            touch={touch}
          />
        ))}
      </div>
      {(!typing || !editing) && (
        <div className="docNotesFoot">
          {(touch || replyOpen) && (
            <textarea
              className="docNotesReply"
              rows={1}
              aria-label="整体回复"
              placeholder="整体回复"
              value={reply}
              onChange={(e) => setReply(docKey, e.target.value)}
            />
          )}
          <div className="docNotesRow">
            {!touch && (
              <button
                type="button"
                className="secondary"
                aria-pressed={replyOpen}
                onClick={() => setReplyOpen(docKey, !replyOpen)}
              >
                整体回复
              </button>
            )}
            {touch && sendableNotes.length > 0 && replyText.length > 0 && (
              <button
                type="button"
                className="secondary"
                disabled={sending}
                onClick={() => void sendReplyOnly()}
              >
                只发回复
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={!canSend}
              onClick={() => void (touch && !sendableNotes.length ? sendReplyOnly() : send(sendableNotes))}
            >
              {sending
                ? "正在发送"
                : sendableNotes.length
                  ? touch
                    ? `合并发送 ${sendableNotes.length} 条`
                    : `发送 ${sendableNotes.length} 条`
                  : replyText.length
                    ? "发送回复"
                    : "发送"}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
