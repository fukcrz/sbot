import type { UserTodo, UserTodoAttachment, UserTodoMarkRequest } from "@sbot/protocol";
import type { Attachment, Bot, MessageView, PreviewItem, PreviewSource, Server } from "../../types";
import { useAppStore } from "../../store/appStore";
import * as api from "../../api/client";
import { serverRef } from "../../store/helpers";
import { isTextFileName } from "../../lib/utils";

/** 可加入待办的来源：某条消息本身，或某条消息里的一个文件/图片 */
export interface TodoSource {
  serverId: string;
  botId: string;
  role: "user" | "bot";
  messageId: string;
  /** 消息摘要；附件来源用附件名 */
  preview: string;
  attachment?: UserTodoAttachment;
}

const PREVIEW_MAX = 140;
const MESSAGE_WITHOUT_TEXT = "（无文字）";

/** 附件转成待办里的附件快照 */
export function todoAttachmentOf(att: Attachment): UserTodoAttachment {
  return { id: att.id, name: att.name, kind: att.kind, path: att.path };
}

/** 目录没有可预览的文件，不加入待办 */
export function markableAttachment(att: Attachment): boolean {
  return att.kind !== "dir" && !!att.url && !!att.id;
}

function clip(text: string, max: number): string {
  const value = text.trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 消息的展示摘要：正文、批注文件名或附件名，都没有则给占位 */
export function messagePreview(message: MessageView): string {
  const text =
    message.text.trim() ||
    (message.docQuote
      ? `批注：${message.docQuote.name}`
      : (message.attachments ?? [])
          .map((att) => att.name)
          .filter(Boolean)
          .join("、"));
  return clip(text || MESSAGE_WITHOUT_TEXT, PREVIEW_MAX);
}

/** 消息能否加入待办：系统消息、流式占位与空消息不参与 */
export function markableMessage(message: MessageView): boolean {
  return (
    (message.role === "user" || message.role === "bot") &&
    !message.streaming &&
    !message.id.startsWith("stream:") &&
    !!message.id
  );
}

export function messageTodoSource(
  serverId: string,
  botId: string,
  message: MessageView,
): TodoSource | null {
  if (!serverId || !botId || !markableMessage(message)) return null;
  if (message.role !== "user" && message.role !== "bot") return null;
  return {
    serverId,
    botId,
    role: message.role,
    messageId: message.id,
    preview: messagePreview(message),
  };
}

export function attachmentTodoSource(
  serverId: string,
  botId: string,
  role: "user" | "bot",
  messageId: string,
  att: Attachment,
): TodoSource | null {
  if (!serverId || !botId || !messageId || !markableAttachment(att)) return null;
  return {
    serverId,
    botId,
    role,
    messageId,
    preview: att.name,
    attachment: todoAttachmentOf(att),
  };
}

/** 查看器条目带的来源转成待办来源；没有明确来源时返回 null（不可标记） */
export function sourceFromPreview(source?: PreviewSource): TodoSource | null {
  if (!source?.serverId || !source.botId || !source.messageId) return null;
  if (source.attachment && (!source.attachment.id || source.attachment.kind === "dir")) return null;
  return {
    serverId: source.serverId,
    botId: source.botId,
    role: source.role,
    messageId: source.messageId,
    preview: source.attachment?.name || MESSAGE_WITHOUT_TEXT,
    ...(source.attachment ? { attachment: source.attachment } : {}),
  };
}

/** 待办的归属会话键：后端 + Bot 会话 */
export function sessionKey(serverId: string, botId: string): string {
  return `${serverId}:${botId}`;
}

/** 当前会话的待办，按加入时间倒序（新加入的在前） */
export function sessionTodos(todos: UserTodo[], serverId: string, botId: string): UserTodo[] {
  if (!serverId || !botId) return [];
  return todos
    .filter((todo) => todo.serverId === serverId && todo.botId === botId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** 待办与来源是否同一目标：同消息的整条消息待办与附件待办互不混淆，同附件在不同消息各自独立 */
export function sameTodoTarget(todo: UserTodo, src: TodoSource): boolean {
  if (todo.serverId !== src.serverId || todo.botId !== src.botId) return false;
  if (todo.messageId !== src.messageId) return false;
  if (todo.kind !== (src.attachment ? "attachment" : "message")) return false;
  if (!src.attachment) return true;
  return todo.attachment?.id === src.attachment.id && todo.attachment.path === src.attachment.path;
}

export function findTodo(todos: UserTodo[], src: TodoSource | null | undefined): UserTodo | undefined {
  if (!src) return undefined;
  return todos.find((todo) => sameTodoTarget(todo, src));
}

export function markRequest(src: TodoSource): UserTodoMarkRequest {
  return {
    kind: src.attachment ? "attachment" : "message",
    serverId: src.serverId,
    botId: src.botId,
    messageId: src.messageId,
    role: src.role,
    preview: src.attachment ? src.attachment.name : src.preview,
    ...(src.attachment ? { attachment: src.attachment } : {}),
  };
}

/** 文件/图片的预览类型；不能预览返回 null */
export function previewKindOfAttachment(att: Pick<Attachment, "kind" | "name">): string | null {
  if (att.kind === "image") return "image";
  if (att.kind === "video") return "video";
  if (att.kind === "pdf") return "pdf";
  if (att.kind === "audio") return "audio";
  if (att.kind === "text" || isTextFileName(att.name || "")) return "text";
  return null;
}

/** 由待办记录重建查看器条目（文件地址按当前服务器重新拼成受控 URL，不存绝对地址） */
export function previewItemOfTodo(todo: UserTodo, server: Pick<Server, "id" | "local">): PreviewItem | null {
  const att = todo.attachment;
  if (todo.kind !== "attachment" || !att) return null;
  const relative = `/api/bots/${todo.botId}/files/${att.id}`;
  const kind = previewKindOfAttachment(att);
  return {
    url: api.absoluteUrl(serverRef(server), relative),
    kind: kind ?? "file",
    name: att.name,
    path: att.path,
    source: {
      serverId: todo.serverId,
      botId: todo.botId,
      role: todo.role,
      messageId: todo.messageId,
      attachment: att,
    },
  };
}

/** 待办条目跳原消息前的校验：后端与 Bot 会话仍存在才切换，失效时不改动当前会话 */
async function resolveSession(
  todo: UserTodo,
): Promise<{ server: Server; bot: Bot } | null> {
  const state = useAppStore.getState();
  let server = state.servers.find((s) => s.id === todo.serverId);
  if (!server) return null;
  let bot = server.bots.find((b) => b.id === todo.botId);
  if (!bot && !server.botsLoaded) {
    await state.connectServer(server.id);
    server = useAppStore.getState().servers.find((s) => s.id === todo.serverId);
    bot = server?.bots.find((b) => b.id === todo.botId);
  }
  if (!server || !bot) return null;
  return { server, bot };
}

/** 跳转到待办的原消息（同会话跨页定位）；来源失效时只提示，不切换当前会话 */
export async function jumpToTodoMessage(todo: UserTodo): Promise<boolean> {
  const showToast = useAppStore.getState().showToast;
  const resolved = await resolveSession(todo);
  if (!resolved) {
    showToast("原会话不存在或已删除");
    return false;
  }
  const { server, bot } = resolved;
  try {
    const page = await api.listMessages(serverRef(server), todo.botId, {
      around: todo.messageId,
      limit: 1,
    });
    if (page.items[0]?.id !== todo.messageId) {
      showToast("原消息不存在或已删除");
      return false;
    }
  } catch {
    showToast(server.online === false ? "原后端离线，暂时无法跳转" : "无法连接到服务器");
    return false;
  }
  const store = useAppStore.getState();
  const active = store.servers.find((s) => s.id === todo.serverId)?.active;
  if (store.currentServerId !== todo.serverId || active !== todo.botId) {
    store.selectBot(bot.id);
  }
  await useAppStore.getState().jumpToMessage(todo.botId, todo.messageId);
  return true;
}

/** 打开待办附件的预览（其他类型文件退化为下载）；原附件不在时提示且不打开查看器 */
export async function previewTodoAttachment(todo: UserTodo): Promise<boolean> {
  const showToast = useAppStore.getState().showToast;
  const server = useAppStore.getState().servers.find((s) => s.id === todo.serverId);
  if (!server) {
    showToast("原后端不存在，无法预览");
    return false;
  }
  const item = previewItemOfTodo(todo, server);
  if (!item) {
    showToast("该待办没有可预览的附件");
    return false;
  }
  if (server.online === false) {
    showToast("原后端离线，暂时无法预览");
    return false;
  }
  try {
    const response = await fetch(item.url, { method: "HEAD" });
    if (response.status === 404 || response.status === 410) {
      showToast("原文件不存在或已删除");
      return false;
    }
  } catch {
    showToast("无法连接到服务器");
    return false;
  }
  if (item.kind === "file") {
    const link = document.createElement("a");
    link.href = item.url;
    link.download = todo.attachment?.name ?? "";
    link.click();
    return true;
  }
  useAppStore.getState().openViewer([item], 0);
  return true;
}
