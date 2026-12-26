/** 与桌面主进程 packages/desktop/update-policy.js 保持同一组明确更新指令（整条消息精确匹配） */
const EXPLICIT_UPDATE_COMMANDS = new Set([
  "/update-restart",
  "更新并重启",
  "更新重启",
  "立即更新并重启",
  "立即更新重启",
  "马上更新并重启",
  "马上更新重启",
  "请更新并重启",
  "请更新重启",
  "请立即更新并重启",
  "请立即更新重启",
  "帮我更新并重启",
  "帮我更新重启",
  "请帮我更新并重启",
  "请帮我更新重启",
  "更新并重启sbot",
  "更新并重启 sbot",
  "更新重启sbot",
  "更新重启 sbot",
]);

export function isExplicitUpdateCommand(value: string): boolean {
  const normalized = (value || "").trim().replace(/\s+/g, " ").toLowerCase();
  return EXPLICIT_UPDATE_COMMANDS.has(normalized);
}
