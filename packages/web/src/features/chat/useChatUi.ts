import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from "react";
import { currentBot, useAppStore } from "../../store/appStore";
import { filesFromTransfer, splitTransfer } from "../../lib/utils";
import type { Bot, MessageView } from "../../types";

/** 底部阈值：距底不足这个像素数就认为用户在看最新消息（自动滚动会跟随） */
const NEAR_BOTTOM_PX = 60;
/** 顶部阈值：距顶不足这个像素数就自动加载更早消息 */
const NEAR_TOP_PX = 80;
/** 平滑滚动的兜底时长：滚到近底会提前结束，流式内容把目标撑远时靠它收尾 */
const SMOOTH_SETTLE_MS = 900;
/** 与 store 的消息分页大小一致：释放历史时保留最新一页 */
const PAGE_SIZE = 50;
/** 贴着底部不看历史达到这个时长后释放较早的已加载消息 */
const HISTORY_RELEASE_MS = 30_000;

export function useChatScroll(
  bot: Bot | null,
  messages: MessageView[],
  lastMessage: MessageView | undefined,
  waiting: boolean,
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
  const loadMoreMessages = useAppStore((s) => s.loadMoreMessages);
  const releaseHistory = useAppStore((s) => s.releaseHistory);
  const clearPendingJump = useAppStore((s) => s.clearPendingJump);
  const nearBottom = useRef(true);
  // 平滑回底期间暂停自动跟随，避免动画被 scrollTop = scrollHeight 打断
  const smooth = useRef(false);
  const smoothTimer = useRef<number | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [hasNew, setHasNew] = useState(false);

  // 加载更早消息前记下锚点（首条消息 id 与它在 #messages 里的偏移），前插提交后按位移补偿
  const pendingPrepend = useRef<{ id: string; offset: number } | null>(null);
  // 这一次 messages 变化来自前插历史消息：不算新消息，不点亮「回到底部」上的小圆点
  const prepended = useRef(false);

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

  // 加载更早消息：记下当前阅读锚点，前插提交后补回 scrollTop，保持阅读位置
  function loadOlder() {
    if (!bot || !bot.hasMore || bot.loadingMore || !messages.length) return;
    const log = logRef.current;
    const box = log?.querySelector("#messages");
    const first = box?.querySelector('article[data-index="0"]');
    pendingPrepend.current =
      box && first
        ? {
            id: messages[0].id,
            offset:
              first.getBoundingClientRect().top -
              box.getBoundingClientRect().top,
          }
        : null;
    void loadMoreMessages(bot.id).catch(() => {});
  }

  useEffect(() => {
    endSmooth();
    pendingPrepend.current = null;
    prepended.current = false;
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

  // 搜索命中跳转：窗口切换或定位后滚到目标消息并高亮，之后清掉标记
  useEffect(() => {
    const target = bot?.pendingJumpId;
    if (!target) return;
    if (!messages.some((m) => m.id === target)) return;
    const log = logRef.current;
    const box = log?.querySelector("#messages");
    if (!log || !box) return;
    const item = [...box.querySelectorAll<HTMLElement>("article")].find(
      (el) => el.dataset.id === target,
    );
    if (!item) return;
    // 并入图集的消息本身没有可见内容：定位与闪烁都落在它所属图集的那条消息上
    let anchor: HTMLElement = item;
    while (
      anchor.classList.contains("albumMember") &&
      anchor.previousElementSibling instanceof HTMLElement
    )
      anchor = anchor.previousElementSibling;
    endSmooth();
    nearBottom.current = false;
    syncAtBottom(false);
    syncHasNew(false);
    prepended.current = true;
    anchor.scrollIntoView({ block: "center" });
    delete anchor.dataset.flash;
    void anchor.offsetWidth;
    anchor.dataset.flash = "";
    clearPendingJump(bot.id);
  }, [messages, bot?.id, bot?.pendingJumpId, clearPendingJump]);

  // 贴着底部且不在看历史一段时间后，把较早的已加载消息释放回分页状态
  useEffect(() => {
    if (!bot || !bot.messagesLoaded || bot.hasNewer || !atBottom) return;
    if (messages.length <= PAGE_SIZE) return;
    const timer = window.setTimeout(() => {
      const log = logRef.current;
      const box = log?.querySelector("#messages");
      if (!log || !box) return;
      const articles = [...box.querySelectorAll<HTMLElement>("article")];
      if (articles.length <= PAGE_SIZE) return;
      // 保留的最新一页撑不满视口时不释放，避免反复加载与释放
      const keptHeight = articles
        .slice(-PAGE_SIZE)
        .reduce((sum, el) => sum + el.offsetHeight, 0);
      if (keptHeight <= log.clientHeight) return;
      releaseHistory(bot.id);
    }, HISTORY_RELEASE_MS);
    return () => window.clearTimeout(timer);
  }, [
    bot?.id,
    bot?.messagesLoaded,
    bot?.hasNewer,
    atBottom,
    messages.length,
    releaseHistory,
  ]);

  // 消息不满一屏且还有更早消息时补加载，避免没有滚动条无法触发上滑加载
  useEffect(() => {
    if (!bot || !bot.messagesLoaded || !bot.hasMore || bot.loadingMore) return;
    const log = logRef.current;
    if (!log || messages.length === 0) return;
    if (log.scrollHeight > log.clientHeight + NEAR_TOP_PX) return;
    loadOlder();
  }, [messages, bot?.messagesLoaded, bot?.hasMore, bot?.loadingMore, bot?.id]);

  // Bot 还没出字时的占位（只出头像 / 等待气泡）也要贴底，否则新占位行会落在输入框后面
  const avatarOnly =
    !!lastMessage &&
    lastMessage.role === "bot" &&
    !!lastMessage.streaming &&
    !lastMessage.text;
  useEffect(() => {
    const log = logRef.current;
    if (log && nearBottom.current && !smooth.current)
      log.scrollTop = log.scrollHeight;
  }, [messages, waiting]);

  // 用户上滚着（或正在平滑回底）时，消息/流式内容一变就点起小圆点
  useEffect(() => {
    if (smooth.current) return;
    if (prepended.current) {
      // 只是往上面塞了旧消息，不是新消息
      prepended.current = false;
      return;
    }
    if (!nearBottom.current) syncHasNew(true);
  }, [messages, avatarOnly]);

  // 前插旧消息后：内容整体下移，把锚点的位移补进 scrollTop，阅读位置不动
  // （只在提交后、绘制前调整，避免闪一下；贴底时改为保持贴底）
  useLayoutEffect(() => {
    const anchor = pendingPrepend.current;
    const log = logRef.current;
    if (!anchor || !log) return;
    const index = messages.findIndex((m) => m.id === anchor.id);
    if (index <= 0) return; // 还没前插成功，等下一次 messages 变化
    pendingPrepend.current = null;
    prepended.current = true;
    const box = log.querySelector("#messages");
    const item = box?.querySelector(`article[data-index="${index}"]`);
    if (!box || !item) return;
    const delta =
      item.getBoundingClientRect().top -
      box.getBoundingClientRect().top -
      anchor.offset;
    if (delta <= 0) return;
    if (nearBottom.current) {
      // 原本贴着底：继续贴底（下面 messages 的 effect 也会再对齐一次）
      if (!smooth.current) log.scrollTop = log.scrollHeight;
      return;
    }
    if (smooth.current) return; // 平滑回底途中不插手
    log.scrollTop += delta;
  }, [messages]);

  // 图片异步加载完成后高度会增长：贴底时重新贴底；在阅读上方内容时按增长量补 scrollTop，
  // 避免阅读位置被顶走（#log 已设 overflow-anchor: none，浏览器不会自己补）
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    // 记下每张图片上次的渲染高度，加载后按差值算增长（未加载时高度为 0，首次加载即差值）
    const heights = new WeakMap<Element, number>();
    const onLoad = (e: Event) => {
      const img = e.target as Element | null;
      if (!img || img.tagName !== "IMG") return;
      const rect = img.getBoundingClientRect();
      const delta = rect.height - (heights.get(img) ?? 0);
      heights.set(img, rect.height);
      if (delta <= 0) return;
      if (nearBottom.current && !smooth.current) {
        log.scrollTop = log.scrollHeight;
        return;
      }
      if (smooth.current) return;
      // 只补「落在当前视口顶端之上」的那部分增长；图片还在视口里或视口下方就不动
      const bottomInView = rect.bottom - log.getBoundingClientRect().top;
      const shift = Math.min(delta, delta - bottomInView);
      if (shift > 0) log.scrollTop += shift;
    };
    // 捕获阶段监听：markdown 内图片与附件图片都由 #log 里的事件冒上来
    log.addEventListener("load", onLoad, true);
    return () => log.removeEventListener("load", onLoad, true);
  }, []);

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

  // 消息区高度变化（键盘弹出/收起、窗口缩放）时，贴底状态继续保持贴底
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const observer = new ResizeObserver(() => {
      if (nearBottom.current && !smooth.current)
        log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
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
    if (el.scrollTop <= NEAR_TOP_PX) loadOlder();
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
      const { files, dirs } = splitTransfer(e.dataTransfer);
      if (!files.length && !dirs.length) return;
      const state = useAppStore.getState();
      const target = currentBot(state);
      if (!target) {
        state.showToast("先选择会话");
        return;
      }
      if (files.length) state.addBotFiles(target.id, files);
      if (!dirs.length) return;
      const bridge = window.sbotDesktop;
      if (!bridge?.getPathForFile || !bridge.inspectPath) {
        state.showToast("请在桌面客户端拖放目录");
        return;
      }
      const botId = target.id;
      void (async () => {
        const added: { name: string; path: string }[] = [];
        for (const dir of dirs) {
          if (!dir.path) continue;
          let info: { isDirectory: boolean; path: string; name: string } | null = null;
          try {
            info = await bridge.inspectPath!(dir.path);
          } catch {
            info = null;
          }
          if (info?.isDirectory) {
            added.push({ name: info.name || dir.name, path: info.path || dir.path });
          }
        }
        const fresh = useAppStore.getState();
        if (added.length) fresh.addBotDirs(botId, added);
        else fresh.showToast("无法读取目录路径");
      })();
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
