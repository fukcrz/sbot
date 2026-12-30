# Sbot 桌面客户端

Electron 客户端（Windows / macOS / Linux）：启动本地后端并把 Web UI 作为窗口加载，提供窗口标题栏适配、同机文件路径桥（`window.sbotDesktop.getPathForFile`）与更新入口（仅 Windows 支持应用内自动更新，macOS/Linux 首发版手动下载）。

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

- Windows：`npm run desktop:build`，NSIS 向导式安装，默认安装到 `%LOCALAPPDATA%\Programs\Sbot`（per-user，免管理员）；加 `/S` 可静默安装；产物 `Sbot-Setup-<version>.exe`、`latest.yml`、`*.blockmap`。
- macOS（x64 + arm64，不签名/不公证）：`npm run desktop:build:mac`，产物 `Sbot-<version>-<arch>.dmg`、`Sbot-<version>-<arch>.zip`、`latest-mac.yml`。
- Linux（x64 + arm64，AppImage/deb/rpm）：`npm run desktop:build:linux`，产物 `Sbot-<version>-x86_64.AppImage`（arm64 为 `Sbot-<version>-arm64.AppImage`）/ `Sbot-<version>-amd64.deb` / `Sbot-<version>-x86_64.rpm`（arm64 对应 `arm64` / `aarch64`）、`latest-linux*.yml`；构建需系统有 `rpmbuild`（rpm 包）与 `xz`。
- 隔离启动冒烟：`node scripts/desktop-smoke.mjs --exe <产物可执行文件> --platform linux|darwin|win32`（临时数据目录与独立端口，校验 `desktop.log` 关键事件与端口释放）。
- 先由 `packages/desktop/scripts/prepare.mjs` 用 esbuild 把 `main.js` 打成 `dist/main.mjs`、把 `packages/backend` 打成单文件 ESM `dist/backend.mjs`；`packages/web/dist` 一起作为 `extraResources` 随包分发。
- 打包态以 Electron 自带 Node（`ELECTRON_RUN_AS_NODE=1`）启动 `resources/backend.mjs`，传入 `SBOT_STATIC_DIR=resources/web`、`SBOT_VERSION=app.getVersion()` 和数据目录 `userData/sbot-data`。
- 安装包目标：Windows x64 NSIS（oneClick、per-user、免管理员）；macOS dmg/zip 与 Linux AppImage/deb/rpm 均未签名；未配置代码签名证书。

## 托盘与后台运行

- 启动后创建系统托盘图标（Windows 用 `tray.ico`，macOS/Linux 用 `tray.png`，源码态对应 `build/` 下同名文件）；Windows 左键单击切换主窗口显示/隐藏，macOS/Linux 以托盘菜单为主。无托盘环境（如无 AppIndicator 的 Linux 桌面）不阻塞启动，关闭窗口即退出。
- 关闭主窗口（`close` 事件）改为隐藏窗口并写 `window.hide_to_tray` 日志，Windows 首次隐藏弹出气泡提示；进程与本地后端继续运行。
- 托盘右键菜单：显示主窗口 / 重启本地后端 / 退出；只有“退出”走 `app.quit()` 并结束本地后端子进程。
- 再次启动客户端触发 `second-instance` 时显示并聚焦已有主窗口；macOS 点击 Dock 图标也会恢复主窗口。
- 平台差异纯策略在 `platform-support.js`：Windows 用自绘标题栏、自动更新、空闲关机、开机启动；macOS 用原生标题栏 + 最小应用菜单（Cmd+C/V/Q）、无自动更新（未签名）、无空闲关机；Linux 用原生标题栏、无自动更新、无空闲关机、无开机启动；托盘图标与通知图标按平台选择。

## 文件

