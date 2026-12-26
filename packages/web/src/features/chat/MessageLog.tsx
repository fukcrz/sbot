import {
  useEffect,
  useMemo,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  UIEvent,
} from "react";
import { currentServer, useAppStore } from "../../store/appStore";
import { dayStamp } from "../../lib/utils";
import { Avatar } from "../../components/Avatar";
import { Icon } from "../../components/Icon";
import {
  MessageItem,
  MessageMenu,
  Thinking,
  previewKindOf,
} from "./MessageItem";
import {
  canQuoteMessage,
  useMessageInteractions,
} from "./useMessageInteractions";
import { albumsOf, galleryImagesOf, type AlbumImage, type AlbumInfo } from "./albums";
import { attachmentTodoSource } from "../todos/todos";
import { useMessageNotes, orderNotes, type MessageNoteDraft, type OrderedNote } from "./notes/messageNotesStore";
import { enterNotesMode } from "./notes/actions";
import type {
  Attachment,
  Bot,
  MessageView,
  PreviewItem,
  Server,
} from "../../types";

const EMPTY_NOTE_LIST: MessageNoteDraft[] = [];

export function MessageLog({
  bot,
  servers,
  messages,
  waiting,
  logRef,
  onScroll,
  onReturnToLatest,
}: {
  bot: Bot | null;
  servers: Server[];
  messages: MessageView[];
  waiting: boolean;
  logRef: RefObject<HTMLDivElement | null>;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
  /** 脱离最新窗口时回到最新一页并贴底 */
  onReturnToLatest: () => void;
}) {
  const openModal = useAppStore((s) => s.openModal);
  const openViewer = useAppStore((s) => s.openViewer);
  const chooseAnswer = useAppStore((s) => s.chooseAnswer);
  const showToast = useAppStore((s) => s.showToast);
  const server = useAppStore(currentServer);
  // 服务器列表或当前服务器的 Bot 列表还没拉回来：先按加载态显示，不先闪一下「还没有 Bot」
  const botsPending = !server || (server.online !== false && !server.botsLoaded);
  const canOpenFolder =
    !!server?.local && !!window.sbotDesktop?.showItemInFolder;
  const openFolder = async (path: string) => {
    const ok = await window.sbotDesktop?.showItemInFolder?.(path);
    if (!ok) showToast("文件不存在");
  };
  const albums = albumsOf(messages);
  const botNotes = useMessageNotes((s) => (bot ? s.bots[bot.id]?.notes : undefined)) ?? EMPTY_NOTE_LIST;
  const activeNoteId = useMessageNotes((s) => (bot ? (s.bots[bot.id]?.activeId ?? null) : null));
  const galleryOf = (message: MessageView): AlbumImage[] => {
    const info = albums[messages.indexOf(message)];
    return info?.role === "lead"
      ? info.images
      : galleryImagesOf(message.attachments ?? []).map((att) => ({
          att,
          messageId: message.id,
        }));
  };
  const {
    pressingId,
    menu,
    closeMenu,
    copyMessage,
    quoteMessage,
    quoteFile,
    quoteImage,
    onPressStart,
    onPressMove,
    onPressStop,
    onMessageContextMenu,
  } = useMessageInteractions(bot, galleryOf, server?.id ?? "");

  return (
    <div id="log" ref={logRef} onScroll={onScroll}>
      <div id="messages">
        {bot?.loadingMore && (
          <div className="historyLoading" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>加载中</span>
          </div>
        )}
        {!bot ? (
          botsPending ? (
            <div className="empty">加载中</div>
          ) : (
            <div className="empty stack">
              <span>
                {servers.some((s) => s.online === false)
                  ? "未连接到服务器"
                  : "还没有 Bot"}
              </span>
              <div>
                <button
                  className="primary"
                  onClick={() =>
                    openModal({
                      kind: "new-bot",
                      targetId: servers[0]?.id || "",
                      mode: "blank",
                      sourceId: "",
                    })
                  }
                >
                  <Icon name="plus" />
                  新建 Bot
                </button>
              </div>
            </div>
          )
        ) : messages.length ? (
          <MessageList
            bot={bot}
            serverId={server?.id ?? ""}
            messages={messages}
            albums={albums}
            waiting={waiting}
            pressingId={pressingId}
            onPressStart={onPressStart}
            onPressMove={onPressMove}
            onPressStop={onPressStop}
            onContextMenu={onMessageContextMenu}
            copyMessage={copyMessage}
            quoteMessage={quoteMessage}
            quoteFile={quoteFile}
            openViewerItems={openViewer}
            onChooseAnswer={(messageId, choice) =>
              void chooseAnswer(bot.id, messageId, choice)
            }
            notes={botNotes}
            activeNoteId={activeNoteId}
            canOpenFolder={canOpenFolder}
            onOpenFolder={(path) => void openFolder(path)}
          />
        ) : !bot.messagesLoaded ? (
          <div className="empty">加载中</div>
        ) : (
          <div className="empty">还没有消息，发条消息吧</div>
        )}
        {bot?.hasNewer && (
          <button
            type="button"
            className="secondary full historyNewer"
            disabled={bot.loadingNewer}
            onClick={onReturnToLatest}
          >
            {bot.loadingNewer ? (
              <>
                <span className="spinner" aria-hidden="true" />
                加载中
              </>
            ) : (
              "回到最新消息"
            )}
          </button>
        )}
      </div>
      {menu && (
        <MessageMenu
          key={`${menu.message.id}:${menu.file?.id ?? menu.image?.url ?? ""}`}
          menu={menu}
          serverId={server?.id ?? ""}
          botId={bot?.id ?? ""}
          onCopy={() => void copyMessage(menu.message)}
          onReply={() =>
            menu.image
              ? quoteImage(menu.image)
              : menu.file
                ? quoteFile(menu.message, menu.file)
                : quoteMessage(menu.message)
          }
          onAnnotate={bot ? () => enterNotesMode(bot.id) : undefined}
          canOpenFolder={canOpenFolder}
          onOpenFolder={(path) => void openFolder(path)}
          onPreview={() => {
            const file = menu.file;
            const kind = file && previewKindOf(file);
            if (!file?.url || !kind) return;
            const role = menu.message.role === "user" ? "user" : "bot";
            const source = attachmentTodoSource(
              server?.id ?? "",
              bot?.id ?? "",
              role,
              menu.message.id,
              file,
            );
            openViewer(
              [
                {
                  url: file.url,
                  kind,
                  name: file.name,
                  path: file.path,
                  ...(source ? { source } : {}),
                },
              ],
              0,
            );
          }}
          onDownload={() => {
            const file = menu.file;
            if (!file?.url) return;
            const a = document.createElement("a");
            a.href = file.url;
            a.download = file.name;
            a.click();
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

function MessageList({
  bot,
  serverId,
  messages,
  albums,
  waiting,
  pressingId,
  onPressStart,
  onPressMove,
  onPressStop,
  onContextMenu,
  copyMessage,
  quoteMessage,
  quoteFile,
  openViewerItems,
  onChooseAnswer,
  canOpenFolder,
  onOpenFolder,
  notes,
  activeNoteId,
}: {
  bot: Bot;
  serverId: string;
  messages: MessageView[];
  albums: AlbumInfo[];
  waiting: boolean;
  pressingId: string | null;
  onPressStart: (message: MessageView, e: PointerEvent<HTMLElement>) => void;
  onPressMove: (e: PointerEvent<HTMLElement>) => void;
  onPressStop: () => void;
  onContextMenu: (message: MessageView, e: MouseEvent<HTMLElement>) => void;
  copyMessage: (message: MessageView) => void;
  quoteMessage: (message: MessageView) => void;
  quoteFile: (message: MessageView, att: Attachment) => void;
  openViewerItems: (items: PreviewItem[], index: number) => void;
  onChooseAnswer: (messageId: string, choice: string) => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
  notes: MessageNoteDraft[];
  activeNoteId: string | null;
}) {
  const ordered = useMemo(() => orderNotes(notes, messages), [notes, messages]);
  const byMessage = useMemo(() => {
    const map = new Map<string, OrderedNote[]>();
    for (const n of ordered) {
      const list = map.get(n.messageId);
      if (list) list.push(n);
      else map.set(n.messageId, [n]);
    }
    return map;
  }, [ordered]);
  return (
    <>
      <div className="stamp">{dayStamp(messages[0].time)}</div>
      {messages.map((m, i) => {
        // 头像只在 Bot 需要露面时出现在末尾那一条：正在干活还没出字，或刚提问在等你回答
        const live =
          m.role === "bot" &&
          i === messages.length - 1 &&
          (bot.status === "running" ||
            !!(m.question && !m.question.answered));
        return (
          <MessageItem
            key={m.id || i}
            message={m}
            index={i}
            bot={bot}
            serverId={serverId}
            live={live}
            album={albums[i]}
            thinkingLabel={waitingLabel(messages[messages.length - 1])}
            pressing={pressingId === m.id}
            onPointerDown={(e) => onPressStart(m, e)}
            onPointerUp={onPressStop}
            onPointerCancel={onPressStop}
            onPointerMove={onPressMove}
            onContextMenu={(e) => onContextMenu(m, e)}
            onCopy={() => copyMessage(m)}
            onReply={canQuoteMessage(m) ? () => quoteMessage(m) : null}
            onReplyFile={canQuoteMessage(m) ? (att) => quoteFile(m, att) : null}
            onOpenViewer={openViewerItems}
            onChooseAnswer={onChooseAnswer}
            notes={byMessage.get(m.id)}
            activeNoteId={activeNoteId}
            canOpenFolder={canOpenFolder}
            onOpenFolder={onOpenFolder}
          />
        );
      })}
      {waiting && (
        <PendingReply
          bot={bot}
          label={waitingLabel(messages[messages.length - 1])}
        />
      )}
    </>
  );
}

/** 按真实状态推导等待文案：只取唤醒来源；其他情况用不含动作含义的基础文案 */
function waitingLabel(last: MessageView | undefined): string {
  const wake = last?.role === "system" ? last.wake || last.text : "";
  if (wake.startsWith("定时唤醒")) return "正在处理定时任务";
  if (wake === "启动检查") return "正在做启动检查";
  if (wake.startsWith("来自 ")) return "正在回复消息";
  return "正在琢磨";
}

/** 发出后先短暂出头像（弹入 → 缩小淡出），随后换成动态点与文案，直到第一条文字到达 */
function PendingReply({ bot, label }: { bot: Bot; label: string }) {
  const [phase, setPhase] = useState<"avatar" | "leaving" | "thinking">(
    "avatar",
  );
  useEffect(() => {
    const leave = setTimeout(() => setPhase("leaving"), 800);
    const thinking = setTimeout(() => setPhase("thinking"), 980);
    return () => {
      clearTimeout(leave);
      clearTimeout(thinking);
    };
  }, []);
  if (phase === "thinking")
    return (
      <div className="msgPending">
        <div className="bubble thinkingBubble">
          <Thinking label={label} />
        </div>
      </div>
    );
  return (
    <div className="msgPending">
      <span className={phase === "leaving" ? "msgAvatar leaving" : "msgAvatar"}>
        <Avatar bot={bot} status={bot.status} />
      </span>
    </div>
  );
}
