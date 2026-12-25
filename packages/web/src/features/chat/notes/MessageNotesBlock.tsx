import { useAppStore } from "../../../store/appStore";
import type { MessageNoteItem } from "../../../types";

/**
 * 已发送气泡里的普通消息批注卡片：每条显示来源作者、原文摘要与意见，点击跳转到来源消息。
 * 与文档批注的 DocQuoteBlock 同一套卡片视觉（.quote 的浅底圆角）；正在拖选文字时不触发跳转。
 */
export function MessageNotesBlock({
  notes,
  botId,
}: {
  notes: MessageNoteItem[];
  botId: string;
}) {
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const jump = (note: MessageNoteItem) => {
    if (!note.messageId) return;
    void jumpToMessage(botId, note.messageId);
  };
  return (
    <div className="msgNotes">
      {notes.map((note, index) => {
        const content = (
          <>
            <span className="msgNoteWho">{note.role === "user" ? "你" : "Bot"}</span>
            {note.excerpt && <span className="msgNoteExcerpt">{note.excerpt}</span>}
            {note.comment && <span className="msgNoteComment">{note.comment}</span>}
          </>
        );
        if (!note.messageId) {
          return (
            <div className="msgNote" key={index}>
              {content}
            </div>
          );
        }
        return (
          <div
            key={index}
            className="msgNote clickable"
            role="button"
            tabIndex={0}
            title="跳转到原消息"
            onClick={(e) => {
              const selection = window.getSelection();
              if (
                selection &&
                !selection.isCollapsed &&
                selection.toString() &&
                selection.anchorNode &&
                e.currentTarget.contains(selection.anchorNode)
              )
                return;
              jump(note);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                jump(note);
              }
            }}
          >
            {content}
          </div>
        );
      })}
    </div>
  );
}
