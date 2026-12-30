import { app, BrowserWindow, ClipboardItem, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, screen, session, shell } from "electron";
import WebSocket from "ws";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { inspectLocalPath } from "./localPath.js";
import { DESKTOP_TOKEN_HEADER, desktopAuthHeadersFor } from "./desktopAuthHeaders.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronUpdater from "electron-updater";
import {
  expectedInstallerName,
  isActivityIdle,
  isExplicitUpdateCommand,
  isNewerVersion,
  updaterCacheDirFor,
  validateReadyUpdateMetadata,
} from "./update-policy.js";
import {
  POWER_DEFAULT_CONFIG,
  isPowerAwakeReady,
  isPowerLocalEvent,
  isPowerSnapshotIdle,
  normalizePowerConfig,
  powerPeriodFor,
  requiredIdleSeconds,
  validatePowerConfig,
} from "./power-policy.js";
import { performShutdownAction } from "./power-action.js";
import {
  applicationMenuModeFor,
  loginItemSupportedFor,
  powerSupportedFor,
  titleBarStyleFor,
  trayClickTogglesWindowFor,
  trayIconDevPathFor,
  trayIconResourceFor,
  updaterPolicyFor,
} from "./platform-support.js";

const { autoUpdater } = electronUpdater;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const appDir = app.isPackaged ? app.getAppPath() : __dirname;
const RELEASES_URL = "https://github.com/fukcrz/sbot/releases/latest";

// 打包态的应用版本即安装包版本（自动更新比对的也是它）；源码态 app.getVersion() 拿不到包信息，
// 会退回 Electron 自身版本号，改为读取桌面壳 package.json，保证关于页与后端版本都是发版号。
function resolveAppVersion() {
  if (app.isPackaged) return app.getVersion();
  for (const file of [path.join(__dirname, "package.json"), path.join(__dirname, "..", "package.json")]) {
    try {
      const version = JSON.parse(readFileSync(file, "utf8")).version;
      if (typeof version === "string" && version) return version;
    } catch {
      // 候选路径不可读时继续尝试下一个
    }
  }
  return app.getVersion();
}
const appVersion = resolveAppVersion();

const port = Number(process.env.SBOT_PORT || 7268);
const host = "127.0.0.1";
const backendHost = process.env.SBOT_HOST || host;
const baseUrl = `http://${host}:${port}`;
const baseOrigin = new URL(baseUrl).origin;
const START_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 300;
const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const UPDATE_RETRY_CAP_MS = 30 * 60 * 1000;
const UPDATE_IDLE_MS = 60_000;
const UPDATE_IDLE_POLL_MS = 5_000;
const UPDATE_COMMAND_USER_IDLE_SEC = 5;
const RENDERER_QUERY_TIMEOUT_MS = 1_500;
const INSTALL_QUIT_GUARD_MS = 15_000;
const POWER_INPUT_POLL_MS = 250;
const POWER_SNAPSHOT_POLL_MS = 1_000;
const POWER_COUNTDOWN_MS = 60_000;
const POWER_STOPPED_VISIBLE_MS = 5_000;
const POWER_WINDOW_READY_TIMEOUT_MS = 3_000;
const POWER_HEARTBEAT_TIMEOUT_MS = 3_500;
const POWER_SNAPSHOT_TIMEOUT_MS = 2_500;
const POWER_COMMIT_GRACE_MS = 200;
const dataDir = process.env.SBOT_DATA_DIR || path.join(app.getPath("userData"), "sbot-data");
const desktopUpdateFile = path.join(dataDir, "desktop-update.json");
const desktopPowerFile = path.join(dataDir, "desktop-power.json");
const testMode = process.env.SBOT_DESKTOP_TEST === "1";
// 仅完整隔离的桌面自检环境才能加速倒计时、替换空闲源；正式运行永远走真实时钟与真实活动。
const powerTestMode = testMode && process.env.SBOT_POWER_TEST === "1";
const powerTestCountdownMs = powerTestMode ? Math.max(1_000, Number(process.env.SBOT_POWER_TEST_COUNTDOWN_MS) || 8_000) : 0;
const powerTestIdleSeconds = powerTestMode && process.env.SBOT_POWER_TEST_IDLE_SEC !== undefined
  ? Math.max(0, Number(process.env.SBOT_POWER_TEST_IDLE_SEC) || 0)
  : null;
const powerCommitGraceMs = powerTestMode && process.env.SBOT_POWER_TEST_COMMIT_GRACE_MS !== undefined
  ? Math.max(0, Number(process.env.SBOT_POWER_TEST_COMMIT_GRACE_MS) || 0)
  : POWER_COMMIT_GRACE_MS;

let backendChild = null;
let mainWindow = null;
let updateWindow = null;
let tray = null;
let isQuitting = false;
let trayHintShown = false;
let updateState = { state: "idle", progress: 0, version: "", notes: "" };
let updateFlowStarted = false;
let updaterConfigured = false;
const desktopUpdateToken = randomBytes(24).toString("hex");
let backendDesktopToken = null;
let desktopUpdateConfig = { autoInstallIdle: false };
let desktopUpdateRecord = { pending: null, result: null };
let immediateUpdateIntent = null;
let installInProgress = false;
let idleSince = 0;
let lastIdleValidationReason = "";
let idleTimer = null;
let autoTickRunning = false;
let updateRetryTimer = null;
let updateRetryAttempt = 0;
let lastUpdateFailureHandledAt = 0;
let requestUpdateCheck = null;
let draftQuerySeq = 0;
let powerConfig = { ...POWER_DEFAULT_CONFIG };
let powerWindow = null;
let powerWindowReady = false;
let powerWindowHeartbeatAt = 0;
let powerRound = null;
let powerTickTimer = null;
let powerTickRunning = false;
let powerSnapshot = null;
let powerSnapshotPending = null;
let powerLocalServerId = "";
let powerAwakeSinceMono = null;
let powerStream = null;
let powerStreamConnected = false;
let powerStreamRetryTimer = null;
let powerLastTickMono = 0;
let powerLastTickWall = 0;
let powerCommitInProgress = false;
let powerShutdownCommitted = false;
let powerUnavailableLogged = false;
const pendingDraftQueries = new Map();
let downloadPrefs = { path: "下载", ask: true };
let windowPrefs = { launch: false, minimize: true };
let loginItemApplied = null;
const LOGIN_FLAG = "--sbot-login";

function logDesktop(msg, extra = {}) {
  const entry = { ts: new Date().toISOString(), scope: "desktop", msg, ...extra };
  const line = JSON.stringify(entry);
  console.log(line);
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(path.join(dataDir, "desktop.log"), `${line}\n`);
  } catch {
    // 日志写入失败不影响启动
  }
}

/** 把外链交给系统浏览器；失败时记日志并通知主窗口，否则点了没有任何反馈 */
function openInSystemBrowser(url) {
  void shell.openExternal(url).catch((error) => {
    logDesktop("shell.open_external_failed", { url, error: String(error?.stack || error) });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("shell:open-failed", { url });
    }
  });
}

async function readHealth() {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

async function isHealthy() {
  const health = await readHealth();
  return health?.ok === true;
}

async function capturePowerLocalServerId() {
  const health = await readHealth();
  powerLocalServerId = health && typeof health.serverId === "string" ? health.serverId : "";
  return powerLocalServerId;
}

function normalizePendingRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.requestId !== "string" || !raw.requestId) return null;
  if (typeof raw.fromVersion !== "string" || typeof raw.toVersion !== "string") return null;
  return {
    requestId: raw.requestId,
    fromVersion: raw.fromVersion,
    toVersion: raw.toVersion,
    source: raw.source === "auto" || raw.source === "command" || raw.source === "window" ? raw.source : "window",
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : new Date().toISOString(),
  };
}

function normalizeResultRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.requestId !== "string" || !raw.requestId) return null;
  if (typeof raw.toVersion !== "string") return null;
  return {
    requestId: raw.requestId,
    fromVersion: typeof raw.fromVersion === "string" ? raw.fromVersion : "",
    toVersion: raw.toVersion,
    ok: raw.ok === true,
    message: typeof raw.message === "string" ? raw.message : "",
    source: typeof raw.source === "string" ? raw.source : "window",
    verifiedAt: typeof raw.verifiedAt === "string" ? raw.verifiedAt : new Date().toISOString(),
    failureNotified: raw.failureNotified === true,
    rendererNotified: raw.rendererNotified === true,
  };
}

function loadDesktopUpdateState() {
  try {
    const parsed = JSON.parse(readFileSync(desktopUpdateFile, "utf8"));
    desktopUpdateConfig = { autoInstallIdle: parsed?.autoInstallIdle === true };
    desktopUpdateRecord = {
      pending: normalizePendingRecord(parsed?.pending),
      result: normalizeResultRecord(parsed?.result),
    };
  } catch {
    desktopUpdateConfig = { autoInstallIdle: false };
    desktopUpdateRecord = { pending: null, result: null };
  }
  logDesktop("desktop_update.state_loaded", {
    autoInstallIdle: desktopUpdateConfig.autoInstallIdle,
    pending: desktopUpdateRecord.pending ? desktopUpdateRecord.pending.toVersion : null,
    hasResult: !!desktopUpdateRecord.result,
  });
}

