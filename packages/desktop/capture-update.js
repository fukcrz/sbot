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

const sampleNotes =
  '<p>· 自绘标题栏、托盘常驻、下载位置设置与桌面通知<br>· 修复文本预览滚动容器与固定顶栏</p><ul><li>更新说明改为富文本渲染</li><li>更新窗口新增关闭按钮</li></ul><p><code>update.html</code> <strong>样式</strong>调整，详见 <a href="https://github.com/fukcrz/sbot/releases/latest">Release</a></p><script>document.body.dataset.pwned = "1"</script><style>body{display:none}</style><p>结束</p>';

const variants = [
  { state: "downloading", progress: 98, theme: "light", notes: sampleNotes },
  { state: "ready", version: "1.13.1", theme: "light", notes: sampleNotes },
  { state: "error", theme: "light", notes: sampleNotes },
  { state: "downloading", progress: 98, theme: "dark", notes: sampleNotes },
  { state: "ready", version: "1.13.1", theme: "dark", notes: sampleNotes },
  { state: "error", theme: "dark", notes: sampleNotes },
];

app.whenReady().then(async () => {
  mkdirSync(outDir, { recursive: true });
  const win = new BrowserWindow({
    width: 420,
    height: 560,
    frame: false,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  for (const v of variants) {
    const q = new URLSearchParams({ state: v.state, theme: v.theme });
    if (v.progress != null) q.set("progress", String(v.progress));
    if (v.version) q.set("version", v.version);
    if (v.notes) q.set("notes", v.notes);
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
