import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { useAppStore } from "../../store/appStore";
import { copyText } from "../../lib/clipboard";
import { imageQuoteOf } from "../../lib/imageQuote";
import { galleryImagesOf, type AlbumImage } from "./albums";
import { attachmentTodoSource } from "../todos/todos";
import { useMessageNotes } from "./notes/messageNotesStore";
import type {
  Attachment,
  Bot,
  ImageTarget,
  MessageView,
} from "../../types";

/** 引用时保留在输入区的原文预览上限（字符） */
const QUOTE_PREVIEW_MAX = 200;
/** 触屏长按多久弹出消息菜单（毫秒） */
const LONG_PRESS_MS = 500;
/** 按住期间位移超过该距离（px）即视为滚动或拖选，取消长按 */
const PRESS_SLOP = 10;
/** 批注界面元素：不参与消息长按/右键菜单（原文高亮 mark 除外，它仍是消息正文） */
const ANS_PICK_IGNORE = ".notesIn, .notesFoot, .notesChip, .notesSelbar, .notesPanel, .notesQuick";

export interface MessageMenuAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface MessageMenuState {
  message: MessageView;
  /** 是否提供「引用回复」：流式中的消息只给「复制」 */
  canReply: boolean;
  /** 针对某个文件附件（文件行）时的附件，缺省时为整条消息 */
  file?: Attachment;
  /** 针对画廊里某张图片时的图片目标，有它时菜单换成图片菜单 */
  image?: ImageTarget;
  /** 菜单贴着的位置（消息气泡或右键点） */
  anchor: MessageMenuAnchor;
}

interface PressState {
  element: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
  x: number;
  y: number;
}

function hasBody(message: MessageView) {
  return (
    !!message.text.trim() ||
    (message.attachments?.length ?? 0) > 0 ||
    !!message.docQuote ||
    !!message.messageNotes?.length
  );
}

/** 复制批注消息时用的纯文本：文件名 + 每条原文与评论 */
function docQuoteText(docQuote: NonNullable<MessageView["docQuote"]>): string {
  return [
    docQuote.name,
    ...docQuote.items.map((item) =>
      [item.excerpt ? `> ${item.excerpt}` : "", item.comment].filter(Boolean).join("\n"),
    ),
  ].join("\n");
}

/** 系统消息与无文字无附件的消息不提供操作 */
function operationable(message: MessageView) {
  return message.role !== "system" && hasBody(message);
}

/** 消息能否引用：流式输出的原文还会变，只允许复制 */
export function canQuoteMessage(message: MessageView) {
  // 批注消息的原文与评论已在 docQuote / messageNotes 里，引用快照取不到这些结构化内容（纯批注 text 为空还会 quote_empty），不提供整条再引用
  return (
    !message.streaming &&
    !message.id.startsWith("stream:") &&
    !message.docQuote &&
    !message.messageNotes?.length &&
    hasBody(message)
  );
}

