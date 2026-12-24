import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { ImageMenu } from "../../components/ImageMenu";
import type { MenuAnchor } from "../../components/ActionMenu";
import type { ImageTarget } from "../../types";
import { ViewerStage } from "./ViewerStage";
import { ViewerTools } from "./ViewerTools";
import { useViewerGestures } from "./useViewerGestures";

export function Viewer() {
  const viewer = useAppStore((s) => s.viewer);
  if (!viewer) return null;
  return <ViewerDialog />;
}

function ViewerDialog() {
  const viewer = useAppStore((s) => s.viewer)!;
  const closeViewer = useAppStore((s) => s.closeViewer);
  const stepViewer = useAppStore((s) => s.stepViewer);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const item = viewer.items[viewer.index] || viewer.items[0];
  const kind = item?.kind || "image";
  const image: ImageTarget = { url: item?.url ?? "", name: item?.name };
  const [menu, setMenu] = useState<{
    anchor: MenuAnchor;
    image: ImageTarget;
  } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const { stageRef, view, viewRef, dragging, applyView, resetView, setScale, stageHandlers } =
    useViewerGestures({
      kind,
      resetDeps: [viewer.index, viewer.items],
      onStageTap: closeViewer,
      onImageLongPress: ({ x, y }) =>
        setMenu({ anchor: { left: x, right: x, top: y, bottom: y }, image }),
    });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (kind === "text") stageRef.current?.focus({ preventScroll: true });
    return () => {
      videoRef.current?.pause();
      audioRef.current?.pause();
    };
  }, []);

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
        view={view}
        dragging={dragging}
        stageRef={stageRef}
        videoRef={videoRef}
        audioRef={audioRef}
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
