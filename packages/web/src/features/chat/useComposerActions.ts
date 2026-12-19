import { useEffect, useRef, type KeyboardEvent } from "react";
import { useAppStore } from "../../store/appStore";
import { fileKind, fileURL, hasUsableModelNotice } from "../../lib/utils";
import type { Bot, PreviewItem } from "../../types";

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

  const handleSend = () => {
    if (!bot || bot.sending) return;
    if (!draftFiles.length && !draft.trim()) return;
    if (hasUsableModelNotice(bot)) {
      setPanel("models");
      return;
    }
    onBeforeSend();
    void sendMessage();
  };

  const onPromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const sendMode = useAppStore.getState().settings.send;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      (sendMode !== "ctrl" || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      handleSend();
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

  const canSend = !((!draft.trim() && !draftFiles.length) || !!bot?.sending);

  return {
    promptRef,
    fileInputRef,
    draft,
    draftFiles,
    handleSend,
    onPromptKeyDown,
    openAttachment,
    pickFiles,
    canSend,
  };
}
