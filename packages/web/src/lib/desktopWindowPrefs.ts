import type { SettingsPrefs } from "../types";

/** 桌面壳接管窗口与启动行为；浏览器模式下无法控制窗口与登录启动项 */
export function syncWindowPrefs(
  prefs: Pick<SettingsPrefs, "launch" | "minimize">,
): void {
  window.sbotDesktop?.setWindowPrefs?.({
    launch: prefs.launch === true,
    minimize: prefs.minimize !== false,
  });
}

export function desktopHandlesWindowPrefs(): boolean {
  return !!window.sbotDesktop?.setWindowPrefs;
}

/** 开机启动是否可用（打包态 Windows / macOS）；桌面壳不可用时为 false */
export async function loginItemSupported(): Promise<boolean> {
  const bridge = window.sbotDesktop;
  if (!bridge?.getWindowCapabilities) return false;
  try {
    return (await bridge.getWindowCapabilities()).loginItem === true;
  } catch {
    return false;
  }
}
