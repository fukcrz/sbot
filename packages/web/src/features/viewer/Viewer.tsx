import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";

interface ViewState {
  scale: number;
  rotate: number;
  x: number;
  y: number;
}

type Gesture =
  | {
      type: "pinch";
      distance: number;
      center: { x: number; y: number };
      scale: number;
      x: number;
      y: number;
    }
  | { type: "drag"; x: number; y: number; tx: number; ty: number };

const distanceOf = (pts: { x: number; y: number }[]) =>
  Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
const centerOf = (pts: { x: number; y: number }[]) => ({
  x: (pts[0].x + pts[1].x) / 2,
  y: (pts[0].y + pts[1].y) / 2,
});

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
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [view, setView] = useState<ViewState>({
    scale: 1,
    rotate: 0,
    x: 0,
    y: 0,
  });
  const viewRef = useRef(view);
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const tap = useRef<{
    x: number;
    y: number;
    target: EventTarget | null;
    moved: boolean;
    multi: boolean;
  } | null>(null);

  const item = viewer.items[viewer.index] || viewer.items[0];
  const kind = item?.kind || "image";

  const applyView = (next: ViewState) => {
    viewRef.current = next;
    setView(next);
  };
  const resetView = () => applyView({ scale: 1, rotate: 0, x: 0, y: 0 });
  const setScale = (value: number) => {
    const cur = viewRef.current;
    const scale = Math.min(8, Math.max(1, value));
    applyView({
      ...cur,
      scale,
      x: scale === 1 ? 0 : cur.x,
      y: scale === 1 ? 0 : cur.y,
    });
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      videoRef.current?.pause();
      audioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    videoRef.current?.pause();
    audioRef.current?.pause();
    pointers.current.clear();
    gesture.current = null;
    tap.current = null;
    setDragging(false);
    resetView();
  }, [viewer.index, viewer.items]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (kind !== "image") return;
      e.preventDefault();
      setScale(viewRef.current.scale * Math.exp(-e.deltaY * 0.0015));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [kind]);

  if (!item) return null;

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      gesture.current = {
        type: "pinch",
        distance: distanceOf(pts),
        center: centerOf(pts),
        scale: viewRef.current.scale,
        x: viewRef.current.x,
        y: viewRef.current.y,
      };
    } else if (pts.length === 1) {
      gesture.current = {
        type: "drag",
        x: pts[0].x,
        y: pts[0].y,
        tx: viewRef.current.x,
        ty: viewRef.current.y,
      };
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      tap.current = {
        x: e.clientX,
        y: e.clientY,
        target: e.target,
        moved: false,
        multi: false,
      };
    } else if (tap.current) {
      tap.current.multi = true;
    }
    if (kind !== "image") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    startGesture();
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = pointers.current.get(e.pointerId);
    if (!p) return;
    if (
      tap.current &&
      Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) > 6
    ) {
      tap.current.moved = true;
    }
    p.x = e.clientX;
    p.y = e.clientY;
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (!g) return;
    if (pts.length >= 2 && g.type === "pinch") {
      const nextScale = Math.min(
        8,
        Math.max(1, (g.scale * distanceOf(pts)) / g.distance),
      );
      const cur = viewRef.current;
      let x = cur.x;
      let y = cur.y;
      if (nextScale > 1) {
        const c = centerOf(pts);
        x = g.x + (c.x - g.center.x);
        y = g.y + (c.y - g.center.y);
      }
      applyView({ ...cur, scale: nextScale, x, y });
    } else if (pts.length === 1 && g.type === "drag") {
      applyView({
        ...viewRef.current,
        x: g.tx + (p.x - g.x),
        y: g.ty + (p.y - g.y),
      });
    }
  };

  const endPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const t = tap.current;
    if (pointers.current.size) {
      if (t) t.multi = true;
      startGesture();
    } else {
      gesture.current = null;
      tap.current = null;
      setDragging(false);
      if (t && !t.moved && !t.multi && t.target === stageRef.current) {
        closeViewer();
      }
    }
  };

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
        <a className="ib" download={item.name || ""} title="保存图片" href={item.url}>
          <Icon name="download" />
        </a>
        <span className="grow" />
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
      <div
        className={`viewerStage${kind !== "image" ? " media" : ""}${
          dragging ? " dragging" : ""
        }`}
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={() => {
          if (kind === "image") setScale(viewRef.current.scale > 1 ? 1 : 2.5);
        }}
      >
        <img
          alt="大图预览"
          hidden={kind !== "image"}
          src={kind === "image" ? item.url : undefined}
          draggable={false}
          style={
            kind === "image"
              ? {
                  transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.rotate}deg)`,
                }
              : undefined
          }
        />
        <video
          ref={videoRef}
          controls
          playsInline
          hidden={kind !== "video"}
          src={kind === "video" ? item.url : undefined}
        />
        <audio
          ref={audioRef}
          controls
          hidden={kind !== "audio"}
          src={kind === "audio" ? item.url : undefined}
        />
        <iframe
          title="文件预览"
          hidden={kind !== "pdf"}
          src={kind === "pdf" ? item.url : undefined}
        />
      </div>
      <button
        className="ib"
        data-act="next"
        title="下一张"
        hidden={viewer.items.length === 1}
        onClick={() => stepViewer(1)}
      >
        <Icon name="chevron-right" />
      </button>
      <div className="viewerTools" hidden={kind !== "image"}>
        <button
          className="ib"
          title="缩小"
          onClick={() => setScale(viewRef.current.scale / 1.4)}
        >
          <Icon name="zoom-out" />
        </button>
        <button
          className="ib"
          title="放大"
          onClick={() => setScale(viewRef.current.scale * 1.4)}
        >
          <Icon name="zoom-in" />
        </button>
        <button
          className="ib"
          title="向左旋转"
          onClick={() =>
            applyView({
              ...viewRef.current,
              rotate: (viewRef.current.rotate - 90 + 360) % 360,
              x: 0,
              y: 0,
            })
          }
        >
          <Icon name="rotate-ccw" />
        </button>
        <button
          className="ib"
          title="向右旋转"
          onClick={() =>
            applyView({
              ...viewRef.current,
              rotate: (viewRef.current.rotate + 90) % 360,
              x: 0,
              y: 0,
            })
          }
        >
          <Icon name="rotate-cw" />
        </button>
        <button className="ib" title="还原" onClick={resetView}>
          <Icon name="maximize" />
        </button>
      </div>
    </dialog>
  );
}
