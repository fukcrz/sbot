import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useAppStore } from "../../store/appStore";
import { Icon, type IconName } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { ActionMenu } from "../../components/ActionMenu";
import { ImageMenuItems } from "../../components/ImageMenu";
import { Markdown } from "./Markdown";
import { formatDateTime, isTextFileName, plainText } from "../../lib/utils";
import { galleryImagesOf, type MessageMenuState } from "./useMessageInteractions";
import type {
  Attachment,
  Bot,
  DocQuote,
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

/** 能直接预览的文件类型：PDF 与文本类 */
export function previewKindOf(att: Attachment): "pdf" | "text" | null {
  if (!att.url) return null;
  if (att.kind === "pdf") return "pdf";
  if (att.kind === "text" || isTextFileName(att.name || "")) return "text";
  return null;
}

/** 文件行的菜单项：引用回复、打开所在目录与预览/下载 */
function FileMenuItems({
  file,
  canReply,
  onReply,
  canOpenFolder,
  onOpenFolder,
  onPreview,
  onDownload,
}: {
  file: Attachment;
  canReply: boolean;
  onReply: () => void;
  canOpenFolder: boolean;
  onOpenFolder: () => void;
  onPreview: () => void;
  onDownload: () => void;
}) {
  const kind = previewKindOf(file);
  return (
    <>
      {canReply && (
        <button type="button" onClick={onReply}>
          <Icon name="reply" />
          <span>引用回复</span>
        </button>
      )}
      {canOpenFolder && !!file.path && (
        <button type="button" onClick={onOpenFolder}>
          <Icon name="folder-open" />
          <span>打开所在目录</span>
        </button>
      )}
      {kind ? (
        <button type="button" onClick={onPreview}>
          <Icon name="eye" />
          <span>预览</span>
        </button>
      ) : file.url ? (
        <button type="button" onClick={onDownload}>
          <Icon name="download" />
          <span>下载</span>
        </button>
      ) : null}
    </>
  );
}

/** 消息操作浮层：移动端长按与桌面右键共用同一份菜单 */
export function MessageMenu({
  menu,
  onCopy,
  onReply,
  canOpenFolder,
  onOpenFolder,
  onPreview,
  onDownload,
  onClose,
}: {
  menu: MessageMenuState;
  onCopy: () => void;
  onReply: () => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
  onPreview: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  return (
    <ActionMenu
      anchor={menu.anchor}
      label="消息操作"
      bounds="chat"
      className="msgMenu"
      onClose={onClose}
    >
      {menu.image ? (
        <ImageMenuItems image={menu.image} onDone={onClose} />
      ) : menu.file ? (
        <FileMenuItems
          file={menu.file}
          canReply={menu.canReply}
          onReply={() => {
            onReply();
            onClose();
          }}
          canOpenFolder={canOpenFolder}
          onOpenFolder={() => {
            onOpenFolder(menu.file!.path);
            onClose();
          }}
          onPreview={() => {
            onPreview();
            onClose();
          }}
          onDownload={() => {
            onDownload();
            onClose();
          }}
        />
      ) : (
        <>
          <button
            type="button"
            onClick={() => {
              onCopy();
              onClose();
            }}
          >
            <Icon name="copy" />
            <span>复制</span>
          </button>
          {menu.canReply && (
            <button
              type="button"
              onClick={() => {
                onReply();
                onClose();
              }}
            >
              <Icon name="reply" />
              <span>引用回复</span>
            </button>
          )}
        </>
      )}
    </ActionMenu>
  );
}

/** 文档批注消息气泡：文件名 + 每条批注的原文与评论（纯展示） */
function DocQuoteBlock({ docQuote }: { docQuote: DocQuote }) {
  return (
    <div className="docQuote">
      <span className="quoteFile">
        <Icon name="file-text" />
        <span className="quoteFileName">{docQuote.name}</span>
      </span>
      {docQuote.items.map((item, index) => (
        <div className="docQuoteItem" key={index}>
          {item.excerpt && <span className="quoteText">{item.excerpt}</span>}
          {item.comment && <span className="docQuoteComment">{item.comment}</span>}
        </div>
      ))}
    </div>
  );
}

function QuoteBlock({ quote, botId }: { quote: MessageQuote; botId: string }) {
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const content = (
    <>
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
    </>
  );
  // 旧数据可能只有文本快照没有原消息 id，此时保持纯展示
  const targetId = quote.id;
  if (!targetId) return <div className="quote">{content}</div>;
  const jump = () => void jumpToMessage(botId, targetId);
  return (
    <div
      className="quote clickable"
      role="button"
      tabIndex={0}
      title="跳转到原消息"
      onClick={(e) => {
        // 正在卡片内拖选文字时不触发跳转
        const selection = window.getSelection();
        if (
          selection &&
          !selection.isCollapsed &&
          selection.toString() &&
          selection.anchorNode &&
          e.currentTarget.contains(selection.anchorNode)
        )
          return;
        jump();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          jump();
        }
      }}
    >
      {content}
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
  onReplyFile,
}: {
  attachments: Attachment[];
  onOpen: (items: PreviewItem[], index: number) => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
  onReplyFile: ((att: Attachment) => void) | null;
}) {
  const images = galleryImagesOf(attachments);
  const files = attachments
    .map((att, index) => ({ att, index }))
    .filter(({ att }) => att.kind !== "image" || !att.url);
  return (
    <>
      {images.length > 0 && (
        <div className={images.length === 1 ? "gallery single" : "gallery"}>
          {images.map((att, index) => (
            <button
              key={att.id || index}
              data-image-index={index}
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
      {files.map(({ att, index }) =>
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
          <div key={att.id || index} className="row file" data-file-index={index}>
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
            {onReplyFile && (
              <button
                type="button"
                className="ib fileAction"
                title="引用回复"
                aria-label="引用回复"
                onClick={() => onReplyFile(att)}
              >
                <Icon name="reply" />
              </button>
            )}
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
          <div key={att.id || index} className="row file" data-file-index={index}>
            <button
              type="button"
              className="fileOpen"
              onClick={() =>
                onOpen([{ url: att.url!, kind: "text", name: att.name, path: att.path }], 0)
              }
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </button>
            {onReplyFile && (
              <button
                type="button"
                className="ib fileAction"
                title="引用回复"
                aria-label="引用回复"
                onClick={() => onReplyFile(att)}
              >
                <Icon name="reply" />
              </button>
            )}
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
                onOpen([{ url: att.url!, kind: "text", name: att.name, path: att.path }], 0)
              }
            >
              <Icon name="eye" />
            </button>
          </div>
        ) : att.url ? (
          <div key={att.id || index} className="row file" data-file-index={index}>
            <a
              className="fileOpen"
              href={att.url}
              download={att.name}
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </a>
            {onReplyFile && (
              <button
                type="button"
                className="ib fileAction"
                title="引用回复"
                aria-label="引用回复"
                onClick={() => onReplyFile(att)}
              >
                <Icon name="reply" />
              </button>
            )}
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
          <div key={att.id || index} className="row file" data-file-index={index}>
            <span className="fileOpen">
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </span>
            {onReplyFile && (
              <button
                type="button"
                className="ib fileAction"
                title="引用回复"
                aria-label="引用回复"
                onClick={() => onReplyFile(att)}
              >
                <Icon name="reply" />
              </button>
            )}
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
    : wake === "启动检查"
      ? "history"
      : "bell";
  const label = wake;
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

/** 失败系统消息：拆成摘要与详情（运行时格式：Bot 运行失败：<摘要>（<详情>）） */
function splitFailure(text: string): { summary: string; detail: string } | null {
  const prefix = "Bot 运行失败：";
  if (!text.startsWith(prefix)) return null;
  const rest = text.slice(prefix.length);
  const start = rest.indexOf("（");
  const end = rest.lastIndexOf("）");
  if (start < 0 || end <= start) return { summary: rest, detail: "" };
  return { summary: rest.slice(0, start), detail: rest.slice(start + 1, end) };
}

/** 系统通知条：桌面端保持完整文本；移动端失败通知默认只显示摘要，详情按需展开 */
function SystemNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const failure = splitFailure(text);
  if (!failure || !failure.detail) {
    return (
      <div className="systemNoteBody">
        <Icon name="info" />
        <span className="systemNoteText">{text}</span>
      </div>
    );
  }
  const { summary, detail } = failure;
  return (
    <div className={`systemNoteBody${open ? " open" : ""}`}>
      <Icon name="info" />
      <div className="systemNoteText">
        <div className="systemNoteHead">
          <span>{`Bot 运行失败：${summary}`}</span>
          <button
            type="button"
            className="systemNoteToggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "收起" : "查看详情"}
          </button>
        </div>
        <span className="systemNoteDetail">{`（${detail}）`}</span>
      </div>
    </div>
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
  /** 触屏长按中：禁用选字与系统长按呼出并给出按压反馈 */
  pressing: boolean;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onCopy: () => void;
  onReply: (() => void) | null;
  /** 文件行引用回复：只引用该文件 */
  onReplyFile: ((att: Attachment) => void) | null;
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
  pressing,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onPointerMove,
  onContextMenu,
  onCopy,
  onReply,
  onReplyFile,
  onOpenViewer,
  onChooseAnswer,
  canOpenFolder,
  onOpenFolder,
}: MessageItemProps) {
  const chat = m.role !== "system";
  const wake = m.wake || "";
  const wakeInput = m.role === "system" && !!wake;
  const peerWake = m.peer
    ? m.peer.direction === "in"
      ? `来自 ${m.peer.name} 的消息`
      : `发给 ${m.peer.name}`
    : wake;
  const peerMessage = m.role === "bot" && !!peerWake;
  const pendingQuestion =
    m.role === "bot" && live && !!m.question && !m.question.answered;
  const tools: ReactNode = chat ? (
    <MessageTools onCopy={onCopy} onReply={onReply} />
  ) : null;
  const hasTextBubble = chat && (!!m.text || !!m.docQuote);

  return (
    <article
      data-id={m.id}
      data-index={index}
      className={[
        m.role === "system"
          ? "systemNote"
          : m.role === "user"
            ? "out"
            : "in",
        pressing ? "pressing" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={formatDateTime(m.time)}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerMove={onPointerMove}
      onContextMenu={onContextMenu}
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
        (m.text || m.docQuote) &&
        (m.role === "system" ? (
          <SystemNote text={m.text} />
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
                    {m.quote && <QuoteBlock quote={m.quote} botId={bot.id} />}
                    {m.docQuote && <DocQuoteBlock docQuote={m.docQuote} />}
                    {m.text ? (m.role === "user" ? m.text : <Markdown text={m.text} />) : null}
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
            onReplyFile={onReplyFile}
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
