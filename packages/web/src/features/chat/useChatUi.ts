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
/** 用户滚动停手（滚动事件静止）这么久之后，才恢复流式自动贴底 */
const DRIVING_IDLE_MS = 140;
/** 判定「视口顶端可见消息」时允许探入视口上沿的像素数 */
const ANCHOR_TOP_EDGE_PX = 6;
/** 浏览器自带滚动锚定（overflow-anchor）？支持时内容增长由浏览器在布局阶段直接稳住 */
const NATIVE_ANCHOR =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("overflow-anchor", "auto");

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

  // 阅读锚点：视口顶端第一条可见消息，记录时的 scrollTop 与它在内容区里的坐标。
  // 内容高度变化（图片加载、前插旧页、流式新行）后按它把 scrollTop 补回，同一可见消息不动。
  const anchor = useRef<{ id: string; top: number; contentTop: number } | null>(
    null,
  );
  // 用户正在驱动滚动（触摸/滚轮/松手后的惯性）：期间不自动贴底，避免抢手势
  const driving = useRef(false);
  const touchDown = useRef(false);
  const driveTimer = useRef<number | null>(null);
  // 程序自己写 scrollTop 引起的 scroll 事件，不算用户滚动
  const selfScroll = useRef(false);
  // 这一次 messages 变化来自前插历史消息：不算新消息，不点亮「回到底部」上的小圆点
  const prepended = useRef(false);
  const firstId = useRef<string | null>(null);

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

  // 用户滚动（含松手后的惯性）：滚动事件停下来后过一小段才交还自动跟随的控制权
  const holdDriving = () => {
    driving.current = true;
    if (driveTimer.current !== null) window.clearTimeout(driveTimer.current);
    driveTimer.current = window.setTimeout(() => {
      driveTimer.current = null;
      if (!touchDown.current) driving.current = false;
    }, DRIVING_IDLE_MS);
  };

  // 只有真的改变了 scrollTop 才算程序滚动（没变化就不会有 scroll 事件来清标记）
  const setScrollTop = (log: HTMLDivElement, top: number) => {
    if (Math.abs(log.scrollTop - top) < 0.5) return;
    selfScroll.current = true;
    log.scrollTop = top;
  };

  const readAnchor = () => {
    const log = logRef.current;
    const box = log?.querySelector("#messages");
    if (!log || !box) return null;
    const logTop = log.getBoundingClientRect().top;
    const boxTop = box.getBoundingClientRect().top;
    for (const el of box.querySelectorAll<HTMLElement>("article")) {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > logTop + ANCHOR_TOP_EDGE_PX) {
        return {
          id: el.dataset.id || "",
          top: log.scrollTop,
          contentTop: rect.top - boxTop,
        };
      }
    }
    return null;
  };
  const rememberAnchor = () => {
    anchor.current = readAnchor();
  };

  // 贴底：底部有增长（流式、新消息、输入框变高）时保持贴底；用户自己滚动时不插手
  const pinBottom = (): boolean => {
    const log = logRef.current;
    if (!log || !nearBottom.current || smooth.current || driving.current)
      return false;
    setScrollTop(log, log.scrollHeight);
    rememberAnchor();
    return true;
  };

  // 不在底部：锚点上方内容高度变了（前插旧页 / 上方图片加载）就把 scrollTop 补回原来的位置。
  // 用内容坐标算增长量，浏览器自己已经锚定（scrollTop 已同步补过）时这里自然算出来为 0，不会重复补。
  // 用户自己正驱动滚动（含惯性）时不动滚动，交给浏览器锚定或等滚动停了再处理。
  const keepAnchor = () => {
    const log = logRef.current;
    const snap = anchor.current;
    if (!log || !snap || smooth.current) return;
    // 惯性滚动中还剩一点没被事件记下的位移：不在内容区里硬扳，交给浏览器锚定；
    // 已经到顶（滚不动了）或静止时按锚点补回
    if (driving.current && log.scrollTop > NEAR_TOP_PX) return;
    const box = log.querySelector("#messages");
    if (!box) return;
    const el = [...box.querySelectorAll<HTMLElement>("article")].find(
      (item) => item.dataset.id === snap.id,
    );
    if (!el) return; // 锚点已不在（切会话/换窗口），不插手
    const contentTop =
      el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const grown = contentTop - snap.contentTop;
    if (Math.abs(grown) < 0.5) return; // 上方内容没变（只是下方增长），不动
    const wantTop = snap.top + grown;
    if (Math.abs(wantTop - log.scrollTop) < 0.5) return; // 已经锚定到位
    const max = Math.max(0, log.scrollHeight - log.clientHeight);
    setScrollTop(log, Math.min(Math.max(wantTop, 0), max));
    rememberAnchor();
  };

  // 加载更早消息（阅读位置由上面的锚点在高度变化时自动补回）
  function loadOlder() {
    if (!bot || !bot.hasMore || bot.loadingMore || !messages.length) return;
    void loadMoreMessages(bot.id).catch(() => {});
  }

  useEffect(() => {
    endSmooth();
    prepended.current = false;
    firstId.current = null;
    nearBottom.current = true;
    driving.current = false;
    touchDown.current = false;
    if (driveTimer.current !== null) {
      window.clearTimeout(driveTimer.current);
      driveTimer.current = null;
    }
    syncAtBottom(true);
    syncHasNew(false);
    const log = logRef.current;
    if (log) setScrollTop(log, log.scrollHeight);
    rememberAnchor();
  }, [bot?.id]);

  useEffect(
    () => () => {
      if (smoothTimer.current !== null)
        window.clearTimeout(smoothTimer.current);
      if (driveTimer.current !== null) window.clearTimeout(driveTimer.current);
    },
    [],
  );

  // 用户自己动手滚（触摸/滚轮/拖滚动条）：立刻交出平滑回底的控制权，并标记正在驱动滚动
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const onTouchStart = () => {
      touchDown.current = true;
      if (smooth.current) endSmooth();
      holdDriving();
    };
    const onTouchEnd = () => {
      touchDown.current = false;
      holdDriving(); // 松手后可能还有惯性滚动，由 scroll 事件续期
    };
    const onWheel = () => {
      if (smooth.current) endSmooth();
      holdDriving();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (smooth.current) endSmooth();
      // 鼠标按在滚动条上拖拽
      if (
        e.pointerType === "mouse" &&
        e.target === log &&
        e.clientX - log.getBoundingClientRect().left >= log.clientWidth
      )
        holdDriving();
    };
    log.addEventListener("touchstart", onTouchStart, { passive: true });
    log.addEventListener("touchend", onTouchEnd, { passive: true });
    log.addEventListener("touchcancel", onTouchEnd, { passive: true });
    log.addEventListener("wheel", onWheel, { passive: true });
    log.addEventListener("pointerdown", onPointerDown);
    return () => {
      log.removeEventListener("touchstart", onTouchStart);
      log.removeEventListener("touchend", onTouchEnd);
      log.removeEventListener("touchcancel", onTouchEnd);
      log.removeEventListener("wheel", onWheel);
      log.removeEventListener("pointerdown", onPointerDown);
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
    let anchorEl: HTMLElement = item;
    while (
      anchorEl.classList.contains("albumMember") &&
      anchorEl.previousElementSibling instanceof HTMLElement
    )
      anchorEl = anchorEl.previousElementSibling;
    endSmooth();
    nearBottom.current = false;
    syncAtBottom(false);
    syncHasNew(false);
    prepended.current = true;
    anchorEl.scrollIntoView({ block: "center" });
    delete anchorEl.dataset.flash;
    void anchorEl.offsetWidth;
    anchorEl.dataset.flash = "";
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

  // 消息 / 占位 / 流式内容变了：提交后、绘制前处理布局变化。
  // 贴底就继续贴底；在看历史就按锚点把 scrollTop 补回（前插旧页 / 上方内容变化都在这里稳住）
  useLayoutEffect(() => {
    const first = messages[0]?.id ?? null;
    const previous = firstId.current;
    // 前插更早消息：不算新消息（不点小圆点）
    if (
      previous &&
      first &&
      first !== previous &&
      messages.some((m) => m.id === previous)
    ) {
      prepended.current = true;
    }
    firstId.current = first;
    if (pinBottom()) return;
    keepAnchor();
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

  // 不支持浏览器滚动锚定的内核：图片 load 事件通常比下一帧布局更早，先按锚点补一次
  useEffect(() => {
    if (NATIVE_ANCHOR) return;
    const log = logRef.current;
    if (!log) return;
    const onLoad = (e: Event) => {
      const img = e.target as Element | null;
      if (!img || img.tagName !== "IMG") return;
      if (pinBottom()) return;
      keepAnchor();
    };
    log.addEventListener("load", onLoad, true);
    return () => log.removeEventListener("load", onLoad, true);
  }, []);

  // 消息内容的高度变化（图片加载、旧页前插、流式新行）：ResizeObserver 在绘制前回调，
  // 贴底就补回底部，否则按阅读锚点补回 scrollTop，同一可见消息不突跳
  // （支持 overflow-anchor 的内核浏览器自己已锚定，#log 不再禁用；这里是补充与旧内核兜底）
  useEffect(() => {
    const log = logRef.current;
    const box = log?.querySelector("#messages");
    if (!log || !box) return;
    const observer = new ResizeObserver(() => {
      if (pinBottom()) return;
      keepAnchor();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [bot?.id]);

  useEffect(() => {
    const composer = document.getElementById("composer");
    if (!composer) return;
    const sync = () => {
      document.documentElement.style.setProperty(
        "--composerSpace",
        composer.offsetHeight + "px",
      );
      pinBottom();
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [bot?.id]);

  // 消息区可视高度变化（键盘弹出/收起、窗口缩放）时，贴底状态继续保持贴底
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const observer = new ResizeObserver(() => {
      pinBottom();
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [bot?.id]);

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const self = selfScroll.current;
    selfScroll.current = false;
    // 惯性滚动期间滚动事件还在继续：给「用户正在驱动」续期
    if (!self && driving.current && !smooth.current) holdDriving();
    const near =
      el.scrollHeight - el.clientHeight - el.scrollTop < NEAR_BOTTOM_PX;
    nearBottom.current = near;
    syncAtBottom(near);
    if (near) {
      // 已经回到近底：平滑滚动到此为止，圆点也收掉
      if (smooth.current) endSmooth();
      syncHasNew(false);
    }
    rememberAnchor();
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
      setScrollTop(log, log.scrollHeight);
      nearBottom.current = true;
      syncAtBottom(true);
      syncHasNew(false);
      rememberAnchor();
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
      if (el) {
        setScrollTop(el, el.scrollHeight);
        rememberAnchor();
      }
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
