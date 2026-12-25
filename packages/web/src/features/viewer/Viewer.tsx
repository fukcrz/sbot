import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currentBot, useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { ImageMenu } from "../../components/ImageMenu";
import type { MenuAnchor } from "../../components/ActionMenu";
import type { ImageTarget } from "../../types";
import { ViewerStage } from "./ViewerStage";
import { ViewerTools } from "./ViewerTools";
import { useViewerGestures } from "./useViewerGestures";
import { docKey, isTouchLayout, useDocNotes } from "./docNotes";
import { WHOLE_DOC } from "./DocNotesPanel";
import { TodoViewerButton } from "../todos/TodoViewerButton";

export function Viewer() {
  const viewer = useAppStore((s) => s.viewer);
  if (!viewer) return null;
  return <ViewerDialog />;
}

function ViewerDialog() {
  const viewer = useAppStore((s) => s.viewer)!;
  const botId = useAppStore((s) => currentBot(s)?.id) ?? "";
  const closeViewer = useAppStore((s) => s.closeViewer);
  const stepViewer = useAppStore((s) => s.stepViewer);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const item = viewer.items[viewer.index] || viewer.items[0];
  const kind = item?.kind || "image";
  const image: ImageTarget = {
    url: item?.url ?? "",
    name: item?.name,
    ...(item?.source ? { source: item.source } : {}),
  };
  const noteKey = item ? docKey(botId, item) : "";
  const noteList = useDocNotes((s) => s.notes[noteKey]);
  const panelOpen = useDocNotes((s) => s.panelOpen);
  // 角标：还没发出去的条数（草稿与发送失败的都要能一眼看到）
  const unsentCount = useMemo(
    () => (noteList ?? []).filter((note) => note.status === "draft" || note.status === "failed").length,
    [noteList],
  );
  const [menu, setMenu] = useState<{
    anchor: MenuAnchor;
    image: ImageTarget;
  } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const count = viewer.items.length;
  const canSwipe = kind === "image" && count > 1;
  const prevItem = canSwipe
    ? viewer.items[(viewer.index - 1 + count) % count]
    : undefined;
  const nextItem = canSwipe
    ? viewer.items[(viewer.index + 1) % count]
    : undefined;
  const { stageRef, view, viewRef, dragging, applyView, resetView, setScale, trackOffset, trackAnimating, stageHandlers } =
    useViewerGestures({
      kind,
      resetDeps: [viewer.index, viewer.items],
      onStageTap: closeViewer,
      onSwipe: canSwipe
        ? (steps: number) => {
            const state = useAppStore.getState();
            const v = state.viewer;
            if (!v || !v.items.length) return;
            const len = v.items.length;
            state.setViewerIndex((((v.index + steps) % len) + len) % len);
          }
        : undefined,
      onImageLongPress: ({ x, y }) =>
        setMenu({ anchor: { left: x, right: x, top: y, bottom: y }, image }),
    });

  // 预取相邻两张之外的再远一张，快速连续滑动时图片已经在缓存里
  useEffect(() => {
    if (!canSwipe) return;
    for (const delta of [-2, 2]) {
      const target = viewer.items[(viewer.index + delta + count) % count];
      if (target?.url) new Image().src = target.url;
    }
  }, [canSwipe, viewer.index, viewer.items, count]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (kind === "text") stageRef.current?.focus({ preventScroll: true });
    return () => {
      videoRef.current?.pause();
      audioRef.current?.pause();
      // 关闭查看器时收起批注面板（草稿保留在内存里）
      useDocNotes.getState().closePanel();
    };
  }, []);

  // 切换文档：面板回到收起的默认状态
  useEffect(() => {
    useDocNotes.getState().closePanel();
  }, [noteKey]);

  useEffect(() => {
    videoRef.current?.pause();
    audioRef.current?.pause();
  }, [viewer.index, viewer.items]);

  // 切换图片时收起上一张的图片菜单
  useEffect(closeMenu, [viewer.index, viewer.items, closeMenu]);

  if (!item) return null;

  return (
    <dialog
      id="viewer"
      ref={dialogRef}
      onClose={closeViewer}
      onCancel={(e) => {
        e.preventDefault();
        closeViewer();
      }}
    >
      <header
        onClick={(e) => {
          if (e.target === e.currentTarget) closeViewer();
        }}
      >
        <a
          className="ib"
          download={item.name || ""}
          title={kind === "image" ? "保存图片" : "保存文件"}
          href={item.url}
        >
          <Icon name="download" />
        </a>
        {kind === "text" && item.name ? (
          <span className="viewerName grow">{item.name}</span>
        ) : (
          <span className="grow" />
        )}
        <span id="counter">
          {viewer.items.length > 1
            ? `${viewer.index + 1} / ${viewer.items.length}`
            : ""}
        </span>
        {kind === "text" && (
          <button
            className="ib docNoteBtn"
            title="批注"
            aria-label="批注"
            aria-expanded={panelOpen}
            onClick={() => {
              const notes = useDocNotes.getState();
              if (notes.panelOpen) notes.closePanel();
              // 桌面直接写整篇意见；触屏先出列表，避免一打开就弹键盘
              else notes.openPanel(noteKey, isTouchLayout() ? undefined : WHOLE_DOC);
            }}
          >
            <Icon name="pencil" />
            {unsentCount > 0 && <span className="docNoteBadge">{unsentCount}</span>}
          </button>
        )}
        <TodoViewerButton item={item} />
        <button title="关闭" className="ib" onClick={closeViewer}>
          <Icon name="x" />
        </button>
      </header>
      <button
        className="ib"
        data-act="prev"
        title="上一张"
        hidden={viewer.items.length === 1}
        onClick={() => stepViewer(-1)}
      >
        <Icon name="chevron-left" />
      </button>
      <ViewerStage
        item={item}
        kind={kind}
        botId={botId}
        view={view}
        dragging={dragging}
        stageRef={stageRef}
        videoRef={videoRef}
        audioRef={audioRef}
        prevItem={prevItem}
        nextItem={nextItem}
        trackOffset={trackOffset}
        trackAnimating={trackAnimating}
        handlers={{
          ...stageHandlers,
          onContextMenu: (e) => {
            if (kind !== "image") return;
            e.preventDefault();
            const { clientX: x, clientY: y } = e;
            setMenu({ anchor: { left: x, right: x, top: y, bottom: y }, image });
          },
        }}
      />
      <button
        className="ib"
        data-act="next"
        title="下一张"
        hidden={viewer.items.length === 1}
        onClick={() => stepViewer(1)}
      >
        <Icon name="chevron-right" />
      </button>
      <ViewerTools
        hidden={kind !== "image"}
        viewRef={viewRef}
        resetView={resetView}
        setScale={setScale}
        applyView={applyView}
      />
      {menu && kind === "image" && (
        <ImageMenu
          key={`${menu.image.url}:${menu.anchor.left}:${menu.anchor.top}`}
          anchor={menu.anchor}
          image={menu.image}
          onClose={closeMenu}
        />
      )}
    </dialog>
  );
}
