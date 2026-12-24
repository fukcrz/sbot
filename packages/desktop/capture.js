// 桌面壳自检：仅在 SBOT_DESKTOP_TEST=1 时由 main.js 动态加载，不进入正常启动路径。
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export async function runTestCapture(win, { repoRoot, logDesktop }) {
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
  // 预加载桥提供的应用版本（关于页取的就是它）
  const appVersion = await win.webContents.executeJavaScript(
    "window.sbotDesktop?.getAppVersion?.().catch(() => '')",
  );
  logDesktop("test.app_version", { appVersion });
  logDesktop("DESKTOP_OK", { shot, title, bots, appVersion });
}
