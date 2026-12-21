import type { SettingsPrefs } from "../types";

/** 桌面壳接管下载保存位置；浏览器模式下无法控制下载目录 */
export function syncDownloadPrefs(
  prefs: Pick<SettingsPrefs, "path" | "ask">,
): void {
  window.sbotDesktop?.setDownloadPrefs?.({ path: prefs.path, ask: prefs.ask });
}

export function desktopHandlesDownloads(): boolean {
  return !!window.sbotDesktop?.setDownloadPrefs;
}
