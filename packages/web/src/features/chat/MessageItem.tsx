import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { Markdown } from "./Markdown";
import { formatDateTime, isTextFileName, plainText } from "../../lib/utils";
import type {
  Attachment,
  Bot,
  MessageQuote,
  MessageView,
  PreviewItem,
} from "../../types";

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
      <div className="quoteHead">
        <span className="quoteWho">
          {quote.role === "user" ? "你" : "Bot"}
        </span>
      </div>
      {quote.text && <span className="quoteText">{quote.text}</span>}
      {quote.attachments?.map((att, index) => (
        <span className="quoteFile" key={index}>
          <Icon name="file-text" />
          <span className="quoteFileName">{att.name}</span>
        </span>
      ))}
    </div>
  );
}

function FileFolderAction({
  path,
  canOpenFolder,
  onOpenFolder,
}: {
  path: string;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
}) {
  if (!canOpenFolder || !path) return null;
  return (
    <button
      type="button"
      className="ib fileAction"
      title="打开所在目录"
      aria-label="打开所在目录"
      onClick={() => onOpenFolder(path)}
    >
      <Icon name="folder-open" />
    </button>
  );
}

function MessageAttachments({
  attachments,
  onOpen,
  canOpenFolder,
  onOpenFolder,
}: {
  attachments: Attachment[];
  onOpen: (items: PreviewItem[], index: number) => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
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
          <div key={att.id || index} className="row file">
            <button
              type="button"
              className="fileOpen"
              onClick={() =>
                onOpen([{ url: att.url, kind: "pdf", name: att.name }], 0)
              }
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </button>
            <FileFolderAction
              path={att.path}
              canOpenFolder={canOpenFolder}
              onOpenFolder={onOpenFolder}
            />
            <button
              type="button"
              className="ib fileAction"
              title="预览"
              aria-label="预览"
              onClick={() =>
                onOpen([{ url: att.url!, kind: "pdf", name: att.name }], 0)
              }
            >
              <Icon name="eye" />
            </button>
          </div>
        ) : att.url && (att.kind === "text" || isTextFileName(att.name || "")) ? (
          <div key={att.id || index} className="row file">
            <button
              type="button"
              className="fileOpen"
              onClick={() =>
                onOpen([{ url: att.url!, kind: "text", name: att.name }], 0)
              }
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </button>
            <FileFolderAction
              path={att.path}
              canOpenFolder={canOpenFolder}
              onOpenFolder={onOpenFolder}
            />
            <button
              type="button"
              className="ib fileAction"
              title="预览"
              aria-label="预览"
              onClick={() =>
                onOpen([{ url: att.url!, kind: "text", name: att.name }], 0)
              }
            >
              <Icon name="eye" />
            </button>
          </div>
        ) : att.url ? (
          <div key={att.id || index} className="row file">
            <a
              className="fileOpen"
              href={att.url}
              download={att.name}
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </a>
            <FileFolderAction
              path={att.path}
              canOpenFolder={canOpenFolder}
              onOpenFolder={onOpenFolder}
            />
            <a
              className="ib fileAction"
              href={att.url}
              download={att.name}
              title="下载"
              aria-label="下载"
            >
              <Icon name="download" />
            </a>
          </div>
        ) : (
          <div key={att.id || index} className="row file">
            <span className="fileOpen">
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </span>
            <FileFolderAction
              path={att.path}
              canOpenFolder={canOpenFolder}
              onOpenFolder={onOpenFolder}
            />
          </div>
        ),
      )}
    </>
  );
}

/** 等待文案：先只出三点，稍后按真实状态出文案；基础文案等太久时换成长时间等待提示 */
export function Thinking({ label = "正在琢磨" }: { label?: string }) {
  const [showText, setShowText] = useState(false);
  const [longWait, setLongWait] = useState(false);
  useEffect(() => {
    const show = setTimeout(() => setShowText(true), 700);
    const slow = setTimeout(() => setLongWait(true), 12000);
    return () => {
      clearTimeout(show);
      clearTimeout(slow);
    };
  }, []);
  const text = longWait && label === "正在琢磨" ? "还在处理中" : label;
  return (
    <div className="thinking" aria-live="polite">
      <span className="thinkingDots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {showText && (
        <span className="thinkingText" key={text}>
          {text}
        </span>
      )}
    </div>
  );
}

function WakeNote({ wake, text }: { wake: string; text: string }) {
  const [open, setOpen] = useState(false);
  const icon: IconName = wake.startsWith("定时唤醒")
    ? "calendar-clock"
    : wake === "心跳"
      ? "activity"
      : wake === "启动检查"
        ? "history"
        : "bell";
  const label =
    wake === "心跳" ? "心跳唤醒" : wake;
  return (
    <div className="wakeNote">
      <button
        type="button"
        className="wakeChip"
        aria-expanded={text ? open : undefined}
        disabled={!text}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={icon} />
        <span>{label}</span>
        {text && <Icon name={open ? "chevron-down" : "chevron-right"} />}
      </button>
      {open && text && <div className="wakeText">{text}</div>}
    </div>
  );
}

