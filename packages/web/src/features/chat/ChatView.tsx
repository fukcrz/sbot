import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { useAppStore, currentBot } from "../../store/appStore";
import {
  dayStamp,
  fileKind,
  fileURL,
  formatDateTime,
  hasUsableModelNotice,
} from "../../lib/utils";
import { Avatar } from "../../components/Avatar";
import { Icon, type IconName } from "../../components/Icon";
import { Markdown } from "./Markdown";
import type { Attachment, MessageQuote, MessageView, PreviewItem } from "../../types";

/** 引用时保留在输入区的原文预览上限（字符） */
const QUOTE_PREVIEW_MAX = 200;

function MessageTools({
  onCopy,
  onReply,
}: {
  onCopy: () => void;
  onReply: (() => void) | null;
}) {
  return (
    <div className="tools">
      {onReply && (
        <button className="ib" title="引用回复" onClick={onReply}>
          <Icon name="reply" />
        </button>
      )}
      <button className="ib" title="复制" onClick={onCopy}>
        <Icon name="copy" />
      </button>
    </div>
  );
}

function QuoteBlock({ quote }: { quote: MessageQuote }) {
  return (
    <div className="quote">
      <span className="quoteWho">{quote.role === "user" ? "你" : "Bot"}</span>
      <span className="quoteText">{quote.text}</span>
    </div>
  );
}

function MessageAttachments({
  attachments,
  onOpen,
}: {
  attachments: Attachment[];
  onOpen: (items: PreviewItem[], index: number) => void;
}) {
  const images = attachments.filter((a) => a.kind === "image" && a.url);
  const files = attachments.filter((a) => a.kind !== "image" || !a.url);
  return (
    <>
      {images.length > 0 && (
        <div className={images.length === 1 ? "gallery single" : "gallery"}>
          {images.map((att, index) => (
            <button
              key={att.id || index}
              onClick={() =>
                onOpen(
                  images.map((item) => ({
                    url: item.url,
                    kind: "image",
                    name: item.name,
                  })),
                  index,
                )
              }
            >
              <img src={att.url} alt={att.name || `图片 ${index + 1}`} />
            </button>
          ))}
        </div>
      )}
      {files.map((att, index) =>
        att.kind === "video" && att.url ? (
          <video
            key={att.id || index}
            className="msgMedia"
            controls
            playsInline
            src={att.url}
          />
        ) : att.kind === "audio" && att.url ? (
          <audio
            key={att.id || index}
            className="msgMedia"
            controls
            src={att.url}
          />
        ) : att.kind === "pdf" && att.url ? (
          <button
            key={att.id || index}
            className="row file"
            onClick={() =>
              onOpen([{ url: att.url, kind: "pdf", name: att.name }], 0)
            }
          >
            <Icon name="file-text" />
            <span className="grow">{att.name}</span>
            <Icon name="eye" />
          </button>
        ) : att.url ? (
          <a
            key={att.id || index}
            className="row file"
            href={att.url}
            download={att.name}
          >
            <Icon name="file-text" />
            <span className="grow">{att.name}</span>
            <Icon name="download" />
          </a>
        ) : (
          <span key={att.id || index} className="row file">
            <Icon name="file-text" />
            <span className="grow">{att.name}</span>
          </span>
        ),
      )}
    </>
  );
}

