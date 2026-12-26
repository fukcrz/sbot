import { useEffect } from "react";
import { useAppStore } from "../../store/appStore";
import { Icon } from "../../components/Icon";

export function ContextMenu() {
  const menu = useAppStore((s) => s.contextMenu);
  const closeContextMenu = useAppStore((s) => s.closeContextMenu);
  const selectBot = useAppStore((s) => s.selectBot);
  const openPanel = useAppStore((s) => s.openPanel);
  const openModal = useAppStore((s) => s.openModal);
  const confirmDelete = useAppStore((s) => s.confirmDelete);
  const deleteBot = useAppStore((s) => s.deleteBot);
  const archiveBot = useAppStore((s) => s.archiveBot);
  const restoreBot = useAppStore((s) => s.restoreBot);

  useEffect(() => {
    if (!menu) return;
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("#contextMenu")) closeContextMenu();
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [menu, closeContextMenu]);

  if (!menu) return null;
  const state = useAppStore.getState();
  const located = state.servers
    .map((server) => ({
      server,
      bot: server.bots.find((b) => b.id === menu.botId),
    }))
    .find((item) => item.bot);
  if (!located?.bot) return null;
  const { server, bot } = located;

  const doDelete = () => {
    const current = useAppStore.getState();
    const target = current.servers
      .flatMap((s) => s.bots)
      .find((b) => b.id === menu.botId);
    if (!target) return;
    const children = current.servers
      .flatMap((s) => s.bots)
      .filter((item) => item.parentId === target.id);
    confirmDelete(
      "删除 Bot？",
      `将删除「${target.name}」${
        children.length
          ? `；其直接继承者「${children.map((item) => item.name).join("、")}」保留当前定义并解除继承`
          : ""
      }。`,
      () => deleteBot(menu.botId),
    );
  };

  return (
    <div
      id="contextMenu"
      style={{
        left: Math.min(menu.x, innerWidth - 190),
        top: Math.min(menu.y, innerHeight - 190),
      }}
    >
      <button
        onClick={() => {
          closeContextMenu();
          selectBot(menu.botId);
        }}
      >
        <Icon name="messages-square" />
        打开对话
      </button>
      {bot.archivedAt ? (
        <>
          <button
            onClick={() => {
              closeContextMenu();
              restoreBot(menu.botId);
            }}
          >
            <Icon name="archive" />
            恢复 Bot
          </button>
          <button
            onClick={() => {
              closeContextMenu();
              selectBot(menu.botId);
              openPanel("home");
            }}
          >
            <Icon name="panel-right" />
            Bot 资料
          </button>
        </>
      ) : (
        <>
          <button
            onClick={() => {
              closeContextMenu();
              selectBot(menu.botId);
              openPanel("home");
            }}
          >
            <Icon name="panel-right" />
            Bot 资料
          </button>
          <button
            onClick={() => {
              closeContextMenu();
              openModal({
                kind: "new-bot",
                targetId: server.id,
                mode: "copy",
                sourceId: menu.botId,
              });
            }}
          >
            <Icon name="copy" />
            复制 Bot
          </button>
          <hr />
          <button
            onClick={() => {
              closeContextMenu();
              confirmDelete("归档 Bot？", `「${bot.name}」将停止定时、协作和对话发送；历史只读保留，恢复后不补跑错过的定时。`, () => archiveBot(menu.botId), "归档", true);
            }}
          >
            <Icon name="archive" />
            归档 Bot
          </button>
          <button
            className="danger"
            onClick={() => {
              closeContextMenu();
              selectBot(menu.botId);
              openPanel("home");
              doDelete();
            }}
          >
            <Icon name="trash-2" />
            删除 Bot
          </button>
        </>
      )}
    </div>
  );
}
