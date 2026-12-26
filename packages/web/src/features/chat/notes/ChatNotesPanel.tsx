import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent as ReactChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAppStore } from "../../../store/appStore";
import * as api from "../../../api/client";
import { errorText, locateBot, serverRef } from "../../../store/helpers";
import { Icon } from "../../../components/Icon";
import { submitOnEnter } from "../../notes/NoteEditor";
import { COMMENT_MAX_CHARS, NOTES_SEND_MAX } from "../../notes/noteShared";
import { uid } from "../../../lib/utils";
import type { Bot, DraftFile, MessageNoteItem } from "../../../types";
import {
  EMPTY_BOT_STATE,
  orderNotes,
  pendingNotes,
  useMessageNotes,
} from "./messageNotesStore";
import { focusChatNote } from "./actions";

const STATUS_TEXT: Record<string, string> = {
  draft: "草稿",
  sending: "正在发送",
  failed: "发送失败",
  sent: "已发送",
};

function autosize(el: HTMLTextAreaElement | null, max = 120): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
}

/** 服务端是否支持消息批注：每次发送前按 /api/health 的 features 判定（旧服拦截并保留草稿） */
export async function notesSupported(botId: string): Promise<boolean> {
  const loc = locateBot(useAppStore.getState(), botId);
  if (!loc) return false;
  try {
    const health = await api.getServerHealth(serverRef(loc.server));
    return Array.isArray(health.features) && health.features.includes("messageNotes");
  } catch {
    return false;
  }
}

