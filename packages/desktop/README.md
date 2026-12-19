# Sbot 桌面客户端

Windows 客户端（Electron 壳）：启动本地后端并把 Web UI 作为窗口加载，同时提供同机文件路径桥（`window.sbotDesktop.getPathForFile`），供聊天附件在 `copyFiles` 关闭时只登记原始路径。

## 运行

```bash
npm run desktop
```

- 默认端口 `37459`，数据目录为 Electron `userData/sbot-data`（可用 `SBOT_PORT` / `SBOT_DATA_DIR` 覆盖）。
- 若本机 `127.0.0.1:37459` 已有后端在运行则直接复用，否则以 `node --import tsx packages/backend/src/index.ts` 启动子进程，退出时一并结束。
- 远程后端仍在 Web UI 设置中的服务器列表里添加和切换。

## 文件

- `main.js`：窗口、后端子进程与 `SBOT_DESKTOP_TEST=1` 自检截图（输出到 `.tmp/desktop/shot.png`）。
- `preload.cjs`：通过 `contextBridge` 暴露 `window.sbotDesktop.platform` 与 `getPathForFile(file)`。

## 界面桥接

Web 端在发送附件时检测 `window.sbotDesktop.getPathForFile`：存在时以 `{ type: "local-path", path, copy }` 发送（`copy` 取设置项 `copyFiles`），否则上传文件内容。其余界面与 Web 版一致。

## 更新页

- `update.html` / `update.css` / `update.js`：更新窗口版式（下载中、已就绪、失败三态，亮/暗两套配色）。状态由宿主调用 `window.updateView({ state, progress, version })` 驱动。
- 目前只完成版式，未接入 `electron-updater` 与更新窗口创建。
- 截图预览：`npx electron packages/desktop/capture-update.js`，输出到 `.tmp/desktop/update-<state>-<theme>.png`。
