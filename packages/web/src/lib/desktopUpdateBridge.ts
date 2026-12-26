import { currentServer, useAppStore } from "../store/appStore";
import { useMessageNotes } from "../features/chat/notes/messageNotesStore";
import { useDocNotes } from "../features/viewer/docNotes";

/**
 * 桌面壳更新桥：
 * - 只在本机 Electron 窗口存在 `window.sbotDesktop` 时生效；
 * - 响应主进程发起的草稿/本机活跃 Bot 查询（只回忙闲与 id，不上传草稿内容）；
 * - 把主进程返回的命令/核验结果用现有 toast 反馈。
 */
export function computeDesktopDraftState(): { hasDraft: boolean; localBotId: string | null } {
  const app = useAppStore.getState();
  let hasDraft = false;
  for (const server of app.servers) {
    for (const bot of server.bots) {
      if (
        (bot.draft || "").trim() ||
        (bot.draftFiles?.length ?? 0) > 0 ||
        (bot.draftDirs?.length ?? 0) > 0 ||
        bot.draftQuote ||
        bot.sending ||
        bot.uploading
      ) {
        hasDraft = true;
      }
    }
  }

  const notes = useMessageNotes.getState();
  if (
    notes.sending ||
    notes.quick ||
    notes.editing ||
    Object.values(notes.drafts).some((list) => list.length > 0) ||
    Object.values(notes.reply).some((text) => (text || "").trim().length > 0) ||
    Object.values(notes.files).some((list) => list.length > 0) ||
    Object.values(notes.dirs).some((list) => list.length > 0)
  ) {
    hasDraft = true;
  }

  const doc = useDocNotes.getState();
  if (
    doc.pending ||
    doc.quick ||
    doc.stashedPending ||
    doc.editing ||
    Object.values(doc.notes).some((list) => list.some((item) => item.status !== "sent")) ||
    Object.values(doc.reply).some((text) => (text || "").trim().length > 0)
  ) {
    hasDraft = true;
  }

  const server = currentServer(app);
  const local = !!server?.local;
  return { hasDraft, localBotId: local && server?.active ? server.active : null };
}

export function installDesktopUpdateBridge(): void {
  const bridge = window.sbotDesktop;
  if (!bridge) return;
  bridge.onUpdateCommandResult?.((result) => {
    if (result?.message) useAppStore.getState().showToast(result.message);
  });
  bridge.onUpdateResult?.((result) => {
    if (result?.message) useAppStore.getState().showToast(result.message);
  });
  bridge.onDraftStateQuery?.((queryId) => {
    const state = computeDesktopDraftState();
    bridge.replyDraftState?.(queryId, state);
  });
}