function saveDesktopUpdateState() {
  try {
    mkdirSync(dataDir, { recursive: true });
    const tmp = `${desktopUpdateFile}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(
      tmp,
      `${JSON.stringify(
        {
          autoInstallIdle: desktopUpdateConfig.autoInstallIdle,
          pending: desktopUpdateRecord.pending,
          result: desktopUpdateRecord.result,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    renameSync(tmp, desktopUpdateFile);
  } catch (error) {
    logDesktop("desktop_update.state_save_failed", { error: String(error?.stack || error) });
  }
}

function loadPowerConfig() {
  try {
    const parsed = JSON.parse(readFileSync(desktopPowerFile, "utf8"));
    powerConfig = normalizePowerConfig(parsed);
  } catch {
    powerConfig = { ...POWER_DEFAULT_CONFIG };
  }
  // 非 Windows 平台空闲关机明确降级：即使旧配置里 enabled=true 也不武装
  if (!powerSupportedFor(process.platform)) powerConfig = { ...POWER_DEFAULT_CONFIG };
  logDesktop("power.config_loaded", {
    enabled: powerConfig.enabled,
    start: powerConfig.start,
    end: powerConfig.end,
    idleMinutes: powerConfig.idleMinutes,
    skippedPeriod: powerConfig.skippedPeriod,
    attemptedPeriod: powerConfig.attemptedPeriod,
  });
}

function savePowerConfig() {
  mkdirSync(dataDir, { recursive: true });
  const tmp = `${desktopPowerFile}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(powerConfig, null, 2)}\n`, "utf8");
  renameSync(tmp, desktopPowerFile);
}

/** 配置落盘失败：停用本进程并明确告诉主窗口未保存，不 silently 继续武装。 */
function failPowerConfigWrite(error, action) {
  logDesktop("power.config_save_failed", { action, error: String(error?.stack || error) });
  powerConfig = { ...powerConfig, enabled: false, skippedPeriod: "", attemptedPeriod: "" };
  try {
    savePowerConfig();
  } catch (second) {
    logDesktop("power.config_save_retry_failed", { error: String(second?.stack || second) });
  }
  stopPowerMonitor();
  notifyMainWindow("空闲关机设置未保存，已停用");
}

function notifyMainWindow(message) {
  if (!message || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  if (mainWindow.webContents.isLoading()) return;
  mainWindow.webContents.send("power:message", { message });
}

function currentPowerPeriod(now = new Date()) {
  return powerPeriodFor(now, powerConfig);
}

function powerIdleSeconds() {
  if (powerTestIdleSeconds !== null) return powerTestIdleSeconds;
  try {
    return powerMonitor.getSystemIdleTime();
  } catch {
    return -1;
  }
}

/** 本地交互会话是否可确认未锁屏；无法可靠确认时禁止开始/继续/提交。 */
function powerSessionUnlocked() {
  if (process.platform !== "win32") return false;
  try {
    const state = powerMonitor.getSystemIdleState(1);
    return state !== "locked" && state !== "unknown";
  } catch {
    return false;
  }
}

function powerCountdownMs() {
  return powerTestCountdownMs || POWER_COUNTDOWN_MS;
}

async function startBackend() {
  if (await isHealthy()) {
    backendDesktopToken = null;
    await capturePowerLocalServerId();
    logDesktop("backend.already_running", { baseUrl, desktopBridge: false });
    return;
  }
  const packaged = app.isPackaged;
  const backendEntry = packaged
    ? path.join(process.resourcesPath, "backend.mjs")
    : path.join(repoRoot, "packages", "backend", "src", "index.ts");
  const nodeBin = packaged ? process.execPath : process.env.SBOT_NODE_BIN || "node";
  const args = packaged ? [backendEntry] : ["--import", "tsx", backendEntry];
  const backendEnv = {
    ...process.env,
    SBOT_PORT: String(port),
    SBOT_HOST: backendHost,
    SBOT_DATA_DIR: dataDir,
    SBOT_VERSION: appVersion,
    SBOT_DESKTOP_TOKEN: desktopUpdateToken,
  };
  backendDesktopToken = desktopUpdateToken;
  if (packaged) {
    backendEnv.ELECTRON_RUN_AS_NODE = "1";
    backendEnv.SBOT_STATIC_DIR = path.join(process.resourcesPath, "web");
  }
  logDesktop("backend.spawn", { nodeBin, backendEntry, port, dataDir, packaged });
  const child = spawn(nodeBin, args, {
    cwd: packaged ? process.resourcesPath : repoRoot,
    env: backendEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  backendChild = child;
  let spawnFailure = null;
  child.once("error", (err) => {
    spawnFailure = err;
  });
  child.stdout?.on("data", (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr?.on("data", (chunk) => process.stderr.write(`[backend:err] ${chunk}`));
  child.on("exit", (code, signal) => {
    logDesktop("backend.exit", { code, signal });
    if (backendChild === child) {
      backendChild = null;
      backendDesktopToken = null;
    }
  });

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (spawnFailure) throw spawnFailure;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`local backend exited early (code ${child.exitCode ?? child.signalCode})`);
    }
    if (await isHealthy()) {
      await capturePowerLocalServerId();
      logDesktop("backend.ready", { baseUrl, serverId: powerLocalServerId });
      return;
    }
    await new Promise((r) => setTimeout(r, HEALTH_POLL_MS));
  }
  throw new Error(`local backend not ready at ${baseUrl}`);
}

function stopBackend() {
  if (backendChild && !backendChild.killed) {
    logDesktop("backend.stop", { pid: backendChild.pid });
    backendChild.kill();
    backendDesktopToken = null;
    powerLocalServerId = "";
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function restartBackend() {
  logDesktop("backend.restart_request");
  stopBackend();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!backendChild && !(await isHealthy())) break;
    await sleep(200);
  }
  try {
    await startBackend();
    logDesktop("backend.restarted");
  } catch (error) {
    logDesktop("backend.restart_failed", { error: String(error?.stack || error) });
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

/** 开机启动只对打包态的 Windows / macOS 有效：源码态注册的是 Electron 自身，登录启动拿不到应用入口 */
function loginItemSupported() {
  return loginItemSupportedFor(process.platform, app.isPackaged);
}

function applyLoginItem({ fromUser = false } = {}) {
  if (!loginItemSupported()) {
    logDesktop("login_item.unsupported", { platform: process.platform, packaged: app.isPackaged });
    return;
  }
  const openAtLogin = windowPrefs.launch === true;
  // Web 端每次改任意偏好都会同步一次：偏好没变就不重复写系统登录项
  if (loginItemApplied === openAtLogin) return;
  try {
    if (process.platform === "win32") {
      const options = { path: process.execPath, args: [LOGIN_FLAG] };
      // 启动恢复时系统登记与偏好一致则不动系统设置
      if (!fromUser && app.getLoginItemSettings(options).openAtLogin === openAtLogin) {
        loginItemApplied = openAtLogin;
        return;
      }
      app.setLoginItemSettings({ openAtLogin, ...options });
      loginItemApplied = openAtLogin;
      logDesktop("login_item.applied", { openAtLogin, registered: app.getLoginItemSettings(options).openAtLogin });
    } else {
      if (!fromUser && app.getLoginItemSettings().openAtLogin === openAtLogin) {
        loginItemApplied = openAtLogin;
        return;
      }
      app.setLoginItemSettings({ openAtLogin });
      loginItemApplied = openAtLogin;
      logDesktop("login_item.applied", { openAtLogin, registered: app.getLoginItemSettings().openAtLogin });
    }
  } catch (error) {
    loginItemApplied = null;
    logDesktop("login_item.failed", { openAtLogin, error: String(error?.stack || error) });
  }
}

/** 启动时从后端读回持久化的窗口偏好（与 Web 端 `/api/prefs` 同一来源），再按偏好登记登录启动项 */
async function loadWindowPrefs() {
  try {
    const res = await fetch(`${baseUrl}/api/prefs`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`prefs ${res.status}`);
    const prefs = await res.json();
    const settings = prefs && typeof prefs.settings === "object" && prefs.settings ? prefs.settings : {};
    windowPrefs = { launch: settings.launch === true, minimize: settings.minimize !== false };
    logDesktop("window.prefs_loaded", windowPrefs);
    applyLoginItem();
  } catch (error) {
    // 读不到偏好就保持系统现状，不拿默认值去改登录项
    logDesktop("window.prefs_load_failed", { error: String(error?.stack || error) });
  }
}

function launchedAtLogin() {
  if (process.argv.includes(LOGIN_FLAG)) return true;
  if (process.platform !== "darwin") return false;
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch {
    return false;
  }
}

const trayIconPath = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, trayIconResourceFor(process.platform))
    : path.join(__dirname, trayIconDevPathFor(process.platform));

function createTray() {
  const iconPath = trayIconPath();
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    logDesktop("tray.icon_missing", { iconPath });
    return;
  }
  try {
    tray = new Tray(icon);
  } catch (error) {
    // 无托盘环境（如无 AppIndicator 的 Linux 桌面）不阻塞启动，窗口关闭走「关闭即退出」分支
    tray = null;
    logDesktop("tray.create_failed", { iconPath, error: String(error?.stack || error) });
    return;
  }
  tray.setToolTip("Sbot");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "显示主窗口", click: () => showMainWindow() },
      { label: "重启本地后端", click: () => void restartBackend() },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  if (trayClickTogglesWindowFor(process.platform)) tray.on("click", () => toggleMainWindow());
  logDesktop("tray.created", { iconPath });
}

function createWindow({ show = true } = {}) {
  const titleBarStyle = titleBarStyleFor(process.platform);
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show,
    backgroundColor: "#111214",
    autoHideMenuBar: true,
    title: "Sbot",
    ...(titleBarStyle ? { titleBarStyle } : {}),
    webPreferences: {
      preload: path.join(appDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    if (windowPrefs.minimize && tray) {
      event.preventDefault();
      mainWindow.hide();
      logDesktop("window.hide_to_tray");
      if (process.platform === "win32" && !trayHintShown) {
        trayHintShown = true;
        tray.displayBalloon({ title: "Sbot", content: "仍在后台运行，右键托盘图标可退出" });
      }
      return;
    }
    // 未开启最小化到托盘（或托盘不可用）：关闭即退出，保证总有可用的退出路径
    logDesktop("window.close_quit", { minimize: windowPrefs.minimize, tray: !!tray });
    isQuitting = true;
    app.quit();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.on("maximize", () => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send("window:maximized-change", true);
  });
  mainWindow.on("unmaximize", () => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send("window:maximized-change", false);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      openInSystemBrowser(url);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(url).origin === baseOrigin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) openInSystemBrowser(url);
    }
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    logDesktop("window.load_failed", { code, description, url });
  });
  mainWindow.webContents.on("did-finish-load", () => {
    pushResultToRendererIfLoaded(true);
  });
  const loadUrl = `${baseUrl}/?v=${encodeURIComponent(appVersion)}`;
  void mainWindow.loadURL(loadUrl);
  logDesktop("window.loading", { baseUrl, version: appVersion });
  return mainWindow;
}

function pushUpdateState() {
  for (const win of [updateWindow, mainWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send("update:status", updateState);
  }
}

function normalizeReleaseNotes(notes) {
  if (typeof notes === "string") return notes.trim();
  if (Array.isArray(notes)) {
    return notes
      .map((item) => (typeof item?.note === "string" ? item.note.trim() : ""))
      .filter(Boolean)
      .join("\n\n");
  }
  return "";
}

function updaterCacheDir() {
  // 打包后 app-update.yml 在 resources；源码态 resourcesPath 指向 Electron，读不到时返回空
  let yml = "";
  try {
    yml = readFileSync(path.join(process.resourcesPath, "app-update.yml"), "utf8");
  } catch {
    return "";
  }
  const name = /^updaterCacheDirName:\s*(.+)$/m.exec(yml)?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!name) return "";
  let appCachePath = "";
  try {
    appCachePath = app.getPath("cache");
  } catch {
    // 仅在没有平台标准位置可推导时才用到 app.getPath("cache")，取不到不影响推导
    appCachePath = "";
  }
  return updaterCacheDirFor({
    platform: process.platform,
    localAppData: process.env.LOCALAPPDATA,
    xdgCacheHome: process.env.XDG_CACHE_HOME,
    homedir: homedir(),
    appCachePath,
    dirName: name,
  });
}

// 缓存里的 installer.exe 只有确实对应当前已安装版本时才能用于差分下载。
// 手动安装或换过安装包时旧缓存与已安装版本不一致，差分拼装会在下载中途校验失败并整包重下，
// 进度从 40%+ 掉回 1%；这里提前清掉对不上的缓存，让更新从一开始就走整包下载。
function sanitizeUpdaterCache() {
  const dir = updaterCacheDir();
  if (!dir) return;
  const markerFile = path.join(dir, "installed-version");
  let marker = "";
  try {
    marker = readFileSync(markerFile, "utf8").trim();
  } catch {
    // 首次启动没有标记文件
  }
  const current = app.getVersion();
  if (marker === current) return;
  const cachedInstaller = path.join(dir, "installer.exe");
  if (existsSync(cachedInstaller)) {
    for (const target of [cachedInstaller, path.join(dir, "current.blockmap"), path.join(dir, "pending")]) {
      try {
        rmSync(target, { recursive: true, force: true });
      } catch (error) {
        logDesktop("update.cache_clear_failed", { target, error: String(error) });
      }
    }
    logDesktop("update.cache_cleared", { marker, current, dir });
  }
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(markerFile, current);
  } catch (error) {
    logDesktop("update.marker_failed", { error: String(error) });
  }
}

