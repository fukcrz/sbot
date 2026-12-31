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
import { ActionMenu } from "../../components/ActionMenu";
import { ImageMenuItems } from "../../components/ImageMenu";
import type { MessageMenuState } from "./useMessageInteractions";
import { Markdown } from "./Markdown";
import { DocumentRow } from "./DocumentRow";
import { QuoteList } from "./QuoteList";
import { MessageNotesBlock } from "./notes/MessageNotesBlock";
import { clearNoteMarks, wrapMessageMarks } from "./notes/noteText";
import { selectionParts, type SelectionCapture } from "./notes/selection";
import { focusChatNote } from "./notes/actions";
import { EMPTY_BOT_STATE, orderNotes, type OrderedNote, useMessageNotes } from "./notes/messageNotesStore";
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

/** 把 article 的 max-width（百分比、像素或 calc(百分比 - 像素)）换算成相对 #messages 内容宽的可用宽 */
function mediaLimitWidth(inner: number, maxWidth: string) {
  const mw = maxWidth.trim();
  if (mw.endsWith("%")) {
    const pct = parseFloat(mw);
    return Number.isFinite(pct) ? (inner * pct) / 100 : inner;
  }
  if (mw.endsWith("px")) {
    const px = parseFloat(mw);
    return Number.isFinite(px) ? px : inner;
  }
  const calc = /^calc\(\s*([\d.]+)%\s*-\s*([\d.]+)px\s*\)$/.exec(mw);
  if (calc) return (inner * parseFloat(calc[1])) / 100 - parseFloat(calc[2]);
  return inner;
}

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
      // 由 #messages 内容宽与 article 的 max-width（百分比 / calc 相对内容宽）算出可用上限
      const box = el.closest<HTMLElement>("#messages");
      const art = el.closest<HTMLElement>("article");
      let width = el.clientWidth;
      if (box && art) {
        const bs = getComputedStyle(box);
        const inner =
          box.clientWidth -
          (parseFloat(bs.paddingLeft) || 0) -
          (parseFloat(bs.paddingRight) || 0);
        const limit = mediaLimitWidth(inner, getComputedStyle(art).maxWidth);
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
  messages,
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
  /** 当前消息窗口：选区归属（含引用块归原消息）要按其中可批注的消息判断 */
  messages: MessageView[];
  /** 当前后端与 Bot：个人待办按后端 + 会话归属 */
  serverId: string;
  botId: string;
  onCopy: () => void;
  onReply: () => void;
  /** 移动端长按菜单「批注」：直接对当前选中文字（按归属消息分段）打开编辑器（有选区时提供） */
  onAnnotate?: (selection: SelectionCapture) => void;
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
  // 长按会同时唤起系统选字与消息菜单：菜单打开期间跟随选区，有落在这条消息内（正文或引用块）的选区就多给一项「批注」。
  // 点「批注」时按在按钮上可能让系统收起选区，这里只保留最近一次有效选区、不因选区消失而撤掉按钮。
  const canSelectText =
    !menu.image &&
    !menu.file &&
    isTouchLayout();
  // 先只看这条消息内（正文/引用块）有没有选区，决定菜单是否给「批注」；有则按整个选区归属段打开，
  // 这样跨消息选区在任一被选消息的长按菜单里点「批注」也会把各段一起带上，不会只批一半。
  const readSelection = () => {
    if (!canSelectText) return null;
    const article = document.querySelector<HTMLElement>(
      `#messages article[data-id="${CSS.escape(menu.message.id)}"]`,
    );
    const local = selectionParts(messages, article);
    if (!local) return null;
    return selectionParts(messages) ?? local;
  };
  const [selection, setSelection] = useState<SelectionCapture | null>(() => readSelection());
  useEffect(() => {
    if (!canSelectText) return;
    let timer: number | undefined;
    const read = () => {
      const next = readSelection();
      if (!next) return;
      setSelection((prev) => {
        if (!prev || prev.parts.length !== next.parts.length) return next;
        const same = prev.parts.every(
          (p, i) =>
            p.messageId === next.parts[i].messageId &&
            p.start === next.parts[i].start &&
            p.end === next.parts[i].end,
        );
        return same ? prev : next;
      });
    };
    read();
    const onSel = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(read, 60);
    };
    document.addEventListener("selectionchange", onSel);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onSel);
    };
  }, [canSelectText, menu.message, messages]);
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
          {menu.message.document && (
            <button
              type="button"
              onClick={() => {
                onPreview();
                onClose();
              }}
            >
              <Icon name="eye" />
              <span>预览</span>
            </button>
          )}
          {onAnnotate && selection && (
            <button
              type="button"
              onClick={() => {
                onAnnotate(selection);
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
  streaming,
}: {
  role: "user" | "bot";
  text: string;
  bodyRef: RefObject<HTMLDivElement | null>;
  streaming?: boolean;
}) {
  return (
    <div className="msgBody" ref={bodyRef}>
      {role === "user" ? <UserText text={text} /> : <Markdown text={text} streaming={streaming} />}
    </div>
  );
});

/** 文档批注消息气泡：文件名/标题 + 每条批注的原文与评论；文档消息批注可跳回原消息 */
function DocQuoteBlock({ docQuote, botId }: { docQuote: DocQuote; botId: string }) {
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const content = (
    <>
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
    </>
  );
  const targetId = docQuote.messageId;
  if (!targetId) return <div className="docQuote">{content}</div>;
  const jump = () => void jumpToMessage(botId, targetId);
  return (
    <div
      className="docQuote clickable"
      role="button"
      tabIndex={0}
      title="跳转到原消息"
      onClick={(e) => {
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

/** 已发消息的引用快照：非空 quotes 优先，否则把旧单条 quote 包装成一项 */
function messageQuotes(message: MessageView): MessageQuote[] {
  if (message.quotes?.length) return message.quotes;
  return message.quote ? [message.quote] : [];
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
  // 加载失败的图片统一显示占位（用户与 Bot 共用同一套占位与尺寸，不因文件名长短变形）
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const failKey = (image: AlbumImage) =>
    `${image.messageId}:${image.att.id || image.att.url}`;
  const markFailed = (key: string) =>
    setFailedImages((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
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
        (() => {
          const key = failKey(images[0]);
          const failed = !!failedImages[key];
          return (
            <div className="gallery single">
              <button
                type="button"
                data-image-index={0}
                title={images[0].att.name || undefined}
                onClick={() => open(0)}
              >
                {failed ? (
                  <span
                    className="galleryFail"
                    role="img"
                    aria-label="图片加载失败"
                  >
                    <Icon name="image-off" />
                    <span>图片加载失败</span>
                  </span>
                ) : (
                  <img
                    src={images[0].att.url}
                    alt={images[0].att.name || "图片 1"}
                    onError={() => markFailed(key)}
                  />
                )}
                <TodoMark source={imageSrc(images[0])} />
              </button>
            </div>
          );
        })()
      ) : images.length > 1 ? (
        <div ref={rowRef} className="gallery galleryRow">
          {images.slice(0, visible).map((image, index) => {
            const key = failKey(image);
            const failed = !!failedImages[key];
            return (
              <button
                key={image.att.id || index}
                type="button"
                className="galleryThumb"
                data-image-index={index}
                aria-label={
                  index === visible - 1 && hidden > 1
                    ? `打开完整画廊，共 ${images.length} 张图片`
                    : failed
                      ? "图片加载失败"
                      : undefined
                }
                title={image.att.name || undefined}
                onClick={() =>
                  open(index === visible - 1 && hidden > 1 ? 0 : index)
                }
              >
                {failed ? (
                  <span
                    className="galleryFail"
                    role="img"
                    aria-label="图片加载失败"
                  >
                    <Icon name="image-off" />
                  </span>
                ) : (
                  <img
                    src={image.att.url}
                    alt={image.att.name || `图片 ${index + 1}`}
                    onError={() => markFailed(key)}
                  />
                )}
                {index === visible - 1 && hidden > 1 && (
                  <span className="galleryMore">{`+${hidden}`}</span>
                )}
                <TodoMark source={imageSrc(image)} />
              </button>
            );
          })}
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
            <TodoMark source={fileSrc(att)} removable />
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
            <TodoMark source={fileSrc(att)} removable />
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
            <TodoMark source={fileSrc(att)} removable />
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
            <TodoMark source={fileSrc(att)} removable />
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

/**
 * 系统通知条：首行简洁原因；失败详情默认收起在「详情」后（旧/新失败记录均如此）。
 * 仅当前可恢复失败（最新一条消息、Bot 空闲、带结构 recovery 标记）显示「继续运行 / 切换模型并继续」；
 * 旧版本写入的失败提示无 failure 标记，不显示操作入口。
 */
function SystemNote({
  text,
  botId,
  messageId,
  failure,
  failureCurrent,
  failureBusy,
}: {
  text: string;
  botId: string;
  messageId: string;
  failure?: MessageView["failure"];
  failureCurrent: boolean;
  failureBusy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const continueFailedRun = useAppStore((s) => s.continueFailedRun);
  const openModal = useAppStore((s) => s.openModal);
  const failureParts = splitFailure(text);
  if (!failureParts) {
    return (
      <div className="systemNoteBody">
        <Icon name="info" />
        <span className="systemNoteText">{text}</span>
      </div>
    );
  }
  const { summary, detail } = failureParts;
  const canContinue = failureCurrent && failure?.recoverable === true;
  return (
    <div className={`systemNoteBody${open ? " open" : ""}`}>
      <Icon name="info" />
      <div className="systemNoteText">
        <div className="systemNoteHead">
          <span>{`Bot 运行失败：${summary}`}</span>
          <span className="failureActions">
            {canContinue && (
              <>
                <button
                  type="button"
                  className="failureAction"
                  disabled={failureBusy}
                  onClick={() => void continueFailedRun(botId, messageId)}
                >
                  {failureBusy ? "正在继续" : "继续运行"}
                </button>
                <button
                  type="button"
                  className="failureAction"
                  disabled={failureBusy}
                  onClick={() =>
                    openModal({ kind: "choose-model", thenContinueMessageId: messageId })
                  }
                >
                  切换模型并继续
                </button>
              </>
            )}
            {detail && (
              <button
                type="button"
                className="systemNoteToggle"
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? "收起" : "详情"}
              </button>
            )}
          </span>
        </div>
        {detail && <span className="systemNoteDetail">{`（${detail}）`}</span>}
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
  /** 这条失败提示是当前可继续的失败（最新消息、在最新窗口、Bot 空闲） */
  failureCurrent?: boolean;
  /** 这条失败提示上的继续操作正在进行（按钮禁用） */
  failureBusy?: boolean;
  /** 图集分组：lead 渲染整组图集，member 并入前一条不单独显示 */
  album: AlbumInfo;
  /** 等待出字时的状态文案，按真实状态推导 */
  thinkingLabel: string;
  /** 触屏长按中：只做轻微按压反馈，不禁用选字与系统长按呼出 */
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
  failureCurrent = false,
  failureBusy = false,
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
  const tools: ReactNode = chat ? (
    <MessageTools onCopy={onCopy} onReply={onReply} />
  ) : null;
  const hasTextBubble =
    chat && ((!m.document && !!m.text) || !!m.docQuote || !!m.messageNotes?.length);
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
  // 点原文高亮或角标：列表开着时在列表里定位该条；列表没开时直接弹出该条查看/编辑/删除（不先打开列表）。
  // 同一处高亮被多条批注覆盖时按序号排（待发在前），弹层里可切换。正在拖选时不算点击。
  const onBubbleClick = (e: MouseEvent<HTMLDivElement>) => {
    const bubble = e.currentTarget;
    const target = e.target as HTMLElement;
    const mark = target.closest?.<HTMLElement>("mark.mk");
    if (!mark || !bubble.contains(mark)) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.anchorNode && bubble.contains(sel.anchorNode)) return;
    const all = (mark.dataset.notes ?? "").split(",").filter(Boolean);
    if (!all.length) return;
    const bs = useMessageNotes.getState().bots[bot.id] ?? EMPTY_BOT_STATE;
    const ranked = orderNotes(bs.notes, bot.messages);
    const pending = ranked
      .filter((n) => n.number > 0 && all.includes(n.id))
      .map((n) => n.id);
    const sent = all.filter((id) => !pending.includes(id));
    const ids = [...pending, ...sent];
    if (bs.panelOpen) {
      focusChatNote(bot.id, ids[0]);
      return;
    }
    focusChatNote(bot.id, ids[0]);
    useMessageNotes.getState().openPeek(bot.id, ids, 0);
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
        ((!m.document && m.text) || m.docQuote || !!m.messageNotes?.length) &&
        (m.role === "system" ? (
          <SystemNote
            text={m.text}
            botId={bot.id}
            messageId={m.id}
            failure={m.failure}
            failureCurrent={failureCurrent}
            failureBusy={failureBusy}
          />
        ) : (
          <>
            <div className="msgRow">
              <div className="bubbleRow">
                {peerMessage ? (
                  <PeerMessage wake={peerWake} text={m.text} />
                ) : (
                  <div className="bubble" onClick={onBubbleClick}>
                    {messageQuotes(m).length > 0 && (
                      <QuoteList quotes={messageQuotes(m)} botId={bot.id} />
                    )}
                    {m.docQuote && <DocQuoteBlock docQuote={m.docQuote} botId={bot.id} />}
                    {m.messageNotes?.length ? (
                      <MessageNotesBlock notes={m.messageNotes} botId={bot.id} />
                    ) : null}
                    {m.text && !m.document ? (
                      <MsgBody
                        role={m.role === "user" ? "user" : "bot"}
                        text={m.text}
                        bodyRef={bodyRef}
                        streaming={m.streaming}
                      />
                    ) : null}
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
      {m.document && chat && (
        <div className="attachBlock">
          <DocumentRow
            message={m}
            serverId={serverId}
            botId={bot.id}
            onOpenViewer={onOpenViewer}
            onReply={onReply}
          />
          {!hasTextBubble && tools}
        </div>
      )}
      {messageSource && !m.document && <TodoMark source={messageSource} className="msgMark" />}
      {m.question &&
        (() => {
          const question = m.question;
          return (
            <div className="question">
              <div className="line wrap">
                {question.choices.map((choice) => (
                  <button
                    key={choice}
                    className={
                      question.answered
                        ? `secondary choice answered${question.choice === choice ? " chosen" : ""}`
                        : "secondary choice"
                    }
                    disabled={question.answered}
                    onClick={() => {
                      if (!question.answered) onChooseAnswer(m.id, choice);
                    }}
                  >
                    {choice}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
    </article>
  );
}
