import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, session, shell } from "electron";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { inspectLocalPath } from "./localPath.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronUpdater from "electron-updater";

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
const dataDir = process.env.SBOT_DATA_DIR || path.join(app.getPath("userData"), "sbot-data");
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

async function isHealthy() {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function startBackend() {
  if (await isHealthy()) {
    logDesktop("backend.already_running", { baseUrl });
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
  };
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
    if (backendChild === child) backendChild = null;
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
  try {
    const yml = readFileSync(path.join(process.resourcesPath, "app-update.yml"), "utf8");
    const name = /^updaterCacheDirName:\s*(.+)$/m.exec(yml)?.[1]?.trim().replace(/^["']|["']$/g, "");
    if (name) return path.join(app.getPath("cache"), name);
  } catch {
    // 读不到 app-update.yml 时不做缓存校验
  }
  return "";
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

function setupUpdater() {
  if (!app.isPackaged) {
    logDesktop("update.disabled", { reason: "not_packaged" });
    return;
  }
  if (updaterConfigured) return;
  updaterConfigured = true;
  sanitizeUpdaterCache();
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (message) => logDesktop("update.log", { level: "info", message: String(message) }),
    warn: (message) => logDesktop("update.log", { level: "warn", message: String(message) }),
    error: (message) => logDesktop("update.log", { level: "error", message: String(message) }),
    debug: (message) => logDesktop("update.log", { level: "debug", message: String(message) }),
  };
  autoUpdater.on("checking-for-update", () => logDesktop("update.checking"));
  autoUpdater.on("update-not-available", () => logDesktop("update.not_available", { current: app.getVersion() }));
  autoUpdater.on("update-available", (info) => {
    updateFlowStarted = true;
    updateState = {
      state: "downloading",
      progress: 0,
      version: info.version,
      notes: normalizeReleaseNotes(info.releaseNotes),
    };
    logDesktop("update.available", { version: info.version, notes: updateState.notes });
    pushUpdateState();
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
    const dir = updaterCacheDir();
    if (dir) {
      try {
        writeFileSync(path.join(dir, "installed-version"), info.version);
      } catch (error) {
        logDesktop("update.marker_failed", { error: String(error) });
      }
    }
    logDesktop("update.downloaded", { version: info.version });
    pushUpdateState();
  });
  autoUpdater.on("error", (err) => {
    logDesktop("update.error", { error: String(err?.stack || err) });
    if (!updateFlowStarted) return;
    updateState = { state: "error", progress: updateState.progress, version: updateState.version, notes: updateState.notes };
    pushUpdateState();
  });
  let checkPending = false;
  const checkForUpdates = (source) => {
    if (updateFlowStarted || checkPending) return;
    if (updateState.state === "downloading" || updateState.state === "ready") return;
    checkPending = true;
    logDesktop("update.check_start", { current: app.getVersion(), source });
    autoUpdater
      .checkForUpdates()
      .catch((err) => {
        logDesktop("update.check_failed", { source, error: String(err?.stack || err) });
      })
      .finally(() => {
        checkPending = false;
      });
  };
  setTimeout(() => checkForUpdates("startup"), 3000).unref?.();
  setInterval(() => checkForUpdates("periodic"), UPDATE_CHECK_INTERVAL_MS).unref?.();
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

ipcMain.handle("update:get-state", () => updateState);
ipcMain.handle("update:show-window", () => {
  showUpdateWindow();
});
ipcMain.handle("update:action", async () => {
  if (updateState.state === "ready") {
    logDesktop("update.install", { version: updateState.version });
    autoUpdater.quitAndInstall(true, true);
    return;
  }
  if (updateState.state === "error") {
    logDesktop("update.retry", { version: updateState.version });
    updateFlowStarted = true;
    updateState = { state: "downloading", progress: 0, version: updateState.version };
    pushUpdateState();
    try {
      await autoUpdater.downloadUpdate();
    } catch (err) {
      logDesktop("update.retry_failed", { error: String(err?.stack || err) });
    }
  }
});
ipcMain.handle("update:open-latest", async () => {
  await shell.openExternal(RELEASES_URL);
});
ipcMain.handle("update:open-external", async (_event, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) await shell.openExternal(url);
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
      setupDownloads();
      await loadWindowPrefs();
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