function ensureUpdateWindow() {
  if (updateWindow && !updateWindow.isDestroyed()) {
    return updateWindow;
  }
  updateWindow = new BrowserWindow({
    width: 420,
    height: 560,
    frame: false,
    resizable: false,
    maximizable: false,
    show: false,
    title: "Sbot",
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#222222" : "#ffffff",
    webPreferences: {
      preload: path.join(appDir, "preload-update.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  updateWindow.on("closed", () => {
    updateWindow = null;
  });
  updateWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  updateWindow.webContents.on("will-navigate", (event, url) => {
    // 更新窗口是本地 update.html，只允许当前文档；外链一律交给系统浏览器
    if (url === updateWindow?.webContents.getURL()) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  updateWindow.webContents.on("did-finish-load", () => pushUpdateState());
  updateWindow.once("ready-to-show", () => {
    if (updateWindow && !updateWindow.isDestroyed()) updateWindow.show();
    pushUpdateState();
  });
  void updateWindow.loadFile(path.join(appDir, "update.html"));
  return updateWindow;
}

function showUpdateWindow() {
  const win = ensureUpdateWindow();
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) {
    if (win.webContents.isLoading()) {
      win.once("ready-to-show", () => win.show());
    } else {
      win.show();
    }
  }
  pushUpdateState();
}

function newUpdateRequestId() {
  return `upd_${randomUUID()}`;
}

function isTrustedMainWindowSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== mainWindow.webContents.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    if (url.origin !== baseOrigin) return false;
    return url.pathname === "/" || url.pathname === "/index.html";
  } catch {
    return false;
  }
}

function isTrustedUpdateWindowSender(event) {
  if (!updateWindow || updateWindow.isDestroyed()) return false;
  if (event.sender !== updateWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== updateWindow.webContents.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === "file:" && path.basename(decodeURIComponent(url.pathname)) === "update.html";
  } catch {
    return false;
  }
}

function mainWindowFocused() {
  return !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
}

function hasRecentLocalUserAction() {
  try {
    return powerMonitor.getSystemIdleTime() <= UPDATE_COMMAND_USER_IDLE_SEC;
  } catch {
    return false;
  }
}

function showSystemNotice(title, body) {
  try {
    if (!Notification.isSupported()) return false;
    const notice = new Notification({ title, body, icon: trayIconPath(), silent: false });
    notice.on("click", () => showMainWindow());
    notice.on("failed", (_event, error) => logDesktop("notification.failed", { error: String(error) }));
    notice.show();
    return true;
  } catch (error) {
    logDesktop("notification.failed", { error: String(error?.stack || error) });
    return false;
  }
}

function sendCommandResult(result) {
  if (!result || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isLoading()) return;
  mainWindow.webContents.send("update:command-result", result);
}

function pushResultToRendererIfLoaded(force = false) {
  const result = desktopUpdateRecord.result;
  // 成功不弹任何提示；只有失败结果需要回渲染层提示
  if (!result || result.ok || result.rendererNotified) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  if (!force && mainWindow.webContents.isLoading()) return;
  mainWindow.webContents.send("update:result", result);
  result.rendererNotified = true;
  saveDesktopUpdateState();
  logDesktop("update.result_to_renderer", { requestId: result.requestId, ok: result.ok });
}

async function desktopApiFetch(pathname, options = {}) {
  if (!backendDesktopToken) throw new Error("desktop bridge unavailable");
  const headers = {
    ...(options.headers || {}),
    [DESKTOP_TOKEN_HEADER]: backendDesktopToken,
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: options.cache,
    signal: AbortSignal.timeout(options.timeoutMs || 3000),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = new Error(`desktop bridge request failed (${res.status})`);
    err.body = body;
    throw err;
  }
  return body;
}

async function authBridgeCall(work) {
  if (!backendDesktopToken) {
    return { ok: false, code: "DESKTOP_ADMIN_UNAVAILABLE", message: "请通过桌面端启动本机后端后管理访问密码" };
  }
  try {
    return { ok: true, ...(await work()) };
  } catch (error) {
    const body = error?.body || {};
    return {
      ok: false,
      code: body.code || "AUTH_OPERATION_FAILED",
      message: body.error || "操作失败，请重试",
    };
  }
}

/**
 * 给本机后端的请求注入桌面私有头：HTTP 只限 baseOrigin；聊天订阅的 WS 只限本机
 * `ws://host:port/api/watch` 且必须来自可信主窗口 webContents。
 * 外站/其他端口/其他路径与其他 webContents 不附带；凭据不进 URL、日志与渲染层。
 */
function installDesktopAuthHeaders() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${baseOrigin}/*`, `ws://${host}:${port}/api/watch*`] },
    (details, callback) => {
      const requestHeaders = desktopAuthHeadersFor(details, {
        desktopToken: backendDesktopToken,
        baseOrigin,
        trustedWebContentsId: mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : undefined,
      });
      callback({ requestHeaders });
    },
  );
}

async function queryBackendActivity() {
  if (!backendDesktopToken) return null;
  try {
    return await desktopApiFetch("/__desktop/update/idle");
  } catch (error) {
    logDesktop("update.idle_query_failed", { error: String(error?.stack || error) });
    return null;
  }
}

function queryRendererState() {
  return new Promise((resolve) => {
    if (
      !mainWindow ||
      mainWindow.isDestroyed() ||
      mainWindow.webContents.isDestroyed() ||
      mainWindow.webContents.isLoading()
    ) {
      resolve(null);
      return;
    }
    const queryId = ++draftQuerySeq;
    const timer = setTimeout(() => {
      pendingDraftQueries.delete(String(queryId));
      resolve(null);
    }, RENDERER_QUERY_TIMEOUT_MS);
    pendingDraftQueries.set(String(queryId), { resolve, timer });
    mainWindow.webContents.send("update:draft-state-query", queryId);
  });
}

ipcMain.on("update:draft-state-reply", (event, queryId, payload) => {
  if (!isTrustedMainWindowSender(event)) return;
  const entry = pendingDraftQueries.get(String(queryId));
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingDraftQueries.delete(String(queryId));
  if (!payload || typeof payload.hasDraft !== "boolean") {
    entry.resolve(null);
    return;
  }
  entry.resolve({ hasDraft: payload.hasDraft === true });
});

function validateReadyCandidate() {
  if (!app.isPackaged) return { ok: false, reason: "not_packaged" };
  if (updateState.state !== "ready") return { ok: false, reason: "not_ready" };
  const targetVersion = updateState.version;
  const dir = updaterCacheDir();
  if (!dir) return { ok: false, reason: "update_cache_dir_unknown" };
  const pendingDir = path.join(dir, "pending");
  const infoPath = path.join(pendingDir, "update-info.json");
  let info = null;
  try {
    info = JSON.parse(readFileSync(infoPath, "utf8"));
  } catch {
    info = null;
  }
  const fileName = typeof info?.fileName === "string" ? info.fileName : "";
  const installerPath = fileName && path.basename(fileName) === fileName ? path.join(pendingDir, fileName) : "";
  let exists = false;
  let size = 0;
  if (installerPath) {
    exists = existsSync(installerPath);
    if (exists) {
      try {
        size = statSync(installerPath).size;
      } catch {
        size = 0;
      }
    }
  }
  const check = validateReadyUpdateMetadata({
    currentVersion: appVersion,
    targetVersion,
    updateInfo: info,
    fileExists: exists,
    fileSize: size,
  });
  if (!check.ok) {
    logDesktop("update.ready_validation_failed", { targetVersion, reason: check.reason, expected: expectedInstallerName(targetVersion) });
    return check;
  }
  return { ok: true, reason: "", targetVersion, installerPath };
}

function markUpdateError(reason) {
  updateState = {
    state: "error",
    progress: updateState.progress,
    version: updateState.version,
    notes: updateState.notes,
  };
  logDesktop("update.state_error", { reason, version: updateState.version });
  pushUpdateState();
}

/**
 * 处理一次重启核验结果：成功只落状态与日志，不弹系统通知、不向任何 Bot 写入；
 * 失败才弹系统通知并经渲染层 toast 提示（都是幂等的失败反馈，重启后不重复）。
 */
async function deliverUpdateResult() {
  const result = desktopUpdateRecord.result;
  if (!result) return;
  let changed = false;
  if (result.ok) {
    if (!result.failureNotified || !result.rendererNotified) {
      result.failureNotified = true;
      result.rendererNotified = true;
      changed = true;
    }
    if (changed) saveDesktopUpdateState();
    return;
  }
  if (!result.failureNotified) {
    const shown = showSystemNotice("Sbot 更新核验失败", result.message);
    if (shown) {
      result.failureNotified = true;
      changed = true;
    }
  }
  if (changed) saveDesktopUpdateState();
  pushResultToRendererIfLoaded();
}

async function verifyPendingUpdateOnStartup() {
  const pending = desktopUpdateRecord.pending;
  if (!pending) {
    await deliverUpdateResult();
    return;
  }
  let ok = false;
  let message = "";
  const current = app.isPackaged ? app.getVersion() : appVersion;
  let backendVersion = "";
  if (current !== pending.toVersion) {
    message = `更新核验失败：当前版本 ${current}，预期 ${pending.toVersion}`;
  } else {
    const health = await readHealth();
    backendVersion = health && typeof health.version === "string" ? health.version : "";
    if (health?.ok === true && backendVersion === pending.toVersion) {
      ok = true;
      message = `已更新至 ${pending.toVersion}`;
    } else {
      message = `更新核验失败：后端版本 ${backendVersion || "未知"}，预期 ${pending.toVersion}`;
    }
  }
  desktopUpdateRecord.result = {
    requestId: pending.requestId,
    fromVersion: pending.fromVersion,
    toVersion: pending.toVersion,
    ok,
    message,
    source: pending.source,
    verifiedAt: new Date().toISOString(),
    failureNotified: ok,
    rendererNotified: ok,
  };
  desktopUpdateRecord.pending = null;
  saveDesktopUpdateState();
  logDesktop("update.verify", {
    ok,
    requestId: pending.requestId,
    fromVersion: pending.fromVersion,
    toVersion: pending.toVersion,
    current,
    backendVersion,
  });
  await deliverUpdateResult();
  setTimeout(() => pushResultToRendererIfLoaded(true), 800).unref?.();
}

async function installReadyUpdate(source, existingRequestId) {
  if (installInProgress) {
    logDesktop("update.install_ignored", { reason: "install_in_progress", source });
    return false;
  }
  if (powerCommitInProgress || powerShutdownCommitted) {
    logDesktop("update.install_ignored", { reason: "power_shutdown_committed", source });
    sendCommandResult({ ok: false, code: "power_shutdown_committed", message: "正在执行空闲关机，未更新" });
    return false;
  }
  // 更新进入安装准备即撤销当前倒计时，避免关机与重启竞争。
  if (powerRound) abortPowerRound("update_install", { showStopped: false });
  if (!app.isPackaged) {
    logDesktop("update.install_ignored", { reason: "not_packaged", source });
    return false;
  }
  if (updaterPolicyFor(process.platform, app.isPackaged).mode !== "auto") {
    logDesktop("update.install_ignored", { reason: "unsupported_platform", source });
    return false;
  }
  const validation = validateReadyCandidate();
  if (!validation.ok) {
    markUpdateError(`ready validation failed: ${validation.reason}`);
    sendCommandResult({ ok: false, code: "package_invalid", message: `更新包校验失败，未安装（${validation.reason}）` });
    return false;
  }
  installInProgress = true;
  idleSince = 0;
  const requestId = existingRequestId || newUpdateRequestId();
  desktopUpdateRecord.pending = {
    requestId,
    fromVersion: appVersion,
    toVersion: updateState.version,
    source,
    startedAt: new Date().toISOString(),
  };
  desktopUpdateRecord.result = null;
  saveDesktopUpdateState();
  logDesktop("update.install", { version: updateState.version, source, requestId });
  try {
    autoUpdater.quitAndInstall(true, true);
  } catch (error) {
    logDesktop("update.install_failed", { error: String(error?.stack || error), requestId });
    if (desktopUpdateRecord.pending?.requestId === requestId) {
      desktopUpdateRecord.pending = null;
      saveDesktopUpdateState();
    }
    installInProgress = false;
    markUpdateError("quit_and_install_threw");
    return false;
  }
  const guard = setTimeout(() => {
    if (isQuitting) return;
    if (desktopUpdateRecord.pending?.requestId !== requestId) return;
    desktopUpdateRecord.pending = null;
    saveDesktopUpdateState();
    installInProgress = false;
    markUpdateError("install_not_triggered");
    logDesktop("update.install_not_triggered", { requestId });
    sendCommandResult({ ok: false, code: "install_failed", message: "未能启动安装程序，未重启" });
  }, INSTALL_QUIT_GUARD_MS);
  guard.unref?.();
  return true;
}

async function autoIdleTick() {
  if (autoTickRunning) return;
  if (!app.isPackaged || !desktopUpdateConfig.autoInstallIdle) {
    idleSince = 0;
    return;
  }
  if (installInProgress || updateState.state !== "ready") {
    idleSince = 0;
    return;
  }
  const validation = validateReadyCandidate();
  if (!validation.ok) {
    if (lastIdleValidationReason !== validation.reason) {
      lastIdleValidationReason = validation.reason;
      logDesktop("update.auto_validation_failed", { reason: validation.reason, targetVersion: updateState.version, cacheDir: updaterCacheDir() });
    }
    idleSince = 0;
    return;
  }
  if (lastIdleValidationReason) {
    lastIdleValidationReason = "";
    logDesktop("update.auto_validation_ok", { targetVersion: updateState.version });
  }
  autoTickRunning = true;
  try {
    const [activity, rendererState] = await Promise.all([queryBackendActivity(), queryRendererState()]);
    if (!isActivityIdle(activity) || !rendererState || rendererState.hasDraft) {
      if (idleSince) {
        logDesktop("update.auto_idle_interrupted", {
          activityIdle: isActivityIdle(activity),
          hasRendererState: !!rendererState,
          hasDraft: rendererState?.hasDraft === true,
          activity,
        });
      }
      idleSince = 0;
      return;
    }
    if (!idleSince) {
      idleSince = Date.now();
      logDesktop("update.auto_idle_wait_start", { version: updateState.version, requiredMs: UPDATE_IDLE_MS });
      return;
    }
    if (Date.now() - idleSince < UPDATE_IDLE_MS) return;
    // 提交前再复核一次，避免临界窗口内出现新任务或未发草稿
    const [activity2, rendererState2] = await Promise.all([queryBackendActivity(), queryRendererState()]);
    if (!isActivityIdle(activity2) || !rendererState2 || rendererState2.hasDraft) {
      idleSince = 0;
      return;
    }
    if (updateState.state !== "ready" || !validateReadyCandidate().ok) {
      idleSince = 0;
      return;
    }
    idleSince = 0;
    logDesktop("update.auto_idle_install_start", { version: updateState.version });
    await installReadyUpdate("auto");
  } finally {
    autoTickRunning = false;
  }
}

function startIdleMonitor() {
  if (!app.isPackaged || idleTimer) return;
  idleTimer = setInterval(() => {
    void autoIdleTick();
  }, UPDATE_IDLE_POLL_MS);
  logDesktop("update.idle_monitor_started", { intervalMs: UPDATE_IDLE_POLL_MS });
}

// ------------------------------------------------------------------
// 空闲关机（Windows 本机桌面壳唯一决策者）
// ------------------------------------------------------------------

function syncPowerMonitor() {
  if (!powerSupportedFor(process.platform)) {
    if (powerTickTimer || powerRound) stopPowerMonitor();
    return;
  }
  if (powerConfig.enabled) {
    startPowerMonitor();
  } else {
    stopPowerMonitor();
  }
}

function startPowerMonitor() {
  if (powerTickTimer) return;
  powerLastTickMono = performance.now();
  powerLastTickWall = Date.now();
  powerTickTimer = setInterval(() => {
    void powerTick();
  }, POWER_INPUT_POLL_MS);
  connectPowerStream();
  logDesktop("power.monitor_started", { intervalMs: POWER_INPUT_POLL_MS, test: powerTestMode });
}

function stopPowerMonitor() {
  if (powerTickTimer) {
    clearInterval(powerTickTimer);
    powerTickTimer = null;
  }
  abortPowerRound("monitor_stopped", { showStopped: false });
  closePowerWindow();
  closePowerStream();
  powerSnapshot = null;
  powerSnapshotPending = null;
  logDesktop("power.monitor_stopped");
}

function connectPowerStream() {
  if (!powerConfig.enabled || !backendDesktopToken || powerStream) return;
  if (!powerLocalServerId) {
    // 没有本机 serverId 就无法区分远程事件，暂不订阅，等健康接口取到后再连。
    void capturePowerLocalServerId().then((id) => {
      if (id && !powerStream) connectPowerStream();
    });
    schedulePowerStreamRetry();
    return;
  }
  let socket;
  try {
    socket = new WebSocket(`ws://${host}:${port}/api/watch`, {
      headers: { [DESKTOP_TOKEN_HEADER]: backendDesktopToken },
      handshakeTimeout: 5_000,
    });
  } catch (error) {
    logDesktop("power.stream_connect_failed", { error: String(error?.stack || error) });
    schedulePowerStreamRetry();
    return;
  }
  powerStream = socket;
  socket.on("open", () => {
    powerStreamConnected = true;
    logDesktop("power.stream_open");
  });
  socket.on("message", (data) => {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.type === "ping") return;
    // 汇聚流同时包含远程后端事件；只有本机后端的事件能影响本机空闲判定。
    if (!isPowerLocalEvent(message.serverId, powerLocalServerId)) return;
    if (!message.event) {
      if (message.type === "resync") powerOnBackendChange("resync");
      return;
    }
    powerOnBackendEvent(message.event);
  });
  socket.on("close", () => {
    if (powerStream === socket) powerStream = null;
    powerStreamConnected = false;
    if (powerRound) abortPowerRound("stream_closed", { showStopped: false });
    schedulePowerStreamRetry();
    logDesktop("power.stream_closed");
  });
  socket.on("error", (error) => {
    logDesktop("power.stream_error", { error: String(error?.message || error) });
  });
}

