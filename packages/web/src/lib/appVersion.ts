import { getHealth } from "../api/client";

/** 构建期版本号（packages/web/package.json，发版脚本会同步更新） */
export const BUILD_VERSION = __APP_VERSION__;

/**
 * 关于页显示的版本号，按可靠程度依次取：
 * 1. 桌面壳的安装包版本（Electron `app.getVersion()`，自动更新比对用的也是它）；
 * 2. 直连后端 `/api/health` 返回的后端版本（桌面端后端由壳以 `SBOT_VERSION=app.getVersion()` 启动，
 *    Web 端/浏览器访问时即所连后端自身的版本）；
 * 3. 都取不到（如后端不可达）时退回构建期版本，保证不留空也不写死。
 */
export async function resolveAppVersion(): Promise<string> {
  try {
    const desktopVersion = await window.sbotDesktop?.getAppVersion?.();
    if (desktopVersion) return desktopVersion;
  } catch {
    // 桌面桥不可用时按 Web 方式取
  }
  try {
    const health = await getHealth();
    if (health.version) return health.version;
  } catch {
    // 后端不可达时退回构建期版本
  }
  return BUILD_VERSION;
}
