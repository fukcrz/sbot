import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { ActionMenu, type MenuAnchor } from "../../components/ActionMenu";
import type { PreviewItem } from "../../types";
import { Markdown } from "../chat/Markdown";
import {
  EXCERPT_MAX_CHARS,
  docKey,
  isTouchLayout,
  useDocNotes,
  useResolvedNotes,
  type DocDraft,
  type DocNoteView,
} from "./docNotes";
import {
  blockOf,
  buildIndex,
  captureRange,
  clearMarks,
  locateExcerpt,
  rangeOfBlock,
  wrapExcerpts,
  type DocIndex,
  type MarkRange,
} from "./docText";
import { DocNotesPanel } from "./DocNotesPanel";

const MARKDOWN_RE = /\.(md|markdown)$/i;
/** 选区变化后多久才显示操作入口（毫秒）：桌面等拖选停下，移动端等系统选区手柄稳定，避免反复重排 */
const SELECTION_SETTLE_MS = 120;
const TOUCH_SETTLE_MS = 250;

interface Picked {
  excerpt: string;
  offset: number;
  occurrence: number;
  anchor: MenuAnchor;
}

/** 定位到的原文超过上限时截断并提示 */
function clipExcerpt(found: { excerpt: string; offset: number; occurrence: number }) {
  if (found.excerpt.length <= EXCERPT_MAX_CHARS) return found;
  useAppStore.getState().showToast(`已截取前 ${EXCERPT_MAX_CHARS} 字`);
  return { ...found, excerpt: found.excerpt.slice(0, EXCERPT_MAX_CHARS) };
}

const statusOf = (note: DocNoteView) =>
  note.status === "draft" || note.status === "sending"
    ? "draft"
    : note.replied
      ? "replied"
      : note.status === "failed"
        ? "failed"
        : "sent";