function schedulePowerStreamRetry() {
  if (!powerConfig.enabled || powerStreamRetryTimer) return;
  powerStreamRetryTimer = setTimeout(() => {
    powerStreamRetryTimer = null;
    connectPowerStream();
  }, 2_000);
  powerStreamRetryTimer.unref?.();
}

function closePowerStream() {
  if (powerStreamRetryTimer) {
    clearTimeout(powerStreamRetryTimer);
    powerStreamRetryTimer = null;
  }
  const socket = powerStream;
  powerStream = null;
  powerStreamConnected = false;
  if (socket) {
    try {
      socket.close();
    } catch {
      // 已断开
    }
  }
}

/** 本机后端的任何一个事件都让当前轮失效；任务刚开始/刚结束的瞬时工作也能被序号变化捕获。 */
function powerOnBackendEvent(event) {
  powerSnapshot = null;
  powerSnapshotPending = null;
  if (
    powerRound &&
    !powerShutdownCommitted &&
    (powerRound.phase === "arming" || powerRound.phase === "counting" || powerRound.phase === "committing")
  ) {
    logDesktop("power.backend_event", { type: typeof event?.type === "string" ? event.type : "", botId: event?.botId });
    abortPowerRound("backend_event", { showStopped: true });
  }
}

function powerOnBackendChange(reason) {
  powerSnapshot = null;
  powerSnapshotPending = null;
  if (powerRound) abortPowerRound(reason, { showStopped: false });
}

async function fetchPowerSnapshot() {
  const requestedAtWall = Date.now();
  if (!backendDesktopToken) {
    if (!powerUnavailableLogged) {
      powerUnavailableLogged = true;
      logDesktop("power.unavailable", { reason: "backend_not_managed" });
    }
    return null;
  }
  powerUnavailableLogged = false;
  try {
    // 唯一时间戳参数 + no-store：确保到期复核拿到的是这一次新查询的结果。
    const data = await desktopApiFetch(`/__desktop/power/idle?at=${requestedAtWall}`, {
      timeoutMs: POWER_SNAPSHOT_TIMEOUT_MS,
      cache: "no-store",
    });
    return { data, requestedAtWall, atMono: performance.now(), atWall: Date.now() };
  } catch (error) {
    logDesktop("power.snapshot_failed", { error: String(error?.stack || error) });
    return null;
  }
}

