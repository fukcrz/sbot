# Sbot 桌面客户端

Windows Electron 客户端：启动本地后端并把 Web UI 作为窗口加载，提供自绘窗口标题栏、同机文件路径桥（`window.sbotDesktop.getPathForFile`）与自动更新。

## 运行

源码态：

```bash
npm run desktop
```

- 默认端口 `7268`，数据目录为 Electron `userData/sbot-data`（可用 `SBOT_PORT` / `SBOT_DATA_DIR` 覆盖）。
- 若本机 `127.0.0.1:7268` 已有后端在运行则直接复用，否则以 `node --import tsx packages/backend/src/index.ts` 启动子进程，退出时一并结束。
- 远程后端仍在 Web UI 设置中的服务器列表里添加和切换。

打包安装包：

```bash
npm run desktop:build
```

- 安装包为 NSIS 向导式安装，默认安装到 `%LOCALAPPDATA%\Programs\Sbot`（per-user，免管理员）；加 `/S` 可静默安装。
- 产物在 `dist/desktop/`：`Sbot-Setup-<version>.exe`、`latest.yml`、`*.blockmap`。
- 先由 `packages/desktop/scripts/prepare.mjs` 用 esbuild 把 `main.js` 打成 `dist/main.mjs`、把 `packages/backend` 打成单文件 ESM `dist/backend.mjs`；`packages/web/dist` 一起作为 `extraResources` 随包分发。
- 打包态以 Electron 自带 Node（`ELECTRON_RUN_AS_NODE=1`）启动 `resources/backend.mjs`，传入 `SBOT_STATIC_DIR=resources/web`、`SBOT_VERSION=app.getVersion()` 和数据目录 `userData/sbot-data`。
- 安装包目标为 Windows x64 NSIS，oneClick、per-user、免管理员；未配置代码签名证书。

## 托盘与后台运行

- 启动后创建系统托盘图标（源码态用 `build/icon.ico`，打包态用 `resources/tray.ico`）；左键单击切换主窗口显示/隐藏。
- 关闭主窗口（`close` 事件）改为隐藏窗口并写 `window.hide_to_tray` 日志，首次隐藏弹出气泡提示；进程与本地后端继续运行。
- 托盘右键菜单：显示主窗口 / 重启本地后端 / 退出；只有“退出”走 `app.quit()` 并结束本地后端子进程。
- 再次启动客户端触发 `second-instance` 时显示并聚焦已有主窗口。

## 文件

- `main.js`：窗口、后端子进程、托盘与后台运行、自动更新状态机与缓存校验、`SBOT_DESKTOP_TEST=1` 自检截图（输出到 `.tmp/desktop/shot.png`；打包态可用 `SBOT_CAPTURE_ROOT` 指定根目录）、日志写入数据目录 `desktop.log`。
- `preload.cjs`：暴露 `window.sbotDesktop`：`platform`、`customTitlebar`、窗口控制（`minimize` / `toggleMaximize` / `close` / `isMaximized` / `onMaximizedChange`）、`getPathForFile(file)`、`inspectPath(path)`（经 `file:inspect-path` IPC 用 `localPath.js` 校验本机路径是否目录）、`showItemInFolder(path)`、下载偏好与目录选择、通知、更新桥（`updateGetState` / `updateShow` / `onUpdateStatus`）等。
- `localPath.js`：本机路径校验（`fs.statSync`），返回 `{ isDirectory, path, name }` 或 `null`，供拖放目录识别使用。
- `preload-update.cjs`：向更新窗口暴露 `window.sbotUpdate`（`getState` / `onStatus` / `action` / `openLatest` / `openExternal` / `close`）。
- `update.html` / `update.css` / `update.js`：更新窗口三态版式与更新说明区域，由主进程 IPC 驱动；截图预览 `npx electron packages/desktop/capture-update.js` 输出到 `.tmp/desktop/update-<state>-<theme>.png`。
- `scripts/prepare.mjs`：打包前 esbuild 产物准备。
- `build/icon.ico`、`build/icon.png`、`icon.webp`：安装包/窗口图标。

## 自动更新

- 仅打包态启用（`app.isPackaged`）；启动后 3 秒静默 `checkForUpdates()`，有新版本自动后台下载，不自动弹出更新窗口。
- 更新状态通过 `update:status` IPC 推给主窗口：左下角「设置」上方显示更新入口（下载中 `正在更新 0.1.x` + 百分比 + 进度条、已就绪 `更新已就绪 0.1.x`、失败 `更新失败`），点击经 `update:show-window` 打开更新窗口。
- 更新窗口显示更新说明：取 electron-updater 从 GitHub Release body 得到的 `releaseNotes`，滚动区域内展示；下载中/已就绪/失败三态均可见。
- 检查更新前校验更新缓存：`app-update.yml` 的 `updaterCacheDirName` 目录里保存 `installed-version` 标记，只有标记等于当前应用版本时才保留 `installer.exe` 供差分下载；否则清掉旧缓存从头整包下载，避免差分拼装校验失败后进度从 40%+ 重置回 1%。`update-downloaded` 时把标记写成新版本号。
- `update-available` / `download-progress` / `update-downloaded` / `error` 只更新状态并推送，不再自动弹出窗口；更新流程中的错误显示失败入口，可打开窗口“重试下载”或打开最新 Release。
- 按钮“更新并重启”调用 `autoUpdater.quitAndInstall(true, true)`（静默安装并重启，向导式 NSIS 不弹出安装界面）；应用退出时结束本地后端，重启后新版本继续使用原数据目录。
- 更新源为公开的 `github.com/fukcrz/sbot` Release（`publish` 配置在 `package.json` 的 `build` 字段）。
- 应用版本取 `packages/desktop/package.json` 的 `version`；发版时用 `npm run release:prepare -- <x.y.z> [push]` 同步版本并打 `v<x.y.z>` 标签，GitHub Actions 自动构建并上传安装包与 `latest.yml`。
- 发版说明由 `scripts/release-notes.mjs` 按上一标签到当前提交的非 `chore`/`docs`/`test`/`style`/`build`/`ci` 提交标题生成，写入 GitHub Release body，客户端更新窗口直接展示该内容。

## 界面桥接

- 自绘标题栏：`BrowserWindow` 使用 `titleBarStyle: "hidden"`；Web 端通过 `window.sbotDesktop.customTitlebar` 启用 `packages/web/src/styles/desktop.css` 与 `WindowControls` 组件。顶部三栏标题区域可拖动，右上角最小化/最大化/关闭按钮通过 IPC 控制窗口，与顶栏其它图标共用 `.ib` 悬停样式。
- 附件：Web 端在发送附件时检测 `window.sbotDesktop.getPathForFile`：存在时以 `{ type: "local-path", path, copy }` 发送（`copy` 取设置项 `copyFiles`），否则上传文件内容；拖入目录时以 `{ type: "local-dir", path, name }` 只发送原路径引用，始终不复制目录内容。其余界面与 Web 版一致。
- 附件卡片：桌面壳且当前服务器为本机（`server.local`）时，非媒体类文件卡片显示「打开所在目录」按钮，经 `file:show-in-folder` IPC 调 `shell.showItemInFolder` 并在资源管理器中选中文件；原文件已移走但所在目录仍在时打开该目录，文件与目录都不存在时返回失败并提示「文件不存在」；Web 端与远程服务器不显示该按钮。
