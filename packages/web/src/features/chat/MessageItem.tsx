import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useAppStore } from "../../store/appStore";
import { Icon, type IconName } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { ActionMenu } from "../../components/ActionMenu";
import { ImageMenuItems } from "../../components/ImageMenu";
import type { MessageMenuState } from "./useMessageInteractions";
import { Markdown } from "./Markdown";
import { isAnnotatableMessage } from "./notes/annotatable";
import { MessageNotesBlock } from "./notes/MessageNotesBlock";
import { clearNoteMarks, wrapMessageMarks } from "./notes/noteText";
import { focusChatNote } from "./notes/actions";
import { NOTE_STATUS_TEXT, type OrderedNote } from "./notes/messageNotesStore";
import { buildIndex } from "../viewer/docText";
import { isTouchLayout } from "../notes/noteShared";
import { formatDateTime, isTextFileName, plainText } from "../../lib/utils";
import { galleryImagesOf, type AlbumImage, type AlbumInfo } from "./albums";
import { attachmentTodoSource, messageTodoSource } from "../todos/todos";
import { TodoMark } from "../todos/TodoMark";
import { TodoMenuItems } from "../todos/TodoMenuItems";
import type {
  Attachment,
  Bot,
  DocQuote,
  MessageQuote,
  MessageView,
  PreviewItem,
} from "../../types";

/** 单行图集按可用宽度算出一行能放下的缩略图格数（末尾「+N」覆盖在最后一格上），宽度或图片尺寸偏好变化时重算 */
function useGallerySlots(imageCount: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState(4);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || imageCount <= 1) return;
    const update = () => {
      const style = getComputedStyle(el);
      const thumb = parseFloat(style.getPropertyValue("--thumb")) || 92;
      const gap = parseFloat(style.columnGap) || 0;
      // 消息 article 是 fit-content 宽度，不能直接读行宽（会随已渲染缩略图数收敛变小）；
      // 由 #messages 内容宽与 article 的 max-width（百分比相对内容宽）算出可用上限
      const box = el.closest<HTMLElement>("#messages");
      const art = el.closest<HTMLElement>("article");
      let width = el.clientWidth;
      if (box && art) {
        const bs = getComputedStyle(box);
        const inner =
          box.clientWidth -
          (parseFloat(bs.paddingLeft) || 0) -
          (parseFloat(bs.paddingRight) || 0);
        const mw = getComputedStyle(art).maxWidth;
        const limit = mw.endsWith("%")
          ? (inner * parseFloat(mw)) / 100
          : mw.endsWith("px")
            ? parseFloat(mw)
            : inner;
        width = Math.min(inner, limit);
      }
      if (width <= 0) return;
      // +0.5 抵消子像素舍入，保证换算出的格数真实放得下
      const fit = Math.max(1, Math.floor((width + gap + 0.5) / (thumb + gap)));
      setSlots((prev) => (prev === fit ? prev : fit));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el.closest<HTMLElement>("#messages") || document.body);
    // 「图片尺寸」偏好只改 CSS 变量不改行宽，单独监听
    const mo = new MutationObserver(update);
    mo.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-images"],
    });
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [imageCount]);
  return { ref, slots };
}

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

/** 能直接预览的文件类型：视频、PDF 与文本类 */
export function previewKindOf(att: Attachment): "video" | "pdf" | "text" | null {
  if (!att.url) return null;
  if (att.kind === "video") return "video";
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
  serverId,
  botId,
  onCopy,
  onReply,
  onAnnotate,
  canOpenFolder,
  onOpenFolder,
  onPreview,
  onDownload,
  onClose,
}: {
  menu: MessageMenuState;
  /** 当前后端与 Bot：个人待办按后端 + 会话归属 */
  serverId: string;
  botId: string;
  onCopy: () => void;
  onReply: () => void;
  /** 进入消息批注模式（移动端长按菜单；普通可批注消息提供） */
  onAnnotate?: () => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
  onPreview: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const role = menu.message.role === "user" ? "user" : "bot";
  const fileSource = menu.file
    ? attachmentTodoSource(serverId, botId, role, menu.message.id, menu.file)
    : null;
  const messageSource = messageTodoSource(serverId, botId, menu.message);
  return (
    <ActionMenu
      anchor={menu.anchor}
      label="消息操作"
      bounds="chat"
      className="msgMenu"
      onClose={onClose}
    >
      {menu.image ? (
        <ImageMenuItems
          image={menu.image}
          onDone={onClose}
          canReply={menu.canReply}
          onReply={onReply}
        />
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
          {onAnnotate && isTouchLayout() && isAnnotatableMessage(menu.message) && (
            <button
              type="button"
              onClick={() => {
                onAnnotate();
                onClose();
              }}
            >
              <Icon name="pencil" />
              <span>批注</span>
            </button>
          )}
        </>
      )}
      {!menu.image && (
        <TodoMenuItems
          source={menu.file ? fileSource : messageSource}
          onDone={onClose}
        />
      )}
    </ActionMenu>
  );
}