async function refreshPowerSnapshot(force = false) {
  const nowMono = performance.now();
  if (!force && powerSnapshot && nowMono - powerSnapshot.atMono < POWER_SNAPSHOT_POLL_MS) return powerSnapshot;
  if (powerSnapshotPending) return powerSnapshotPending;
  const request = fetchPowerSnapshot();
  powerSnapshotPending = request;
  try {
    const result = await request;
    // 只接受最新一次请求的结果，避免事件后旧请求回填过期快照。
    if (result && powerSnapshotPending === request) powerSnapshot = result;
    return result;
  } finally {
    if (powerSnapshotPending === request) powerSnapshotPending = null;
  }
}

function powerWindowState() {
  if (!powerRound) return { phase: "idle", secondsLeft: 0 };
  if (powerRound.phase === "counting") {
    const left = (powerRound.endsMono - performance.now()) / 1000;
    return { phase: "counting", secondsLeft: Math.max(0, left) };
  }
  return { phase: powerRound.phase === "skipped" ? "skipped" : powerRound.phase === "stopped" ? "stopped" : "idle", secondsLeft: 0 };
}

function pushPowerState() {
  if (!powerWindow || powerWindow.isDestroyed()) return;
  if (powerWindow.webContents.isDestroyed() || powerWindow.webContents.isLoading()) return;
  powerWindow.webContents.send("power:state", powerWindowState());
}

function powerWindowBounds() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const area = display.workArea;
  const width = Math.min(360, Math.max(280, area.width - 40));
  const height = 190;
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}

