import { useEffect, useRef, type KeyboardEvent } from "react";
import { useAppStore, currentServer } from "../../store/appStore";
import { isExplicitUpdateCommand } from "../../lib/desktopUpdateCommand";
import { fileKind, fileURL, hasUsableModelNotice } from "../../lib/utils";
import type { Bot, PreviewItem } from "../../types";

/** 移动端（窄屏或触屏粗指针）：Enter 只换行，发送走发送按钮 */
function isMobileInput(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.innerWidth <= 720 ||
    window.matchMedia("(hover: none) and (pointer: coarse)").matches
  );
}

/** 输入框高度自适应、发送/回车/粘贴/附件预览等交互与快捷键 */
export function useComposerActions(
  bot: Bot | null,
  onBeforeSend: () => void,
) {
  const setPanel = useAppStore((s) => s.setPanel);
  const setBotDraft = useAppStore((s) => s.setBotDraft);
  const sendMessage = useAppStore((s) => s.sendMessage);

  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const draft = bot?.draft || "";
  const draftFiles = bot?.draftFiles || [];
  const draftDirs = bot?.draftDirs || [];

  useEffect(() => {
    const box = promptRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  }, [draft, bot?.id]);

  // 引用某条消息时聚焦输入框，便于直接输入回复
  useEffect(() => {
    if (bot?.draftQuote) promptRef.current?.focus();
  }, [bot?.draftQuote]);

  const handleSend = async (trusted?: boolean) => {
    if (!bot || bot.sending) return;
    if (!draftFiles.length && !draftDirs.length && !draft.trim()) return;
    if (!draftFiles.length && !draftDirs.length && !bot.draftQuote && isExplicitUpdateCommand(draft)) {
      const state = useAppStore.getState();
      const server = currentServer(state);
      const bridge = window.sbotDesktop;
      if (!bridge?.updateCommand) {
        state.showToast("无法确认本机桌面来源，未执行更新重启");
        return;
      }
      if (!server?.local) {
        state.showToast("仅本机服务的对话中可执行更新重启");
        return;
      }
      if (trusted !== true) {
        state.showToast("仅本机实际按键或点击发送可执行更新重启");
        return;
      }
      const result = await bridge.updateCommand({ command: draft, trusted: true, local: true });
      if (result?.ok) {
        setBotDraft(bot.id, "");
        if (result.message) state.showToast(result.message);
      } else {
        state.showToast(result?.message || "未能执行更新重启");
      }
      return;
    }
    if (hasUsableModelNotice(bot)) {
      setPanel("models");
      return;
    }
    onBeforeSend();
    await sendMessage();
  };

  const onPromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 移动端软键盘的 Enter 是换行键，不拦截发送；桌面端保持原发送/换行快捷键
    if (isMobileInput()) return;
    const sendMode = useAppStore.getState().settings.send;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      (sendMode !== "ctrl" || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      void handleSend(e.nativeEvent.isTrusted);
    }
  };

  const previewableFiles = draftFiles
    .map((item, index) => ({
      item,
      index,
      kind: fileKind(item.file),
    }))
    .filter((entry) => entry.kind);

  const openAttachment = (index: number) => {
    const item = draftFiles[index];
    if (!item) return;
    const items: PreviewItem[] = previewableFiles.map(({ item: it, kind }) => ({
      url: fileURL(it.file),
      kind: kind!,
      name: it.file.name,
    }));
    const position = previewableFiles.findIndex((entry) => entry.index === index);
    useAppStore.getState().openViewer(items, Math.max(0, position));
  };

  const pickFiles = () => {
    const input = fileInputRef.current;
    if (!input) return;
    input.accept = "";
    input.value = "";
    input.click();
  };

  const canSend = !((!draft.trim() && !draftFiles.length && !draftDirs.length) || !!bot?.sending);

  return {
    promptRef,
    fileInputRef,
    draft,
    draftFiles,
    draftDirs,
    handleSend,
    onPromptKeyDown,
    openAttachment,
    pickFiles,
    canSend,
  };
}
