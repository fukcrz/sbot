import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { COMMENT_MAX_CHARS, isTouchLayout } from "./noteShared";

/** 桌面 Enter 提交、Shift+Enter 换行；移动端 Enter 只换行，提交走按钮 */
export function submitOnEnter(
  e: ReactKeyboardEvent<HTMLTextAreaElement>,
  submit: () => void,
) {
  if (isTouchLayout()) return;
  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
    e.preventDefault();
    submit();
  }
}

/**
 * 单条批注的小编辑器：原文一行预览 + 意见输入框 + 取消/完成。
 * 文档查看器与普通消息批注阅读页共用；整篇意见（没有原文）时意见必填（红色 * 由 required 驱动）。
 */
export function NoteEditor({
  excerpt,
  value,
  autoFocus,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
  className,
}: {
  excerpt: string;
  value: string;
  autoFocus?: boolean;
  submitLabel: string;
  onChange: (value: string) => void;
  onSubmit: (latest: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  // 整篇意见没有原文，评论必填；带原文的允许只选不评
  const required = !excerpt;
  const canSubmit = !required || !!value.trim();
  return (
    <div className={`docNoteEditor${className ? ` ${className}` : ""}`}>
      {excerpt ? (
        <div className="quote docNoteExcerpt">
          <span className="quoteWho">原文</span>
          <span className="quoteText">{excerpt}</span>
        </div>
      ) : (
        <div className="docNoteWhole">整篇</div>
      )}
      <div className="docNoteField">
        <label className="docNoteLabel" htmlFor={id}>
          意见
        </label>
        <textarea
          ref={ref}
          id={id}
          rows={2}
          required={required}
          placeholder="写下你的意见或问题"
          maxLength={COMMENT_MAX_CHARS}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => submitOnEnter(e, () => onSubmit(ref.current?.value ?? value))}
        />
      </div>
      <div className="docNoteActions">
        <button
          type="button"
          className="secondary"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            // 先读输入框最新文字再收起键盘（避免组合输入最后一字还没进 state）与点击落空
            ref.current?.blur();
            onCancel();
          }}
        >
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={!canSubmit}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            const latest = ref.current?.value ?? value;
            ref.current?.blur();
            onSubmit(latest);
          }}
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