export function ChatView() {
  const bot = useAppStore(currentBot);
  const servers = useAppStore((s) => s.servers);
  const panelPath = useAppStore((s) => s.panelPath);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const openPanel = useAppStore((s) => s.openPanel);
  const setPanel = useAppStore((s) => s.setPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const openModal = useAppStore((s) => s.openModal);
  const openViewer = useAppStore((s) => s.openViewer);
  const showToast = useAppStore((s) => s.showToast);
  const setBotDraft = useAppStore((s) => s.setBotDraft);
  const addBotFiles = useAppStore((s) => s.addBotFiles);
  const removeBotFile = useAppStore((s) => s.removeBotFile);
  const sendMessage = useAppStore((s) => s.sendMessage);
  const setBotQuote = useAppStore((s) => s.setBotQuote);
  const chooseAnswer = useAppStore((s) => s.chooseAnswer);
  const loadMoreMessages = useAppStore((s) => s.loadMoreMessages);

  const logRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nearBottom = useRef(true);
  const dragDepth = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [openToolsId, setOpenToolsId] = useState<string | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const draft = bot?.draft || "";
  const draftFiles = bot?.draftFiles || [];
  const draftQuote = bot?.draftQuote;
  const messages = bot?.messages || [];
  // 已经在跑但还没拿到第一条文字：消息区需要看到 Bot 在等。
  // 末尾已有 Bot 消息时由那条消息自己的头像承担，不再额外挂一个等待头像。
  const lastMessage = messages[messages.length - 1];
  const waiting =
    !!bot &&
    bot.status === "running" &&
    !messages.some((m) => m.streaming) &&
    !(lastMessage && lastMessage.role === "bot");

  useEffect(() => {
    nearBottom.current = true;
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [bot?.id]);

  // Bot 起跑时先只出头像（空文本的流式占位），这一帧不追底部；占位开始出字才滚动
  const avatarOnly =
    !!lastMessage &&
    lastMessage.role === "bot" &&
    !!lastMessage.streaming &&
    !lastMessage.text;
  useEffect(() => {
    const log = logRef.current;
    if (log && nearBottom.current && !avatarOnly) log.scrollTop = log.scrollHeight;
  }, [messages, avatarOnly]);

  useEffect(() => {
    const box = promptRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = box.scrollHeight + "px";
  }, [draft, bot?.id]);

  // 引用某条消息时聚焦输入框，便于直接输入回复
  useEffect(() => {
    if (draftQuote) promptRef.current?.focus();
  }, [draftQuote]);

  useEffect(() => {
    const composer = document.getElementById("composer");
    if (!composer) return;
    const sync = () => {
      document.documentElement.style.setProperty(
        "--composerSpace",
        composer.offsetHeight + "px",
      );
      const log = logRef.current;
      if (log && nearBottom.current) log.scrollTop = log.scrollHeight;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [bot?.id]);

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      [...(e.dataTransfer?.types || [])].includes("Files");
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const out =
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= innerWidth ||
        e.clientY >= innerHeight;
      dragDepth.current = out ? 0 : Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragActive(false);
      const state = useAppStore.getState();
      const target = currentBot(state);
      if (target && e.dataTransfer?.files.length)
        state.addBotFiles(target.id, [...e.dataTransfer.files]);
    };
    document.addEventListener("dragenter", onEnter);
    document.addEventListener("dragover", onOver);
    document.addEventListener("dragleave", onLeave);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragenter", onEnter);
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("dragleave", onLeave);
      document.removeEventListener("drop", onDrop);
    };
  }, []);

  const copyMessage = async (message: MessageView) => {
    const text = message.text || "";
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error("no clipboard");
      showToast("已复制");
    } catch {
      const ta = Object.assign(document.createElement("textarea"), {
        value: text,
      });
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      showToast(ok ? "已复制" : "复制失败，请手动选择文字");
    }
  };

  const quoteMessage = (message: MessageView) => {
    if (!bot || !message.text.trim()) return;
    setBotQuote(bot.id, {
      id: message.id,
      role: message.role === "user" ? "user" : "bot",
      text:
        message.text.length > QUOTE_PREVIEW_MAX
          ? `${message.text.slice(0, QUOTE_PREVIEW_MAX)}…`
          : message.text,
    });
  };

  const toolsFor = (message: MessageView) =>
    message.role === "system"
      ? null
      : {
          onCopy: () => copyMessage(message),
          onReply:
            !message.streaming &&
            !message.id.startsWith("stream:") &&
            message.text.trim()
              ? () => quoteMessage(message)
              : null,
        };

  /** 触屏无 hover：长按约 500ms 展开该条消息的操作，点空白处收起。 */
  const startLongPress = (message: MessageView) => {
    if (message.role === "system" || !message.text.trim()) return;
    longPressed.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressed.current = true;
      setOpenToolsId(message.id);
    }, 500);
  };
  const cancelLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };

  const handleSend = () => {
    if (!bot || bot.sending) return;
    if (!draftFiles.length && !draft.trim()) return;
    if (hasUsableModelNotice(bot)) {
      setPanel("models");
      return;
    }
    nearBottom.current = true;
    void sendMessage();
  };

  const onPromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const sendMode = useAppStore.getState().settings.send;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      (sendMode !== "ctrl" || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      handleSend();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...(e.clipboardData.files || [])];
    if (files.length && bot) {
      e.preventDefault();
      addBotFiles(bot.id, files);
    }
  };

  const previewableFiles = draftFiles
    .map((file, index) => ({ file, index, kind: fileKind(file) }))
    .filter((item) => item.kind);

  const openAttachment = (index: number) => {
    const file = draftFiles[index];
    if (!file) return;
    const items: PreviewItem[] = previewableFiles.map(({ file: f, kind }) => ({
      url: fileURL(f),
      kind: kind!,
      name: f.name,
    }));
    const position = previewableFiles.findIndex((item) => item.index === index);
    openViewer(items, Math.max(0, position));
  };

  return (
    <main>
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
      <div
        id="log"
        ref={logRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current =
            el.scrollHeight - el.clientHeight - el.scrollTop < 60;
        }}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          setOpenToolsId(null);
        }}
      >
        <div id="messages">
          {bot?.hasMore && (
            <button
              type="button"
              className="secondary full loadMoreRow"
              disabled={bot.loadingMore}
              onClick={() => void loadMoreMessages(bot.id)}
            >
              {bot.loadingMore ? "加载中" : "加载更早消息"}
            </button>
          )}
          {!bot ? (
            <div className="empty stack">
              <span>{servers.some((s) => s.online === false) ? "未连接到服务器" : "还没有 Bot"}</span>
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
          ) : messages.length ? (
            <>
              <div className="stamp">{dayStamp(messages[0].time)}</div>
              {messages.map((m, i) => {
                const chat = m.role !== "system";
                const tools = chat ? <MessageTools {...toolsFor(m)!} /> : null;
                // 头像只在 Bot 需要露面时出现在末尾那一条：正在干活，或刚提问在等你回答
                const live =
                  m.role === "bot" &&
                  i === messages.length - 1 &&
                  !!bot &&
                  (bot.status === "running" ||
                    !!(m.question && !m.question.answered));
                return (
                  <article
                    key={m.id || i}
                    data-index={i}
                    className={[
                      m.role === "system"
                        ? "systemNote"
                        : m.role === "user"
                          ? "out"
                          : "in",
                      openToolsId === m.id ? "toolsOpen" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    title={formatDateTime(m.time)}
                    onPointerDown={() => startLongPress(m)}
                    onPointerUp={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    onPointerMove={cancelLongPress}
                  >
                    {m.wake && <div className="wake">{m.wake}</div>}
                    {m.role === "bot" && m.streaming && !m.text ? (
                      // 起跑但还没出字：只出头像，不出空气泡
                      <div className="msgRow avatarOnly">
                        <span className="msgAvatar">
                          <Avatar bot={bot} status={bot.status} />
                        </span>
                      </div>
                    ) : (
                      m.text &&
                      (m.role === "system" ? (
                        <div className="systemNoteBody">
                          <Icon name="info" />
                          <span>{m.text}</span>
                        </div>
                      ) : (
                        <div
                          className={
                            m.role === "bot" && !live
                              ? "msgRow noAvatar"
                              : "msgRow"
                          }
                        >
                          {live && (
                            <span className="msgAvatar">
                              <Avatar bot={bot} status={bot.status} />
                            </span>
                          )}
                          <div className="bubbleRow">
                            <div className="bubble">
                              {m.quote && <QuoteBlock quote={m.quote} />}
                              {m.role === "user" ? (
                                m.text
                              ) : (
                                <Markdown text={m.text} />
                              )}
                            </div>
                            {chat && tools}
                          </div>
                        </div>
                      ))
                    )}
                    {m.attachments && m.attachments.length > 0 && (
                      <MessageAttachments
                        attachments={m.attachments}
                        onOpen={openViewer}
                      />
                    )}
                    {m.question && !m.question.answered && (
                      <div className="question">
                        <div className="line wrap">
                          {m.question.choices.map((choice) => (
                            <button
                              key={choice}
                              className="secondary choice"
                              onClick={() =>
                                void chooseAnswer(bot.id, m.id, choice)
                              }
                            >
                              {choice}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
              {waiting && (
                <div className="msgPending" aria-live="polite">
                  <span className="msgAvatar">
                    <Avatar bot={bot} status={bot.status} />
                  </span>
                </div>
              )}
            </>
          ) : !bot.messagesLoaded ? (
            <div className="empty">加载中</div>
          ) : (
            <div className="empty">还没有消息，发条消息吧</div>
          )}
        </div>
      </div>
      <div id="dropOverlay" hidden={!dragActive}>
        <Icon name="upload" />
        <span>松开添加</span>
      </div>
      <div id="composer" className="chatOnly">
        {bot && hasUsableModelNotice(bot) && (
          <button
            type="button"
            className="composerNotice"
            onClick={() => setPanel("models")}
          >
            <Icon name="cpu" />
            <span className="grow">未配置可用模型，无法回复</span>
            <span>去配置</span>
            <Icon name="chevron-right" />
          </button>
        )}
        {bot && draftQuote && (
          <div className="composerQuote">
            <div className="quote">
              <div className="quoteHead">
                <span className="quoteWho">
                  {draftQuote.role === "user" ? "你" : "Bot"}
                </span>
                <button
                  type="button"
                  className="ib quoteClose"
                  title="取消引用"
                  onClick={() => setBotQuote(bot.id, null)}
                >
                  <Icon name="x" />
                </button>
              </div>
              <span className="quoteText">{draftQuote.text}</span>
            </div>
          </div>
        )}
        <div id="attachmentTray" hidden={!draftFiles.length}>
          {bot &&
            draftFiles.map((f, i) => {
              const kind = fileKind(f);
              const iconName: IconName | null =
                kind === "audio"
                  ? "music"
                  : kind === "pdf"
                    ? "file-text"
                    : kind
                      ? null
                      : "file";
              const thumb =
                kind === "image" ? (
                  <span className="attachmentThumb">
                    <img src={fileURL(f)} alt="" />
                  </span>
                ) : kind === "video" ? (
                  <span className="attachmentThumb">
                    <video
                      src={fileURL(f) + "#t=0.1"}
                      muted
                      playsInline
                      preload="metadata"
                    />
                    <Icon name="play" />
                  </span>
                ) : iconName ? (
                  <Icon name={iconName} />
                ) : null;
              const body = (
                <>
                  {thumb}
                  <span>{f.name}</span>
                </>
              );
              return (
                <span className="attachmentChip" key={i}>
                  {kind ? (
                    <button
                      type="button"
                      className="attachmentOpen"
                      title={f.name}
                      onClick={() => openAttachment(i)}
                    >
                      {body}
                    </button>
                  ) : (
                    <span className="attachmentOpen" title={f.name}>
                      {body}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeBotFile(bot.id, i)}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              );
            })}
        </div>
        <textarea
          rows={1}
          id="prompt"
          aria-label="消息"
          ref={promptRef}
          placeholder={bot ? `给 ${bot.name} 发消息` : ""}
          value={draft}
          onChange={(e) => bot && setBotDraft(bot.id, e.target.value)}
          onKeyDown={onPromptKeyDown}
          onPaste={onPaste}
        />
        <div className="composerTools">
          <button
            className="ib"
            title="添加附件"
            onClick={() => {
              const input = fileInputRef.current;
              if (!input) return;
              input.accept = "";
              input.value = "";
              input.click();
            }}
          >
            <Icon name="plus" />
          </button>
          <span className="composerHint">Enter 发送 · Shift + Enter 换行</span>
          <span className="grow" />
          <button
            className="ib"
            id="send"
            title="发送"
            disabled={
              (!draft.trim() && !draftFiles.length) || !!bot?.sending
            }
            onClick={handleSend}
          >
            <Icon name="arrow-up" />
          </button>
        </div>
      </div>
      <input
        hidden
        type="file"
        id="attachments"
        multiple
        ref={fileInputRef}
        onChange={(e) => {
          if (bot && e.target.files?.length)
            addBotFiles(bot.id, [...e.target.files]);
        }}
      />
    </main>
  );
}
