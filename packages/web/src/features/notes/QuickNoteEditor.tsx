import { useLayoutEffect, useRef } from "react";
import { NoteEditor } from "./NoteEditor";
import { fitDialogToVisualViewport, clearDialogFit } from "./noteViewport";
import type { MenuAnchor } from "../../components/ActionMenu";

/**
 * 选文后出现的轻量批注编辑器（fixed 浮层，不占文档/消息流，不给舞台加 paddingBottom）。
 * 触屏：把所在 <dialog> 贴合 visualViewport，编辑器贴键盘上沿并限高内滚，上方继续显示原文上下文；
 * 桌面：贴选区下方（放不下翻到上方），宽度限制在 420px 内。
 * 组件卸载即消失；提交/取消由调用方先 blur 再卸载输入框以收起软键盘。
 */
export function QuickNoteEditor({
  excerpt,
  value,
  onChange,
  onSubmit,
  onCancel,
  dialog,
  touch,
  anchor,
  className,
}: {
  excerpt: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (latest: string) => void;
  onCancel: () => void;
  /** 当前弹层（portal 的宿主 dialog），用于触屏键盘贴合 */
  dialog: HTMLElement | null;
  touch: boolean;
  /** 桌面：选区客户区矩形（贴选区摆放）；触屏忽略，改为贴键盘上沿 */
  anchor?: MenuAnchor | null;
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!touch || !dialog) return;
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
  }, [touch, dialog]);

  // 桌面贴选区：按实际高度决定放在选区下方还是上方，并 Clamp 在弹层内
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || touch || !anchor || !dialog) return;
    const place = () => {
      if (!box.isConnected || !dialog.isConnected) return;
      const dr = dialog.getBoundingClientRect();
      const h = box.offsetHeight;
      const w = box.offsetWidth;
      const gap = 8;
      const pad = 8;
      const below = dr.bottom - anchor.bottom - gap - pad;
      const above = anchor.top - dr.top - gap - pad;
      const top = below >= h || below >= above ? anchor.bottom + gap : anchor.top - gap - h;
      box.style.top = `${Math.max(pad, Math.min(top - dr.top, dr.height - h - pad))}px`;
      box.style.left = `${Math.max(pad, Math.min((anchor.left + anchor.right) / 2 - w / 2, dr.width - w - pad))}px`;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, dialog, touch]);

  return (
    <div
      ref={boxRef}
      className={`noteQuick docQuickNote${touch ? " touch" : ""}${className ? ` ${className}` : ""}`}
      role="dialog"
      aria-label="批注"
    >
      <NoteEditor
        excerpt={excerpt}
        value={value}
        submitLabel="完成"
        onChange={onChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    </div>
  );
}
