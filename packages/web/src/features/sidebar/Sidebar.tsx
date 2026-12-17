import { useRef } from "react";
import { useAppStore, currentServer } from "../../store/appStore";
import { allBots, ownerOf } from "../../lib/inherit";
import { Avatar } from "../../components/Avatar";
import { Icon } from "../../components/Icon";
import { BOT_STATUS_LABEL } from "../../lib/utils";

export function Sidebar() {
  const servers = useAppStore((s) => s.servers);
  const currentServerId = useAppStore((s) => s.currentServerId);
  const collapsed = useAppStore((s) => s.collapsed);
  const filter = useAppStore((s) => s.filter);
  const setFilter = useAppStore((s) => s.setFilter);
  const toggleGroup = useAppStore((s) => s.toggleGroup);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const selectBot = useAppStore((s) => s.selectBot);
  const openModal = useAppStore((s) => s.openModal);
  const openContextMenu = useAppStore((s) => s.openContextMenu);
  const openSettings = useAppStore((s) => s.openSettings);
  const select = useAppStore((s) => currentServer(s));
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const q = filter.toLowerCase().trim();
  const server = servers.find((s) => s.id === currentServerId);

  const openBotMenu = (botId: string, x: number, y: number) => {
    longPressed.current = true;
    setTimeout(() => (longPressed.current = false), 700);
    openContextMenu(botId, x, y);
  };

  return (
    <aside id="sidebar">
      <header>
        <button className="ib" title="收起侧栏" onClick={toggleSidebar}>
          <Icon name="panel-left" />
        </button>
        <button
          className="ib"
          title="新建 Bot"
          onClick={() =>
            openModal({
              kind: "new-bot",
              targetId: server?.id || servers[0].id,
              mode: "blank",
              sourceId: server?.active || "",
            })
          }
        >
          <Icon name="plus" />
        </button>
      </header>
      <label className="filter">
        <Icon name="search" />
        <input
          type="search"
          id="filter"
          placeholder="搜索 Bot"
          aria-label="搜索 Bot"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </label>
      <nav id="roster">
        {servers.map((s) => {
          const shown = s.bots.filter((b) =>
            `${b.name} ${b.role || ""} ${s.name}`.toLowerCase().includes(q),
          );
          if (q && !shown.length) return null;
          const isCollapsed = collapsed.includes(s.id);
          return (
            <section className="serverGroup" key={s.id}>
              <header>
                <button
                  className="serverHeading"
                  onClick={() => toggleGroup(s.id)}
                >
                  <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} />
                  <span>{s.name}</span>
                  <small className="serverStatus">
                    {s.online === false ? "离线" : s.bots.length}
                  </small>
                </button>
                <button
                  type="button"
                  className="ib addServerBot"
                  title={`在${s.name}新建 Bot`}
                  onClick={() =>
                    openModal({
                      kind: "new-bot",
                      targetId: s.id,
                      mode: "blank",
                      sourceId: s.active,
                    })
                  }
                >
                  <Icon name="plus" />
                </button>
              </header>
              <div id={"group-" + s.id} hidden={isCollapsed && !q}>
                {shown.length ? (
                  shown.map((b) => {
                    const m = b.messages.at(-1);
                    const preview = b.draft
                      ? "草稿：" + b.draft
                      : m?.question && !m.answered
                        ? m.question
                        : m?.text ||
                          m?.files?.[0]?.name ||
                          (m?.images ? "[图片]" : b.role || "暂无消息");
                    return (
                      <button
                        key={b.id}
                        className={`row${
                          s.id === currentServerId && b.id === s.active
                            ? " selected"
                            : ""
                        }${b.unread ? " unread" : ""}`}
                        onClick={() => {
                          if (longPressed.current) {
                            longPressed.current = false;
                            return;
                          }
                          selectBot(b.id);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openBotMenu(b.id, e.clientX, e.clientY);
                        }}
                        onTouchStart={(e) => {
                          const touch = e.touches[0];
                          pressTimer.current = setTimeout(
                            () => openBotMenu(b.id, touch.clientX, touch.clientY),
                            500,
                          );
                        }}
                        onTouchEnd={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onTouchMove={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                        onTouchCancel={() => {
                          if (pressTimer.current) clearTimeout(pressTimer.current);
                        }}
                      >
                        <Avatar bot={b} />
                        <span className="grow">
                          <span className="line">
                            <span className="grow">{b.name}</span>
                            <span className={`botState ${b.status}`}>
                              {BOT_STATUS_LABEL[b.status]}
                            </span>
                          </span>
                          <span className="sub">
                            <small>{preview}</small>
                            <time>{m?.time}</time>
                          </span>
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <div className="serverEmpty">暂无 Bot</div>
                )}
              </div>
            </section>
          );
        })}
        {!servers.some((s) =>
          s.bots.some((b) =>
            `${b.name} ${b.role || ""} ${s.name}`
              .toLowerCase()
              .includes(q),
          ),
        ) && <div className="empty">没有匹配的 Bot</div>}
      </nav>
      <button
        className="row account"
        title="设置"
        onClick={openSettings}
      >
        <span className="grow">设置</span>
        <Icon name="settings" />
      </button>
    </aside>
  );
}