function ensurePowerWindow() {
  if (powerWindow && !powerWindow.isDestroyed()) return powerWindow;
  powerWindowReady = false;
  powerWindowHeartbeatAt = 0;
  const bounds = powerWindowBounds();
  powerWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    title: "Sbot",
    autoHideMenuBar: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#181a1f" : "#fafbfc",
    webPreferences: {
      preload: path.join(appDir, "preload-power.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  powerWindow.setAlwaysOnTop(true, "floating");
  const thisWindow = powerWindow;
  powerWindow.on("closed", () => {
    // 已被主动关闭或替换的窗口不再反向撤销新一轮
    if (powerWindow !== thisWindow) return;
    powerWindow = null;
    powerWindowReady = false;
    powerWindowHeartbeatAt = 0;
    if (powerRound) abortPowerRound("window_closed", { showStopped: false });
  });
  powerWindow.on("unresponsive", () => abortPowerRound("window_unresponsive", { showStopped: false }));
  powerWindow.webContents.on("render-process-gone", () => abortPowerRound("window_gone", { showStopped: false }));
  powerWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  powerWindow.webContents.on("will-navigate", (event, url) => {
    if (url === powerWindow?.webContents.getURL()) return;
    event.preventDefault();
  });
  powerWindow.webContents.on("did-finish-load", () => pushPowerState());
  powerWindow.once("ready-to-show", () => {
    if (powerWindow && !powerWindow.isDestroyed()) powerWindow.showInactive();
    tryStartPowerCountdown();
  });
  void powerWindow.loadFile(path.join(appDir, "countdown.html"));
  logDesktop("power.window_open", bounds);
  return powerWindow;
}

function closePowerWindow() {
  const win = powerWindow;
  powerWindow = null;
  powerWindowReady = false;
  powerWindowHeartbeatAt = 0;
  if (win && !win.isDestroyed()) {
    logDesktop("power.window_close");
    win.close();
  }
}

function powerWindowHealthy() {
  if (!powerWindow || powerWindow.isDestroyed() || !powerWindowReady) return false;
  if (!powerWindow.isVisible() || powerWindow.isMinimized()) return false;
  return performance.now() - powerWindowHeartbeatAt <= POWER_HEARTBEAT_TIMEOUT_MS;
}

function cursorInsidePowerWindow() {
  if (!powerWindow || powerWindow.isDestroyed()) return false;
  const point = screen.getCursorScreenPoint();
  const bounds = powerWindow.getBounds();
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
}

function abortPowerRound(reason, { showStopped = true, keepWindow = false } = {}) {
  if (!powerRound) {
    if (!showStopped && !keepWindow) closePowerWindow();
    return;
  }
  const previous = powerRound;
  const canShow = showStopped && (previous.phase === "counting" || previous.phase === "stopped" || previous.phase === "skipped");
  powerRound = canShow
    ? { id: previous.id, phase: "stopped", periodKey: previous.periodKey, stopUntilMono: performance.now() + POWER_STOPPED_VISIBLE_MS }
    : null;
  powerSnapshot = null;
  if (canShow) {
    ensurePowerWindow();
    pushPowerState();
  } else if (!keepWindow) {
    closePowerWindow();
  }
  logDesktop("power.round_aborted", { reason, phase: previous.phase, shown: canShow });
}

function powerTrackConditions({ allowCommitting = false } = {}) {
  if (!powerConfig.enabled || powerShutdownCommitted) return { ok: false, reason: "disabled" };
  if (!allowCommitting && powerCommitInProgress) return { ok: false, reason: "committing" };
  const period = currentPowerPeriod();
  if (!period) return { ok: false, reason: "outside_period" };
  if (period.key === powerConfig.skippedPeriod) return { ok: false, reason: "skipped" };
  if (period.key === powerConfig.attemptedPeriod) return { ok: false, reason: "attempted" };
  if (!powerSessionUnlocked()) return { ok: false, reason: "locked_or_unknown" };
  if (installInProgress) return { ok: false, reason: "update_installing" };
  if (isQuitting) return { ok: false, reason: "quitting" };
  const idle = powerIdleSeconds();
  if (idle < requiredIdleSeconds(powerConfig)) return { ok: false, reason: "user_active" };
  // 唤醒/解锁后重新累计清醒空闲，不继承睡眠前或锁屏期间的计时。
  if (!isPowerAwakeReady(performance.now(), powerAwakeSinceMono, requiredIdleSeconds(powerConfig))) {
    return { ok: false, reason: "awake_warmup" };
  }
  return { ok: true, period, idle };
}

async function maybeStartPowerRound() {
  if (powerRound || powerWindow || powerCommitInProgress || powerShutdownCommitted) return;
  const tracked = powerTrackConditions();
  if (!tracked.ok) return;
  if (!powerStreamConnected) return;
  const snapshot = await refreshPowerSnapshot(true);
  if (!powerRound && !powerWindow) {
    if (!snapshot || !isPowerSnapshotIdle(snapshot.data)) return;
    const after = powerTrackConditions();
    if (!after.ok || after.period.key !== tracked.period.key) return;
    if (!powerStreamConnected) return;
    const id = randomUUID();
    powerRound = {
      id,
      phase: "arming",
      periodKey: tracked.period.key,
      baseSeq: snapshot.data.activitySeq,
      generation: snapshot.data.generation,
      createdMono: performance.now(),
      stopUntilMono: 0,
    };
    ensurePowerWindow();
    pushPowerState();
    logDesktop("power.round_arming", { periodKey: tracked.period.key, baseSeq: snapshot.data.activitySeq });
  }
}

function tryStartPowerCountdown() {
  if (!powerRound || powerRound.phase !== "arming") return;
  if (!powerWindowReady) return;
  if (!powerWindow || powerWindow.isDestroyed() || !powerWindow.isVisible() || powerWindow.isMinimized()) return;
  const tracked = powerTrackConditions();
  if (!tracked.ok || tracked.period.key !== powerRound.periodKey) {
    abortPowerRound(`ready_check:${tracked.reason}`, { showStopped: true });
    return;
  }
  if (!powerStreamConnected || !powerWindowHealthy()) {
    abortPowerRound("ready_not_healthy", { showStopped: false });
    return;
  }
  const started = performance.now();
  powerRound = {
    ...powerRound,
    phase: "counting",
    startedMono: started,
    endsMono: started + powerCountdownMs(),
  };
  logDesktop("power.countdown_start", { periodKey: powerRound.periodKey, countdownMs: powerCountdownMs() });
  pushPowerState();
}

async function checkPowerSnapshotForRound(roundId, { commit = false, sinceWall = 0 } = {}) {
  // 提交时必须新发一次请求，不复用可能在提交前就发出的 in-flight/缓存快照。
  const snapshot = commit ? await fetchPowerSnapshot() : await refreshPowerSnapshot(true);
  if (commit) {
    if (!snapshot) return { ok: false, reason: "snapshot_failed" };
    if (snapshot.requestedAtWall < sinceWall) return { ok: false, reason: "snapshot_stale" };
    powerSnapshotPending = null;
    powerSnapshot = snapshot;
  }
  if (!powerRound || powerRound.id !== roundId) return { ok: false, reason: "round_changed" };
  if (!snapshot) return { ok: false, reason: "snapshot_failed" };
  if (!isPowerSnapshotIdle(snapshot.data)) return { ok: false, reason: "task_active" };
  if (snapshot.data.generation !== powerRound.generation) return { ok: false, reason: "backend_changed" };
  if (snapshot.data.activitySeq !== powerRound.baseSeq) return { ok: false, reason: "activity_changed" };
  return { ok: true, snapshotAtWall: snapshot.atWall };
}

async function commitPowerShutdown() {
  if (!powerRound || powerRound.phase !== "counting" || powerCommitInProgress || powerShutdownCommitted) return;
  const round = powerRound;
  const commitStartedWall = Date.now();
  powerRound = { ...round, phase: "committing" };
  powerCommitInProgress = true;
  let failed = null;
  try {
    // 给键鼠、取消与 watch 事件一个确定的处理窗口；期间任何一项都会先撤销本轮执行权。
    await new Promise((resolve) => setTimeout(resolve, powerCommitGraceMs));
    let checked = { ok: false, reason: "round_changed" };
    if (powerRound && powerRound.id === round.id) {
      checked = await checkPowerSnapshotForRound(round.id, { commit: true, sinceWall: commitStartedWall });
    }
    if (!checked.ok) {
      failed = checked.reason;
    } else {
      // 让已排队的事件回调先跑完，再同步复核；之后到动作之间不再有 await 之外的决策等待。
      await new Promise((resolve) => setImmediate(resolve));
      if (!powerRound || powerRound.id !== round.id) {
        failed = "round_changed";
      } else {
        const tracked = powerTrackConditions({ allowCommitting: true });
        if (!tracked.ok || tracked.period.key !== round.periodKey) failed = tracked.reason || "period_changed";
        else if (!powerStreamConnected) failed = "stream_closed";
        else if (!powerWindowHealthy()) failed = "window_unhealthy";
        else if (powerIdleSeconds() < requiredIdleSeconds(powerConfig)) failed = "user_active";
        else if (!isPowerAwakeReady(performance.now(), powerAwakeSinceMono, requiredIdleSeconds(powerConfig))) failed = "awake_warmup";
        else if (!powerSessionUnlocked()) failed = "locked_or_unknown";
        else if (installInProgress) failed = "update_installing";
        else if (isQuitting) failed = "quitting";
      }
    }
    if (!failed) {
      // 提交前先锁存本时段已尝试，失败、受阻或结果未知都不自动重发。
      powerConfig = { ...powerConfig, attemptedPeriod: round.periodKey };
      try {
        savePowerConfig();
      } catch (error) {
        failPowerConfigWrite(error, "attempt_latch");
        failed = "attempt_latch_failed";
      }
    }
    if (failed) {
      logDesktop("power.commit_aborted", { reason: failed, periodKey: round.periodKey });
      powerRound = null;
      closePowerWindow();
      return;
    }
    powerShutdownCommitted = true;
    closePowerWindow();
    logDesktop("power.shutdown_commit", {
      periodKey: round.periodKey,
      snapshotAtWall: checked.snapshotAtWall,
      commitStartedWall,
      packaged: app.isPackaged,
      test: testMode,
    });
    const result = await performShutdownAction({
      platform: process.platform,
      packaged: app.isPackaged,
      testMode,
      dataDir,
      periodKey: round.periodKey,
    });
    if (!result.ok) {
      powerShutdownCommitted = false;
      logDesktop("power.shutdown_failed", { code: result.code, message: result.message, dryRun: result.dryRun === true });
    } else {
      logDesktop("power.shutdown_requested", { dryRun: result.dryRun === true });
      if (result.dryRun) powerShutdownCommitted = false;
    }
    powerRound = null;
  } finally {
    powerCommitInProgress = false;
  }
}

function skipPowerPeriod(source) {
  const period = currentPowerPeriod();
  if (!period) return false;
  const keepWindow = !!powerWindow && !powerWindow.isDestroyed();
  abortPowerRound("skipped", { showStopped: false, keepWindow });
  powerConfig = { ...powerConfig, skippedPeriod: period.key };
  try {
    savePowerConfig();
  } catch (error) {
    failPowerConfigWrite(error, "skip");
    return false;
  }
  powerRound = {
    id: randomUUID(),
    phase: "skipped",
    periodKey: period.key,
    stopUntilMono: performance.now() + POWER_STOPPED_VISIBLE_MS,
  };
  if (!keepWindow) ensurePowerWindow();
  pushPowerState();
  logDesktop("power.skip_period", { periodKey: period.key, source });
  return true;
}

async function powerTick() {
  if (powerTickRunning) return;
  powerTickRunning = true;
  try {
    if (!powerConfig.enabled) {
      if (powerRound) abortPowerRound("disabled", { showStopped: false });
      return;
    }
    const mono = performance.now();
    const wall = Date.now();
    const monoGap = powerLastTickMono ? mono - powerLastTickMono : 0;
    const wallGap = powerLastTickWall ? wall - powerLastTickWall : 0;
    if (monoGap > 3_000 || wallGap > 3_000 || Math.abs(wallGap - monoGap) > 2_000) {
      abortPowerRound("timer_gap", { showStopped: false });
      powerSnapshot = null;
      logDesktop("power.timer_gap", { monoGap, wallGap });
    }
    powerLastTickMono = mono;
    powerLastTickWall = wall;

    if (powerRound && (powerRound.phase === "stopped" || powerRound.phase === "skipped")) {
      const idleSec = powerIdleSeconds();
      if (idleSec >= 0 && idleSec < 1) powerRound.stopUntilMono = mono + POWER_STOPPED_VISIBLE_MS;
      const inside = cursorInsidePowerWindow();
      if (!inside && idleSec >= 5 && mono >= powerRound.stopUntilMono) {
        logDesktop("power.stopped_window_close", { phase: powerRound.phase });
        powerRound = null;
        closePowerWindow();
      } else {
        pushPowerState();
      }
      return;
    }

    const period = currentPowerPeriod();
    if (!period) {
      if (powerRound) abortPowerRound("period_end", { showStopped: false });
      return;
    }
    if (powerRound && powerRound.periodKey !== period.key) {
      abortPowerRound("period_changed", { showStopped: false });
      return;
    }
    if (period.key === powerConfig.skippedPeriod || period.key === powerConfig.attemptedPeriod) {
      if (powerRound) abortPowerRound("period_exhausted", { showStopped: false });
      return;
    }
    if (!powerSessionUnlocked()) {
      if (powerRound) abortPowerRound("session_locked", { showStopped: false });
      return;
    }

    if (!powerRound) {
      if (!powerWindow) await maybeStartPowerRound();
      return;
    }

    if (powerRound.phase === "arming") {
      if (mono - powerRound.createdMono > POWER_WINDOW_READY_TIMEOUT_MS + 2_000) {
        abortPowerRound("window_ready_timeout", { showStopped: false });
      }
      return;
    }

    if (powerRound.phase === "counting") {
      const idleSec = powerIdleSeconds();
      if (idleSec < 0 || idleSec < requiredIdleSeconds(powerConfig)) {
        abortPowerRound("input", { showStopped: true });
        return;
      }
      if (!powerWindowHealthy()) {
        abortPowerRound("window_health", { showStopped: false });
        return;
      }
      if (mono >= powerRound.endsMono) {
        await commitPowerShutdown();
        return;
      }
      const roundId = powerRound.id;
      powerRound.snapshotChecking = powerRound.snapshotChecking === true;
      if (!powerRound.snapshotChecking && mono - (powerRound.lastSnapshotMono || 0) >= POWER_SNAPSHOT_POLL_MS) {
        powerRound.lastSnapshotMono = mono;
        powerRound.snapshotChecking = true;
        void (async () => {
          try {
            const checked = await checkPowerSnapshotForRound(roundId);
            if (!checked.ok) abortPowerRound(checked.reason, { showStopped: true });
          } finally {
            if (powerRound && powerRound.id === roundId) powerRound.snapshotChecking = false;
          }
        })();
      }
      pushPowerState();
    }
  } catch (error) {
    logDesktop("power.tick_failed", { error: String(error?.stack || error) });
    abortPowerRound("tick_failed", { showStopped: false });
  } finally {
    powerTickRunning = false;
  }
}

function scheduleUpdateRetry() {
  if (updateRetryTimer) return;
  if (!immediateUpdateIntent && !desktopUpdateConfig.autoInstallIdle) return;
  const delay = Math.min(30_000 * 2 ** updateRetryAttempt, UPDATE_RETRY_CAP_MS);
  updateRetryAttempt = Math.min(updateRetryAttempt + 1, 6);
  logDesktop("update.retry_scheduled", { delay, attempt: updateRetryAttempt });
  updateRetryTimer = setTimeout(() => {
    updateRetryTimer = null;
    if (installInProgress) return;
    if (updateState.state === "ready" || updateState.state === "downloading") return;
    if (updateState.state === "error") {
      updateState = { ...updateState, state: "idle", progress: 0 };
      pushUpdateState();
    }
    requestUpdateCheck?.("retry");
  }, delay);
  updateRetryTimer.unref?.();
}

function noteUpdateFailure(message) {
  const now = Date.now();
  if (now - lastUpdateFailureHandledAt < 1000) return;
  lastUpdateFailureHandledAt = now;
  if (immediateUpdateIntent) {
    immediateUpdateIntent.attempts = (immediateUpdateIntent.attempts || 0) + 1;
    if (immediateUpdateIntent.attempts >= 5) {
      immediateUpdateIntent = null;
      sendCommandResult({ ok: false, code: "update_failed", message: "更新下载失败，请稍后重试" });
      logDesktop("update.command_failed", { attempts: 5, error: message });
    }
  }
  if (immediateUpdateIntent || desktopUpdateConfig.autoInstallIdle) scheduleUpdateRetry();
}

async function beginImmediateUpdate() {
  if (installInProgress) return { ok: false, code: "busy", message: "正在更新，请稍候" };
  const policy = updaterPolicyFor(process.platform, app.isPackaged);
  if (policy.mode !== "auto" || !updaterConfigured) {
    return { ok: false, code: "updater_unavailable", message: policy.message || "当前环境不支持自动更新（仅安装版客户端）" };
  }
  if (updateState.state === "ready") {
    const requestId = newUpdateRequestId();
    immediateUpdateIntent = { requestId, at: Date.now(), attempts: 0 };
    const ok = await installReadyUpdate("command", requestId);
    if (ok) {
      logDesktop("update.command_install", { version: updateState.version });
      return { ok: true, code: "installing", message: "正在更新并重启" };
    }
    immediateUpdateIntent = null;
    return { ok: false, code: "package_invalid", message: "更新包校验失败，未安装" };
  }
  if (!immediateUpdateIntent) {
    immediateUpdateIntent = { requestId: newUpdateRequestId(), at: Date.now(), attempts: 0 };
  }
  logDesktop("update.command_intent", { state: updateState.state, version: updateState.version });
  if (updateState.state === "error") {
    updateState = { ...updateState, state: "idle", progress: 0 };
    pushUpdateState();
  }
  if (updateState.state !== "downloading") requestUpdateCheck?.("command");
  return {
    ok: true,
    code: "pending",
    message: updateState.state === "downloading" ? "更新下载中，完成后自动重启" : "正在检查更新，就绪后自动重启",
  };
}

function setupUpdater() {
  const policy = updaterPolicyFor(process.platform, app.isPackaged);
  if (policy.mode !== "auto") {
    // 源码态与非 Windows 平台明确降级：不启动 electron-updater，更新入口只保留「下载最新版本」
    if (policy.mode === "manual") {
      updateState = { state: "manual", progress: 0, version: "", notes: "", reason: policy.reason };
    }
    logDesktop("update.disabled", { reason: policy.reason, platform: process.platform });
    return;
  }
  if (testMode) {
    // 隔离自检/冒烟模式不发起真实更新检查与下载（先按平台策略判定，冒烟才能看到真实降级原因）
    logDesktop("update.disabled", { reason: "test_mode", platform: process.platform });
    return;
  }
  if (updaterConfigured) return;
  updaterConfigured = true;
  sanitizeUpdaterCache();
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = {
    info: (message) => logDesktop("update.log", { level: "info", message: String(message) }),
    warn: (message) => logDesktop("update.log", { level: "warn", message: String(message) }),
    error: (message) => logDesktop("update.log", { level: "error", message: String(message) }),
    debug: (message) => logDesktop("update.log", { level: "debug", message: String(message) }),
  };
  autoUpdater.on("checking-for-update", () => logDesktop("update.checking"));
  autoUpdater.on("update-not-available", () => {
    logDesktop("update.not_available", { current: app.getVersion() });
    updateFlowStarted = false;
    updateRetryAttempt = 0;
    if (immediateUpdateIntent) {
      immediateUpdateIntent = null;
      logDesktop("update.command_no_update");
      sendCommandResult({ ok: false, code: "no_update", message: "当前已是最新版本，未重启" });
    }
  });
  autoUpdater.on("update-available", (info) => {
    const sameTarget =
      updateState.version === info.version &&
      (updateState.state === "ready" || updateState.state === "downloading");
    if (sameTarget) {
      logDesktop("update.available_same_target", { version: info.version, state: updateState.state });
      return;
    }
    updateFlowStarted = true;
    updateState = {
      state: "downloading",
      progress: 0,
      version: info.version,
      notes: normalizeReleaseNotes(info.releaseNotes),
    };
    updateRetryAttempt = 0;
    logDesktop("update.available", { version: info.version, notes: updateState.notes });
    pushUpdateState();
    autoUpdater.downloadUpdate().catch((err) => {
      logDesktop("update.download_start_failed", { error: String(err?.stack || err) });
      noteUpdateFailure(String(err?.message || err));
    });
  });
  autoUpdater.on("download-progress", (progress) => {
    if (updateState.state !== "downloading") return;
    updateState = { ...updateState, progress: progress.percent };
    pushUpdateState();
  });
  autoUpdater.on("update-downloaded", (info) => {
    updateState = {
      state: "ready",
      progress: 100,
      version: info.version,
      notes: normalizeReleaseNotes(info.releaseNotes) || updateState.notes,
    };
    updateFlowStarted = false;
    updateRetryAttempt = 0;
    const dir = updaterCacheDir();
    if (dir) {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "installed-version"), info.version);
      } catch (error) {
        logDesktop("update.marker_failed", { error: String(error) });
      }
    }
    logDesktop("update.downloaded", { version: info.version });
    pushUpdateState();
    if (immediateUpdateIntent) {
      const requestId = immediateUpdateIntent.requestId;
      setTimeout(() => {
        void installReadyUpdate("command", requestId).then((ok) => {
          if (!ok) immediateUpdateIntent = null;
        });
      }, 200);
    }
  });
  autoUpdater.on("error", (err) => {
    logDesktop("update.error", { error: String(err?.stack || err) });
    if (updateFlowStarted) {
      updateState = {
        state: "error",
        progress: updateState.progress,
        version: updateState.version,
        notes: updateState.notes,
      };
      updateFlowStarted = false;
      pushUpdateState();
    }
    noteUpdateFailure(String(err?.message || err));
  });
  let checkPending = false;
  const checkForUpdates = (source) => {
    if (checkPending) return;
    if (updateState.state === "downloading") return;
    checkPending = true;
    logDesktop("update.check_start", { current: app.getVersion(), source });
    autoUpdater
      .checkForUpdates()
      .catch((err) => {
        logDesktop("update.check_failed", { source, error: String(err?.stack || err) });
        noteUpdateFailure(String(err?.message || err));
      })
      .finally(() => {
        checkPending = false;
      });
  };
  requestUpdateCheck = checkForUpdates;
  setTimeout(() => checkForUpdates("startup"), 3000).unref?.();
  setInterval(() => checkForUpdates("periodic"), UPDATE_CHECK_INTERVAL_MS).unref?.();
  startIdleMonitor();
  if (desktopUpdateConfig.autoInstallIdle) {
    // 启动即已启用自动模式：若已有就绪包，等空闲监测自动安装；否则稍后由周期/重试检查拉取
    setTimeout(() => {
      if (desktopUpdateConfig.autoInstallIdle && updateState.state === "idle") checkForUpdates("auto-enabled");
    }, 3500).unref?.();
  }
}

