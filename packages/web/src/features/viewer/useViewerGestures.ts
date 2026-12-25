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
  | { type: "drag"; x: number; y: number; tx: number; ty: number; swipe: boolean };

const distanceOf = (pts: { x: number; y: number }[]) =>
  Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
const centerOf = (pts: { x: number; y: number }[]) => ({
  x: (pts[0].x + pts[1].x) / 2,
  y: (pts[0].y + pts[1].y) / 2,
});

/** 手指移动超过这个像素数就算拖动，不再当作点按关闭 */
const TAP_SLOP_PX = 6;
/** 图片长按多久弹出图片菜单（毫秒），与消息长按一致 */
const LONG_PRESS_MS = 500;
/** 未放大时横向拖动超过这个像素数，抬手后切到上一张/下一张 */
const SWIPE_PX = 60;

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
 * 图片查看器的拖动 / 双指捏合 / 点按关闭 / 未放大时横向滑动切换。
 * `kind !== "image"` 时只保留点按背景关闭，不拦截媒体自身手势。
 */
export function useViewerGestures({
  kind,
  resetDeps,
  onStageTap,
  onImageLongPress,
  onSwipe,
}: {
  kind: string;
  resetDeps: unknown[];
  onStageTap: () => void;
  /** 触屏在图片上长按（约 500ms 未移动）时触发，参数为触点坐标 */
  onImageLongPress?: (point: { x: number; y: number }) => void;
  /** 未放大时横向滑动超过阈值：1 切到下一张，-1 切到上一张 */
  onSwipe?: (direction: 1 | -1) => void;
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
    longPressed: boolean;
  } | null>(null);
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前这根手指是否按滑动切换处理（触屏/手写笔） */
  const swipePointer = useRef(false);

  const clearLongPress = () => {
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = null;
  };

  useEffect(() => {
    pointers.current.clear();
    gesture.current = null;
    tap.current = null;
    clearLongPress();
    setDragging(false);
  }, resetDeps);

  useEffect(() => clearLongPress, []);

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
        // 触屏未放大且有多张可切换时横向拖动是滑动切换；其余情况是平移
        swipe: swipePointer.current && !!onSwipe,
      };
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      swipePointer.current = e.pointerType !== "mouse";
      tap.current = {
        x: e.clientX,
        y: e.clientY,
        target: e.target,
        moved: false,
        multi: false,
        longPressed: false,
      };
      if (kind === "image" && e.pointerType !== "mouse" && onImageLongPress) {
        const point = { x: e.clientX, y: e.clientY };
        clearLongPress();
        longPress.current = setTimeout(() => {
          longPress.current = null;
          const t = tap.current;
          if (!t || t.moved || t.multi) return;
          t.longPressed = true;
          navigator.vibrate?.(10);
          onImageLongPress(point);
        }, LONG_PRESS_MS);
      }
    } else if (tap.current) {
      tap.current.multi = true;
      clearLongPress();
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
      clearLongPress();
    }
    p.x = e.clientX;
    p.y = e.clientY;
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (!g) return;
    if (pts.length >= 2 && g.type === "pinch") {
      applyView(pinchView(viewRef.current, g, pts));
    } else if (pts.length === 1 && g.type === "drag") {
      // 触屏未放大：图片只跟手横向移动，抬手后决定切换还是回弹；其余情况是平移
      if (g.swipe && viewRef.current.scale <= 1)
        applyView({ ...viewRef.current, x: p.x - g.x, y: 0 });
      else
        applyView({
          ...viewRef.current,
          x: g.tx + (p.x - g.x),
          y: g.ty + (p.y - g.y),
        });
    }
  };

  const endPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    clearLongPress();
    const t = tap.current;
    if (pointers.current.size) {
      if (t) t.multi = true;
      startGesture();
    } else {
      const g = gesture.current;
      gesture.current = null;
      tap.current = null;
      setDragging(false);
      if (kind === "image" && g?.type === "drag" && g.swipe && viewRef.current.scale <= 1) {
        // 横向拖动过阈值就切换（切换后视图随图片重置），否则回到原位
        const dx = viewRef.current.x;
        applyView({ ...viewRef.current, x: 0, y: 0 });
        if (Math.abs(dx) >= SWIPE_PX) onSwipe?.(dx < 0 ? 1 : -1);
      }
      if (
        t &&
        !t.moved &&
        !t.multi &&
        !t.longPressed &&
        t.target === transform.stageRef.current
      ) {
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
