import { useAppStore, currentBot } from "../../store/appStore";
import { Icon } from "../../components/Icon";
import { ChatHeader } from "./ChatHeader";
import { ChatComposer } from "./ChatComposer";
import { MessageLog } from "./MessageLog";
import { useChatScroll, useFileIntake } from "./useChatUi";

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

  return (
    <main>
      <ChatHeader bot={bot} />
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
    </main>
  );
}
