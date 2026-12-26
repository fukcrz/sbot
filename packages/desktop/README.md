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

- `main.js`：窗口、后端子进程、托盘与后台运行、自动更新状态机与缓存校验、空闲自动安装与明确指令授权、重启核验、`SBOT_DESKTOP_TEST=1` 自检截图（输出到 `.tmp/desktop/shot.png`；打包态可用 `SBOT_CAPTURE_ROOT` 指定根目录）、日志写入数据目录 `desktop.log`。
- `preload.cjs`：暴露 `window.sbotDesktop`：`platform`、`customTitlebar`、窗口控制（`minimize` / `toggleMaximize` / `close` / `isMaximized` / `onMaximizedChange`）、`getPathForFile(file)`、`inspectPath(path)`（经 `file:inspect-path` IPC 用 `localPath.js` 校验本机路径是否目录）、`showItemInFolder(path)`、下载偏好与目录选择、通知、更新桥（`updateGetState` / `updateShow` / `onUpdateStatus` / `updateGetConfig` / `updateSetConfig` / `updateCommand` / `onUpdateCommandResult` / `onUpdateResult` / `onDraftStateQuery` / `replyDraftState`）等。
- `localPath.js`：本机路径校验（`fs.statSync`），返回 `{ isDirectory, path, name }` 或 `null`，供拖放目录识别使用。
- `preload-update.cjs`：向更新窗口暴露 `window.sbotUpdate`（`getState` / `onStatus` / `action` / `openLatest` / `openExternal` / `close`）。
- `update.html` / `update.css` / `update.js`：更新窗口三态版式与更新说明区域，由主进程 IPC 驱动；截图预览 `npx electron packages/desktop/capture-update.js` 输出到 `.tmp/desktop/update-<state>-<theme>.png`。
- `scripts/prepare.mjs`：打包前 esbuild 产物准备。
- `build/icon.ico`、`build/icon.png`、`icon.webp`：安装包/窗口图标。

## 自动更新