- `main.js`：窗口、后端子进程、托盘与后台运行、自动更新状态机与缓存校验、空闲自动安装与明确指令授权、重启核验、`SBOT_DESKTOP_TEST=1` 自检截图（输出到 `.tmp/desktop/shot.png`；打包态可用 `SBOT_CAPTURE_ROOT` 指定根目录）、日志写入数据目录 `desktop.log`。
- `preload.cjs`：暴露 `window.sbotDesktop`：`platform`、`customTitlebar`、窗口控制（`minimize` / `toggleMaximize` / `close` / `isMaximized` / `onMaximizedChange`）、`getPathForFile(file)`、`inspectPath(path)`（经 `file:inspect-path` IPC 用 `localPath.js` 校验本机路径是否目录）、`showItemInFolder(path)`、下载偏好与目录选择、通知、更新桥（`updateGetState` / `updateShow` / `onUpdateStatus` / `updateGetConfig` / `updateSetConfig` / `updateCommand` / `onUpdateCommandResult` / `onUpdateResult` / `onDraftStateQuery` / `replyDraftState`）等。
- `localPath.js`：本机路径校验（`fs.statSync`），返回 `{ isDirectory, path, name }` 或 `null`，供拖放目录识别使用。
- `preload-update.cjs`：向更新窗口暴露 `window.sbotUpdate`（`getState` / `onStatus` / `action` / `openLatest` / `openExternal` / `close`）。
- `power-policy.js` / `power-action.js`：空闲关机的时段/配置/活动快照纯策略与唯一系统动作出口（非正式授权只写 dry-run）。
- `preload-power.cjs` / `countdown.html` / `countdown.css` / `countdown.js`：独立置顶倒计时窗口的桥与界面。
- `update.html` / `update.css` / `update.js`：更新窗口三态版式与更新说明区域，由主进程 IPC 驱动；截图预览 `npx electron packages/desktop/capture-update.js` 输出到 `.tmp/desktop/update-<state>-<theme>.png`。
- `scripts/prepare.mjs`：打包前 esbuild 产物准备。
- `build/icon.ico`、`build/icon.png`、`icon.webp`：安装包/窗口图标。

## 自动更新

- 仅 Windows 打包态启用（`app.isPackaged && process.platform === "win32"`）；macOS 未签名版与 Linux 首发版不启动更新器，更新入口只保留「下载最新版本」，设置页显示手动更新说明；`SBOT_DESKTOP_TEST=1` 自检/冒烟模式也跳过更新检查。Windows 启动后 3 秒静默 `checkForUpdates()`，之后每 10 分钟检查（只在 `downloading` 时跳过，就绪时仍检查；发现与就绪版本不同的更高版本会重新下载）。`autoDownload = false`、`autoInstallOnAppQuit = false` 关闭库内置自动下载与退出时自动安装；发现可用版本后主进程在 `update-available` 仍主动 `downloadUpdate()` 后台下载（同一目标版本已在下载/就绪时跳过重复，与设置是否开启无关），但不会自动安装。安装只由「空闲自动安装」（设置中默认关，`desktop-update.json` 的 `autoInstallIdle`）或本机明确指令触发。
- 更新状态通过 `update:status` IPC 推给主窗口：左下角「设置」上方显示更新入口（下载中 `正在更新 0.1.x` + 百分比 + 进度条、已就绪 `更新已就绪 0.1.x`、失败 `更新失败`），点击经 `update:show-window` 打开更新窗口；更新窗口仍展示更新说明与三态版式。
- 空闲自动安装：每 5 秒采样，后端经私有 token 通道 `GET /__desktop/update/idle` 报告各 Bot 根会话/运行中 Worker/压缩/待执行调度为空闲（归档 Bot 不计），渲染层 `update:draft-state-query` / `update:draft-state-reply` 回报无未发草稿/附件/引用/发送中；连续 60 秒空闲后复核再 `quitAndInstall(true, true)`。
- 立即更新指令：本机客户端本机服务会话输入整条 `/update-restart`（或「更新并重启」「立即更新重启」「请帮我更新重启」等固定短句，整条精确匹配、无附件/目录/引用），不发送为聊天消息。主进程校验可信主窗口 sender、主 frame、渲染层 `nativeEvent.isTrusted`（`payload.trusted`）、窗口聚焦、`powerMonitor.getSystemIdleTime() <= 5`、`payload.local`、白名单命令，任一不满足即拒绝并提示；通过后不等空闲、不看草稿，就绪则立即安装，否则置 `immediateUpdateIntent`，下载完成后自动安装；无更新时提示「当前已是最新版本，未重启」。远程聊天/模型文本不会进入该路径。
- 就绪包校验（安装门槛）：目标版本严格更高；真实缓存目录（`%LOCALAPPDATA%\<updaterCacheDirName>`）下 `pending/update-info.json` 的 `fileName` 精确等于 `Sbot-Setup-<version>.exe`、`sha512` 非空、安装文件存在且非空；只用本轮 `update-downloaded` 的版本。`installed-version` 标记仍用于尽力清理差分缓存，失败只记日志。
- 安装单飞（`installInProgress`）：`quitAndInstall` 抛错或 15 秒内未退出会回滚 pending、报 `install_not_triggered`，提示「未能启动安装程序，未重启」。
- 重启后核验：退出前写 `pending`（`requestId`/`fromVersion`/`toVersion`/`source`）；新主进程启动后核对 `app.getVersion()` 与后端 `/api/health` 版本一致，生成 `result` 并记 `update.verify` 日志。**不向任何 Bot 写消息、成功不弹通知**；仅核验失败时弹系统通知 + 界面 toast（按 `result` 幂等，重启后不重复）。设置页更新状态与更新入口不受影响；安装器未拉起新进程时只能下次启动补核。
- 后端私有通道：子后端经 `SBOT_DESKTOP_TOKEN` 获得每进程随机 token，仅在拿到 token 时注册只读 `GET /__desktop/update/idle`，`x-sbot-desktop-token` + `timingSafeEqual` 校验；无 token/错 token 403，无安装/重启接口，也无向 Bot 写消息的接口。
- 更新源为公开的 `github.com/fukcrz/sbot` Release（`publish` 配置在 `package.json` 的 `build` 字段）；应用版本取 `packages/desktop/package.json` 的 `version`；发版用 `npm run release:prepare -- <x.y.z> [push]`，GitHub Actions 自动构建并上传安装包与 `latest.yml`。
- 发版说明由 `scripts/release-notes.mjs` 按上一标签到当前提交的非 `chore`/`docs`/`test`/`style`/`build`/`ci` 提交标题生成，只含本版本变更，写入 GitHub Release body，客户端更新窗口直接展示该内容；各平台下载安装、首次打开放行、手动更新、数据目录与共存限制写在仓库根 `README.md` 的「安装桌面客户端」一节，不附加到 Release body。
- 首次启用：旧版本不含本功能，需先人工安装包含本功能的新版本，再在本机设置「更新」区开启「空闲时自动安装更新」（默认关，非安装版显示「仅安装版支持」）；之后版本自动更新，或在本机会话输入 `/update-restart`。

