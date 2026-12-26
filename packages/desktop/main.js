import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, session, shell } from "electron";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { inspectLocalPath } from "./localPath.js";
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
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const UPDATE_IDLE_MS = 60_000;
const UPDATE_IDLE_POLL_MS = 5_000;
const UPDATE_COMMAND_USER_IDLE_SEC = 5;
const RENDERER_QUERY_TIMEOUT_MS = 1_500;
const INSTALL_QUIT_GUARD_MS = 15_000;
const DESKTOP_TOKEN_HEADER = "x-sbot-desktop-token";
const dataDir = process.env.SBOT_DATA_DIR || path.join(app.getPath("userData"), "sbot-data");
const desktopUpdateFile = path.join(dataDir, "desktop-update.json");
const testMode = process.env.SBOT_DESKTOP_TEST === "1";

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
const pendingDraftQueries = new Map();
let lastLocalBotId = null;
let downloadPrefs = { path: "下载", ask: true };
let windowPrefs = { launch: false, minimize: true };
let loginItemApplied = null;
const LOGIN_FLAG = "--sbot-login";
const LOGIN_ITEM_PLATFORMS = ["win32", "darwin"];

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

function normalizePendingRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.requestId !== "string" || !raw.requestId) return null;
  if (typeof raw.fromVersion !== "string" || typeof raw.toVersion !== "string") return null;
  return {
    requestId: raw.requestId,
    fromVersion: raw.fromVersion,
    toVersion: raw.toVersion,
    source: raw.source === "auto" || raw.source === "command" || raw.source === "window" ? raw.source : "window",
    botId: typeof raw.botId === "string" && raw.botId ? raw.botId : null,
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
    botId: typeof raw.botId === "string" && raw.botId ? raw.botId : null,
    verifiedAt: typeof raw.verifiedAt === "string" ? raw.verifiedAt : new Date().toISOString(),
    systemNotified: raw.systemNotified === true,
    botNotified: raw.botNotified === true,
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

async function startBackend() {
  if (await isHealthy()) {
    backendDesktopToken = null;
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
      logDesktop("backend.ready", { baseUrl });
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
  return app.isPackaged && LOGIN_ITEM_PLATFORMS.includes(process.platform);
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

function createTray() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "tray.ico")
    : path.join(__dirname, "build", "icon.ico");
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    logDesktop("tray.icon_missing", { iconPath });
    return;
  }
  tray = new Tray(icon);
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
  tray.on("click", () => toggleMainWindow());
  logDesktop("tray.created", { iconPath });
}

