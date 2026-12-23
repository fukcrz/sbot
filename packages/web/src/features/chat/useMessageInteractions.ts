import { useRef, useState } from "react";
import { useAppStore } from "../../store/appStore";
import type { Bot, MessageView } from "../../types";

/** 引用时保留在输入区的原文预览上限（字符） */
const QUOTE_PREVIEW_MAX = 200;
/** 触屏无 hover：长按多久展开消息操作（毫秒） */
const LONG_PRESS_MS = 500;

/** 消息复制、引用、长按展开操作（触屏）；点日志空白处收起 */
export function useMessageInteractions(bot: Bot | null) {
  const showToast = useAppStore((s) => s.showToast);
  const setBotQuote = useAppStore((s) => s.setBotQuote);

  const [openToolsId, setOpenToolsId] = useState<string | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const copyMessage = async (message: MessageView) => {
    const text =
      message.text ||
      (message.attachments ?? [])
        .map((att) => att.path)
        .filter(Boolean)
        .join("\n");
    try {
      if (navigator.clipboard?.writeText)
        await navigator.clipboard.writeText(text);
      else throw new Error("no clipboard");
      showToast("已复制");
    } catch {
      const ta = Object.assign(document.createElement("textarea"), {
        value: text,
      });
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      showToast(ok ? "已复制" : "复制失败，请手动选择文字");
    }
  };

  const quoteMessage = (message: MessageView) => {
    if (!bot) return;
    const text = message.text.trim()
      ? message.text.length > QUOTE_PREVIEW_MAX
        ? `${message.text.slice(0, QUOTE_PREVIEW_MAX)}…`
        : message.text
      : "";
    const attachments = (message.attachments ?? []).map((att) => ({
      name: att.name,
      kind: att.kind,
      path: att.path,
    }));
    if (!text && attachments.length === 0) return;
    setBotQuote(bot.id, {
      id: message.id,
      role: message.role === "user" ? "user" : "bot",
      text,
      ...(attachments.length ? { attachments } : {}),
    });
  };

  const startLongPress = (message: MessageView) => {
    if (message.role === "system") return;
    if (!message.text.trim() && !(message.attachments?.length ?? 0)) return;
    longPressed.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressed.current = true;
      setOpenToolsId(message.id);
    }, LONG_PRESS_MS);
  };

  const cancelLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };

  const onLogClick = () => {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    setOpenToolsId(null);
  };

  return {
    openToolsId,
    copyMessage,
    quoteMessage,
    startLongPress,
    cancelLongPress,
    onLogClick,
  };
}
