import { useEffect, useRef, type ReactNode } from "react";

export interface MenuAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * 顶层操作浮层（manual popover，收起由自己管）：
 * 贴着锚点摆放，默认优先下方，下方放不下且上方更宽裕时翻到上方（`prefer="above"` 相反）；
 * 点外、Esc、滚动、窗口尺寸变化时收起。
 */
export function ActionMenu({
  anchor,
  label,
  bounds = "viewport",
  prefer = "below",
  className,
  onClose,
  children,
}: {
  anchor: MenuAnchor;
  label: string;
  /** chat：上下边界取顶栏下沿与输入框上沿（输入框浮在消息区上）；viewport：只限视口（顶层查看器等） */
  bounds?: "chat" | "viewport";
  /** 优先放在锚点的哪一侧：below 先试下方，above 先试上方 */
  prefer?: "below" | "above";
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const pop = popRef.current;
    if (!pop) return;
    const place = () => {
      const margin = 8;
      const gap = 6;
      const { left, top, bottom } = anchor;
      const width = pop.offsetWidth;
      const height = pop.offsetHeight;
      const header =
        bounds === "chat" ? document.querySelector("main > header") : null;
      const composer =
        bounds === "chat" ? document.getElementById("composer") : null;
      const topLimit = header ? header.getBoundingClientRect().bottom : 0;
      const bottomLimit = composer
        ? Math.min(window.innerHeight, composer.getBoundingClientRect().top)
        : window.innerHeight;
      const x = Math.max(
        margin,
        Math.min(left, window.innerWidth - width - margin),
      );
      const below = bottomLimit - bottom - gap - margin;
      const above = top - gap - topLimit - margin;
      const up = prefer === "above" ? height <= above || above >= below : height > below && above > below;
      const y = up
        ? Math.max(topLimit + margin, top - gap - height)
        : Math.min(bottom + gap, bottomLimit - height - margin);
      pop.style.left = `${x}px`;
      pop.style.top = `${y}px`;
    };
    const close = () => pop.hidePopover();
    const inside = (target: EventTarget | null) =>
      target instanceof Node && (target === pop || pop.contains(target));
    // 菜单位置固定，列表滚动或窗口变化时直接收起，避免与锚点错位
    const onScroll = (e: Event) => {
      if (inside(e.target)) return;
      onClose();
    };
    // 用 manual popover 自己管收起：auto 的光关闭会把「按在消息上、按住期间才弹出」的菜单
    // 在手指抬起（pointerup）时立刻关掉
    const onPointerDown = (e: Event) => {
      if (!inside(e.target)) onClose();
    };
    // Esc 只收起菜单，不再往下触发「返回/关面板」；查看器里也阻止对话框跟着关
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    pop.showPopover();
    place();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      if (pop.matches(":popover-open")) pop.hidePopover();
    };
  }, [anchor, bounds, prefer, onClose]);

  return (
    <div
      ref={popRef}
      className={className}
      popover="manual"
      aria-label={label}
      onToggle={(e) => {
        if (e.newState !== "open") onClose();
      }}
    >
      {children}
    </div>
  );
}
