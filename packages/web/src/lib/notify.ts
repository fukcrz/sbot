import type { SettingsPrefs } from "../types";

interface NotifyPayload {
  serverId: string;
  botId: string;
  botName: string;
  text: string;
  attachments?: Array<{ name: string }>;
  prefs: SettingsPrefs;
  /** 点击浏览器通知时打开对应会话 */
  open: () => void;
}

let audio: HTMLAudioElement | null = null;

function playSound(): void {
  audio ??= new Audio("/notify.wav");
  audio.currentTime = 0;
  void audio.play().catch(() => {});
}

/** 浏览器模式下开启「桌面通知」时申请一次通知权限 */
export function requestDesktopPermission(): void {
  if (window.sbotDesktop?.notify) return;
  if (typeof Notification === "undefined") return;
  if (Notification.permission === "default") void Notification.requestPermission();
}

function showDesktop(payload: NotifyPayload, body: string): void {
  const bridge = window.sbotDesktop;
  if (bridge?.notify) {
    bridge.notify({
      serverId: payload.serverId,
      botId: payload.botId,
      title: payload.botName,
      body,
      silent: true,
    });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const notice = new Notification(payload.botName, { body, icon: "/icon.webp", silent: true });
  notice.onclick = () => {
    window.focus();
    payload.open();
  };
}

function previewText(payload: NotifyPayload): string {
  if (!payload.prefs.preview) return "新消息";
  const attachmentNames = (payload.attachments ?? []).map((attachment) => attachment.name).filter(Boolean).join("、");
  const raw = payload.text.trim() ? payload.text : attachmentNames;
  const flat = raw.replace(/\s+/g, " ").trim();
  if (!flat) return "新消息";
  return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat;
}

/** Bot 消息完成时的桌面通知与提示音；免打扰时全部跳过 */
export function notifyBotMessage(payload: NotifyPayload): void {
  const { prefs } = payload;
  if (prefs.quiet) return;
  const body = previewText(payload);
  if (prefs.desktop) showDesktop(payload, body);
  if (prefs.sound) playSound();
}
