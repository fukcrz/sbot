import type { ImageTarget, MessageQuote } from "../types";

/**
 * 单图引用快照：quote.id 指向这张图真正所属的消息（跨消息图集里不是首条的消息 id），
 * 附件只带这一张图；没有来源（草稿、无来源的查看器条目）或来源是流式占位时不能引用。
 */
export function imageQuoteOf(image: ImageTarget): MessageQuote | null {
  const source = image.source;
  const att = source?.attachment;
  if (!source?.messageId || source.messageId.startsWith("stream:")) return null;
  if (!att?.name || !att.path) return null;
  return {
    id: source.messageId,
    role: source.role,
    text: "",
    attachments: [{ name: att.name, kind: att.kind || "image", path: att.path }],
  };
}
