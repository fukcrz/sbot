import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { COMMENT_MAX_CHARS } from "./noteShared";
import { submitOnEnter } from "./NoteEditor";
import { fitDialogToVisualViewport, clearDialogFit } from "./noteViewport";
import type { MenuAnchor } from "../../components/ActionMenu";

/**
 * 选文后出现的轻量批注编辑器（不占文档/消息流）：
 * 顶部「取消 / 批注 / 完成」常驻，不随内容滚动，短视口（软键盘上方）也完整可点；
 * 中部滚动区：原文引用最多两行，点一下展开/收起；意见输入框随内容增高（有上限）。
 * 触屏：把所在 <dialog> 贴合 visualViewport，贴键盘上沿；桌面：贴选区下方（放不下翻到上方）。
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
  const taRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  // 整篇意见没有原文，评论必填；带原文的允许只选不评
  const required = !excerpt;
  const canSubmit = !required || !!value.trim();

  // 同步聚焦（放在 layout effect 里，配合调用方 flushSync 仍算用户手势，手机才会弹键盘）
  useLayoutEffect(() => {
    taRef.current?.focus({ preventScroll: true });
  }, []);

  // 输入自增高度，超出上限后输入框内部滚动
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`;
  }, [value]);

  const submit = useCallback(() => {
    const latest = taRef.current?.value ?? value;
    taRef.current?.blur();
    onSubmit(latest);
  }, [onSubmit, value]);
  const cancel = useCallback(() => {
    taRef.current?.blur();
    onCancel();
  }, [onCancel]);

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
      className={`noteQuick${touch ? " touch" : ""}${className ? ` ${className}` : ""}`}
      role="dialog"
      aria-label="批注"
    >
      <div className="qbody">
        {excerpt ? (
          <div
            className={`qex${expanded ? " open" : ""}`}
            role="button"
            tabIndex={0}
            aria-expanded={expanded}
            title={expanded ? "收起原文" : "展开原文"}
            onClick={() => setExpanded((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setExpanded((v) => !v);
              }
            }}
          >
            {excerpt}
          </div>
        ) : (
          <div className="qwhole">整篇</div>
        )}
        <label className="qLabel" htmlFor={id} hidden>
          意见
        </label>
        <textarea
          ref={taRef}
          id={id}
          rows={2}
          required={required}
          placeholder="写下你的意见或问题"
          aria-label="意见"
          maxLength={COMMENT_MAX_CHARS}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) =>
            submitOnEnter(e, submit)
          }
        />
      </div>
      <div className="qfoot">
        <button type="button" className="qcancel" onPointerDown={(e) => e.preventDefault()} onClick={cancel}>
          取消
        </button>
        <button
          type="button"
          className="qdone"
          disabled={!canSubmit}
          onPointerDown={(e) => e.preventDefault()}
          onClick={submit}
        >
          完成
        </button>
      </div>
    </div>
  );
}