ipcMain.on("notification:show", (event, payload) => {
  if (!Notification.isSupported()) return;
  const { title, body, botId } = payload ?? {};
  if (typeof title !== "string" || typeof body !== "string") return;
  const notice = new Notification({ title, body, icon: trayIconPath(), silent: payload?.silent === true });
  notice.on("click", () => {
    showMainWindow();
    logDesktop("notification.click", { botId });
    if (typeof botId === "string" && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("notification:click", botId);
    }
  });
  notice.on("failed", (_event, error) => logDesktop("notification.failed", { error: String(error) }));
  notice.show();
});

function resolveDownloadDir() {
  const raw = typeof downloadPrefs.path === "string" ? downloadPrefs.path.trim() : "";
  if (raw && raw !== "下载" && path.isAbsolute(raw)) return raw;
  return app.getPath("downloads");
}

function uniqueSavePath(dir, filename) {
  const parsed = path.parse(filename);
  let target = path.join(dir, filename);
  for (let i = 1; existsSync(target); i += 1) {
    target = path.join(dir, `${parsed.name} (${i})${parsed.ext}`);
  }
  return target;
}

ipcMain.handle("auth:get-status", () =>
  authBridgeCall(() => desktopApiFetch("/api/auth/status", { timeoutMs: 8000 })),
);
ipcMain.handle("auth:set-password", (_event, password) =>
  authBridgeCall(async () => {
    const result = await desktopApiFetch("/__desktop/auth/password", {
      method: "POST",
      body: { password: typeof password === "string" ? password : "" },
      timeoutMs: 8000,
    });
    return { status: result?.status };
  }),
);
ipcMain.handle("auth:clear-password", () =>
  authBridgeCall(async () => {
    const result = await desktopApiFetch("/__desktop/auth/password", { method: "DELETE", timeoutMs: 8000 });
    return { status: result?.status };
  }),
);
ipcMain.handle("auth:create-machine-token", (_event, label) =>
  authBridgeCall(async () => {
    const result = await desktopApiFetch("/__desktop/auth/machine-token", {
      method: "POST",
      body: { label: typeof label === "string" ? label : "" },
      timeoutMs: 8000,
    });
    return { token: result?.token, count: result?.count };
  }),
);

function setupDownloads() {
  session.defaultSession.on("will-download", (_event, item) => {
    const dir = resolveDownloadDir();
    const filename = item.getFilename();
    try {
      mkdirSync(dir, { recursive: true });
    } catch (error) {
      logDesktop("download.dir_failed", { dir, error: String(error?.stack || error) });
    }
    if (downloadPrefs.ask !== false) {
      item.setSaveDialogOptions({ defaultPath: path.join(dir, filename) });
      logDesktop("download.ask", { filename, dir });
    } else {
      const target = uniqueSavePath(dir, filename);
      item.setSavePath(target);
      logDesktop("download.silent", { filename, dir, target });
    }
    item.once("done", (_doneEvent, state) => {
      logDesktop("download.done", { filename, state, savePath: item.getSavePath() });
      // 用户主动取消不算失败；被中断（磁盘/权限等）时告知渲染层，不只留日志
      if (state === "interrupted" && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("download:failed", { filename });
      }
    });
  });
}

ipcMain.on("download:set-prefs", (_event, payload) => {
  const pathValue = typeof payload?.path === "string" && payload.path.trim() ? payload.path.trim() : "下载";
  downloadPrefs = { path: pathValue, ask: payload?.ask !== false };
  logDesktop("download.prefs", downloadPrefs);
});

ipcMain.handle("download:choose-dir", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openDirectory", "createDirectory"],
    defaultPath: resolveDownloadDir(),
  });
  return result.canceled ? "" : (result.filePaths[0] ?? "");
});

ipcMain.handle("clipboard:write-image", async (_event, payload) => {
  try {
    const bytes = Buffer.from(payload ?? []);
    if (!bytes.length) {
      logDesktop("clipboard.write_image_failed", { reason: "empty" });
      return false;
    }
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) {
      logDesktop("clipboard.write_image_failed", { reason: "decode" });
      return false;
    }
    // Electron 45 的 Clipboard 只有 W3C 风格的异步 write(ClipboardItem[])，不再提供 writeImage
    await clipboard.write([
      new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) }),
    ]);
    logDesktop("clipboard.write_image", { size: image.getSize() });
    return true;
  } catch (error) {
    logDesktop("clipboard.write_image_failed", { error: String(error?.stack || error) });
    return false;
  }
});

ipcMain.handle("file:show-in-folder", async (_event, filePath) => {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) return false;
  const fileExists = existsSync(filePath);
  const target = fileExists ? filePath : path.dirname(filePath);
  if (!existsSync(target)) {
    logDesktop("file.show_in_folder", { path: filePath, ok: false, reason: "missing" });
    return false;
  }
  if (fileExists) {
    shell.showItemInFolder(filePath);
  } else {
    const error = await shell.openPath(target);
    if (error) {
      logDesktop("file.show_in_folder", { path: filePath, ok: false, error });
      return false;
    }
  }
  logDesktop("file.show_in_folder", { path: filePath, ok: true, fileExists });
  return true;
});

ipcMain.handle("file:inspect-path", (_event, inputPath) => inspectLocalPath(inputPath));

ipcMain.on("window:minimize", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});
ipcMain.on("window:toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on("window:close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});
ipcMain.handle("window:is-maximized", (event) => {
  return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
});
ipcMain.on("window:set-prefs", (_event, payload) => {
  // 不支持的平台（如 Linux）不持久化 launch=true，避免「看起来已开启但实际未生效」
  windowPrefs = {
    launch: loginItemSupported() && payload?.launch === true,
    minimize: payload?.minimize !== false,
  };
  logDesktop("window.prefs", windowPrefs);
  applyLoginItem({ fromUser: true });
});
ipcMain.handle("window:capabilities", () => ({ loginItem: loginItemSupported() }));
// 关于页显示的应用版本：打包态即安装包版本（与自动更新比对同源），源码态读桌面壳 package.json
ipcMain.handle("app:version", () => appVersion);

ipcMain.handle("update:get-state", (event) => {
  if (!isTrustedMainWindowSender(event) && !isTrustedUpdateWindowSender(event)) return null;
  return updateState;
});
ipcMain.handle("update:show-window", (event) => {
  if (!isTrustedMainWindowSender(event) && !isTrustedUpdateWindowSender(event)) return false;
  showUpdateWindow();
  return true;
});
ipcMain.handle("update:action", async (event) => {
  if (!isTrustedUpdateWindowSender(event)) {
    logDesktop("update.action_rejected", { reason: "untrusted_sender" });
    return { ok: false, code: "untrusted_sender", message: "无法确认来源，未执行更新" };
  }
  if (updateState.state === "ready") {
    const ok = await installReadyUpdate("window");
    return ok ? { ok: true, code: "installing" } : { ok: false, code: "install_failed", message: "更新包校验或安装启动失败" };
  }
  if (updateState.state === "error") {
    logDesktop("update.retry", { version: updateState.version });
    updateState = { state: "idle", progress: 0, version: updateState.version, notes: updateState.notes };
    pushUpdateState();
    requestUpdateCheck?.("manual-retry");
    return { ok: true, code: "retrying" };
  }
  return { ok: false, code: "not_ready", message: "更新尚不可用" };
});
function updatePublicConfig() {
  const policy = updaterPolicyFor(process.platform, app.isPackaged);
  return {
    autoInstallIdle: desktopUpdateConfig.autoInstallIdle,
    canAutoInstall: policy.canAutoInstall,
    updaterMode: policy.mode,
    reason: policy.reason,
    message: policy.message,
  };
}

