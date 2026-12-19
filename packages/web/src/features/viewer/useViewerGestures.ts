import { useEffect, useRef, type PointerEvent } from "react";
import { useViewTransform, type ViewState } from "./useViewTransform";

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

/** 手指移动超过这个像素数就算拖动，不再当作点按关闭 */
const TAP_SLOP_PX = 6;

/** 双指捏合：按两指距离变化缩放，缩放大于 1 时跟随两指中点平移 */
function pinchView(
  cur: ViewState,
  g: Extract<Gesture, { type: "pinch" }>,
  pts: { x: number; y: number }[],
): ViewState {
  const nextScale = Math.min(
    8,
    Math.max(1, (g.scale * distanceOf(pts)) / g.distance),
  );
  let x = cur.x;
  let y = cur.y;
  if (nextScale > 1) {
    const c = centerOf(pts);
    x = g.x + (c.x - g.center.x);
    y = g.y + (c.y - g.center.y);
  }
  return { ...cur, scale: nextScale, x, y };
}

/**
 * 图片查看器的拖动 / 双指捏合 / 点按关闭。
 * `kind !== "image"` 时只保留点按背景关闭，不拦截媒体自身手势。
 */
export function useViewerGestures({
  kind,
  resetDeps,
  onStageTap,
}: {
  kind: string;
  resetDeps: unknown[];
  onStageTap: () => void;
}) {
  const transform = useViewTransform(kind, resetDeps);
  const { viewRef, dragging, setDragging, applyView, resetView, setScale } =
    transform;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const tap = useRef<{
    x: number;
    y: number;
    target: EventTarget | null;
    moved: boolean;
    multi: boolean;
  } | null>(null);

  useEffect(() => {
    pointers.current.clear();
    gesture.current = null;
    tap.current = null;
    setDragging(false);
  }, resetDeps);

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
      Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) >
        TAP_SLOP_PX
    ) {
      tap.current.moved = true;
    }
    p.x = e.clientX;
    p.y = e.clientY;
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (!g) return;
    if (pts.length >= 2 && g.type === "pinch") {
      applyView(pinchView(viewRef.current, g, pts));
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
      if (t && !t.moved && !t.multi && t.target === transform.stageRef.current) {
        onStageTap();
      }
    }
  };

  return {
    ...transform,
    resetView,
    setScale,
    stageHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
      onDoubleClick: transform.toggleDoubleClickZoom,
    },
  };
}
