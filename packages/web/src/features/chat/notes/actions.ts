/** 消息批注的跨组件动作：模式切换、面板开关、点摘录/角标/批注条时定位到原文并闪烁批注条 */
import { isTouchLayout } from "../../notes/noteShared";
import { useMessageNotes, type ChatNotesPatch } from "./messageNotesStore";

export function toggleChatNotesPanel(botId: string): void {
  useMessageNotes.getState().togglePanel(botId);
}

export function enterNotesMode(botId: string): void {
  useMessageNotes.getState().setMode(botId, true);
  window.getSelection()?.removeAllRanges();
}

export function exitNotesMode(botId: string): void {
  const st = useMessageNotes.getState();
  if (st.quick) st.cancelQuick();
  st.setMode(botId, false);
  window.getSelection()?.removeAllRanges();
}

export function openNotesPanel(botId: string, noteId?: string | null, fromList = false): void {
  const st = useMessageNotes.getState();
  const patch: ChatNotesPatch = { panelOpen: true };
  if (!fromList) patch.sheet = "half";
  if (noteId) patch.activeId = noteId;
  st.patchBot(botId, patch);
}

export function closeNotesPanel(botId: string): void {
  useMessageNotes.getState().setPanelOpen(botId, false);
}

export interface FocusNoteOptions {
  /** 打开批注列表（点原文高亮、就地批注条、气泡下「N 条批注」入口） */
  openPanel?: boolean;
  /** 从列表卡片点摘录：手机上收起列表回聊天里定位 */
  fromList?: boolean;
}

export function focusChatNote(botId: string, id: string, opts: FocusNoteOptions = {}): void {
  const st = useMessageNotes.getState();
  const cur = st.bots[botId];
  const note = cur?.notes.find((n) => n.id === id);
  if (!note) return;
  const touch = isTouchLayout();
  const patch: ChatNotesPatch = { activeId: id };
  if (opts.openPanel) {
    patch.panelOpen = true;
    if (touch) patch.sheet = "half";
  }
  if (opts.fromList && touch) patch.panelOpen = false;
  st.patchBot(botId, patch);
  requestAnimationFrame(() => scrollToChatNote(note.messageId, id));
}

export function findMarkForNote(noteId: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("#messages mark.mk"))) {
    if ((el.dataset.notes ?? "").split(",").includes(noteId)) return el;
  }
  return null;
}

export function scrollToChatNote(messageId: string, noteId: string): void {
  const log = document.getElementById("log");
  if (!log) return;
  const mark = findMarkForNote(noteId);
  const article =
    mark?.closest<HTMLElement>("article[data-id]") ??
    document.querySelector<HTMLElement>(`#messages article[data-id="${messageId}"]`);
  const target = mark ?? article;
  if (!target) return;
  const lr = log.getBoundingClientRect();
  const tr = target.getBoundingClientRect();
  const top = tr.top - lr.top;
  const want = Math.max(20, lr.height * (isTouchLayout() ? 0.16 : 0.24));
  if (top < want || top > lr.height - want - tr.height) log.scrollTop += top - want;

  const row = document.querySelector<HTMLElement>(`#messages .inote[data-note="${noteId}"]`);
  if (row) {
    row.removeAttribute("data-flash");
    void row.offsetWidth;
    row.setAttribute("data-flash", "");
    window.setTimeout(() => row.removeAttribute("data-flash"), 1800);
  }
}