ipcMain.handle("update:get-config", (event) => {
  if (!isTrustedMainWindowSender(event)) return { ok: false, code: "untrusted_sender", message: "无法确认来源" };
  return { ok: true, config: updatePublicConfig() };
});
ipcMain.handle("update:set-config", async (event, payload) => {
  if (!isTrustedMainWindowSender(event)) {
    return { ok: false, code: "untrusted_sender", message: "无法确认来源，仅本机桌面窗口可修改更新设置" };
  }
  const desired = payload?.autoInstallIdle;
  if (typeof desired !== "boolean") {
    return { ok: false, code: "bad_request", message: "更新设置无效" };
  }
  if (!mainWindowFocused() || !hasRecentLocalUserAction()) {
    return { ok: false, code: "no_user_action", message: "未检测到本机窗口操作，未修改更新设置" };
  }
  const policy = updaterPolicyFor(process.platform, app.isPackaged);
  if (desired && !policy.canAutoInstall) {
    return { ok: false, code: "unsupported", message: policy.message || "当前环境不支持空闲自动更新（仅安装版客户端）" };
  }
  desktopUpdateConfig.autoInstallIdle = desired;
  idleSince = 0;
  saveDesktopUpdateState();
  logDesktop("update.config", { autoInstallIdle: desired });
  if (desired) {
    startIdleMonitor();
    if (updateState.state === "idle") requestUpdateCheck?.("auto-enabled");
  }
  return { ok: true, config: updatePublicConfig() };
});
ipcMain.handle("update:command", async (event, payload) => {
  if (!isTrustedMainWindowSender(event)) {
    logDesktop("update.command_rejected", { reason: "untrusted_sender" });
    return { ok: false, code: "untrusted_sender", message: "无法确认来源：仅本机 Sbot 桌面窗口可执行更新重启" };
  }
  if (payload?.trusted !== true) {
    return { ok: false, code: "untrusted_event", message: "无法确认本机用户操作，未执行更新重启" };
  }
  if (!mainWindowFocused() || !hasRecentLocalUserAction()) {
    logDesktop("update.command_rejected", { reason: "no_local_user_action" });
    return { ok: false, code: "no_user_action", message: "未检测到本机用户操作，未执行更新重启" };
  }
  if (payload?.local !== true) {
    return { ok: false, code: "not_local_conversation", message: "仅本机服务的对话中可执行更新重启" };
  }
  if (!isExplicitUpdateCommand(payload?.command)) {
    return { ok: false, code: "invalid_command", message: "不是明确的更新重启指令" };
  }
  const result = await beginImmediateUpdate();
  logDesktop("update.command", { ok: result.ok, code: result.code });
  return result;
});
ipcMain.handle("update:open-latest", async (event) => {
  if (!isTrustedMainWindowSender(event) && !isTrustedUpdateWindowSender(event)) return false;
  await shell.openExternal(RELEASES_URL);
  return true;
});
ipcMain.handle("update:open-external", async (event, url) => {
  if (!isTrustedMainWindowSender(event) && !isTrustedUpdateWindowSender(event)) return false;
  if (typeof url === "string" && /^https?:\/\//i.test(url)) await shell.openExternal(url);
  return true;
});
ipcMain.on("update:close-window", (event) => {
  // 只关闭更新窗口：下载/安装流程与状态保留在主进程，从更新入口可再次打开
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && win === updateWindow) {
    logDesktop("update.window_close");
    win.close();
  }
});

function isTrustedPowerWindowSender(event) {
  if (!powerWindow || powerWindow.isDestroyed()) return false;
  if (event.sender !== powerWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== powerWindow.webContents.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === "file:" && path.basename(decodeURIComponent(url.pathname)) === "countdown.html";
  } catch {
    return false;
  }
}

function powerPublicConfig() {
  return {
    enabled: powerConfig.enabled,
    start: powerConfig.start,
    end: powerConfig.end,
    idleMinutes: powerConfig.idleMinutes,
    skippedPeriod: powerConfig.skippedPeriod,
    attemptedPeriod: powerConfig.attemptedPeriod,
    supported: powerSupportedFor(process.platform),
    backendAvailable: !!backendDesktopToken,
  };
}

function registerPowerIpc() {
  ipcMain.handle("power:get-config", (event) => {
    if (!isTrustedMainWindowSender(event)) {
      return { ok: false, code: "untrusted_sender", message: "无法确认来源，未读取空闲关机设置" };
    }
    return { ok: true, config: powerPublicConfig() };
  });
  ipcMain.handle("power:set-config", (event, payload) => {
    if (!isTrustedMainWindowSender(event)) {
      return { ok: false, code: "untrusted_sender", message: "仅本机桌面窗口可修改空闲关机设置" };
    }
    if (!powerSupportedFor(process.platform)) {
      return { ok: false, code: "unsupported", message: "仅 Windows 桌面客户端支持空闲关机" };
    }
    if (!mainWindowFocused() || !hasRecentLocalUserAction()) {
      return { ok: false, code: "no_user_action", message: "未检测到本机窗口操作，未修改空闲关机设置" };
    }
    const raw = {
      enabled: payload?.config?.enabled,
      start: payload?.config?.start,
      end: payload?.config?.end,
      idleMinutes: payload?.config?.idleMinutes,
      skippedPeriod: powerConfig.skippedPeriod,
      attemptedPeriod: powerConfig.attemptedPeriod,
    };
    const validated = validatePowerConfig(raw);
    if (!validated.ok) {
      return { ok: false, code: "invalid_config", message: `空闲关机设置无效（${validated.reason}）` };
    }
    if (!powerConfig.enabled && validated.config.enabled && payload?.confirmed !== true) {
      return { ok: false, code: "confirmation_required", message: "启用空闲关机需要先确认影响整机" };
    }
    if (payload?.config?.start !== powerConfig.start || payload?.config?.end !== powerConfig.end) {
      validated.config.skippedPeriod = "";
      validated.config.attemptedPeriod = "";
    }
    if (!validated.config.enabled) {
      validated.config.skippedPeriod = "";
      validated.config.attemptedPeriod = "";
    }
    const previous = powerConfig;
    powerConfig = validated.config;
    abortPowerRound("settings_changed", { showStopped: false });
    try {
      savePowerConfig();
    } catch (error) {
      powerConfig = previous;
      failPowerConfigWrite(error, "settings");
      return { ok: false, code: "save_failed", message: "空闲关机设置未保存，已停用" };
    }
    syncPowerMonitor();
    logDesktop("power.config", { config: powerPublicConfig(), source: "settings" });
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send("power:config-changed", powerPublicConfig());
    }
    return { ok: true, config: powerPublicConfig() };
  });
  ipcMain.on("power:ready", (event) => {
    if (!isTrustedPowerWindowSender(event)) return;
    if (!powerRound || powerRound.phase !== "arming") return;
    powerWindowReady = true;
    powerWindowHeartbeatAt = performance.now();
    logDesktop("power.window_ready");
    tryStartPowerCountdown();
  });
  ipcMain.on("power:heartbeat", (event) => {
    if (!isTrustedPowerWindowSender(event)) return;
    powerWindowHeartbeatAt = performance.now();
  });
  ipcMain.on("power:skip", (event) => {
    if (!isTrustedPowerWindowSender(event)) return;
    if (!skipPowerPeriod("window")) logDesktop("power.skip_rejected");
  });
}

registerPowerIpc();
const gotLock = app.requestSingleInstanceLock();
if (process.platform === "win32") app.setAppUserModelId("com.fukcrz.sbot");
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    mkdirSync(dataDir, { recursive: true });
    logDesktop("app.ready", { version: appVersion, packaged: app.isPackaged, dataDir, platform: process.platform });
    if (applicationMenuModeFor(process.platform) === "mac") {
      // macOS 必须有最小应用菜单，否则 Cmd+C/V/X/A/Z/Q/H 全部失效
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]),
      );
    } else {
      Menu.setApplicationMenu(null);
    }
    try {
      await startBackend();
      installDesktopAuthHeaders();
      setupDownloads();
      await loadWindowPrefs();
      loadDesktopUpdateState();
      loadPowerConfig();
      const loginStart = launchedAtLogin();
      if (testMode && process.env.SBOT_CAPTURE !== "0") {
        const win = createWindow();
        // 自检截图模式：按需加载，正常启动不加载这段代码
        const { runTestCapture } = await import("./capture.js");
        const captureRoot = process.env.SBOT_CAPTURE_ROOT || (app.isPackaged ? app.getPath("userData") : repoRoot);
        await runTestCapture(win, { repoRoot: captureRoot, logDesktop });
        stopBackend();
        app.exit(0);
        return;
      }
      if (testMode) logDesktop("test.capture_skipped", { reason: "SBOT_CAPTURE=0" });
      createTray();
      // 登录启动且允许驻留托盘（托盘可用）时只起后台，不弹窗；用户从托盘或再次启动唤起
      const startHidden = loginStart && windowPrefs.minimize && !!tray;
      createWindow({ show: !startHidden });
      if (startHidden) logDesktop("app.login_start_hidden");
      setupUpdater();
      syncPowerMonitor();
      powerMonitor.on("lock-screen", () => powerOnBackendChange("lock_screen"));
      powerMonitor.on("suspend", () => powerOnBackendChange("suspend"));
      powerMonitor.on("unlock-screen", () => {
        powerLastTickMono = performance.now();
        powerLastTickWall = Date.now();
        powerAwakeSinceMono = performance.now();
        powerSnapshot = null;
        powerOnBackendChange("unlock_screen");
      });
      powerMonitor.on("resume", () => {
        powerLastTickMono = performance.now();
        powerLastTickWall = Date.now();
        powerAwakeSinceMono = performance.now();
        powerSnapshot = null;
        powerOnBackendChange("resume");
      });
      void verifyPendingUpdateOnStartup().catch((error) => {
        logDesktop("update.verify_failed", { error: String(error?.stack || error) });
      });
    } catch (error) {
      logDesktop("startup.failed", { error: String(error?.stack || error) });
      stopBackend();
      app.exit(1);
    }
  });

  // 托盘常驻：关闭主窗口只隐藏，退出统一走托盘菜单
  app.on("window-all-closed", () => {});
  if (process.platform === "darwin") {
    // macOS 点击 Dock 图标时恢复主窗口（窗口被关闭/隐藏后）
    app.on("activate", () => {
      showMainWindow();
    });
  }

  app.on("before-quit", () => {
    isQuitting = true;
    stopPowerMonitor();
    stopBackend();
  });
}
