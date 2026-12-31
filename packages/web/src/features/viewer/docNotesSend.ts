/**
 * 文档批注的发送动作（列表面板与底部「发送」共用）：
 * sendDocNotes 把待发（草稿 + 上次失败）+ 整体回复合成一条 docQuote 消息；
 * list 为空时整体回复单独针对整份文档发送（docQuote.items = []）。
 * 发送前同步置「发送中」（条目 sending / 整体回复 replySending），连点不会重复提交；
 * 发送成功后关闭文档查看器回到聊天（失败保留查看器、草稿与错误可重试）。
 */
import { useAppStore } from "../../store/appStore";
import type { PreviewItem } from "../../types";
import { NOTES_SEND_MAX } from "../notes/noteShared";
import { useDocNotes, type DocNoteView } from "./docNotes";

const toast = (msg: string) => useAppStore.getState().showToast(msg);

export type DocNotesSendResult = "sent" | "failed" | "skipped";

export async function sendDocNotes(
  botId: string,
  docKey: string,
  item: PreviewItem,
  list: DocNoteView[],
): Promise<DocNotesSendResult> {
  const store = useDocNotes.getState();
  const all = store.notes[docKey] ?? [];
  if (store.replySending || all.some((note) => note.status === "sending")) return "skipped";
  const text = (store.reply[docKey] ?? "").trim();
  if (!list.length && !text) return "skipped";
  if (list.length > NOTES_SEND_MAX) {
    toast(`一次最多发送 ${NOTES_SEND_MAX} 条`);
    return "skipped";
  }
  const ids = list.map((note) => note.id);
  if (ids.length) useDocNotes.getState().setStatus(docKey, ids, "sending");
  else useDocNotes.getState().setReplySending(true);
  try {
    const messageId = await useAppStore.getState().sendDocQuote(
      botId,
      {
        path: item.document ? "" : item.path || "",
        name: item.name || "文档",
        items: list.map((note) => ({ excerpt: note.excerpt, comment: note.comment })),
        ...(item.document && item.source?.messageId ? { messageId: item.source.messageId } : {}),
      },
      text || undefined,
    );
    if (ids.length) useDocNotes.getState().setStatus(docKey, ids, "sent", messageId);
    if ((useDocNotes.getState().reply[docKey] ?? "").trim() === text) {
      useDocNotes.getState().setReply(docKey, "");
      useDocNotes.getState().setReplyOpen(docKey, false);
    }
    toast("已发送");
    // 任一发送入口成功后都直接关闭文档查看器回到聊天（桌面/手机一致）；失败保留查看器与草稿
    useDocNotes.getState().closePanel();
    useAppStore.getState().closeViewer();
    return "sent";
  } catch {
    if (ids.length) useDocNotes.getState().setStatus(docKey, ids, "failed");
    toast("发送失败");
    return "failed";
  } finally {
    useDocNotes.getState().setReplySending(false);
  }
}

/** 只发整体回复：不选文、不带批注条目，单独针对整份文档发一条（草稿保留） */
export async function sendDocReplyOnly(
  botId: string,
  docKey: string,
  item: PreviewItem,
): Promise<DocNotesSendResult> {
  const store = useDocNotes.getState();
  const all = store.notes[docKey] ?? [];
  if (store.replySending || all.some((note) => note.status === "sending")) return "skipped";
  const text = (store.reply[docKey] ?? "").trim();
  if (!text) return "skipped";
  useDocNotes.getState().setReplySending(true);
  try {
    await useAppStore.getState().sendDocQuote(
      botId,
      {
        path: item.document ? "" : item.path || "",
        name: item.name || "文档",
        items: [],
        ...(item.document && item.source?.messageId ? { messageId: item.source.messageId } : {}),
      },
      text,
    );
    if ((useDocNotes.getState().reply[docKey] ?? "").trim() === text) {
      useDocNotes.getState().setReply(docKey, "");
      useDocNotes.getState().setReplyOpen(docKey, false);
    }
    toast("已发送");
    useDocNotes.getState().closePanel();
    useAppStore.getState().closeViewer();
    return "sent";
  } catch {
    toast("发送失败");
    return "failed";
  } finally {
    useDocNotes.getState().setReplySending(false);
  }
}
