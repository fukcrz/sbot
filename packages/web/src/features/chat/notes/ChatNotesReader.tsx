import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useAppStore } from "../../../store/appStore";
import { errorText, locateBot, normalizeMessage, serverRef } from "../../../store/helpers";
import * as api from "../../../api/client";
import { Icon } from "../../../components/Icon";
import { ActionMenu, type MenuAnchor } from "../../../components/ActionMenu";
import { Markdown } from "../Markdown";
import { uid } from "../../../lib/utils";
import { NoteEditor } from "../../notes/NoteEditor";
import { QuickNoteEditor } from "../../notes/QuickNoteEditor";
import {
  EXCERPT_MAX_CHARS,
  NOTES_SEND_MAX,
  isTouchLayout,
} from "../../notes/noteShared";
import { clearDialogFit, fitDialogToVisualViewport } from "../../notes/noteViewport";
import {
  useMessageNotes,
  type MessageNoteDraft,
  type NotesReaderState,
} from "./messageNotesStore";
import { isAnnotatableMessage } from "./annotatable";
import type { MessageNoteItem, MessageView } from "../../../types";


/** 选文稳定防抖（与文档查看器一致）：桌面等拖选停下，移动端等系统选区手柄稳定 */
const SELECTION_SETTLE_MS = 120;
const TOUCH_SETTLE_MS = 250;
/** 首屏与增量分页的消息条数 */
const PAGE_SIZE = 50;

