/**
 * 桌面壳的平台差异纯策略：不依赖 Electron，便于在隔离环境按平台值验证。
 * Windows 保持现有行为；macOS / Linux 未签名首发版按明确降级处理（手动更新、无空闲关机、登录启动仅 macOS）。
 */

export const LOGIN_ITEM_PLATFORMS = ["win32", "darwin"];

/** 托盘/通知图标文件名（打包态放 resources，源码态放 build 目录） */
export const TRAY_ICON_RESOURCE = "tray.png";
export const TRAY_ICON_RESOURCE_WIN = "tray.ico";
export const TRAY_ICON_DEV = "build/tray.png";
export const TRAY_ICON_DEV_WIN = "build/icon.ico";

/** 空闲关机仅 Windows 正式安装版支持（power-action.js 另有 win32 白名单兜底） */
export function powerSupportedFor(platform) {
  return platform === "win32";
}

/** 登录启动仅打包态 Windows / macOS 支持；Linux 明确降级为不支持 */
export function loginItemSupportedFor(platform, packaged) {
  return packaged === true && LOGIN_ITEM_PLATFORMS.includes(platform);
}

/** 标题栏样式：仅 Windows 使用自绘隐藏标题栏；macOS 保留原生标题栏（含红黄绿），Linux 也不隐藏 */
export function titleBarStyleFor(platform) {
  return platform === "win32" ? "hidden" : null;
}

/** macOS 需要最小应用菜单（Cmd+C/V/X/A/Z/Q/H 依赖 Edit/App 菜单），其余平台保持无菜单栏 */
export function applicationMenuModeFor(platform) {
  return platform === "darwin" ? "mac" : "none";
}

/** 托盘图标：Windows 用 ico，macOS/Linux 用 32px png（mac 由 Electron 缩放到 16pt，@2x 清晰） */
export function trayIconResourceFor(platform) {
  return platform === "win32" ? TRAY_ICON_RESOURCE_WIN : TRAY_ICON_RESOURCE;
}

export function trayIconDevPathFor(platform) {
  return platform === "win32" ? TRAY_ICON_DEV_WIN : TRAY_ICON_DEV;
}

/** Windows 上托盘左键点击切换主窗口；macOS/Linux 以菜单为主（Linux appindicator 不派发 click） */
export function trayClickTogglesWindowFor(platform) {
  return platform === "win32";
}

/**
 * 自动更新策略：
 * - 未打包（源码态）：disabled。
 * - Windows 打包态：auto，保持现有 electron-updater 全链路。
 * - macOS 打包态：manual（未签名 app 无法通过 Squirrel.Mac 签名校验，只引导手动下载）。
 * - 其它平台（Linux AppImage/deb/rpm）：manual（AppImage 自更新列二期，deb/rpm 需提权安装）。
 */
export function updaterPolicyFor(platform, packaged) {
  if (packaged !== true) {
    return {
      mode: "disabled",
      reason: "not_packaged",
      canAutoInstall: false,
      message: "当前环境不支持自动更新（仅安装版客户端）",
    };
  }
  if (platform === "win32") {
    return { mode: "auto", reason: "", canAutoInstall: true, message: "" };
  }
  if (platform === "darwin") {
    return {
      mode: "manual",
      reason: "unsigned_mac",
      canAutoInstall: false,
      message: "macOS 未签名版本不支持自动更新，请从 GitHub Release 下载最新版本",
    };
  }
  return {
    mode: "manual",
    reason: "linux_manual",
    canAutoInstall: false,
    message: "当前系统不支持自动安装更新，请从 GitHub Release 下载最新版本",
  };
}