- 仅打包态启用（`app.isPackaged`）；启动后 3 秒静默 `checkForUpdates()`，之后每 30 分钟检查（只在 `downloading` 时跳过，就绪时仍检查；发现与就绪版本不同的更高版本会重新下载）。`autoDownload = false`、`autoInstallOnAppQuit = false` 关闭库内置自动下载与退出时自动安装；发现可用版本后主进程在 `update-available` 仍主动 `downloadUpdate()` 后台下载（同一目标版本已在下载/就绪时跳过重复，与设置是否开启无关），但不会自动安装。安装只由「空闲自动安装」（设置中默认关，`desktop-update.json` 的 `autoInstallIdle`）或本机明确指令触发。
- 更新状态通过 `update:status` IPC 推给主窗口：左下角「设置」上方显示更新入口（下载中 `正在更新 0.1.x` + 百分比 + 进度条、已就绪 `更新已就绪 0.1.x`、失败 `更新失败`），点击经 `update:show-window` 打开更新窗口；更新窗口仍展示更新说明与三态版式。
- 空闲自动安装：每 5 秒采样，后端经私有 token 通道 `GET /__desktop/update/idle` 报告各 Bot 根会话/运行中 Worker/压缩/待执行调度为空闲（归档 Bot 不计），渲染层 `update:draft-state-query` / `update:draft-state-reply` 回报无未发草稿/附件/引用/发送中；连续 60 秒空闲后复核再 `quitAndInstall(true, true)`。
- 立即更新指令：本机客户端本机服务会话输入整条 `/update-restart`（或「更新并重启」「立即更新重启」「请帮我更新重启」等固定短句，整条精确匹配、无附件/目录/引用），不发送为聊天消息。主进程校验可信主窗口 sender、主 frame、渲染层 `nativeEvent.isTrusted`（`payload.trusted`）、窗口聚焦、`powerMonitor.getSystemIdleTime() <= 5`、`payload.local`、白名单命令，任一不满足即拒绝并提示；通过后不等空闲、不看草稿，就绪则立即安装，否则置 `immediateUpdateIntent`，下载完成后自动安装；无更新时提示「当前已是最新版本，未重启」。远程聊天/模型文本不会进入该路径。
- 就绪包校验（安装门槛）：目标版本严格更高；真实缓存目录（`%LOCALAPPDATA%\<updaterCacheDirName>`）下 `pending/update-info.json` 的 `fileName` 精确等于 `Sbot-Setup-<version>.exe`、`sha512` 非空、安装文件存在且非空；只用本轮 `update-downloaded` 的版本。`installed-version` 标记仍用于尽力清理差分缓存，失败只记日志。
- 安装单飞（`installInProgress`）：`quitAndInstall` 抛错或 15 秒内未退出会回滚 pending、报 `install_not_triggered`，提示「未能启动安装程序，未重启」。
- 重启后核验：退出前写 `pending`（`requestId`/`fromVersion`/`toVersion`/`source`/`botId`）；新主进程启动后核对 `app.getVersion()` 与后端 `/api/health` 版本一致，生成 `result`，经系统通知与私有 token 通道 `POST /__desktop/update/notice` 向后端追加幂等、不入模型上下文的 `[Sbot 桌面更新]` Bot 会话消息（`requestId` 幂等）。重复启动不重复投递；安装器未拉起新进程时只能下次启动补核。
- 后端私有通道：子后端经 `SBOT_DESKTOP_TOKEN` 获得每进程随机 token，仅在拿到 token 时注册 `GET /__desktop/update/idle` 与 `POST /__desktop/update/notice`，`x-sbot-desktop-token` + `timingSafeEqual` 校验；无 token/错 token 403，无安装/重启接口。
- 更新源为公开的 `github.com/fukcrz/sbot` Release（`publish` 配置在 `package.json` 的 `build` 字段）；应用版本取 `packages/desktop/package.json` 的 `version`；发版用 `npm run release:prepare -- <x.y.z> [push]`，GitHub Actions 自动构建并上传安装包与 `latest.yml`。
- 发版说明由 `scripts/release-notes.mjs` 按上一标签到当前提交的非 `chore`/`docs`/`test`/`style`/`build`/`ci` 提交标题生成，写入 GitHub Release body，客户端更新窗口直接展示该内容。
- 首次启用：旧版本不含本功能，需先人工安装包含本功能的新版本，再在本机设置「更新」区开启「空闲时自动安装更新」（默认关，非安装版显示「仅安装版支持」）；之后版本自动更新，或在本机会话输入 `/update-restart`。

## 界面桥接

- 自绘标题栏：`BrowserWindow` 使用 `titleBarStyle: "hidden"`；Web 端通过 `window.sbotDesktop.customTitlebar` 启用 `packages/web/src/styles/desktop.css` 与 `WindowControls` 组件。顶部三栏标题区域可拖动，右上角最小化/最大化/关闭按钮通过 IPC 控制窗口，与顶栏其它图标共用 `.ib` 悬停样式。
- 附件：Web 端在发送附件时检测 `window.sbotDesktop.getPathForFile`：存在时以 `{ type: "local-path", path, copy }` 发送（`copy` 取设置项 `copyFiles`），否则上传文件内容；拖入目录时以 `{ type: "local-dir", path, name }` 只发送原路径引用，始终不复制目录内容。其余界面与 Web 版一致。
- 附件卡片：桌面壳且当前服务器为本机（`server.local`）时，非媒体类文件卡片显示「打开所在目录」按钮，经 `file:show-in-folder` IPC 调 `shell.showItemInFolder` 并在资源管理器中选中文件；原文件已移走但所在目录仍在时打开该目录，文件与目录都不存在时返回失败并提示「文件不存在」；Web 端与远程服务器不显示该按钮。