/** 复制普通消息批注汇总消息时用：整体回复（若有）+ 每条「> 原文 / 意见」 */
function messageNotesCopy(message: MessageView): string {
  const notes = (message.messageNotes ?? []).map((note) =>
    [
      note.excerpt
        ? note.excerpt
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n")
        : "",
      note.comment,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [message.text.trim(), ...notes].filter(Boolean).join("\n");
}

/** 消息复制、引用、长按/右键浮层菜单 */
export function useMessageInteractions(
  bot: Bot | null,
  /** 某条消息里按画廊顺序展示的图片（每张带自己的来源消息）；图集首条消息传整组图片 */
  galleryOf: (message: MessageView) => AlbumImage[] = (message) =>
    galleryImagesOf(message.attachments ?? []).map((att) => ({
      att,
      messageId: message.id,
    })),
  /** 当前所在后端 id，用于图片菜单给图片打上可定位来源（个人待办等） */
  serverId = "",
) {
  const showToast = useAppStore((s) => s.showToast);
  const setBotQuote = useAppStore((s) => s.setBotQuote);

  const [pressingId, setPressingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MessageMenuState | null>(null);
  const press = useRef<PressState | null>(null);
  /** 长按触发后，抬手产生的那一次 click 要拦掉：只拦被按的那条消息内的点击 */
  const suppressClickOn = useRef<Element | null>(null);

  const copyMessage = async (message: MessageView) => {
    const text = message.messageNotes?.length
      ? messageNotesCopy(message)
      : message.text ||
        (message.docQuote
          ? docQuoteText(message.docQuote)
          : (message.attachments ?? [])
              .map((att) => att.path)
              .filter(Boolean)
              .join("\n"));
    const ok = await copyText(text);
    showToast(ok ? "已复制" : "复制失败，请手动选择文字");
  };

  const quoteMessage = (message: MessageView) => {
    if (!bot) return;
    const text = message.text.trim()
      ? message.text.length > QUOTE_PREVIEW_MAX
        ? `${message.text.slice(0, QUOTE_PREVIEW_MAX)}…`
        : message.text
      : "";
    const attachments = (message.attachments ?? []).map((att) => ({
      name: att.name,
      kind: att.kind,
      path: att.path,
    }));
    if (!text && attachments.length === 0) return;
    setBotQuote(bot.id, {
      id: message.id,
      role: message.role === "user" ? "user" : "bot",
      text,
      ...(attachments.length ? { attachments } : {}),
    });
  };

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenu = (
    message: MessageView,
    anchor: MessageMenuAnchor,
    file?: Attachment,
    image?: ImageTarget,
  ) => {
    setMenu({
      message,
      canReply: canQuoteMessage(message),
      ...(file ? { file } : {}),
      ...(image ? { image } : {}),
      anchor,
    });
  };

  /** 只引用消息里的某一个文件附件 */
  const quoteFile = (message: MessageView, att: Attachment) => {
    if (!bot || !canQuoteMessage(message)) return;
    setBotQuote(bot.id, {
      id: message.id,
      role: message.role === "user" ? "user" : "bot",
      text: "",
      attachments: [{ name: att.name, kind: att.kind, path: att.path }],
    });
  };

  /** 只引用消息里的某一张图片：引用落到图片真正所属的消息，附件只带这一张 */
  const quoteImage = (image: ImageTarget) => {
    if (!bot) return;
    const quote = imageQuoteOf(image);
    if (!quote) return;
    setBotQuote(bot.id, quote);
  };

  const stopPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    setPressingId(null);
  };

  const onPressStart = (message: MessageView, e: PointerEvent<HTMLElement>) => {
    // 新手势开始，清掉上一次没被消耗的点击拦截标记
    suppressClickOn.current = null;
    stopPress();
    // 鼠标不做长按（桌面走右键菜单）
    if (e.pointerType === "mouse" || e.button !== 0) return;
    // 批注模式内长按交给系统选字（不弹自定义菜单、不加 .pressing 禁选字）；批注卡片/输入区不参与长按
    const botId = bot?.id;
    if (botId && useMessageNotes.getState().bots[botId]?.mode) return;
    if (e.target instanceof Element && e.target.closest(ANS_PICK_IGNORE)) return;
    if (!operationable(message)) return;
    const element = e.currentTarget;
    const fileRow = fileRowIn(element, e.target);
    const fileIndex = fileRow ? Number(fileRow.dataset.fileIndex) : undefined;
    const image = imageIn(message, element, e.target, galleryOf, serverId, bot?.id ?? "");
    const anchor = anchorOf(element, e.target);
    const timer = setTimeout(() => {
      press.current = null;
      setPressingId(message.id);
      suppressClickOn.current = element;
      navigator.vibrate?.(10);
      const file =
        fileIndex !== undefined ? message.attachments?.[fileIndex] : undefined;
      openMenu(message, anchor, file, image);
    }, LONG_PRESS_MS);
    press.current = { element, timer, x: e.clientX, y: e.clientY };
  };

  const onPressMove = (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p) return;
    if (
      Math.abs(e.clientX - p.x) > PRESS_SLOP ||
      Math.abs(e.clientY - p.y) > PRESS_SLOP
    )
      stopPress();
  };

  const onMessageContextMenu = (
    message: MessageView,
    e: MouseEvent<HTMLElement>,
  ) => {
    // 批注模式内交系统选字/菜单；批注列表、编辑器、就地批注条不弹消息菜单
    const botId = bot?.id;
    if (botId && useMessageNotes.getState().bots[botId]?.mode) return;
    if (e.target instanceof Element && e.target.closest(ANS_PICK_IGNORE)) return;
    e.preventDefault();
    // 触屏长按也会触发 contextmenu，由长按计时统一处理
    if (press.current) return;
    if (!operationable(message)) return;
    const { clientX: x, clientY: y } = e;
    const fileRow = fileRowIn(e.currentTarget, e.target);
    const file = fileRow
      ? message.attachments?.[Number(fileRow.dataset.fileIndex)]
      : undefined;
    const image = imageIn(message, e.currentTarget, e.target, galleryOf, serverId, bot?.id ?? "");
    openMenu(message, { left: x, right: x, top: y, bottom: y }, file, image);
  };

  useEffect(() => {
    const onClick = (e: globalThis.MouseEvent) => {
      const el = suppressClickOn.current;
      if (!el) return;
      if (!(e.target instanceof Node) || !el.contains(e.target)) return;
      suppressClickOn.current = null;
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = () => {
      suppressClickOn.current = null;
    };
    document.addEventListener("click", onClick, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, []);

  useEffect(() => {
    // 列表滚动 / 窗口变化时取消进行中的长按
    const onScroll = () => stopPress();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onScroll);
      if (press.current) clearTimeout(press.current.timer);
      press.current = null;
    };
  }, []);

  return {
    pressingId,
    menu,
    closeMenu,
    copyMessage,
    quoteMessage,
    quoteFile,
    quoteImage,
    onPressStart,
    onPressMove,
    onPressStop: stopPress,
    onMessageContextMenu,
  };
}

/** 被按的位置在文件行内时返回该行 */
function fileRowIn(article: Element, target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>(".row.file");
  return row && article.contains(row) && row.dataset.fileIndex !== undefined
    ? row
    : null;
}

/** 被按的位置在图片画廊的某张图片内时，返回该图片的目标 */
function imageIn(
  message: MessageView,
  article: Element,
  target: EventTarget | null,
  galleryOf: (message: MessageView) => AlbumImage[],
  serverId: string,
  botId: string,
): ImageTarget | undefined {
  if (!(target instanceof Element)) return undefined;
  const btn = target.closest<HTMLElement>(".gallery button[data-image-index]");
  if (!btn || !article.contains(btn)) return undefined;
  const image = galleryOf(message)[Number(btn.dataset.imageIndex)];
  if (!image) return undefined;
  const role = message.role === "user" ? "user" : "bot";
  const source = attachmentTodoSource(
    serverId,
    botId,
    role,
    image.messageId,
    image.att,
  );
  return { url: image.att.url, name: image.att.name, ...(source ? { source } : {}) };
}

/** 菜单贴着被按的那块内容（气泡 / 协作预览行 / 文件行 / 图片 / 附件块）摆放，避开手指位置 */
function anchorOf(article: Element, target: EventTarget | null): MessageMenuAnchor {
  const block =
    target instanceof Element
      ? target.closest(".bubble, .peerRow, .row.file, .gallery button, .attachBlock")
      : null;
  const anchor =
    block && article.contains(block) ? block : article;
  const r = anchor.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}