export function ChatNotesPanel({
  bot,
  touch,
  onSent,
}: {
  bot: Bot;
  touch: boolean;
  onSent: () => void;
}) {
  const botId = bot.id;
  const st = useMessageNotes((s) => s.bots[botId] ?? EMPTY_BOT_STATE);
  const confirmDelete = useAppStore((s) => s.confirmDelete);
  const showToast = useAppStore((s) => s.showToast);
  const sendMessageNotes = useAppStore((s) => s.sendMessageNotes);
  const asideRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editLoadedRef = useRef<string | null>(null);
  const [typing, setTyping] = useState(false);
  const blurTimer = useRef<number | undefined>(undefined);
  const dragRef = useRef<{ y: number; h: number; moved: boolean } | null>(null);

  const ordered = orderNotes(st.notes, bot.messages);
  const pending = pendingNotes(st.notes);
  const count = pending.length;
  const editing = st.editing;
  const activeId = st.activeId;

  // 输入态（软键盘弹起）：铺满可视区上方，列表保留可读高度；失焦延迟退出，让按钮点击前不抖动
  const onFocusCapture = (e: ReactFocusEvent) => {
    window.clearTimeout(blurTimer.current);
    if (e.target instanceof HTMLTextAreaElement) {
      setTyping(true);
      const card = e.target.closest<HTMLElement>("[data-card]");
      if (card) requestAnimationFrame(() => card.scrollIntoView({ block: "nearest" }));
    }
  };
  const onBlurCapture = (e: ReactFocusEvent) => {
    if (!(e.target instanceof HTMLTextAreaElement)) return;
    window.clearTimeout(blurTimer.current);
    blurTimer.current = window.setTimeout(() => {
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && asideRef.current?.contains(active)) return;
      setTyping(false);
    }, 300);
  };
  useEffect(() => () => window.clearTimeout(blurTimer.current), []);

  // 点原文角标/批注条后：把对应卡片滚进列表可视区
  useEffect(() => {
    if (!activeId) return;
    const card = listRef.current?.querySelector<HTMLElement>(`[data-card="${activeId}"]`);
    card?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  // 编辑态：文字按内容自增；桌面聚焦输入框（手机不主动弹键盘）
  useEffect(() => {
    if (!editing) {
      editLoadedRef.current = null;
      return;
    }
    autosize(editRef.current, 160);
    if (editLoadedRef.current === editing.id) return;
    editLoadedRef.current = editing.id;
    if (!touch) {
      requestAnimationFrame(() => {
        const ta = editRef.current;
        if (!ta) return;
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
    }
  }, [editing, touch]);

  // 整体回复按内容自增
  useEffect(() => {
    autosize(replyRef.current, 96);
  }, [st.reply, st.replyOpen]);

  const supportNotes = useCallback(() => notesSupported(botId), [botId]);

  const sendAll = useCallback(async () => {
    const s = useMessageNotes.getState();
    const cur = s.bots[botId] ?? EMPTY_BOT_STATE;
    const list = pendingNotes(cur.notes).filter((n) => n.status !== "sending");
    if (!list.length || cur.sending) return;
    if (list.length > NOTES_SEND_MAX) {
      showToast(`一次最多发送 ${NOTES_SEND_MAX} 条`);
      return;
    }
    const text = cur.reply.trim();
    const files = [...cur.files];
    const dirs = [...cur.dirs];
    if (!(await supportNotes())) {
      showToast("当前服务器版本不支持消息批注");
      return;
    }
    const sorted = orderNotes(list, bot.messages);
    const notes: MessageNoteItem[] = sorted.map((n) => ({
      messageId: n.messageId,
      excerpt: n.excerpt,
      comment: n.comment,
    }));
    const ids = sorted.map((n) => n.id);
    const sig = JSON.stringify({
      text,
      notes: notes.map((n) => [n.messageId, n.excerpt, n.comment]),
      files: files.map((f) => [f.id, f.file.name, f.file.size, f.file.lastModified]),
    });
    const prev = s.bots[botId]?.lastAttempt;
    const requestId = prev && prev.sig === sig ? prev.requestId : uid();
    useMessageNotes.getState().patchBot(botId, {
      sending: true,
      lastAttempt: { sig, requestId },
    });
    useMessageNotes.getState().setStatus(botId, ids, "sending");
    try {
      await sendMessageNotes(botId, {
        text,
        notes,
        files: files.map((f) => f.file),
        dirs,
        requestId,
      });
      useMessageNotes.getState().commitSent(botId, { ids, text, touch });
      showToast("已发送");
      onSent();
    } catch (error) {
      useMessageNotes.getState().restoreAttempt(botId, { ids, text });
      showToast(errorText(error));
    }
  }, [bot.messages, botId, onSent, sendMessageNotes, showToast, supportNotes, touch]);

  const close = () => useMessageNotes.getState().setPanelOpen(botId, false);

  const onHandleDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const aside = asideRef.current;
    if (!aside) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { y: e.clientY, h: aside.offsetHeight, moved: false };
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    const aside = asideRef.current;
    if (!d || !aside) return;
    const delta = e.clientY - d.y;
    if (!d.moved && Math.abs(delta) < 6) return;
    d.moved = true;
    const host = aside.parentElement?.parentElement ?? aside.parentElement;
    const max = (host?.clientHeight ?? window.innerHeight) * 0.92;
    const nh = Math.max(120, Math.min(max, d.h - delta));
    aside.style.height = `${nh}px`;
    d.h = nh;
  };
  const onHandleUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    const aside = asideRef.current;
    if (!d || !aside) return;
    aside.style.height = "";
    const host = aside.parentElement?.parentElement ?? aside.parentElement;
    const ah = host?.clientHeight ?? window.innerHeight;
    if (!d.moved) {
      useMessageNotes.getState().setSheet(botId, st.sheet === "full" ? "half" : "full");
    } else if (d.h < ah * 0.3) {
      close();
    } else {
      useMessageNotes.getState().setSheet(botId, d.h > ah * 0.76 ? "full" : "half");
    }
  };

  const onCardClick = (n: { id: string }) => {
    if (st.editing) return;
    focusChatNote(botId, n.id, { fromList: true });
  };

  const onFilesPicked = (files: FileList | null) => {
    if (!files?.length) return;
    useMessageNotes.getState().addFiles(botId, Array.from(files));
  };

  const removeFile = (f: DraftFile) => useMessageNotes.getState().removeFile(botId, f.id);

  return (
    <aside
      ref={asideRef}
      className={`notesPanel${touch ? ` notesSheet sheet-${st.sheet}` : ""}${typing ? " typing" : ""}`}
      aria-label="批注"
      data-typing={typing ? "1" : "0"}
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
    >
      {touch && (
        <button
          type="button"
          className="npHandle"
          aria-label={st.sheet === "full" ? "收起批注" : "展开批注"}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={() => (dragRef.current = null)}
        >
          <span />
        </button>
      )}
      <div className="npHead">
        <strong>批注</strong>
        <span className="npCount">{count ? `${count} 条待发` : ordered.length ? "已发送" : ""}</span>
        <span className="grow" />
        <button type="button" className="ib" title="收起批注" aria-label="收起批注" onClick={close}>
          <Icon name="x" />
        </button>
      </div>
      <div className="npList" ref={listRef}>
        {!ordered.length && <div className="npEmpty">还没有批注</div>}
        {ordered.map((n) => {
          const isEditing = editing?.id === n.id;
          const active = activeId === n.id;
          const editable = n.status === "draft" || n.status === "failed";
          return (
            <div
              key={n.id}
              className={`npCard${active ? " active" : ""}`}
              data-card={n.id}
              data-status={n.status}
              onClick={() => onCardClick(n)}
            >
              <div className="npCardHead">
                <span className="npNum">{n.number}</span>
                <span className="npSrc">{n.role === "user" ? "你" : bot.name}</span>
                <span className={`npStatus${n.status === "failed" ? " bad" : ""}`}>
                  {STATUS_TEXT[n.status] ?? n.status}
                </span>
                <span className="grow" />
                {editable && active && !isEditing && (
                  <>
                    <button
                      type="button"
                      className="ib"
                      title="编辑"
                      aria-label="编辑"
                      onClick={(e) => {
                        e.stopPropagation();
                        useMessageNotes.getState().startEditing(botId, n.id);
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
                        confirmDelete(
                          "删除批注",
                          "删除后不可恢复",
                          () => {
                            useMessageNotes.getState().removeNote(botId, n.id);
                          },
                          "删除",
                          true,
                        );
                      }}
                    >
                      <Icon name="trash-2" />
                    </button>
                  </>
                )}
              </div>
              {isEditing ? (
                <div className="npEdit" onClick={(e) => e.stopPropagation()}>
                  <div className="npEx">{n.excerpt || "整篇"}</div>
                  <textarea
                    ref={editRef}
                    aria-label="意见"
                    rows={2}
                    maxLength={COMMENT_MAX_CHARS}
                    value={editing?.comment ?? ""}
                    onChange={(e) => {
                      useMessageNotes.getState().setEditingComment(botId, e.target.value);
                      autosize(e.target, 160);
                    }}
                    onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) =>
                      submitOnEnter(e, () => useMessageNotes.getState().saveEditing(botId, editRef.current?.value))
                    }
                  />
                  <div className="npActs">
                    <button
                      type="button"
                      className="secondary"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => useMessageNotes.getState().cancelEditing(botId)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="primary"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => useMessageNotes.getState().saveEditing(botId, editRef.current?.value)}
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="npEx">{n.excerpt || "整篇"}</div>
                  <div className={`npComment${n.comment ? "" : " none"}`}>
                    {n.comment || "只选了原文，未写意见"}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="npFoot">
        {st.replyOpen && (
          <textarea
            ref={replyRef}
            className="npReply"
            aria-label="整体回复"
            placeholder="整体回复"
            rows={1}
            value={st.reply}
            onChange={(e) => {
              useMessageNotes.getState().setReply(botId, e.target.value);
              autosize(e.target, 96);
            }}
          />
        )}
        {st.files.length > 0 && (
          <div className="npFiles">
            {st.files.map((f) => (
              <span key={f.id} className="npFile">
                <Icon name="file" />
                <span className="npFileName">{f.file.name}</span>
                <button
                  type="button"
                  className="ib"
                  aria-label={`移除附件 ${f.file.name}`}
                  onClick={() => removeFile(f)}
                >
                  <Icon name="x" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="npRow">
          <button
            type="button"
            className="secondary"
            aria-pressed={st.replyOpen}
            onClick={() => useMessageNotes.getState().setReplyOpen(botId, !st.replyOpen)}
          >
            整体回复
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="plus" />
            <span>附件</span>
          </button>
          <button
            type="button"
            className="primary"
            disabled={!count || st.sending}
            onClick={sendAll}
          >
            {st.sending ? "正在发送" : `发送 ${count} 条`}
          </button>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(e: ReactChangeEvent<HTMLInputElement>) => {
          onFilesPicked(e.target.files);
          e.target.value = "";
        }}
      />
    </aside>
  );
}
