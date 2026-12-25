import type { Attachment, MessageView } from "../../types";

/** 相邻的纯图片消息合并成一个图集的最大间隔（毫秒） */
export const ALBUM_MERGE_GAP_MS = 5 * 60_000;

/** 消息里直接展示的图片附件 */
export function galleryImagesOf(attachments: Attachment[]): Attachment[] {
  return attachments.filter((a) => a.kind === "image" && a.url);
}

/** 纯图片消息：没有文字、引用、批注、提问、唤醒标记与其他附件，只有图片 */
function imageOnly(message: MessageView): boolean {
  if (message.role !== "user" && message.role !== "bot") return false;
  if (
    message.text.trim() ||
    message.quote ||
    message.docQuote ||
    message.messageNotes?.length ||
    message.question ||
    message.wake ||
    message.peer ||
    message.streaming
  )
    return false;
  const attachments = message.attachments ?? [];
  return (
    attachments.length > 0 &&
    attachments.every((a) => a.kind === "image" && !!a.url)
  );
}

/** 图集里的一张图片与它真正所属的消息 id（跨消息合并后每张图仍指向自己的来源消息） */
export interface AlbumImage {
  att: Attachment;
  messageId: string;
}

export interface AlbumInfo {
  /** lead：这条消息渲染整组图集；member：这条并入了前一条的图集，不单独显示；null：按自身附件渲染 */
  role: "lead" | "member" | null;
  /** 图集里的全部图片（按消息顺序），每张带自己的来源消息 */
  images: AlbumImage[];
}

const NO_ALBUM: AlbumInfo = { role: null, images: [] };

/**
 * 图集分组：相邻、同角色、纯图片且间隔不超过 ALBUM_MERGE_GAP_MS 的消息合并成一个图集，
 * 由第一条（lead）渲染，其余（member）不单独显示但保留消息节点（跳转定位仍可用）。
 */
export function albumsOf(messages: MessageView[]): AlbumInfo[] {
  const out: AlbumInfo[] = messages.map(() => NO_ALBUM);
  let index = 0;
  while (index < messages.length) {
    if (!imageOnly(messages[index])) {
      index++;
      continue;
    }
    let end = index + 1;
    while (
      end < messages.length &&
      imageOnly(messages[end]) &&
      messages[end].role === messages[index].role &&
      Date.parse(messages[end].time) - Date.parse(messages[end - 1].time) <=
        ALBUM_MERGE_GAP_MS
    )
      end++;
    if (end - index > 1) {
      out[index] = {
        role: "lead",
        images: messages
          .slice(index, end)
          .flatMap((m) =>
            galleryImagesOf(m.attachments ?? []).map((att) => ({
              att,
              messageId: m.id,
            })),
          ),
      };
      for (let k = index + 1; k < end; k++) out[k] = { role: "member", images: [] };
    }
    index = end;
  }
  return out;
}
