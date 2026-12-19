import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { Markdown } from "./Markdown";
import { formatDateTime } from "../../lib/utils";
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

const THINKING_TEXTS = [
  "正在琢磨",
  "正在思考",
  "正在理清思路",
  "正在组织语言",
  "正在翻阅资料",
  "正在动手处理",
];

/** 等待文案：先只出三点，稍后再出现文案并随时间轮换 */
export function Thinking() {
  const [showText, setShowText] = useState(false);
  const [textIndex, setTextIndex] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setShowText(true), 700);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!showText) return;
    const timer = setInterval(
      () => setTextIndex((i) => (i + 1) % THINKING_TEXTS.length),
      5000,
    );
    return () => clearInterval(timer);
  }, [showText]);
  return (
    <div className="thinking" aria-live="polite">
      <span className="thinkingDots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {showText && (
        <span className="thinkingText" key={textIndex}>
          {THINKING_TEXTS[textIndex]}
        </span>
      )}
    </div>
  );
}

export interface MessageItemProps {
  message: MessageView;
  index: number;
  bot: Bot;
  /** 这一条是末尾消息，Bot 正在运行或刚提问等待回答时由它挂头像 */
  live: boolean;
  toolsOpen: boolean;
  onPointerDown: () => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerMove: () => void;
  onCopy: () => void;
  onReply: (() => void) | null;
  onOpenViewer: (items: PreviewItem[], index: number) => void;
  onChooseAnswer: (messageId: string, choice: string) => void;
}

export function MessageItem({
  message: m,
  index,
  bot,
  live,
  toolsOpen,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onPointerMove,
  onCopy,
  onReply,
  onOpenViewer,
  onChooseAnswer,
}: MessageItemProps) {
  const chat = m.role !== "system";
  const pendingQuestion =
    m.role === "bot" && live && !!m.question && !m.question.answered;
  const tools: ReactNode = chat ? (
    <MessageTools onCopy={onCopy} onReply={onReply} />
  ) : null;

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
      {m.wake && <div className="wake">{m.wake}</div>}
      {m.role === "bot" && m.streaming && !m.text ? (
        // 起跑但还没出字：用 Bot 气泡的样式装动态点与状态字
        <div className="msgRow">
          <div className="bubbleRow">
            <div className="bubble">
              <Thinking />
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
                <div className="bubble">
                  {m.quote && <QuoteBlock quote={m.quote} />}
                  {m.role === "user" ? m.text : <Markdown text={m.text} />}
                </div>
                {chat && tools}
              </div>
            </div>
          </>
        ))
      )}
      {m.attachments && m.attachments.length > 0 && (
        <MessageAttachments attachments={m.attachments} onOpen={onOpenViewer} />
      )}
      {m.question && !m.question.answered && (
        <div className="question">
          <div className="line wrap">
            {m.question.choices.map((choice) => (
              <button
                key={choice}
                className="secondary choice"
                onClick={() => onChooseAnswer(m.id, choice)}
              >
                {choice}
              </button>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}