/** 来自其他 Bot 的消息：默认单行预览，全文在浮层里展开，浮层不占消息流高度 */
function PeerMessage({ wake, text }: { wake: string; text: string }) {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const pop = popRef.current;
    if (!open || !pop) return;
    // 浮层贴着预览行摆放：下方放不下就翻到上方，宽度不超出视口
    const place = () => {
      const row = rowRef.current;
      if (!row) return;
      const rect = row.getBoundingClientRect();
      const margin = 12;
      const gap = 6;
      pop.style.width = `${Math.min(Math.max(rect.width, 320), window.innerWidth - margin * 2)}px`;
      const below = window.innerHeight - rect.bottom - gap - margin;
      const above = rect.top - gap - margin;
      pop.style.maxHeight = `${Math.max(120, Math.min(480, Math.max(below, above)))}px`;
      const up = pop.offsetHeight > below && above > below;
      pop.style.top = up
        ? `${Math.max(margin, rect.top - gap - pop.offsetHeight)}px`
        : `${rect.bottom + gap}px`;
      pop.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - pop.offsetWidth - margin))}px`;
    };
    const close = () => pop.hidePopover();
    // 浮层位置固定，列表滚动或窗口变化时直接收起，避免与预览行错位；浮层自身滚动不算
    const onScroll = (e: Event) => {
      if (e.target === pop || pop.contains(e.target as Node)) return;
      close();
    };
    pop.showPopover();
    place();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      if (pop.matches(":popover-open")) pop.hidePopover();
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        ref={rowRef}
        className="peerRow"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="messages-square" />
        <span className="peerWho">{wake}</span>
        <span className="peerPreview">{plainText(text)}</span>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
      </button>
      {open && (
        <div
          ref={popRef}
          className="peerPop"
          popover="auto"
          onToggle={(e) => setOpen(e.newState === "open")}
        >
          <div className="peerHead">
            <Icon name="messages-square" />
            <span>{wake}</span>
          </div>
          <Markdown text={text} />
        </div>
      )}
    </>
  );
}

export interface MessageItemProps {
  message: MessageView;
  index: number;
  bot: Bot;
  /** 这一条是末尾消息，Bot 正在运行或刚提问等待回答时由它挂头像 */
  live: boolean;
  /** 等待出字时的状态文案，按真实状态推导 */
  thinkingLabel: string;
  toolsOpen: boolean;
  onPointerDown: () => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerMove: () => void;
  onCopy: () => void;
  onReply: (() => void) | null;
  onOpenViewer: (items: PreviewItem[], index: number) => void;
  onChooseAnswer: (messageId: string, choice: string) => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
}

export function MessageItem({
  message: m,
  index,
  bot,
  live,
  thinkingLabel,
  toolsOpen,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onPointerMove,
  onCopy,
  onReply,
  onOpenViewer,
  onChooseAnswer,
  canOpenFolder,
  onOpenFolder,
}: MessageItemProps) {
  const chat = m.role !== "system";
  const wake = m.wake || "";
  const wakeInput = m.role === "system" && !!wake;
  const peerWake =
    wake || (m.peer ? (m.peer.direction === "in" ? `来自 ${m.peer.name} 的消息` : `回复 ${m.peer.name}`) : "");
  const peerMessage = m.role === "bot" && !!peerWake;
  const pendingQuestion =
    m.role === "bot" && live && !!m.question && !m.question.answered && !m.question.expired;
  const tools: ReactNode = chat ? (
    <MessageTools onCopy={onCopy} onReply={onReply} />
  ) : null;
  const hasTextBubble = chat && !!m.text;

  return (
    <article
      data-index={index}
      className={[
        m.role === "system"
          ? "systemNote"
          : m.role === "user"
            ? "out"
            : "in",
        toolsOpen ? "toolsOpen" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={formatDateTime(m.time)}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerMove={onPointerMove}
    >
      {m.wake && !wakeInput && !peerMessage && <div className="wake">{m.wake}</div>}
      {wakeInput ? (
        <WakeNote wake={wake} text={m.text} />
      ) : m.role === "bot" && m.streaming && !m.text ? (
        // 起跑但还没出字：用 Bot 气泡的样式装动态点与状态字
        <div className="msgRow">
          <div className="bubbleRow">
            <div className="bubble thinkingBubble">
              <Thinking label={thinkingLabel} />
            </div>
          </div>
        </div>
      ) : (
        m.text &&
        (m.role === "system" ? (
          <div className="systemNoteBody">
            <Icon name="info" />
            <span>{m.text}</span>
          </div>
        ) : (
          <>
            {pendingQuestion && (
              <div className="msgAvatarSolo">
                <span className="msgAvatar">
                  <Avatar bot={bot} status={bot.status} />
                </span>
              </div>
            )}
            <div className="msgRow">
              <div className="bubbleRow">
                {peerMessage ? (
                  <PeerMessage wake={peerWake} text={m.text} />
                ) : (
                  <div className="bubble">
                    {m.quote && <QuoteBlock quote={m.quote} />}
                    {m.role === "user" ? m.text : <Markdown text={m.text} />}
                  </div>
                )}
                {chat && tools}
              </div>
            </div>
            {m.truncated && (
              <div className="truncatedNote">输出被截断，内容不完整</div>
            )}
          </>
        ))
      )}
      {m.attachments && m.attachments.length > 0 && (
        <div className="attachBlock">
          <MessageAttachments
            attachments={m.attachments}
            onOpen={onOpenViewer}
            canOpenFolder={canOpenFolder}
            onOpenFolder={onOpenFolder}
          />
          {!hasTextBubble && tools}
        </div>
      )}
      {m.question && !m.question.answered && (
        <div className="question">
          <div className="line wrap">
            {m.question.choices.map((choice) => (
              <button
                key={choice}
                className="secondary choice"
                disabled={m.question?.expired}
                onClick={() => onChooseAnswer(m.id, choice)}
              >
                {choice}
              </button>
            ))}
          </div>
          {m.question.expired && <div className="expiredNote">已超时未回答</div>}
        </div>
      )}
    </article>
  );
}