function createWindow({ show = true } = {}) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show,
    backgroundColor: "#111214",
    autoHideMenuBar: true,
    title: "Sbot",
    titleBarStyle: "hidden",
    webPreferences: {
      preload: path.join(appDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  Menu.setApplicationMenu(null);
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
    const icon = app.isPackaged
      ? path.join(process.resourcesPath, "tray.ico")
      : path.join(__dirname, "build", "icon.ico");
    const notice = new Notification({ title, body, icon, silent: false });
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
  if (!result || result.rendererNotified) return;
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

/** 仅给本机后端 origin 的请求注入桌面私有头；重定向或跨源请求不会携带。 */
function installDesktopAuthHeaders() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${baseOrigin}/*`] },
    (details, callback) => {
      const requestHeaders = { ...details.requestHeaders };
      try {
        if (backendDesktopToken && new URL(details.url).origin === baseOrigin) {
          requestHeaders[DESKTOP_TOKEN_HEADER] = backendDesktopToken;
        }
      } catch {
        // 非法 URL 不注入
      }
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
  const localBotId = typeof payload.localBotId === "string" && payload.localBotId ? payload.localBotId : null;
  if (localBotId) lastLocalBotId = localBotId;
  entry.resolve({ hasDraft: payload.hasDraft === true, localBotId });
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

async function postDesktopNotice(botId, text, requestId) {
  if (!botId || !backendDesktopToken) return false;
  try {
    await desktopApiFetch("/__desktop/update/notice", {
      method: "POST",
      body: { botId, text, requestId },
    });
    return true;
  } catch (error) {
    logDesktop("update.notice_failed", { error: String(error?.stack || error), status: error?.body?.error });
    return false;
  }
}

async function deliverUpdateResult() {
  const result = desktopUpdateRecord.result;
  if (!result) return;
  let changed = false;
  if (!result.systemNotified) {
    const shown = showSystemNotice(
      result.ok ? `Sbot 已更新至 ${result.toVersion}` : "Sbot 更新核验失败",
      result.message,
    );
    if (shown) {
      result.systemNotified = true;
      changed = true;
    }
  }
  if (result.botId && !result.botNotified) {
    const ok = await postDesktopNotice(
      result.botId,
      `[Sbot 桌面更新] ${result.message}`,
      `desktop-update:${result.requestId}`,
    );
    if (ok) {
      result.botNotified = true;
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
    botId: pending.botId,
    verifiedAt: new Date().toISOString(),
    systemNotified: false,
    botNotified: !pending.botId,
    rendererNotified: false,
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
  if (!app.isPackaged) {
    logDesktop("update.install_ignored", { reason: "not_packaged", source });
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
  const rendererState = await queryRendererState().catch(() => null);
  const botId = rendererState?.localBotId || lastLocalBotId || null;
  desktopUpdateRecord.pending = {
    requestId,
    fromVersion: appVersion,
    toVersion: updateState.version,
    source,
    botId,
    startedAt: new Date().toISOString(),
  };
  desktopUpdateRecord.result = null;
  saveDesktopUpdateState();
  logDesktop("update.install", {
    version: updateState.version,
    source,
    requestId,
    botId: botId ? "yes" : "no",
  });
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

function scheduleUpdateRetry() {
  if (updateRetryTimer) return;
  if (!immediateUpdateIntent && !desktopUpdateConfig.autoInstallIdle) return;
  const delay = Math.min(30_000 * 2 ** updateRetryAttempt, UPDATE_CHECK_INTERVAL_MS);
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
  if (!app.isPackaged || !updaterConfigured) {
    return { ok: false, code: "updater_unavailable", message: "当前环境不支持自动更新（仅安装版客户端）" };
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
  if (!app.isPackaged) {
    logDesktop("update.disabled", { reason: "not_packaged" });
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
  const icon = app.isPackaged
    ? path.join(process.resourcesPath, "tray.ico")
    : path.join(__dirname, "build", "icon.ico");
  const notice = new Notification({ title, body, icon, silent: payload?.silent === true });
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

ipcMain.handle("clipboard:write-image", (_event, payload) => {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(payload ?? []));
    if (image.isEmpty()) {
      logDesktop("clipboard.write_image_failed", { reason: "empty" });
      return false;
    }
    clipboard.writeImage(image);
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
  windowPrefs = { launch: payload?.launch === true, minimize: payload?.minimize !== false };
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
ipcMain.handle("update:get-config", (event) => {
  if (!isTrustedMainWindowSender(event)) return { ok: false, code: "untrusted_sender", message: "无法确认来源" };
  return { ok: true, config: { autoInstallIdle: desktopUpdateConfig.autoInstallIdle, canAutoInstall: app.isPackaged } };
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
  if (desired && !app.isPackaged) {
    return { ok: false, code: "unsupported", message: "当前环境不支持空闲自动更新（仅安装版客户端）" };
  }
  desktopUpdateConfig.autoInstallIdle = desired;
  idleSince = 0;
  saveDesktopUpdateState();
  logDesktop("update.config", { autoInstallIdle: desired });
  if (desired) {
    startIdleMonitor();
    if (updateState.state === "idle") requestUpdateCheck?.("auto-enabled");
  }
  return { ok: true, config: { autoInstallIdle: desktopUpdateConfig.autoInstallIdle, canAutoInstall: app.isPackaged } };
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
    logDesktop("app.ready", { version: appVersion, packaged: app.isPackaged, dataDir });
    try {
      await startBackend();
      installDesktopAuthHeaders();
      setupDownloads();
      await loadWindowPrefs();
      loadDesktopUpdateState();
      const loginStart = launchedAtLogin();
      if (testMode) {
        const win = createWindow();
        // 自检截图模式：按需加载，正常启动不加载这段代码
        const { runTestCapture } = await import("./capture.js");
        const captureRoot = process.env.SBOT_CAPTURE_ROOT || (app.isPackaged ? app.getPath("userData") : repoRoot);
        await runTestCapture(win, { repoRoot: captureRoot, logDesktop });
        stopBackend();
        app.exit(0);
        return;
      }
      createTray();
      // 登录启动且允许驻留托盘（托盘可用）时只起后台，不弹窗；用户从托盘或再次启动唤起
      const startHidden = loginStart && windowPrefs.minimize && !!tray;
      createWindow({ show: !startHidden });
      if (startHidden) logDesktop("app.login_start_hidden");
      setupUpdater();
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

  app.on("before-quit", () => {
    isQuitting = true;
    stopBackend();
  });
}
