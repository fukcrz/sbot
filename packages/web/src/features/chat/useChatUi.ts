import {
  useEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from "react";
import { currentBot, useAppStore } from "../../store/appStore";
import { filesFromTransfer } from "../../lib/utils";
import type { Bot, MessageView } from "../../types";

/** 底部阈值：距底不足这个像素数就认为用户在看最新消息（自动滚动会跟随） */
const NEAR_BOTTOM_PX = 60;
/** 平滑滚动的兜底时长：滚到近底会提前结束，流式内容把目标撑远时靠它收尾 */
const SMOOTH_SETTLE_MS = 900;

export function useChatScroll(
  bot: Bot | null,
  messages: MessageView[],
  lastMessage: MessageView | undefined,
): {
  logRef: RefObject<HTMLDivElement | null>;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
  follow: () => void;
  /** 当前是否贴着底部（用于显隐「回到底部」浮动按钮） */
  atBottom: boolean;
  /** 用户上滚期间来了新消息 / 流式内容有变化（按钮上出小圆点） */
  hasNew: boolean;
  /** 平滑滚回底部（尊重 prefers-reduced-motion），期间暂停流式自动跟随 */
  scrollToBottom: () => void;
} {
  const logRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  // 平滑回底期间暂停自动跟随，避免动画被 scrollTop = scrollHeight 打断
  const smooth = useRef(false);
  const smoothTimer = useRef<number | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [hasNew, setHasNew] = useState(false);

  // 值不变就不触发重渲染（滚动事件很密）
  const syncAtBottom = (near: boolean) =>
    setAtBottom((prev) => (prev === near ? prev : near));
  const syncHasNew = (next: boolean) =>
    setHasNew((prev) => (prev === next ? prev : next));

  const endSmooth = () => {
    smooth.current = false;
    if (smoothTimer.current !== null) {
      window.clearTimeout(smoothTimer.current);
      smoothTimer.current = null;
    }
  };

  useEffect(() => {
    endSmooth();
    nearBottom.current = true;
    syncAtBottom(true);
    syncHasNew(false);
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [bot?.id]);

  useEffect(
    () => () => {
      if (smoothTimer.current !== null)
        window.clearTimeout(smoothTimer.current);
    },
    [],
  );

  // 平滑回底途中用户自己动手滚了：立刻交出控制权，别稍后再把人拽回底部
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const cancel = () => {
      if (smooth.current) endSmooth();
    };
    log.addEventListener("wheel", cancel, { passive: true });
    log.addEventListener("touchstart", cancel, { passive: true });
    log.addEventListener("pointerdown", cancel);
    return () => {
      log.removeEventListener("wheel", cancel);
      log.removeEventListener("touchstart", cancel);
      log.removeEventListener("pointerdown", cancel);
    };
  }, []);

  // Bot 起跑时先只出头像（空文本的流式占位），这一帧不追底部；占位开始出字才滚动
  const avatarOnly =
    !!lastMessage &&
    lastMessage.role === "bot" &&
    !!lastMessage.streaming &&
    !lastMessage.text;
  useEffect(() => {
    const log = logRef.current;
    if (log && nearBottom.current && !avatarOnly && !smooth.current)
      log.scrollTop = log.scrollHeight;
  }, [messages, avatarOnly]);

  // 用户上滚着（或正在平滑回底）时，消息/流式内容一变就点起小圆点
  useEffect(() => {
    if (smooth.current) return;
    if (!nearBottom.current) syncHasNew(true);
  }, [messages, avatarOnly]);

  useEffect(() => {
    const composer = document.getElementById("composer");
    if (!composer) return;
    const sync = () => {
      document.documentElement.style.setProperty(
        "--composerSpace",
        composer.offsetHeight + "px",
      );
      const log = logRef.current;
      if (log && nearBottom.current && !smooth.current)
        log.scrollTop = log.scrollHeight;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [bot?.id]);

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const near =
      el.scrollHeight - el.clientHeight - el.scrollTop < NEAR_BOTTOM_PX;
    nearBottom.current = near;
    syncAtBottom(near);
    if (near) {
      // 已经回到近底：平滑滚动到此为止，圆点也收掉
      if (smooth.current) endSmooth();
      syncHasNew(false);
    }
  };

  // 发送前把自动滚动重新钉在底部
  const follow = () => {
    endSmooth();
    nearBottom.current = true;
    syncAtBottom(true);
    syncHasNew(false);
  };

  const scrollToBottom = () => {
    const log = logRef.current;
    if (!log) return;
    endSmooth();
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      log.scrollTop = log.scrollHeight;
      nearBottom.current = true;
      syncAtBottom(true);
      syncHasNew(false);
      return;
    }
    smooth.current = true;
    smoothTimer.current = window.setTimeout(() => {
      endSmooth();
      nearBottom.current = true;
      syncAtBottom(true);
      syncHasNew(false);
      const el = logRef.current;
      // 流式内容可能把底部又撑远了，超时兜底时直接贴底
      if (el) el.scrollTop = el.scrollHeight;
    }, SMOOTH_SETTLE_MS);
    log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
  };

  return {
    logRef,
    onScroll,
    follow,
    atBottom,
    hasNew,
    scrollToBottom,
  };
}

