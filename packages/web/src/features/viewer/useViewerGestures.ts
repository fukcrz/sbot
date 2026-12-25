import { useEffect, useRef, useState, type PointerEvent } from "react";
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
  | {
      type: "drag";
      x: number;
      y: number;
      tx: number;
      ty: number;
      swipe: boolean;
      /** 手指按下那一刻图集轨道的横向偏移（支持按住正在滑动的图接着拖） */
      swipeBase: number;
    };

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
/** 快速轻扫（fling）：速度超过该 px/ms 且位移超过 12px 即切换 */
const FLING_VELOCITY = 0.4;
const FLING_MIN_PX = 12;
/** 松手后切换/回弹的过渡时长（与 CSS .viewerTrack.settling 一致） */
const SETTLE_MS = 220;
/** 速度采样窗口（毫秒） */
const VELOCITY_WINDOW_MS = 100;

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
 * 图片查看器的拖动 / 双指捏合 / 点按关闭 / 三图轨道跟手滑动切换。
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
  /** 横向滑动切换：过渡结束时触发，参数为步数（通常为 1 或 -1，快速连滑可能为 ±2） */
  onSwipe?: (steps: number) => void;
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
  /** 本次按住期间打断掉的过渡目标：未拖动抬手时恢复 */
  const interruptedTarget = useRef<number | null>(null);
  /** 当前这根手指是否按滑动切换处理（触屏/手写笔） */
  const swipePointer = useRef(false);
  const swipeSamples = useRef<{ t: number; x: number }[]>([]);

  /** 轨道横向位移（px）：0 为当前图居中；负值表示往左拉（露出下一张） */
  const [trackOffset, setTrackOffset] = useState(0);
  /** 是否处于松手后的切换/回弹过渡（true 时轨道带 CSS transition） */
  const [trackAnimating, setTrackAnimating] = useState(false);
  const trackOffsetRef = useRef(0);
  const trackAnimatingRef = useRef(false);
  /** 过渡动画的目标位置（0 表示回弹到当前图） */
  const trackTargetRef = useRef(0);
  /** 正在过渡但还没提交到 viewer.index 的步数：被新手势打断时累积，保证快速连滑不丢步 */
  const inFlightSteps = useRef(0);
  /** 已被打断、累积到下一次一起提交的步数 */
  const carrySteps = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;

  const clearLongPress = () => {
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = null;
  };

  const clearSettle = () => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
  };

  const setTrack = (next: number, animate: boolean, target = next) => {
    trackOffsetRef.current = next;
    trackAnimatingRef.current = animate;
    trackTargetRef.current = target;
    setTrackOffset(next);
    setTrackAnimating(animate);
  };

  /** 开始一次过渡：到点后提交切换（与归零轨道同批更新）或结束回弹 */
  const runSettle = (target: number, steps: number) => {
    clearSettle();
    inFlightSteps.current = steps;
    setTrack(target, true, target);
    const delay = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ? 10
      : SETTLE_MS;
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      const steps = inFlightSteps.current;
      inFlightSteps.current = 0;
      trackOffsetRef.current = 0;
      trackTargetRef.current = 0;
      setTrackOffset(0);
      setTrackAnimating(false);
      if (steps !== 0 && onSwipeRef.current) onSwipeRef.current(steps);
    }, delay);
  };

  /** 手指按住正在过渡的轨道：冻结在当前视觉位置接着拖，不跳变；已提交的过渡步数累积不丢 */
  const freezeTrackAtVisualPosition = (): { target: number } | null => {
    if (!trackAnimatingRef.current && trackOffsetRef.current === 0) return null;
    const target = trackTargetRef.current;
    clearSettle();
    carrySteps.current += inFlightSteps.current;
    inFlightSteps.current = 0;
    let visual = trackOffsetRef.current;
    const track = transform.stageRef.current?.querySelector(".viewerTrack");
    if (track) {
      const m = new DOMMatrixReadOnly(getComputedStyle(track).transform);
      if (Number.isFinite(m.m41)) visual = m.m41;
    }
    setTrack(visual, false, target);
    return { target };
  };

  useEffect(() => {
    clearSettle();
    inFlightSteps.current = 0;
    carrySteps.current = 0;
    trackOffsetRef.current = 0;
    trackAnimatingRef.current = false;
    setTrackOffset(0);
    setTrackAnimating(false);
    pointers.current.clear();
    gesture.current = null;
    tap.current = null;
    clearLongPress();
    setDragging(false);
  }, resetDeps);

  useEffect(
    () => () => {
      clearLongPress();
      clearSettle();
    },
    [],
  );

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
      const canSwipe =
        swipePointer.current && !!onSwipe && viewRef.current.scale <= 1;
      gesture.current = {
        type: "drag",
        x: pts[0].x,
        y: pts[0].y,
        tx: viewRef.current.x,
        ty: viewRef.current.y,
        swipe: canSwipe,
        swipeBase: canSwipe ? trackOffsetRef.current : 0,
      };
      swipeSamples.current = [{ t: performance.now(), x: pts[0].x }];
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    interruptedTarget.current = null;
    if (pointers.current.size === 0 && e.pointerType !== "mouse" && onSwipe) {
      const resumed = freezeTrackAtVisualPosition();
      if (resumed) interruptedTarget.current = resumed.target;
    }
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
      if (g.swipe && viewRef.current.scale <= 1) {
        // 三图轨道跟手：当前图与相邻图整体一起移动
        setTrack(g.swipeBase + (p.x - g.x), false);
        const now = performance.now();
        const list = swipeSamples.current;
        list.push({ t: now, x: e.clientX });
        while (list.length > 2 && now - list[0].t > VELOCITY_WINDOW_MS)
          list.shift();
      } else {
        applyView({
          ...viewRef.current,
          x: g.tx + (p.x - g.x),
          y: g.ty + (p.y - g.y),
        });
      }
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
      const resumedTarget = interruptedTarget.current;
      interruptedTarget.current = null;
      if (kind === "image" && g?.type === "drag" && g.swipe && viewRef.current.scale <= 1) {
        const dx = trackOffsetRef.current;
        // 松手时刻距最后一次移动超过窗口期视为已停手，不残留拖动中段的速度
        const now = performance.now();
        const list = swipeSamples.current.filter(
          (s) => now - s.t <= VELOCITY_WINDOW_MS,
        );
        let velocity = 0;
        if (list.length >= 2) {
          const first = list[0];
          const last = list[list.length - 1];
          if (last.t > first.t) velocity = (last.x - first.x) / (last.t - first.t);
        }
        let commit: 1 | -1 | 0 = 0;
        if (Math.abs(velocity) >= FLING_VELOCITY && Math.abs(dx) >= FLING_MIN_PX)
          commit = velocity < 0 ? 1 : -1;
        else if (Math.abs(dx) >= SWIPE_PX) commit = dx < 0 ? 1 : -1;
        const carried = carrySteps.current;
        carrySteps.current = 0;
        const width =
          transform.stageRef.current?.clientWidth || window.innerWidth;
        // 新手势未提交但手上有被中断的已提交步数：仍提交那一步，不丢用户已经滑出的操作
        if (commit === 0 && carried !== 0) commit = carried > 0 ? 1 : -1;
        const steps = commit === 0 ? 0 : commit + carried;
        const target = commit !== 0 ? -Math.sign(commit) * width : 0;
        // 切换索引与归零轨道在同一批更新里提交：相邻图已在槽位上，切换瞬间位置不变
        runSettle(target, steps);
      } else if (resumedTarget !== null && !t?.moved) {
        // 按住过渡中的图片但没拖动就松手：继续原切换或回弹（连已累积的步数）
        const carried = carrySteps.current;
        carrySteps.current = 0;
        runSettle(resumedTarget, carried);
      }
      const isBackdrop =
        t?.target === transform.stageRef.current ||
        (t?.target instanceof Element && t.target.classList.contains("viewerSlide"));
      if (t && !t.moved && !t.multi && !t.longPressed && isBackdrop) {
        onStageTap();
      }
    }
  };

  /** 系统取消手势（pointercancel）：一律回弹到当前图，不提交本次滑动 */
  const cancelPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    clearLongPress();
    tap.current = null;
    if (pointers.current.size) {
      startGesture();
      return;
    }
    gesture.current = null;
    setDragging(false);
    carrySteps.current = 0;
    interruptedTarget.current = null;
    if (kind === "image" && trackOffsetRef.current !== 0) runSettle(0, 0);
  };

  return {
    ...transform,
    resetView,
    setScale,
    trackOffset,
    trackAnimating,
    stageHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: cancelPointer,
      onDoubleClick: transform.toggleDoubleClickZoom,
    },
  };
}
