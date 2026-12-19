import { useEffect, useRef, useState } from "react";

export interface ViewState {
  scale: number;
  rotate: number;
  x: number;
  y: number;
}

const MAX_SCALE = 8;
const MIN_SCALE = 1;

/** 查看器图片的缩放 / 旋转 / 平移状态与滚轮缩放 */
export function useViewTransform(kind: string, resetDeps: unknown[]) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ViewState>({
    scale: 1,
    rotate: 0,
    x: 0,
    y: 0,
  });
  const viewRef = useRef(view);
  const [dragging, setDragging] = useState(false);

  const applyView = (next: ViewState) => {
    viewRef.current = next;
    setView(next);
  };
  const resetView = () => applyView({ scale: 1, rotate: 0, x: 0, y: 0 });
  const setScale = (value: number) => {
    const cur = viewRef.current;
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
    applyView({
      ...cur,
      scale,
      x: scale === MIN_SCALE ? 0 : cur.x,
      y: scale === MIN_SCALE ? 0 : cur.y,
    });
  };

  useEffect(() => {
    applyView({ scale: 1, rotate: 0, x: 0, y: 0 });
    // 切换图片时重置视图（resetDeps 由调用方给出）
  }, resetDeps);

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

  const toggleDoubleClickZoom = () => {
    if (kind === "image") setScale(viewRef.current.scale > MIN_SCALE ? 1 : 2.5);
  };

  return {
    stageRef,
    view,
    viewRef,
    dragging,
    setDragging,
    applyView,
    resetView,
    setScale,
    toggleDoubleClickZoom,
  };
}