## 空闲关机

- 设置 → 常规 → 空闲关机，默认关；可设本地生效时段（`end < start` 跨午夜）与键鼠连续空闲分钟数。配置存 `desktop-power.json`，仅可信主窗口主 frame 可读，写入要求窗口聚焦 + 最近 5 秒本机输入，首次启用需确认影响整机。
- 任务判定走独立只读 `GET /__desktop/power/idle`（未归档 Bot 的根会话、已受理未运行输入、运行中 Worker、执行中后台任务、压缩、待投递调度、已到点 Routine；等待回答/休眠/未来排程/草稿不阻断），查询失败按忙。
- 倒计时窗口独立、无父窗口、普通置顶、不抢焦点、保留任务栏入口，主窗口最小化也显示。渲染可见后完整 60 秒；键鼠输入或后端任务事件立即撤销并按原位「已中止」显示「跳过本时段」5 秒（移动续期、悬停不收起）；手动跳过只压制当前时段并跨重启保留。
- 锁屏/挂起/会话切换/计时断档撤销；到期先复核任务、时段、锁态、输入、窗口、更新与退出状态，再提交。更新安装与关机共用互斥，任一进入准备即拒绝另一条路径。
- 唯一动作出口 `power-action.js` 在正式安装版（Windows 打包态）且非测试模式、用户显式启用时调用系统绝对路径 `shutdown.exe /s /t 0`（无 `/f`、不提权、不预先退出），失败/未知不自动重发；开发态、测试模式与其他平台只写 `power-actions.jsonl` dry-run。不注册系统计划任务或关机注册表。
- 到期新发一次任务快照，不复用提交前的缓存/在途请求；倒计时中的 watch 事件按 `serverId` 只认本机后端，远端事件不误中止；从睡眠/锁屏唤醒后重新累计清醒空闲时长。

## 界面桥接

- 自绘标题栏：`BrowserWindow` 使用 `titleBarStyle: "hidden"`；Web 端通过 `window.sbotDesktop.customTitlebar` 启用 `packages/web/src/styles/desktop.css` 与 `WindowControls` 组件。顶部三栏标题区域可拖动，右上角最小化/最大化/关闭按钮通过 IPC 控制窗口，与顶栏其它图标共用 `.ib` 悬停样式。
- 附件：Web 端在发送附件时检测 `window.sbotDesktop.getPathForFile`：存在时以 `{ type: "local-path", path, copy }` 发送（`copy` 取设置项 `copyFiles`），否则上传文件内容；拖入目录时以 `{ type: "local-dir", path, name }` 只发送原路径引用，始终不复制目录内容。其余界面与 Web 版一致。
- 附件卡片：桌面壳且当前服务器为本机（`server.local`）时，非媒体类文件卡片显示「打开所在目录」按钮，经 `file:show-in-folder` IPC 调 `shell.showItemInFolder` 并在资源管理器中选中文件；原文件已移走但所在目录仍在时打开该目录，文件与目录都不存在时返回失败并提示「文件不存在」；Web 端与远程服务器不显示该按钮。