/** 文本类附件预览：Markdown 渲染排版，其余按等宽纯文本展示；可选中原文做批注 */
export function ViewerText({ item, botId }: { item: PreviewItem; botId: string }) {
  const [state, setState] = useState<{
    status: "loading" | "ready" | "error";
    text: string;
  }>({ status: "loading", text: "" });
  const key = docKey(botId, item);
  const notes = useResolvedNotes(key);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const contentKey = `${key}|${item.url}`;
  const [picked, setPicked] = useState<Picked | null>(null);
  const [touch, setTouch] = useState(() => isTouchLayout());
  // 文本节点在包 mark 后会拆分：只在当前 DOM 上建一次索引并缓存，选区变化时复用
  const indexRef = useRef<{ body: HTMLElement; index: DocIndex } | null>(null);
  // 选文时记下原文所在块元素与它在舞台可视区里的位置：键盘弹起期间让它留在上方可见，收起后回到原位
  const anchorRef = useRef<{ el: HTMLElement; topInStage: number; dialogH: number } | null>(null);
  // 最近一次选文所在的块：手机上点工具条时系统选区可能已收起，锚点取它
  const pickedBlockRef = useRef<HTMLElement | null>(null);
  const quickKey = useDocNotes((s) => (s.quick && s.quick.key === key ? s.quick.key : null));
  const quickOpen = !!quickKey;

  useEffect(() => {
    const onResize = () => setTouch(isTouchLayout());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: "loading", text: "" });
    fetch(item.url, { signal: ctrl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      })
      .then((text) => setState({ status: "ready", text }))
      .catch(() => {
        if (!ctrl.signal.aborted) setState({ status: "error", text: "" });
      });
    return () => ctrl.abort();
  }, [item.url]);

  // 批注面板与操作条渲染在文档舞台之外（查看器对话框里），不参与舞台滚动，也不触发「点空白关闭」
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const stage = body?.closest<HTMLElement>(".viewerStage") ?? null;
    stageRef.current = stage;
    setHost(body?.closest<HTMLElement>("dialog") ?? null);
  }, [key, state.status]);

  // 切换文档：收起工具条，清掉属于上一篇文档的临时状态
  useEffect(() => {
    setPicked(null);
    useDocNotes.getState().enterDoc(key);
  }, [key]);

  const closePicked = useCallback(() => setPicked(null), []);

  /** 工具条出现时立刻把选中文本存进状态，不依赖实时选区 */
  const pick = useCallback((range: Range) => {
    const body = bodyRef.current;
    if (!body) return;
    // 缓存的索引只在正文 DOM 没被换过时有效（React 重建子树、去掉旧 mark 都会让节点失效）
    const cached = indexRef.current;
    const index =
      cached && cached.body === body && cached.index.nodes.every((node) => node.isConnected)
        ? cached.index
        : buildIndex(body);
    indexRef.current = { body, index };
    const found = captureRange(index, range);
    if (!found) return;
    const clipped = clipExcerpt(found);
    const rect = range.getBoundingClientRect();
    // 记下选文所在的块：即使之后选区被系统收起，点工具条时仍能把它留在编辑器上方可见
    const startNode = range.startContainer;
    const startEl = startNode.nodeType === Node.TEXT_NODE ? startNode.parentElement : (startNode as HTMLElement);
    const pickedBlock =
      startEl?.closest<HTMLElement>("p, pre, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dt, dd") ?? startEl;
    if (pickedBlock && body.contains(pickedBlock)) pickedBlockRef.current = pickedBlock;
    setPicked({
      ...clipped,
      // 桌面贴选区上方；移动端放在屏幕底部，避开系统选区菜单
      anchor: touch
        ? { left: 0, right: 0, top: window.innerHeight, bottom: window.innerHeight }
        : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
    });
  }, [touch]);

  // 选区变化：桌面立即更新工具条，移动端防抖（拖动手柄过程中不反复重排）
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onSelectionChange = () => {
      const body = bodyRef.current;
      const selection = window.getSelection();
      const range =
        selection && selection.rangeCount > 0 && !selection.isCollapsed
          ? selection.getRangeAt(0)
          : null;
      if (timer) clearTimeout(timer);
      if (!body || !range || !body.contains(range.startContainer) || !body.contains(range.endContainer)) {
        setPicked(null);
        return;
      }
      timer = setTimeout(() => {
        const now = window.getSelection();
        if (!now || now.rangeCount === 0 || now.isCollapsed) return;
        pick(now.getRangeAt(0));
      }, touch ? TOUCH_SETTLE_MS : SELECTION_SETTLE_MS);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [pick, touch]);

  // 高亮结构：批注增删或原文变化时重画（先去掉旧 mark 再按偏移包）；状态变化只改属性，不动 DOM 结构
  const structure = notes
    .map((note) => `${note.id}:${note.offset}:${note.occurrence}:${note.excerpt.length}`)
    .join("|");
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || state.status !== "ready") return;
    clearMarks(body);
    const index = buildIndex(body);
    const ranges: MarkRange[] = [];
    const missing: Record<string, boolean> = {};
    for (const note of notes) {
      if (!note.excerpt) continue;
      const at = locateExcerpt(index, note.excerpt, note.offset, note.occurrence);
      if (!at) {
        missing[note.id] = true;
        continue;
      }
      ranges.push({ id: note.id, status: statusOf(note), start: at[0], end: at[1] });
    }
    wrapExcerpts(body, index, ranges);
    indexRef.current = { body, index: buildIndex(body) };
    useDocNotes.getState().setMissing(missing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, state.text, contentKey, structure]);

  // 状态（草稿/已发送/已回复/失败）与当前定位只改属性，不动 DOM 结构
  const activeId = useDocNotes((s) => s.activeId);
  const statusSig = notes.map((note) => `${note.id}:${statusOf(note)}`).join("|");
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const byId = new Map(notes.map((note) => [note.id, statusOf(note)]));
    for (const mark of body.querySelectorAll<HTMLElement>("mark.docMark")) {
      const status = byId.get(mark.dataset.note ?? "");
      if (status) mark.dataset.status = status;
      if (mark.dataset.note === activeId) mark.dataset.active = "";
      else delete mark.dataset.active;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, statusSig, structure, state.status]);

  // 面板条目 → 文档滚到对应高亮并居中
  const docTick = useDocNotes((s) => s.docTick);
  useEffect(() => {
    if (!docTick) return;
    const id = useDocNotes.getState().activeId;
    const mark = id ? bodyRef.current?.querySelector<HTMLElement>(`mark.docMark[data-note="${id}"]`) : null;
    mark?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [docTick]);

  const startNote = useCallback(
    (draft: DocDraft, anchor?: Picked["anchor"]) => {
      // 聚焦前记录原文块在舞台里的可视位置：完成后按它回到原位
      const stage = stageRef.current;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      const node = range
        ? range.startContainer.nodeType === 3
          ? range.startContainer.parentElement
          : (range.startContainer as HTMLElement)
        : null;
      const block =
        node?.closest<HTMLElement>("p, pre, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dt, dd") ??
        node ??
        pickedBlockRef.current;
      if (stage && block && stage.contains(block)) {
        anchorRef.current = {
          el: block,
          topInStage: block.getBoundingClientRect().top - stage.getBoundingClientRect().top,
          dialogH: stage.closest<HTMLElement>("dialog")?.clientHeight ?? 0,
        };
      } else {
        anchorRef.current = null;
      }
      setPicked(null);
      window.getSelection()?.removeAllRanges();
      // 同步渲染出轻量编辑器再聚焦：触屏上只有用户手势内的聚焦才会弹键盘；不打开列表面板
      flushSync(() => useDocNotes.getState().openQuick(key, draft, anchor));
      document.querySelector<HTMLTextAreaElement>("#viewer .noteQuick textarea")?.focus({ preventScroll: true });
    },
    [key],
  );

  // 键盘弹起期间把原文块留在可视区上半（不被编辑器/键盘遮住）；收起后回到选文前的位置
  useEffect(() => {
    const stage = stageRef.current;
    const anchor = anchorRef.current;
    if (!stage || !touch) return;
    const fit = () => {
      const el = anchor?.el;
      if (!el || !el.isConnected) return;
      // 选文靠近文末时底部没有多余内容可滚：给舞台临时让出编辑器高度，才能把原文块抬到编辑器上方
      const qh = document.querySelector<HTMLElement>("#viewer .noteQuick")?.offsetHeight ?? 0;
      stage.style.paddingBottom = qh ? `${Math.round(qh + 16)}px` : "";
      const stageRect = stage.getBoundingClientRect();
      const top = el.getBoundingClientRect().top - stageRect.top;
      if (top > stage.clientHeight * 0.42) stage.scrollTop += top - stage.clientHeight * 0.25;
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
      window.addEventListener("resize", schedule);
      schedule();
      return () => {
        if (raf) cancelAnimationFrame(raf);
        vv?.removeEventListener("resize", schedule);
        vv?.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", schedule);
      };
    }
    // 刚收起：等键盘收回、弹层高度回到原值后把原文块放回选文前的可视位置
    stage.style.paddingBottom = "";
    const snap = anchorRef.current;
    anchorRef.current = null;
    if (!snap || !snap.el.isConnected) return;
    const dialog = stage.closest<HTMLElement>("dialog");
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (cancelled) return;
      const el = snap.el;
      if (!el.isConnected) return;
      const topNow = el.getBoundingClientRect().top - stage.getBoundingClientRect().top;
      const delta = topNow - snap.topInStage;
      if (Math.abs(delta) > 1) stage.scrollTop += delta;
    };
    const check = () => {
      if (cancelled) return;
      const h = dialog?.clientHeight ?? 0;
      if (!dialog || Math.abs(h - snap.dialogH) <= 2) {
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

  // 点高亮 → 面板定位到该条；刚拖选完（选区还留着）时不把这次抬手当作点高亮
  const onBodyClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const body = bodyRef.current;
    const mark = (e.target as HTMLElement).closest<HTMLElement>("mark.docMark");
    if (!body || !mark || !body.contains(mark)) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && body.contains(selection.anchorNode)) return;
    const store = useDocNotes.getState();
    store.setActive(mark.dataset.note ?? null, "doc");
    if (!store.panelOpen) store.openPanel(key);
  }, [key]);

  if (state.status !== "ready") {
    return (
      <div className="viewerText status">
        {state.status === "loading" && <span className="viewerSpinner" />}
        {state.status === "loading" ? "加载中" : "加载失败"}
      </div>
    );
  }

  const expandBlock = () => {
    const body = bodyRef.current;
    const selection = window.getSelection();
    if (!body || !selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const block = blockOf(body, selection.getRangeAt(0).startContainer);
    if (!block) return;
    const range = rangeOfBlock(block);
    selection.removeAllRanges();
    selection.addRange(range);
    pick(range);
  };

  return (
    <>
      <div className="viewerText docBody" ref={bodyRef} onClick={onBodyClick}>
        {MARKDOWN_RE.test(item.name || "") ? (
          // 高亮是直接改 DOM 的；文档内容换了就让渲染树整体重建，避免 React 复用被拆开的文本节点
          <Markdown key={contentKey} text={state.text} className="viewerMd" />
        ) : (
          <pre key={contentKey} className="viewerRaw">
            {state.text}
          </pre>
        )}
      </div>
      {host &&
        createPortal(
          <>
            {picked && !touch && (
              <ActionMenu
                key={`${picked.offset}:${picked.excerpt.length}`}
                anchor={picked.anchor}
                label="批注"
                prefer="above"
                className="msgMenu docSelectMenu"
                onClose={closePicked}
              >
                <button
                  type="button"
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => startNote(picked, picked.anchor)}
                >
                  <Icon name="pencil" />
                  <span>批注</span>
                </button>
              </ActionMenu>
            )}
            {picked && touch && (
              <div className="docSelectBar" role="toolbar" aria-label="批注">
                <button
                  type="button"
                  className="primary"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => startNote(picked)}
                >
                  <Icon name="pencil" />
                  <span>批注</span>
                </button>
                <button
                  type="button"
                  className="secondary"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={expandBlock}
                >
                  <span>整段</span>
                </button>
              </div>
            )}
            <DocNotesPanel botId={botId} docKey={key} item={item} stageRef={stageRef} />
          </>,
          host,
        )}
    </>
  );
}
