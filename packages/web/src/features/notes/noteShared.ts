/** 批注共享常量与平台判定：文档批注与普通消息批注共用同一套上限与移动端口径 */
export const EXCERPT_MAX_CHARS = 2000;
export const COMMENT_MAX_CHARS = 4000;
export const NOTES_SEND_MAX = 50;

/** 移动端布局：窄屏或触屏粗指针（与聊天输入框的移动端判定一致） */
export function isTouchLayout(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.innerWidth <= 720 ||
    window.matchMedia("(hover: none) and (pointer: coarse)").matches
  );
}
