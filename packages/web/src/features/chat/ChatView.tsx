import { useAppStore, currentBot } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { ChatHeader } from "./ChatHeader";
import { ChatComposer } from "./ChatComposer";
import { MessageLog } from "./MessageLog";
import { useChatScroll, useFileIntake } from "./useChatUi";
import { useMessageNotes } from "./notes/messageNotesStore";
import { ChatNotesLayer } from "./notes/ChatNotesLayer";
import { exitNotesMode, openNotesPanel } from "./notes/actions";

export function ChatView() {
  const bot = useAppStore(currentBot) ?? null;
  const servers = useAppStore((s) => s.servers);
  const messages = bot?.messages || [];
  // 已经在跑但还没拿到第一条文字：消息区需要看到 Bot 在等。
  // 末尾已有 Bot 消息时由那条消息自己的头像承担，不再额外挂一个等待头像。
  // 看搜索跳转得到的历史窗口时不挂等待头像：正在跑的回复属于最新窗口。
  const lastMessage = messages[messages.length - 1];
  const waiting =
    !!bot &&
    !bot.hasNewer &&
    bot.status === "running" &&
    !messages.some((m) => m.streaming) &&
    !(lastMessage && lastMessage.role === "bot");
  const { logRef, onScroll, follow, atBottom, hasNew, scrollToBottom } =
    useChatScroll(bot, messages, lastMessage, waiting);
  const returnToLatest = useAppStore((s) => s.returnToLatest);
  const restoreBot = useAppStore((s) => s.restoreBot);
  const dragActive = useFileIntake(bot?.archivedAt ? null : bot);
  const backToLatest = () => {
    if (!bot) return;
    follow();
    if (bot.hasNewer) void returnToLatest(bot.id);
    else scrollToBottom();
  };
  const botId = bot?.id;
  const notesMode = useMessageNotes((s) => (botId ? (s.bots[botId]?.mode ?? false) : false));
  const selBlocked = useMessageNotes((s) => (botId ? (s.bots[botId]?.selBlocked ?? false) : false));
  const pendingNotes = useMessageNotes((s) =>
    botId ? (s.bots[botId]?.notes ?? []).filter((n) => n.status !== "sent").length : 0,
  );
  const notesPanelOpen = useMessageNotes((s) => (botId ? (s.bots[botId]?.panelOpen ?? false) : false));
  const quickOpen = useMessageNotes((s) => !!s.quick && s.quick.botId === botId);
  // 底部入口：有草稿且没在看列表/写意见时出现（只是入口，不自动展开列表）
  const showDock = !!bot && pendingNotes > 0 && !notesPanelOpen && !quickOpen;

  return (
    <main className={notesMode ? "notes-mode" : undefined}>
      <ChatHeader bot={bot} />
      {bot && notesMode && (
        <div className="notesModeBar" role="status">
          <Icon name="pencil" />
          <span className="notesModeText grow">
            {selBlocked
              ? "这里放不下入口，滚动后再选"
              : "批注模式 · 选字后点「批注」，可连续选"}
          </span>
          <button type="button" className="secondary" onClick={() => exitNotesMode(bot.id)}>
            退出
          </button>
        </div>
      )}
      <MessageLog
        bot={bot}
        servers={servers}
        messages={messages}
        waiting={waiting}
        logRef={logRef}
        onScroll={onScroll}
        onReturnToLatest={backToLatest}
      />
      {bot && !atBottom && messages.length > 0 && (
        <div className="jumpWrap">
          <button
            type="button"
            className="ib jumpBottom"
            title={bot.hasNewer ? "回到最新" : "回到底部"}
            aria-label={bot.hasNewer ? "回到最新" : "回到底部"}
            onClick={backToLatest}
          >
            <Icon name="arrow-down" />
            {hasNew && <span className="jumpDot" aria-hidden="true" />}
          </button>
        </div>
      )}
      <div id="dropOverlay" hidden={!dragActive}>
        <Icon name="upload" />
        <span>{bot ? `松开添加到 ${bot.name}` : "松开添加"}</span>
      </div>
      {bot && showDock && (
        <div className="notesDock" id="notesDock">
          <span className="notesDockSum">{`已写 ${pendingNotes} 条批注`}</span>
          <button type="button" className="primary" onClick={() => openNotesPanel(bot.id)}>
            查看并发送
          </button>
        </div>
      )}
      {bot?.archivedAt ? (
        <div id="archivedBar" className="archivedBar">
          <span className="grow">{bot.inheritPending ? "已归档 · 历史只读 · 继承有更新" : "已归档 · 历史只读"}</span>
          <button type="button" className="secondary" onClick={() => void restoreBot(bot.id)}>
            恢复 Bot
          </button>
        </div>
      ) : (
        <ChatComposer bot={bot} onBeforeSend={follow} />
      )}
      {bot && (
        <ChatNotesLayer
          bot={bot}
          onSent={() => {
            follow();
            if (bot.hasNewer) void returnToLatest(bot.id);
            else scrollToBottom();
          }}
        />
      )}
    </main>
  );
}