/** 归一选区文字：去行首尾空白、合并空行，保留换行供摘录展示 */
function normalizeExcerpt(raw: string): string {
  return raw
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function elementOf(node: Node): HTMLElement | null {
  return node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
}

/** 选区一端所在的原文块元素（段落/代码块/列表项）：键盘开合时用它做可视位置锚点 */
function blockOf(node: Node): HTMLElement | null {
  const el = elementOf(node);
  if (!el) return null;
  return (
    el.closest<HTMLElement>(
      ".noteTextBody p, .noteTextBody pre, .noteTextBody li, .noteTextBody h1, .noteTextBody h2, .noteTextBody h3, .noteTextBody h4, .noteTextBody h5, .noteTextBody h6, .noteTextBody blockquote, .noteTextBody td, .noteTextBody th",
    ) ?? el.closest<HTMLElement>(".noteTextBody")
  );
}

/** 阅读页入口：只有用户主动点普通消息菜单「批注」才出现 */
export function ChatNotesReader() {
  const reader = useMessageNotes((s) => s.reader);
  if (!reader) return null;
  return <ReaderDialog key={`${reader.botId}:${reader.anchorMessageId}`} reader={reader} />;
}

interface Picked {
  messageId: string;
  role: "user" | "bot";
  excerpt: string;
  anchor: MenuAnchor;
}

function ReaderDialog({ reader }: { reader: NotesReaderState }) {
  const { botId, anchorMessageId } = reader;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const botName = useAppStore((s) => locateBot(s, botId)?.bot.name ?? "Bot");
  const serverMeta = useAppStore((s) => locateBot(s, botId)?.server);
  const showToast = useAppStore((s) => s.showToast);
  const sendMessageNotes = useAppStore((s) => s.sendMessageNotes);
  const confirmDelete = useAppStore((s) => s.confirmDelete);

  const panelOpen = reader.panelOpen;
  const activeId = reader.activeId;
  const quick = useMessageNotes((s) => (s.quick?.botId === botId ? s.quick : null));
  const editing = useMessageNotes((s) => (s.editing?.botId === botId ? s.editing : null));
  const drafts = useMessageNotes((s) => s.drafts[botId] ?? EMPTY_DRAFTS);
  const reply = useMessageNotes((s) => s.reply[botId] ?? "");
  const files = useMessageNotes((s) => s.files[botId] ?? EMPTY_FILES);
  const sending = useMessageNotes((s) => s.sending);

  const [touch, setTouch] = useState(() => isTouchLayout());
  const [items, setItems] = useState<MessageView[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [hasMore, setHasMore] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [busy, setBusy] = useState<"" | "older" | "newer">("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

  const serverRefObj = useMemo(() => (serverMeta ? serverRef(serverMeta) : null), [serverMeta]);

  // 组件局部可变状态（避免异步回调闭包读到旧值）
  const aliveRef = useRef(true);
  const itemsRef = useRef<MessageView[]>([]);
  const busyRef = useRef<"" | "older" | "newer">("");
  const metaRef = useRef({ hasMore: false, hasNewer: false });
  const pendingAnchorRef = useRef<string | null>(null);
  const pendingRestoreRef = useRef<{ fromBottom: number } | null>(null);
  const flowAnchorRef = useRef<{ el: HTMLElement; topInStage: number; dialogH: number } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const featureCache = useRef<Map<string, boolean>>(new Map());

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(() => {
    metaRef.current = { hasMore, hasNewer };
  }, [hasMore, hasNewer]);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  useLayoutEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, []);

  useEffect(() => {
    const onResize = () => setTouch(isTouchLayout());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 打开 modal（不聚焦输入框、不弹键盘）；关闭即卸载（草稿保留在内存）
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  // 触屏：把阅读页弹层贴合 visual viewport（键盘弹起/收起时底边跟键盘走，返回键/工具条位置正确）
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!touch || !dialog) return;
    // 先打开 modal 再贴合：关闭态 dialog 是 display:none，rect 全为 0，拟合会算错高度
    if (!dialog.open) dialog.showModal();
    fitDialogToVisualViewport(dialog);
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (dialog.isConnected) fitDialogToVisualViewport(dialog);
      });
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
      if (dialog.isConnected) clearDialogFit(dialog);
    };
  }, [touch]);

  /** 只更新本组件窗口，不碰主聊天 store 的 messages / 分页 / 流式占位 */
  const loadAround = useCallback(
    async (messageId: string, showError = true) => {
      if (!serverRefObj || !serverMeta) return false;
      try {
        const page = await api.listMessages(serverRefObj, botId, {
          around: messageId,
          limit: PAGE_SIZE,
        });
        if (!aliveRef.current) return false;
        const raw = page.items.map((m) => normalizeMessage(serverMeta, m));
        if (!raw.some((m) => m.id === messageId)) {
          if (showError) showToast("原消息不存在或已删除");
          return false;
        }
        pendingAnchorRef.current = messageId;
        setItems(raw.filter(isAnnotatableMessage));
        setHasMore(page.hasMore);
        setHasNewer(page.hasNewer);
        setStatus("ready");
        return true;
      } catch (error) {
        if (!aliveRef.current) return false;
        if (showError) showToast(errorText(error));
        setStatus((prev) => (prev === "ready" ? "ready" : "error"));
        return false;
      }
    },
    [botId, serverMeta, serverRefObj, showToast],
  );

  // 首次进入：从所点消息的 around 窗口开始，不复制整个聊天、不受主聊天流式输出影响
  useEffect(() => {
    if (!serverRefObj) {
      showToast("Bot 不存在");
      useMessageNotes.getState().closeReader();
      return;
    }
    let cancelled = false;
    (async () => {
      const ok = await loadAround(anchorMessageId, true);
      if (!cancelled && !ok) {
        // around 游标不存在（已删除/清空）：提示并关闭
        useMessageNotes.getState().closeReader();
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorMessageId]);

  const flash = (id: string) => {
    setFlashId(id);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => {
      if (aliveRef.current) setFlashId(null);
    }, 1600);
  };

  /** 窗口内把某条消息滚到视口上部并有短暂高亮提示 */
  const revealMessage = useCallback((messageId: string) => {
    const stage = stageRef.current;
    if (!stage) return;
    const el = [...stage.querySelectorAll<HTMLElement>("[data-mid]")].find(
      (node) => node.dataset.mid === messageId,
    );
    if (!el) return;
    const delta = el.getBoundingClientRect().top - stage.getBoundingClientRect().top;
    stage.scrollTop += delta - Math.max(12, stage.clientHeight * 0.22);
    flash(messageId);
  }, []);

  // 首屏：把 anchor 消息滚到视口上部（等 messages 渲染完成）
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (status !== "ready" || !stage || !pendingAnchorRef.current) return;
    const id = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    revealMessage(id);
  }, [status, items, revealMessage]);

  // 前插旧页后补偿 scrollTop：保持视觉位置不动
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const snap = pendingRestoreRef.current;
    if (!stage || !snap) return;
    pendingRestoreRef.current = null;
    stage.scrollTop = stage.scrollHeight - snap.fromBottom;
  }, [items]);

  const loadOlder = useCallback(async () => {
    const stage = stageRef.current;
    const current = itemsRef.current;
    if (!stage || !current.length || busyRef.current || !metaRef.current.hasMore) return;
    if (!serverRefObj || !serverMeta) return;
    busyRef.current = "older";
    setBusy("older");
    const beforeId = current[0].id;
    try {
      const page = await api.listMessages(serverRefObj, botId, {
        before: beforeId,
        limit: PAGE_SIZE,
      });
      if (!aliveRef.current) return;
      const known = new Set(itemsRef.current.map((m) => m.id));
      const fresh = page.items
        .map((m) => normalizeMessage(serverMeta, m))
        .filter((m) => !known.has(m.id) && isAnnotatableMessage(m));
      if (fresh.length) {
        pendingRestoreRef.current = {
          fromBottom: stage.scrollHeight - stage.scrollTop,
        };
        setItems((prev) => [...fresh, ...prev]);
      }
      setHasMore(page.hasMore);
    } catch (error) {
      if (aliveRef.current) showToast(errorText(error));
    } finally {
      if (aliveRef.current) {
        busyRef.current = "";
        setBusy("");
      }
    }
  }, [botId, serverMeta, serverRefObj, showToast]);

  const loadNewer = useCallback(async () => {
    const current = itemsRef.current;
    if (!current.length || busyRef.current || !metaRef.current.hasNewer) return;
    if (!serverRefObj || !serverMeta) return;
    busyRef.current = "newer";
    setBusy("newer");
    const afterId = current[current.length - 1].id;
    try {
      const page = await api.listMessages(serverRefObj, botId, {
        after: afterId,
        limit: PAGE_SIZE,
      });
      if (!aliveRef.current) return;
      const known = new Set(itemsRef.current.map((m) => m.id));
      const fresh = page.items
        .map((m) => normalizeMessage(serverMeta, m))
        .filter((m) => !known.has(m.id) && isAnnotatableMessage(m));
      if (fresh.length) setItems((prev) => [...prev, ...fresh]);
      setHasNewer(page.hasNewer);
    } catch (error) {
      if (aliveRef.current) showToast(errorText(error));
    } finally {
      if (aliveRef.current) {
        busyRef.current = "";
        setBusy("");
      }
    }
  }, [botId, serverMeta, serverRefObj, showToast]);

  const onScroll = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (stage.scrollTop < 180) void loadOlder();
    else if (stage.scrollHeight - stage.scrollTop - stage.clientHeight < 220) void loadNewer();
  }, [loadOlder, loadNewer]);

  const locateMessage = useCallback(
    async (messageId: string) => {
      const stage = stageRef.current;
      const inWindow = itemsRef.current.some((m) => m.id === messageId);
      if (stage && inWindow) {
        revealMessage(messageId);
        return;
      }
      await loadAround(messageId, false);
    },
    [loadAround, revealMessage],
  );

  // ---------------- 选文 ----------------
  const captureSelection = useCallback(() => {
    const stage = stageRef.current;
    const selection = window.getSelection();
    const range =
      selection && selection.rangeCount > 0 && !selection.isCollapsed
        ? selection.getRangeAt(0)
        : null;
    const startEl = range ? elementOf(range.startContainer) : null;
    const endEl = range ? elementOf(range.endContainer) : null;
    if (
      !stage ||
      !range ||
      !startEl ||
      !endEl ||
      !stage.contains(startEl) ||
      !stage.contains(endEl)
    ) {
      setPicked(null);
      return;
    }
    const bodyA = startEl.closest(".noteTextBody");
    const bodyB = endEl.closest(".noteTextBody");
    // 跨气泡一次拖选只保留复制（浏览器自带）；跨条靠逐处添加批注
    if (!bodyA || bodyA !== bodyB) {
      setPicked(null);
      return;
    }
    const article = bodyA.closest<HTMLElement>("[data-mid]");
    const messageId = article?.dataset.mid;
    if (!article || !messageId) {
      setPicked(null);
      return;
    }
    const excerpt = normalizeExcerpt(range.toString());
    if (!excerpt) {
      setPicked(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    setPicked({
      messageId,
      role: article.dataset.role === "user" ? "user" : "bot",
      excerpt,
      anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
    });
    // 选区变化即收起面板（列表仅主动查看；选文后直接进入轻量编辑器路径）
    if (useMessageNotes.getState().reader?.panelOpen) {
      useMessageNotes.getState().setPanelOpen(false);
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onSelectionChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(captureSelection, touch ? TOUCH_SETTLE_MS : SELECTION_SETTLE_MS);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [captureSelection, touch]);

  // ---------------- 轻量编辑器 ----------------
  const startQuick = useCallback(
    (p: Picked) => {
      const stage = stageRef.current;
      const dialog = dialogRef.current;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      if (p.excerpt.length > EXCERPT_MAX_CHARS) {
        showToast(`单条原文最长 ${EXCERPT_MAX_CHARS} 字`);
        return;
      }
      const store = useMessageNotes.getState();
      if ((store.drafts[botId] ?? []).length >= NOTES_SEND_MAX) {
        showToast(`一次最多批注 ${NOTES_SEND_MAX} 处`);
        return;
      }
      // 记录原文块在舞台里的位置：键盘弹起期间留在上部可见，完成/取消后回到原位
      const block = range ? blockOf(range.startContainer) : null;
      if (stage && dialog && block && stage.contains(block)) {
        flowAnchorRef.current = {
          el: block,
          topInStage: block.getBoundingClientRect().top - stage.getBoundingClientRect().top,
          dialogH: dialog.clientHeight,
        };
      } else {
        flowAnchorRef.current = null;
      }
      setPicked(null);
      selection?.removeAllRanges();
      // 同步渲染出轻量编辑器再聚焦：触屏只有用户手势内的聚焦才会弹键盘；不打开管理列表
      flushSync(() =>
        store.openQuick({
          botId,
          messageId: p.messageId,
          role: p.role,
          excerpt: p.excerpt,
          ...(!touch ? { anchor: p.anchor } : {}),
        }),
      );
      dialog?.querySelector<HTMLTextAreaElement>(".noteQuick textarea")?.focus({
        preventScroll: true,
      });
    },
    [botId, showToast, touch],
  );

  // 键盘弹起期间保持原文块在上半区可见；完成/取消后回到选文前的位置
  const quickOpen = !!quick;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !touch) return;
    const fit = () => {
      const el = flowAnchorRef.current?.el;
      if (!el || !el.isConnected) return;
      const top = el.getBoundingClientRect().top - stage.getBoundingClientRect().top;
      if (top > stage.clientHeight * 0.4) stage.scrollTop += top - stage.clientHeight * 0.22;
      else if (top < 0) stage.scrollTop += top - 8;
    };
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        fit();
      });
    };
    if (quickOpen) {
      const vv = window.visualViewport;
      vv?.addEventListener("resize", schedule);
      vv?.addEventListener("scroll", schedule);
      schedule();
      return () => {
        if (raf) cancelAnimationFrame(raf);
        vv?.removeEventListener("resize", schedule);
        vv?.removeEventListener("scroll", schedule);
      };
    }
    const snap = flowAnchorRef.current;
    flowAnchorRef.current = null;
    if (!snap || !snap.el.isConnected) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (cancelled) return;
      if (!snap.el.isConnected) return;
      const topNow = snap.el.getBoundingClientRect().top - stage.getBoundingClientRect().top;
      const delta = topNow - snap.topInStage;
      if (Math.abs(delta) > 1) stage.scrollTop += delta;
    };
    const check = () => {
      if (cancelled) return;
      const h = stage.closest<HTMLElement>("dialog")?.clientHeight ?? 0;
      if (Math.abs(h - snap.dialogH) <= 2) {
        cancelAnimationFrame(raf);
        finish();
        return;
      }
      raf = requestAnimationFrame(check);
    };
    timer = setTimeout(finish, 600);
    raf = requestAnimationFrame(check);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [quickOpen, touch]);

  // ---------------- 面板与发送 ----------------
  const closeReader = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    useMessageNotes.getState().closeReader();
  }, []);

  const escapeStep = useCallback(() => {
    const st = useMessageNotes.getState();
    const active = document.activeElement;
    if (st.quick) {
      if (active instanceof HTMLElement) active.blur();
      st.cancelQuick();
      return;
    }
    if (st.editing) {
      if (active instanceof HTMLElement) active.blur();
      st.cancelEditing();
      return;
    }
    if (st.reader?.panelOpen) {
      st.setPanelOpen(false);
      return;
    }
    closeReader();
  }, [closeReader]);

  const openPanelFor = useCallback((messageId?: string) => {
    const st = useMessageNotes.getState();
    const list = st.drafts[botId] ?? [];
    const first = messageId ? list.find((d) => d.messageId === messageId) : undefined;
    st.setPanelOpen(true);
    if (first) st.setActiveDraft(first.id);
  }, [botId]);

  const supportNotes = useCallback(async (): Promise<boolean> => {
    const loc = locateBot(useAppStore.getState(), botId);
    if (!loc) return false;
    const key = loc.serverId;
    if (featureCache.current.has(key)) return featureCache.current.get(key)!;
    try {
      const health = await api.getServerHealth(serverRef(loc.server));
      const ok = Array.isArray(health.features) && health.features.includes("messageNotes");
      featureCache.current.set(key, ok);
      return ok;
    } catch {
      return false;
    }
  }, [botId]);

  const sendAll = useCallback(async () => {
    const st = useMessageNotes.getState();
    const list = st.drafts[botId] ?? [];
    if (!list.length || st.sending) return;
    if (list.length > NOTES_SEND_MAX) {
      showToast(`一次最多发送 ${NOTES_SEND_MAX} 条`);
      return;
    }
    const snapshot = {
      notes: list.map((d) => ({ ...d })),
      text: (st.reply[botId] ?? "").trim(),
      files: [...(st.files[botId] ?? [])],
      dirs: [...(st.dirs[botId] ?? [])],
    };
    st.setSending(true);
    try {
      if (!(await supportNotes())) {
        showToast("当前服务器版本不支持消息批注");
        useMessageNotes.getState().setSending(false);
        return;
      }
      // 按来源消息在阅读窗口中的先后排序（窗口外的保持添加顺序排在后面），模型读起来与对话一致
      const order = new Map(itemsRef.current.map((m, i) => [m.id, i]));
      const ordered = [...snapshot.notes].sort((a, b) => {
        const ia = order.get(a.messageId) ?? Number.MAX_SAFE_INTEGER;
        const ib = order.get(b.messageId) ?? Number.MAX_SAFE_INTEGER;
        return ia - ib;
      });
      const notes: MessageNoteItem[] = ordered.map((n) => ({
        messageId: n.messageId,
        excerpt: n.excerpt,
        comment: n.comment,
      }));
      const sig = JSON.stringify({
        text: snapshot.text,
        notes: notes.map((n) => [n.messageId, n.excerpt, n.comment]),
        files: snapshot.files.map((f) => [f.id, f.file.name, f.file.size, f.file.lastModified]),
      });
      const prev = useMessageNotes.getState().lastAttempt[botId];
      const requestId = prev && prev.sig === sig ? prev.requestId : uid();
      useMessageNotes.getState().setLastAttempt(botId, sig, requestId);
      useMessageNotes.getState().setDraftStatus(botId, snapshot.notes.map((n) => n.id), "sending");
      await sendMessageNotes(botId, {
        text: snapshot.text,
        notes,
        files: snapshot.files.map((f) => f.file),
        dirs: snapshot.dirs,
        requestId,
      });
      const after = useMessageNotes.getState();
      after.commitSent(botId, {
        ids: snapshot.notes.map((n) => n.id),
        text: snapshot.text,
        files: snapshot.files.map((f) => f.id),
      });
      showToast("已发送");
      closeReader();
    } catch (error) {
      const after = useMessageNotes.getState();
      after.restoreAttempt(botId, {
        notes: snapshot.notes,
        text: snapshot.text,
      });
      showToast(errorText(error));
    }
  }, [botId, closeReader, sendMessageNotes, showToast, supportNotes]);

  if (!serverMeta || !serverRefObj) return null;

  const draftByMessage = new Map<string, MessageNoteDraft[]>();
  for (const d of drafts) {
    const arr = draftByMessage.get(d.messageId) ?? [];
    arr.push(d);
    draftByMessage.set(d.messageId, arr);
  }
  const draftCount = drafts.length;
  const quickHere = quick && quick.botId === botId ? quick : null;

  return (
    <dialog
      id="notesReader"
      ref={dialogRef}
      className="notesReader"
      onClose={() => {
        const st = useMessageNotes.getState();
        if (st.reader) st.closeReader();
      }}
      onCancel={(e) => {
        e.preventDefault();
        escapeStep();
      }}
    >
      <header className="notesHeader">
        <button
          type="button"
          className="ib"
          title="返回"
          aria-label="返回"
          onClick={closeReader}
        >
          <Icon name="chevron-left" />
        </button>
        <span className="notesTitle grow">{botName}</span>
        <button
          type="button"
          className="ib notesNoteBtn"
          title="批注"
          aria-label="批注"
          aria-expanded={panelOpen}
          disabled={draftCount === 0}
          onClick={() => {
            const st = useMessageNotes.getState();
            st.setPanelOpen(!(st.reader?.panelOpen ?? false));
          }}
        >
          <Icon name="pencil" />
          {draftCount > 0 && <span className="docNoteBadge">{draftCount}</span>}
        </button>
      </header>

      <div className="notesStage" ref={stageRef} onScroll={onScroll}>
        {status === "loading" && (
          <div className="notesState" role="status">
            <span className="spinner" aria-hidden="true" />
            加载中
          </div>
        )}
        {status === "error" && <div className="notesState">加载失败</div>}
        {status === "ready" && (
          <div className="notesStream">
            {busy === "older" && <div className="notesMore">加载更早消息</div>}
            {items.map((m) => {
              const notesOfMessage = draftByMessage.get(m.id);
              return (
                <article
                  key={m.id}
                  data-mid={m.id}
                  data-role={m.role === "user" ? "user" : "bot"}
                  data-flash={flashId === m.id ? "" : undefined}
                  className={`notesMsg ${m.role === "user" ? "out" : "in"}`}
                >
                  {notesOfMessage?.length ? (
                    <button
                      type="button"
                      className="notesMark"
                      title="查看批注"
                      aria-label="查看批注"
                      onClick={(e) => {
                        e.stopPropagation();
                        openPanelFor(m.id);
                      }}
                    >
                      {notesOfMessage.length > 1 ? notesOfMessage.length : ""}
                    </button>
                  ) : null}
                  <div className="noteTextBody">
                    {m.role === "user" ? m.text : <Markdown text={m.text} />}
                  </div>
                </article>
              );
            })}
            {busy === "newer" && <div className="notesMore">加载更新消息</div>}
          </div>
        )}
      </div>

      {picked && !touch && (
        <ActionMenu
          key={`${picked.messageId}:${picked.excerpt.length}:${picked.anchor.top}`}
          anchor={picked.anchor}
          label="批注"
          prefer="above"
          className="msgMenu docSelectMenu"
          onClose={() => setPicked(null)}
        >
          <button
            type="button"
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => startQuick(picked)}
          >
            <Icon name="pencil" />
            <span>批注</span>
          </button>
        </ActionMenu>
      )}
      {picked && touch && (
        <div className="docSelectBar notesSelectBar" role="toolbar" aria-label="批注">
          <button
            type="button"
            className="primary"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => startQuick(picked)}
          >
            <Icon name="pencil" />
            <span>批注</span>
          </button>
        </div>
      )}

      {quickHere && (
        <QuickNoteEditor
          excerpt={quickHere.excerpt}
          value={quickHere.comment}
          onChange={(value) => useMessageNotes.getState().setQuickComment(value)}
          onSubmit={(latest) => {
            const st = useMessageNotes.getState();
            const before = (st.drafts[botId] ?? []).length;
            if (before >= NOTES_SEND_MAX) {
              showToast(`一次最多批注 ${NOTES_SEND_MAX} 处`);
              return;
            }
            st.addQuickDraft(latest);
          }}
          onCancel={() => useMessageNotes.getState().cancelQuick()}
          dialog={dialogRef.current}
          touch={touch}
          anchor={quickHere.anchor}
          className="notesQuick"
        />
      )}

      {panelOpen && (
        <aside
          className={`docNotes notesPanel${touch ? " sheet" : ""}`}
          aria-label="批注"
        >
          <div className="docNotesHead">
            <strong className="grow">批注</strong>
            <button
              type="button"
              className="ib"
              title="收起批注"
              aria-label="收起批注"
              onClick={() => useMessageNotes.getState().setPanelOpen(false)}
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="docNotesList" ref={listRef}>
            {!draftCount && <div className="docNotesEmpty">还没有批注</div>}
            {drafts.map((d) => (
              <DraftItem
                key={d.id}
                draft={d}
                botId={botId}
                botName={botName}
                active={activeId === d.id}
                isEditing={editing?.id === d.id}
                editingComment={editing?.id === d.id ? editing?.comment ?? "" : ""}
                onLocate={() => {
                  useMessageNotes.getState().setActiveDraft(d.id);
                  void locateMessage(d.messageId);
                }}
                onRemove={() =>
                  confirmDelete("删除批注", "删除后不可恢复", () => {
                    useMessageNotes.getState().removeDraft(botId, d.id);
                  }, "删除")
                }
              />
            ))}
          </div>
          <div className="docNotesInput">
            <textarea
              className="docNotesReply"
              rows={1}
              aria-label="整体回复"
              placeholder="整体回复"
              value={reply}
              onChange={(e) => useMessageNotes.getState().setReply(botId, e.target.value)}
            />
            {files.length > 0 && (
              <div className="notesFiles">
                {files.map((f) => (
                  <span className="notesFile" key={f.id}>
                    <span className="notesFileName">{f.file.name}</span>
                    <button
                      type="button"
                      className="ib"
                      title="移除"
                      aria-label={`移除附件 ${f.file.name}`}
                      onClick={() => useMessageNotes.getState().removeFile(botId, f.id)}
                    >
                      <Icon name="x" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <button
              type="button"
              className="secondary full notesAttachBtn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="plus" />
              <span>附件</span>
            </button>
          </div>
          <div className="docNotesFoot">
            <button
              type="button"
              className="primary full"
              disabled={!draftCount || sending}
              onClick={() => void sendAll()}
            >
              {sending ? "正在发送" : `发送 ${draftCount} 条`}
            </button>
          </div>
        </aside>
      )}

      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        onChange={(e) => {
          const pickedFiles = e.target.files ? [...e.target.files] : [];
          e.target.value = "";
          if (pickedFiles.length) useMessageNotes.getState().addFiles(botId, pickedFiles);
        }}
      />
    </dialog>
  );
}

const EMPTY_DRAFTS: MessageNoteDraft[] = [];
const EMPTY_FILES: { id: string; file: File }[] = [];

function DraftItem({
  draft,
  botId,
  botName,
  active,
  isEditing,
  editingComment,
  onLocate,
  onRemove,
}: {
  draft: MessageNoteDraft;
  botId: string;
  botName: string;
  active: boolean;
  isEditing: boolean;
  editingComment: string;
  onLocate: () => void;
  onRemove: () => void;
}) {
  const store = useMessageNotes.getState;
  const statusText =
    draft.status === "failed"
      ? "发送失败"
      : draft.status === "sending"
        ? "正在发送"
        : "草稿";
  return (
    <div
      className={`docNote${active ? " active" : ""}`}
      data-note={draft.id}
      onClick={onLocate}
    >
      <div className="docNoteHead">
        <span className={`docNoteStatus${draft.status === "failed" ? " bad" : ""}`}>
          {statusText}
        </span>
        <span className="grow" />
        {draft.status !== "sending" && !isEditing && (
          <>
            <button
              type="button"
              className="ib"
              title="编辑"
              aria-label="编辑"
              onClick={(e) => {
                e.stopPropagation();
                store().startEditing(botId, draft.id);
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
                onRemove();
              }}
            >
              <Icon name="trash-2" />
            </button>
          </>
        )}
      </div>
      {isEditing ? (
        <div onClick={(e) => e.stopPropagation()}>
          <NoteEditor
            excerpt={draft.excerpt}
            value={editingComment}
            autoFocus
            submitLabel="保存"
            onChange={(v) => store().setEditingComment(v)}
            onSubmit={(latest) => store().saveEditing(latest)}
            onCancel={() => store().cancelEditing()}
          />
        </div>
      ) : (
        <>
          <div className="quote docNoteExcerpt">
            <span className="quoteWho">{draft.role === "user" ? "你" : botName}</span>
            <span className="quoteText">{draft.excerpt}</span>
          </div>
          {draft.comment && <div className="docNoteComment">{draft.comment}</div>}
        </>
      )}
    </div>
  );
}
