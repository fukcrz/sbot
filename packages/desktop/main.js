import { app, BrowserWindow, Menu, shell } from "electron";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const port = Number(process.env.SBOT_PORT || 37459);
const host = "127.0.0.1";
const backendHost = process.env.SBOT_HOST || host;
const baseUrl = `http://${host}:${port}`;
const START_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 300;
const dataDir = process.env.SBOT_DATA_DIR || path.join(app.getPath("userData"), "sbot-data");
const testMode = process.env.SBOT_DESKTOP_TEST === "1";

let backendChild = null;
let mainWindow = null;

function logDesktop(msg, extra = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), scope: "desktop", msg, ...extra }));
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
  const backendEntry = path.join(repoRoot, "packages", "backend", "src", "index.ts");
  const nodeBin = process.env.SBOT_NODE_BIN || "node";
  logDesktop("backend.spawn", { nodeBin, backendEntry, port, dataDir });
  const child = spawn(nodeBin, ["--import", "tsx", backendEntry], {
    cwd: repoRoot,
    env: {
      ...process.env,
      SBOT_PORT: String(port),
      SBOT_HOST: backendHost,
      SBOT_DATA_DIR: dataDir,
    },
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
    if (await isHealthy()) {
      logDesktop("backend.ready", { baseUrl });
      return;
    }
    await new Promise((r) => setTimeout(r, HEALTH_POLL_MS));
  }
  throw new Error(`local backend not ready at ${baseUrl}`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#111214",
    autoHideMenuBar: true,
    title: "Sbot",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  Menu.setApplicationMenu(null);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(baseUrl)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    logDesktop("window.load_failed", { code, description, url });
  });
  void mainWindow.loadURL(baseUrl);
  logDesktop("window.loading", { baseUrl });
  return mainWindow;
}

async function runTestCapture(win) {
  await new Promise((resolve) => {
    if (!win.webContents.isLoading()) return resolve();
    win.webContents.once("did-finish-load", resolve);
  });
  await new Promise((r) => setTimeout(r, 2500));
  const dir = path.join(repoRoot, ".tmp", "desktop");
  mkdirSync(dir, { recursive: true });
  const image = await win.webContents.capturePage();
  const shot = path.join(dir, "shot.png");
  writeFileSync(shot, image.toPNG());
  logDesktop("test.capture", { shot });
  const title = await win.webContents.executeJavaScript("document.title");
  const bots = await win.webContents.executeJavaScript(
    "fetch('/api/bots').then(r => r.json()).then(x => Array.isArray(x) ? x.length : -1).catch(() => -2)",
  );
  logDesktop("test.summary", { title, bots });
  logDesktop("DESKTOP_OK", { shot, title, bots });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await startBackend();
      const win = createWindow();
      if (testMode) {
        await runTestCapture(win);
        app.exit(0);
      }
    } catch (error) {
      logDesktop("startup.failed", { error: String(error?.stack || error) });
      app.exit(1);
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", () => {
    if (backendChild && !backendChild.killed) {
      logDesktop("backend.stop", { pid: backendChild.pid });
      backendChild.kill();
    }
  });
}