/** 用户自己的纯文本消息：只把文字交给 DOM，重渲染时不重建文本节点，保住批注高亮与选区 */
const EMPTY_NOTES: OrderedNote[] = [];
const UserText = memo(function UserText({ text }: { text: string }) {
  return <>{text}</>;
});

/** 普通消息正文的轻量包装：重渲染时不重建正文，避免清除就地高亮与正在拖选的选区 */
const MsgBody = memo(function MsgBody({
  role,
  text,
  bodyRef,
}: {
  role: "user" | "bot";
  text: string;
  bodyRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="msgBody" ref={bodyRef}>
      {role === "user" ? <UserText text={text} /> : <Markdown text={text} />}
    </div>
  );
});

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
          <Icon name={att.kind === "dir" ? "folder" : "file-text"} />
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
  images,
  serverId,
  botId,
  role,
  messageId,
  onOpen,
  canOpenFolder,
  onOpenFolder,
  onReplyFile,
}: {
  attachments: Attachment[];
  /** 要展示的图片：图集首条消息传整组图片（每张带自己的来源消息），其余传本条消息的图片 */
  images: AlbumImage[];
  serverId: string;
  botId: string;
  role: "user" | "bot";
  /** 本条消息 id：本条消息里的文件附件以它为来源 */
  messageId: string;
  onOpen: (items: PreviewItem[], index: number) => void;
  canOpenFolder: boolean;
  onOpenFolder: (path: string) => void;
  onReplyFile: ((att: Attachment) => void) | null;
}) {
  const fileSrc = (att: Attachment) =>
    attachmentTodoSource(serverId, botId, role, messageId, att);
  const imageSrc = (image: AlbumImage) =>
    attachmentTodoSource(serverId, botId, role, image.messageId, image.att);
  const files = attachments
    .map((att, index) => ({ att, index }))
    .filter(({ att }) => att.kind !== "image" || !att.url);
  const itemOf = (att: Attachment, kind: string, source: ReturnType<typeof fileSrc>): PreviewItem => ({
    url: att.url,
    kind,
    name: att.name,
    path: att.path,
    ...(source ? { source } : {}),
  });
  const open = (index: number) =>
    onOpen(
      images.map((image) => ({
        url: image.att.url,
        kind: "image",
        name: image.att.name,
        path: image.att.path,
        ...(imageSrc(image) ? { source: imageSrc(image)! } : {}),
      })),
      index,
    );
  const { ref: rowRef, slots } = useGallerySlots(images.length);
  // 单行放得下全部就不出「+N」；放不下时末格缩略图盖「+N」（N 含这一张），点击进查看器看完整画廊
  const visible = Math.min(images.length, Math.max(1, slots));
  const hidden = images.length - visible + 1;
  return (
    <>
      {images.length === 1 ? (
        <div className="gallery single">
          <button
            type="button"
            data-image-index={0}
            title={images[0].att.name || undefined}
            onClick={() => open(0)}
          >
            <img src={images[0].att.url} alt={images[0].att.name || "图片 1"} />
            <TodoMark source={imageSrc(images[0])} />
          </button>
        </div>
      ) : images.length > 1 ? (
        <div ref={rowRef} className="gallery galleryRow">
          {images.slice(0, visible).map((image, index) => (
            <button
              key={image.att.id || index}
              type="button"
              className="galleryThumb"
              data-image-index={index}
              aria-label={
                index === visible - 1 && hidden > 1
                  ? `打开完整画廊，共 ${images.length} 张图片`
                  : undefined
              }
              title={image.att.name || undefined}
              onClick={() =>
                open(index === visible - 1 && hidden > 1 ? 0 : index)
              }
            >
              <img src={image.att.url} alt={image.att.name || `图片 ${index + 1}`} />
              {index === visible - 1 && hidden > 1 && (
                <span className="galleryMore">{`+${hidden}`}</span>
              )}
              <TodoMark source={imageSrc(image)} />
            </button>
          ))}
        </div>
      ) : null}
      {files.map(({ att, index }) =>
        att.kind === "dir" ? (
          <div
            key={att.id || index}
            className="row file"
            data-file-index={index}
            title={att.path}
          >
            <span className="fileOpen" title={att.name || undefined}>
              <Icon name="folder" />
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
        ) : att.kind === "video" && att.url ? (
          <div key={att.id || index} className="row file" data-file-index={index}>
            <button
              type="button"
              className="fileOpen" title={att.name || undefined}
              onClick={() => onOpen([itemOf(att, "video", fileSrc(att))], 0)}
            >
              <Icon name="play" />
              <span className="grow">{att.name}</span>
            </button>
            <TodoMark source={fileSrc(att)} />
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
              onClick={() => onOpen([itemOf(att, "video", fileSrc(att))], 0)}
            >
              <Icon name="eye" />
            </button>
          </div>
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
              className="fileOpen" title={att.name || undefined}
              onClick={() => onOpen([itemOf(att, "pdf", fileSrc(att))], 0)}
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </button>
            <TodoMark source={fileSrc(att)} />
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
              onClick={() => onOpen([itemOf(att, "pdf", fileSrc(att))], 0)}
            >
              <Icon name="eye" />
            </button>
          </div>
        ) : att.url && (att.kind === "text" || isTextFileName(att.name || "")) ? (
          <div key={att.id || index} className="row file" data-file-index={index}>
            <button
              type="button"
              className="fileOpen" title={att.name || undefined}
              onClick={() => onOpen([itemOf(att, "text", fileSrc(att))], 0)}
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </button>
            <TodoMark source={fileSrc(att)} />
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
              onClick={() => onOpen([itemOf(att, "text", fileSrc(att))], 0)}
            >
              <Icon name="eye" />
            </button>
          </div>
        ) : att.url ? (
          <div key={att.id || index} className="row file" data-file-index={index}>
            <a
              className="fileOpen" title={att.name || undefined}
              href={att.url}
              download={att.name}
            >
              <Icon name="file-text" />
              <span className="grow">{att.name}</span>
            </a>
            <TodoMark source={fileSrc(att)} />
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
            <span className="fileOpen" title={att.name || undefined}>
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
  /** 当前后端 id：个人待办按后端 + 会话归属 */
  serverId: string;
  /** 这一条是末尾消息，Bot 正在运行或刚提问等待回答时由它挂头像 */
  live: boolean;
  /** 图集分组：lead 渲染整组图集，member 并入前一条不单独显示 */
  album: AlbumInfo;
  /** 等待出字时的状态文案，按真实状态推导 */
  thinkingLabel: string;
  /** 触屏长按中：禁用选字与系统长按呼出并给出按压反馈 */
  pressing: boolean;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  /** 当前消息上的批注（已按对话顺序编号）与其就地高亮/角标 */
  notes?: OrderedNote[];
  activeNoteId?: string | null;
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
  serverId,
  live,
  album,
  thinkingLabel,
  pressing,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onPointerMove,
  onContextMenu,
  notes,
  activeNoteId,
  onCopy,
  onReply,
  onReplyFile,
  onOpenViewer,
  onChooseAnswer,
  canOpenFolder,
  onOpenFolder,
}: MessageItemProps) {
  const chat = m.role !== "system";
  const gallery: AlbumImage[] =
    album.role === "lead"
      ? album.images
      : galleryImagesOf(m.attachments ?? []).map((att) => ({
          att,
          messageId: m.id,
        }));
  const messageSource = chat ? messageTodoSource(serverId, bot.id, m) : null;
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
  const hasTextBubble = chat && (!!m.text || !!m.docQuote || !!m.messageNotes?.length);
  const bodyRef = useRef<HTMLDivElement>(null);
  const noteItems = notes ?? EMPTY_NOTES;
  // 原文高亮：按归一文本偏移把正文包进 <mark class="mk">（同段多处/重叠合并为一个 mark，角标如 3+4）
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    clearNoteMarks(body);
    if (!noteItems.length) return;
    const index = buildIndex(body);
    wrapMessageMarks(
      body,
      index,
      noteItems.map((n) => ({
        id: n.id,
        number: n.number,
        status: n.status,
        start: n.start,
        end: n.end,
      })),
    );
  }, [m.id, m.text, noteItems]);
  // 当前批注的高亮加 active（只改属性，不重包）
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    for (const mark of Array.from(body.querySelectorAll<HTMLElement>("mark.mk"))) {
      const ids = (mark.dataset.notes ?? "").split(",");
      if (activeNoteId && ids.includes(activeNoteId)) mark.setAttribute("data-active", "");
      else mark.removeAttribute("data-active");
    }
  }, [activeNoteId, m.text, noteItems]);
  // 点原文高亮：打开批注列表并定位到该条（正在拖选时不算点击）
  const onBubbleClick = (e: MouseEvent<HTMLDivElement>) => {
    const bubble = e.currentTarget;
    const target = e.target as HTMLElement;
    const mark = target.closest?.<HTMLElement>("mark.mk");
    if (!mark || !bubble.contains(mark)) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.anchorNode && bubble.contains(sel.anchorNode)) return;
    const first = mark.dataset.notes?.split(",")[0];
    if (first) focusChatNote(bot.id, first, { openPanel: true });
  };
  // 并入前一条图集的消息：只留一个零高度节点，供跳转定位与数据索引，不显示内容
  if (album.role === "member")
    return (
      <article
        data-id={m.id}
        data-index={index}
        className={`${m.role === "user" ? "out" : "in"} albumMember`}
      />
    );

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
        (m.text || m.docQuote || !!m.messageNotes?.length) &&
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
                  <div className="bubble" onClick={onBubbleClick}>
                    {m.quote && <QuoteBlock quote={m.quote} botId={bot.id} />}
                    {m.docQuote && <DocQuoteBlock docQuote={m.docQuote} />}
                    {m.messageNotes?.length ? (
                      <MessageNotesBlock notes={m.messageNotes} botId={bot.id} />
                    ) : null}
                    {m.text ? (
                      <MsgBody
                        role={m.role === "user" ? "user" : "bot"}
                        text={m.text}
                        bodyRef={bodyRef}
                      />
                    ) : null}
                  </div>
                )}
                {chat && tools}
              </div>
            </div>
            {noteItems.length > 0 && !peerMessage && (
              <>
                <div className="notesIn">
                  {noteItems.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="inote"
                      data-note={n.id}
                      data-status={n.status}
                      data-active={activeNoteId === n.id ? "" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        focusChatNote(bot.id, n.id, { openPanel: true });
                      }}
                    >
                      <span className="n">{n.number}</span>
                      <span className={`txt${n.comment ? "" : " none"}`}>
                        {n.comment || "只选了原文，未写意见"}
                      </span>
                      <span className="st">{NOTE_STATUS_TEXT[n.status]}</span>
                    </button>
                  ))}
                </div>
                <div className="notesFoot">
                  <button
                    type="button"
                    className="notesChip"
                    onClick={() => focusChatNote(bot.id, noteItems[0].id, { openPanel: true })}
                  >
                    <Icon name="pencil" />
                    <span>{`${noteItems.length} 条批注`}</span>
                  </button>
                </div>
              </>
            )}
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
            images={gallery}
            serverId={serverId}
            botId={bot.id}
            role={m.role === "user" ? "user" : "bot"}
            messageId={m.id}
            onOpen={onOpenViewer}
            canOpenFolder={canOpenFolder}
            onOpenFolder={onOpenFolder}
            onReplyFile={onReplyFile}
          />
          {!hasTextBubble && tools}
        </div>
      )}
      {messageSource && <TodoMark source={messageSource} className="msgMark" />}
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
