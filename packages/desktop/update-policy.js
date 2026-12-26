import path from "node:path";

/**
 * 桌面更新策略纯函数：命令识别、版本比较、真实更新缓存目录与就绪包元数据校验。
 * 与 Electron 主进程解耦，便于在隔离环境用假数据验证，不触碰真实安装或客户端。
 */

// 明确的本机桌面更新指令：仅接受整条消息精确匹配（去除首尾空白并合并连续空白后比较）。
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

export function normalizeCommandText(value) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isExplicitUpdateCommand(value) {
  return EXPLICIT_UPDATE_COMMANDS.has(normalizeCommandText(value));
}

export function explicitUpdateCommands() {
  return [...EXPLICIT_UPDATE_COMMANDS];
}

/** 解析语义化版本（只接受数字段，可带前导 v；预发布标记不参与自动更新比较，遇到则视为无效） */
export function parseVersion(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/^v/i, "");
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length < 2 || parts.length > 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isSafeInteger(n)) return null;
    nums.push(n);
  }
  while (nums.length < 4) nums.push(0);
  return nums;
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 4; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) === 1;
}

/** 与 electron-updater AppAdapter.getAppCacheDir 一致的真实缓存根目录 */
export function updaterCacheDirFor({
  platform,
  localAppData,
  xdgCacheHome,
  homedir,
  appCachePath,
  dirName,
}) {
  if (typeof dirName !== "string" || !dirName.trim()) return "";
  const name = dirName.trim();
  let base = "";
  if (platform === "win32") {
    base = localAppData || (homedir ? path.join(homedir, "AppData", "Local") : "");
  } else if (platform === "darwin") {
    base = homedir ? path.join(homedir, "Library", "Caches") : "";
  } else {
    base = xdgCacheHome || (homedir ? path.join(homedir, ".cache") : "");
  }
  // 仅在没有平台标准位置可推导时回退到 Electron cache 路径（如测试平台）
  if (!base && appCachePath) base = appCachePath;
  return base ? path.join(base, name) : "";
}

export function expectedInstallerName(version) {
  return `Sbot-Setup-${version}.exe`;
}

/**
 * 校验本轮就绪的更新包元数据：只认严格更高的版本、配套的 update-info.json、
 * 当前 pending 目录内的同名安装文件且非空。任何缺失都不构成安装准入。
 */
export function validateReadyUpdateMetadata({ currentVersion, targetVersion, updateInfo, fileExists, fileSize }) {
  if (!isNewerVersion(targetVersion, currentVersion)) {
    return { ok: false, reason: "target_version_not_newer" };
  }
  const expected = expectedInstallerName(targetVersion);
  if (!updateInfo || typeof updateInfo !== "object") {
    return { ok: false, reason: "missing_update_info" };
  }
  if (typeof updateInfo.fileName !== "string" || updateInfo.fileName !== path.basename(updateInfo.fileName) || updateInfo.fileName !== expected) {
    return { ok: false, reason: "installer_name_mismatch" };
  }
  if (typeof updateInfo.sha512 !== "string" || updateInfo.sha512.trim().length === 0) {
    return { ok: false, reason: "missing_sha512" };
  }
  if (fileExists !== true) return { ok: false, reason: "installer_missing" };
  if (typeof fileSize !== "number" || !Number.isFinite(fileSize) || fileSize <= 0) {
    return { ok: false, reason: "installer_empty" };
  }
  return { ok: true, reason: "", installerName: expected };
}

/** 后端私有空闲快照是否可判定为空闲；任何错误/未知都按非空闲处理 */
export function isActivityIdle(activity) {
  if (!activity || typeof activity !== "object") return false;
  if (activity.idle !== true) return false;
  if (!Array.isArray(activity.bots)) return false;
  return activity.bots.every((bot) => {
    if (!bot || typeof bot !== "object") return false;
    if (bot.error) return false;
    return (
      bot.rootBusy === false &&
      bot.runningWorkers === 0 &&
      bot.compactionActive === false &&
      bot.schedulerPending === 0
    );
  });
}
