import { useAppStore } from "../../store/appStore";
import { Avatar } from "../../components/Avatar";
import { Icon } from "../../components/Icon";
import type { Bot } from "../../types";

export function ChatHeader({ bot }: { bot: Bot | null }) {
  const panelPath = useAppStore((s) => s.panelPath);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const openPanel = useAppStore((s) => s.openPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const openModal = useAppStore((s) => s.openModal);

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
