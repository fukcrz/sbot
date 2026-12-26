import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Bot } from "../../../types";
import type { MenuAnchor } from "../../../components/ActionMenu";
import { Icon } from "../../../components/Icon";
import { QuickNoteEditor } from "../../notes/QuickNoteEditor";
import { EXCERPT_MAX_CHARS, NOTES_SEND_MAX, isTouchLayout } from "../../notes/noteShared";
import { useAppStore } from "../../../store/appStore";
import { isAnnotatableMessage } from "./annotatable";
import { captureMessageRange } from "./noteText";
import {
  EMPTY_BOT_STATE,
  useMessageNotes,
} from "./messageNotesStore";
import { closeNotesPanel, exitNotesMode } from "./actions";
import { ChatNotesPanel } from "./ChatNotesPanel";

/** 移动端系统选区拖柄的避让高度与系统选字菜单带（不盖住拖柄和菜单） */
const HANDLE = 22;
const NATIVE_MENU = 60;
const GAP = 8;

interface Picked {
  messageId: string;
  role: "user" | "bot";
  start: number;
  end: number;
  excerpt: string;
  rect: MenuAnchor;
}

function rectAnchor(r: DOMRect): MenuAnchor {
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}

const toast = (msg: string) => useAppStore.getState().showToast(msg);

function hostMain(el: HTMLElement | null): HTMLElement | null {
  return (el?.parentElement as HTMLElement | null) ?? null;
}

/**
 * 聊天页的消息批注浮层（挂在 <main> 内，与消息流/输入框同一坐标系）：
 * - 选区悬浮条「复制｜批注」：桌面贴选区（上下翻转），移动优先底部停靠并避让选区/拖柄/系统菜单，
 *   放不下就不出入口（由批注模式条提示），不牺牲系统长按选字；
 * - 就近编辑器：桌面贴选区，移动贴键盘上沿（常驻取消/完成）；
 * - 批注列表：桌面右侧栏，移动底部弹层（按需出现，由顶栏角标/原文角标/底部入口打开）。
 */
