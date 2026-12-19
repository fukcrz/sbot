// 更新页截图预览：electron packages/desktop/capture-update.js
// 按状态与主题分别渲染 update.html，截图输出到 .tmp/desktop/update-<state>-<theme>.png
import { app, BrowserWindow } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const pageUrl = pathToFileURL(path.join(__dirname, "update.html")).href;
const outDir = path.join(repoRoot, ".tmp", "desktop");

const variants = [
  { state: "downloading", progress: 98, theme: "light" },
  { state: "ready", version: "1.13.1", theme: "light" },
  { state: "error", theme: "light" },
  { state: "downloading", progress: 98, theme: "dark" },
  { state: "ready", version: "1.13.1", theme: "dark" },
  { state: "error", theme: "dark" },
];

app.whenReady().then(async () => {
  mkdirSync(outDir, { recursive: true });
  const win = new BrowserWindow({
    width: 1024,
    height: 768,
    frame: false,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  for (const v of variants) {
    const q = new URLSearchParams({ state: v.state, theme: v.theme });
    if (v.progress != null) q.set("progress", String(v.progress));
    if (v.version) q.set("version", v.version);
    win.setBackgroundColor(v.theme === "light" ? "#ffffff" : "#222222");
    await win.loadURL(`${pageUrl}?${q}`);
    await new Promise((r) => setTimeout(r, 900));
    const image = await win.webContents.capturePage();
    const shot = path.join(outDir, `update-${v.state}-${v.theme}.png`);
    writeFileSync(shot, image.toPNG());
    console.log(JSON.stringify({ scope: "capture-update", shot }));
  }
  app.exit(0);
});
