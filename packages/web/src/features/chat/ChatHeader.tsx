import { useAppStore } from "../../store/appStore";
import { Avatar } from "../../components/Avatar";
import { Icon } from "../../components/Icon";
import type { Bot } from "../../types";
import { sessionTodos } from "../todos/todos";
import { useMessageNotes } from "./notes/messageNotesStore";
import { toggleChatNotesPanel } from "./notes/actions";

export function ChatHeader({ bot }: { bot: Bot | null }) {
  const panelPath = useAppStore((s) => s.panelPath);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const openPanel = useAppStore((s) => s.openPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const openModal = useAppStore((s) => s.openModal);
  const todoCount = useAppStore((s) => {
    const server = s.servers.find((item) => item.id === s.currentServerId);
    return bot ? sessionTodos(s.todos, server?.id ?? "", bot.id).length : 0;
  });
  const notesCount = useMessageNotes((s) =>
    bot ? (s.bots[bot.id]?.notes ?? []).filter((n) => n.status !== "sent").length : 0,
  );
  const notesOpen = useMessageNotes((s) => (bot ? !!s.bots[bot.id]?.panelOpen : false));

  return (
    <header>
      <button
        className="ib"
        id="menu"
        title="打开导航"
        onClick={toggleSidebar}
      >
        <Icon name="panel-left" />
      </button>
      {bot && (
        <button
          id="who"
          onClick={() =>
            panelPath[0] === "home" ? closePanel() : openPanel("home")
          }
        >
          <Avatar bot={bot} status={bot.status} />
          <span className="cut">{bot.name}</span>
        </button>
      )}
      <span className="grow" />
      <button
        className="ib chatOnly notesEntry"
        title="批注"
        aria-label="批注"
        aria-expanded={notesOpen}
        onClick={() => bot && toggleChatNotesPanel(bot.id)}
      >
        <Icon name="pencil" />
        {notesCount > 0 && <span className="notesBadge">{notesCount}</span>}
      </button>
      <button
        className="ib chatOnly todoEntry"
        title="待办"
        aria-label="待办"
        onClick={() => bot && openModal({ kind: "todos" })}
      >
        <Icon name="bookmark" />
        {todoCount > 0 && <span className="todoBadge">{todoCount}</span>}
      </button>
      <button
        className="ib chatOnly"
        title="搜索对话"
        onClick={() => bot && openModal({ kind: "search-chat" })}
      >
        <Icon name="search" />
      </button>
      <button
        className="ib chatOnly"
        title="Bot 资料"
        onClick={() =>
          panelPath[0] === "home" ? closePanel() : openPanel("home")
        }
      >
        <Icon name="panel-right" />
      </button>
    </header>
  );
}