export function ChatNotesLayer({ bot, onSent }: { bot: Bot; onSent: () => void }) {
  const botId = bot.id;
  const quick = useMessageNotes((s) => (s.quick && s.quick.botId === botId ? s.quick : null));
  const panelOpen = useMessageNotes((s) => s.bots[botId]?.panelOpen ?? false);
  const [touch, setTouch] = useState(isTouchLayout);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [barStyle, setBarStyle] = useState<{ top: number; left: number; dock: boolean } | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const barStyleRef = useRef(barStyle);
  barStyleRef.current = barStyle;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  // 打开编辑器前记录的原文锚点（滚动位置 + 当时可见高度），收起后等可视区恢复再滚回去
  const anchorRef = useRef<{ messageId: string; topInLog: number; logH: number } | null>(null);

  useEffect(() => {
    const on = () => setTouch(isTouchLayout());
    window.addEventListener("resize", on);
    window.matchMedia("(hover: none) and (pointer: coarse)").addEventListener?.("change", on);
    return () => {
      window.removeEventListener("resize", on);
      window.matchMedia("(hover: none) and (pointer: coarse)").removeEventListener?.("change", on);
    };
  }, []);

  const clearPicked = useCallback(() => {
    setPicked(null);
    setBarStyle(null);
  }, []);

  // 选文捕获：桌面任意可批注消息；移动只在批注模式内（非模式保留系统长按菜单与系统选字）
  useEffect(() => {
    let timer: number | undefined;
    const run = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        setPicked(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const elOf = (n: Node): Element | null =>
        n.nodeType === Node.TEXT_NODE ? n.parentElement : (n as Element);
      const startBody = elOf(range.startContainer)?.closest<HTMLElement>(".msgBody") ?? null;
      const endBody = elOf(range.endContainer)?.closest<HTMLElement>(".msgBody") ?? null;
      if (!startBody || startBody !== endBody || !startBody.closest("#messages")) {
        setPicked(null);
        return;
      }
      const st = useMessageNotes.getState();
      if (st.quick && st.quick.botId === botId) {
        setPicked(null);
        return;
      }
      const bs = st.bots[botId] ?? EMPTY_BOT_STATE;
      if (bs.editing) {
        setPicked(null);
        return;
      }
      if (touch && !bs.mode) {
        setPicked(null);
        return;
      }
      const article = startBody.closest<HTMLElement>("article[data-id]");
      const messageId = article?.dataset.id;
      const msg = bot.messages.find((m) => m.id === messageId);
      if (!msg || !isAnnotatableMessage(msg)) {
        setPicked(null);
        return;
      }
      const captured = captureMessageRange(startBody, range, EXCERPT_MAX_CHARS);
      if (!captured) {
        setPicked(null);
        return;
      }
      if (captured.clipped) toast(`原文最多 ${EXCERPT_MAX_CHARS} 字，已取前段`);
      const rect = rectAnchor(range.getBoundingClientRect());
      const prev = pickedRef.current;
      if (
        prev &&
        prev.messageId === msg.id &&
        prev.start === captured.start &&
        prev.end === captured.end &&
        prev.rect.top === rect.top &&
        prev.rect.left === rect.left
      ) {
        return;
      }
      setPicked({
        messageId: msg.id,
        role: msg.role === "user" ? "user" : "bot",
        start: captured.start,
        end: captured.end,
        excerpt: captured.excerpt,
        rect,
      });
    };
    const onSel = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, touch ? 160 : 80);
    };
    document.addEventListener("selectionchange", onSel);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onSel);
    };
  }, [bot.messages, botId, touch]);

  // 滚动/尺寸变化：选区位置失效则收起入口（不让它停在错误位置），并重算停靠
  useEffect(() => {
    const log = document.getElementById("log");
    const onScroll = () => {
      if (pickedRef.current) clearPicked();
      else if (barStyleRef.current) setBarStyle(null);
    };
    const onResize = () => {
      if (!pickedRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        clearPicked();
        return;
      }
      setPicked((p) => (p ? { ...p, rect: rectAnchor(sel.getRangeAt(0).getBoundingClientRect()) } : p));
    };
    log?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      log?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [clearPicked]);

  // 悬浮条摆放：桌面贴选区上下翻转；移动底部停靠 → 选区下方（避拖柄）→ 选区上方（避系统菜单），放不下不出
  const place = useCallback(() => {
    const bar = barRef.current;
    const host = hostMain(layerRef.current);
    const p = pickedRef.current;
    if (!bar || !host || !p) return;
    const ar = host.getBoundingClientRect();
    const h = bar.offsetHeight;
    const w = bar.offsetWidth;
    const safe = parseFloat(getComputedStyle(host).getPropertyValue("--safe-b")) || 0;
    const modeBar = host.querySelector<HTMLElement>(".notesModeBar");
    const minTop = Math.max(ar.top, modeBar ? modeBar.getBoundingClientRect().bottom : ar.top) + 6;
    const maxBottom = ar.bottom - 6;
    let bottomBar: HTMLElement | null = document.getElementById("composer");
    if (bottomBar) {
      const cs = getComputedStyle(bottomBar);
      if (cs.display === "none" || bottomBar.offsetHeight < 4) bottomBar = null;
    }
    if (!bottomBar) bottomBar = host.querySelector<HTMLElement>(".notesDock");
    const bottomLimit = bottomBar ? bottomBar.getBoundingClientRect().top : ar.bottom - safe;
    const sel = p.rect;
    // 候选位置统一用客户区坐标算，落样式时再换回相对 main 的坐标
    const dockTop = bottomLimit - 10 - h;
    const left = Math.max(8, Math.min((sel.left + sel.right) / 2 - w / 2 - ar.left, ar.width - w - 8));
    const absLeft = ar.left + left;
    // 绝不遮选区：移动端还要避开拖柄与系统选字菜单带（上方 60px / 下方 22px），桌面只留 2px
    const guard = touch
      ? { top: sel.top - HANDLE - NATIVE_MENU, bottom: sel.bottom + HANDLE, left: sel.left, right: sel.right }
      : { top: sel.top - 2, bottom: sel.bottom + 2, left: sel.left, right: sel.right };
    const hitsGuard = (top: number) =>
      absLeft < guard.right && absLeft + w > guard.left && top < guard.bottom && top + h > guard.top;
    const fits = (top: number) =>
      top >= minTop + 4 && top + h <= maxBottom - 4 && top + h <= bottomLimit + 0.5 && !hitsGuard(top);

    let chosen: { top: number; dock: boolean } | null = null;
    if (touch) {
      const candidates: { top: number; dock: boolean }[] = [
        { top: dockTop, dock: true },
        { top: sel.bottom + HANDLE + GAP, dock: false },
        { top: sel.top - HANDLE - NATIVE_MENU - GAP - h, dock: false },
      ];
      for (const c of candidates) {
        if (fits(c.top)) {
          chosen = c;
          break;
        }
      }
      useMessageNotes.getState().setSelBlocked(botId, !chosen);
    } else {
      const candidates: { top: number; dock: boolean }[] = [
        { top: sel.top - GAP - h, dock: false },
        { top: sel.bottom + GAP, dock: false },
        { top: dockTop, dock: true },
      ];
      for (const c of candidates) {
        if (fits(c.top)) {
          chosen = c;
          break;
        }
      }
    }
    if (!chosen) {
      setBarStyle(null);
      return;
    }
    const top = chosen.top - ar.top;
    setBarStyle((prev) => {
      if (prev && prev.top === top && prev.left === left && prev.dock === chosen!.dock) return prev;
      return { top, left, dock: chosen!.dock };
    });
  }, [botId, touch]);

  useLayoutEffect(() => {
    if (!picked) {
      setBarStyle(null);
      useMessageNotes.getState().setSelBlocked(botId, false);
      return;
    }
    place();
  }, [picked, place, botId]);

  // 批注模式条出现/收起会改变可用上沿，重排一次悬浮条
  useEffect(() => {
    const host = hostMain(layerRef.current);
    const bar = host?.querySelector<HTMLElement>(".notesModeBar");
    if (!bar || !pickedRef.current) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(bar);
    return () => ro.disconnect();
  }, [place, touch]);

  // 移动键盘/可视区变化时重排
  useEffect(() => {
    const on = () => {
      if (pickedRef.current) place();
    };
    window.visualViewport?.addEventListener("resize", on);
    return () => window.visualViewport?.removeEventListener("resize", on);
  }, [place]);

  const copyPicked = useCallback(() => {
    const p = pickedRef.current;
    if (!p) return;
    const done = () => {
      window.getSelection()?.removeAllRanges();
      clearPicked();
      toast("已复制");
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(p.excerpt).then(done, () => fallbackCopy(p.excerpt, done));
    } else fallbackCopy(p.excerpt, done);
  }, [clearPicked]);

  const startQuick = useCallback(() => {
    const p = pickedRef.current;
    if (!p) return;
    const log = document.getElementById("log");
    const body = document.querySelector<HTMLElement>(
      `#messages article[data-id="${p.messageId}"] .msgBody`,
    );
    anchorRef.current =
      log && body
        ? {
            messageId: p.messageId,
            topInLog: body.getBoundingClientRect().top - log.getBoundingClientRect().top,
            logH: log.clientHeight,
          }
        : null;
    const st = useMessageNotes.getState();
    flushSync(() => {
      st.openQuick({
        botId,
        messageId: p.messageId,
        role: p.role,
        start: p.start,
        end: p.end,
        excerpt: p.excerpt,
        anchor: touch ? undefined : p.rect,
      });
    });
    window.getSelection()?.removeAllRanges();
    clearPicked();
    requestAnimationFrame(() => {
      layerRef.current?.querySelector<HTMLTextAreaElement>(".notesQuick textarea")?.focus({ preventScroll: true });
    });
  }, [botId, clearPicked, touch]);

  // 移动端编辑器打开期间：把原文锚点留在键盘上方可见处（键盘遮住下半屏时向上滚）
  const keepAnchorVisible = useCallback(() => {
    const a = anchorRef.current;
    const box = layerRef.current?.querySelector<HTMLElement>(".notesQuick");
    const log = document.getElementById("log");
    if (!a || !box || !log) return;
    const body = document.querySelector<HTMLElement>(
      `#messages article[data-id="${a.messageId}"] .msgBody`,
    );
    if (!body) return;
    const sr = log.getBoundingClientRect();
    const boxR = box.getBoundingClientRect();
    const er = body.getBoundingClientRect();
    const limit = Math.min(boxR.top, sr.bottom) - 12;
    const room = boxR.top - sr.top - GAP;
    if (er.bottom > limit) {
      log.scrollTop += er.bottom - limit;
    } else if (room > 20) {
      const wantBottom = sr.top + Math.max(8, room - 28);
      if (er.top > wantBottom) log.scrollTop += er.top - wantBottom;
    }
  }, []);

  // 编辑器打开时：键盘/尺寸变化或输入自增都保持锚点可见
  useLayoutEffect(() => {
    if (!quick || !touch) return;
    const box = layerRef.current?.querySelector<HTMLElement>(".notesQuick");
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        keepAnchorVisible();
      });
    };
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    const ro = box ? new ResizeObserver(schedule) : null;
    if (box) ro?.observe(box);
    schedule();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [quick, touch, keepAnchorVisible]);

  // 编辑器收起后：等可视区（键盘）恢复原高度，再把原文滚回收起前的位置（误差 ≤2px）
  const wasQuick = useRef(false);
  const restoreRaf = useRef(0);
  useEffect(() => {
    const open = !!quick;
    if (wasQuick.current && !open && touch) {
      const a = anchorRef.current;
      anchorRef.current = null;
      if (a) {
        const start = performance.now();
        let stable = 0;
        cancelAnimationFrame(restoreRaf.current);
        const step = () => {
          restoreRaf.current = 0;
          const log = document.getElementById("log");
          if (!log) return;
          const settled = Math.abs(log.clientHeight - a.logH) <= 2;
          const timedOut = performance.now() - start > 900;
          if (!settled && !timedOut) {
            restoreRaf.current = requestAnimationFrame(step);
            return;
          }
          const body = document.querySelector<HTMLElement>(
            `#messages article[data-id="${a.messageId}"] .msgBody`,
          );
          if (!body) return;
          const nowTop = body.getBoundingClientRect().top - log.getBoundingClientRect().top;
          const delta = nowTop - a.topInLog;
          if (Math.abs(delta) > 0.5) {
            // 可能同时发生滚动锚定调整：逐帧回调到原位（稳定 3 帧或最多再等 600ms）
            log.scrollTop += delta;
            if (settled) stable = 0;
          } else if (settled) {
            stable += 1;
          }
          if ((stable < 3 || Math.abs(delta) > 0.5) && performance.now() - start < 1600) {
            restoreRaf.current = requestAnimationFrame(step);
          }
        };
        restoreRaf.current = requestAnimationFrame(step);
      }
    }
    wasQuick.current = open;
  }, [quick, touch]);
  useEffect(() => () => cancelAnimationFrame(restoreRaf.current), []);

  // 文批注模式/面板/编辑器打开时 Esc 逐层收起（优先于 App 的全局 Esc，弹窗确认时不拦截）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("#dialog[open], #settingsModal[open], .customSelect.open")) return;
      const st = useMessageNotes.getState();
      const cur = st.bots[botId] ?? EMPTY_BOT_STATE;
      if (st.quick && st.quick.botId === botId) {
        (document.activeElement as HTMLElement | null)?.blur?.();
        st.cancelQuick();
      } else if (cur.editing) {
        st.cancelEditing(botId);
      } else if (cur.panelOpen) {
        closeNotesPanel(botId);
      } else if (cur.mode) {
        exitNotesMode(botId);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [botId]);

  const submitQuick = useCallback(
    (latest: string) => {
      const st = useMessageNotes.getState();
      const bs = st.bots[botId] ?? EMPTY_BOT_STATE;
      if (bs.notes.length >= NOTES_SEND_MAX) {
        toast(`一次最多批注 ${NOTES_SEND_MAX} 处`);
        return;
      }
      st.addQuickDraft(latest);
    },
    [botId],
  );

  return (
    <div className="notesLayer" ref={layerRef}>
      {picked && (
        <div
          ref={barRef}
          className="notesSelbar"
          role="toolbar"
          aria-label="选文操作"
          data-dock={barStyle?.dock ? "1" : undefined}
          style={
            barStyle
              ? { top: barStyle.top, left: barStyle.left, visibility: "visible" }
              : { visibility: "hidden" }
          }
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="secondary"
            onPointerDown={(e) => e.preventDefault()}
            onClick={copyPicked}
          >
            <Icon name="copy" />
            <span>复制</span>
          </button>
          <button
            type="button"
            className="primary"
            onPointerDown={(e) => e.preventDefault()}
            onClick={startQuick}
          >
            <Icon name="pencil" />
            <span>批注</span>
          </button>
        </div>
      )}
      {quick && (
        <QuickNoteEditor
          excerpt={quick.excerpt}
          value={quick.comment}
          onChange={(v) => useMessageNotes.getState().setQuickComment(v)}
          onSubmit={submitQuick}
          onCancel={() => useMessageNotes.getState().cancelQuick()}
          dialog={touch ? null : hostMain(layerRef.current)}
          touch={touch}
          anchor={touch ? null : quick.anchor}
          className="notesQuick"
        />
      )}
      {panelOpen && <ChatNotesPanel bot={bot} touch={touch} onSent={onSent} />}
    </div>
  );
}

function fallbackCopy(text: string, done: () => void): void {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    done();
  } catch {
    toast("复制失败");
  }
}
