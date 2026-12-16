import { useEffect } from "react";
import { useAppStore } from "../../store/appStore";
import { allBots, ownerOf } from "../../lib/inherit";
import { Icon } from "../../components/Icon";

export function ContextMenu() {
  const menu = useAppStore((s) => s.contextMenu);
  const closeContextMenu = useAppStore((s) => s.closeContextMenu);
  const selectBot = useAppStore((s) => s.selectBot);
  const openPanel = useAppStore((s) => s.openPanel);
  const openModal = useAppStore((s) => s.openModal);
  const confirmDelete = useAppStore((s) => s.confirmDelete);
  const deleteBot = useAppStore((s) => s.deleteBot);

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
  const bot = allBots(state).find((b) => b.id === menu.botId);
  if (!bot) return null;
  const owner = ownerOf(state, bot.id);

  const doDelete = () => {
    const s = useAppStore.getState();
    const current = allBots(s).find((b) => b.id === menu.botId);
    if (!current) return;
    const children = allBots(s).filter((item) => item.parentId === current.id);
    confirmDelete(
      "删除 Bot？",
      `将删除「${current.name}」${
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
            targetId: owner?.id || ownerOf(useAppStore.getState(), menu.botId)?.id || "",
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
    </div>
  );
}