/** 弹窗、设置页或查看器打开时不让拖拽落到底下的会话上 */
function overlayBlocked(): boolean {
  const s = useAppStore.getState();
  return !!s.modal || s.settingsOpen || !!s.viewer || !!s.contextMenu;
}

function editableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    !!target.closest(
      "input, textarea, select, [contenteditable=''], [contenteditable='true']",
    )
  );
}

/** 窗口级拖拽与粘贴：文件加入当前 Bot 的草稿附件；返回拖拽中状态（给 #dropOverlay） */
export function useFileIntake(bot: Bot | null): boolean {
  const dragDepth = useRef(0);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      [...(e.dataTransfer?.types || [])].includes("Files");
    const reset = () => {
      dragDepth.current = 0;
      setDragActive(false);
    };
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (overlayBlocked()) return;
      dragDepth.current++;
      setDragActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const out =
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= innerWidth ||
        e.clientY >= innerHeight;
      dragDepth.current = out ? 0 : Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      reset();
      if (overlayBlocked() || !e.dataTransfer) return;
      const files = filesFromTransfer(e.dataTransfer);
      if (!files.length) return;
      const state = useAppStore.getState();
      const target = currentBot(state);
      if (!target) {
        state.showToast("先选择会话");
        return;
      }
      state.addBotFiles(target.id, files);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (overlayBlocked() || !e.clipboardData) return;
      // 其他输入框的粘贴不拦截，交给原控件
      const isComposer = (e.target as HTMLElement | null)?.id === "prompt";
      if (editableTarget(e.target) && !isComposer) return;
      const files = filesFromTransfer(e.clipboardData);
      if (!files.length) return;
      const state = useAppStore.getState();
      const target = currentBot(state);
      if (!target) {
        e.preventDefault();
        state.showToast("先选择会话");
        return;
      }
      // 富文本（文字+图片）保留文字照常插入，纯文件才拦下默认行为
      if (isComposer && e.clipboardData.types.includes("text/plain")) {
        state.addBotFiles(target.id, files);
        return;
      }
      e.preventDefault();
      state.addBotFiles(target.id, files);
    };
    document.addEventListener("dragenter", onEnter);
    document.addEventListener("dragover", onOver);
    document.addEventListener("dragleave", onLeave);
    document.addEventListener("drop", onDrop);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("dragenter", onEnter);
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("dragleave", onLeave);
      document.removeEventListener("drop", onDrop);
      document.removeEventListener("paste", onPaste);
    };
  }, [bot?.id]);

  return dragActive && !!bot;
}
