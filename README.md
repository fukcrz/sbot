<p align="center">
  <img src="packages/desktop/build/icon.png" width="96" height="96" alt="Sbot 应用图标">
</p>

<h1 align="center">Sbot</h1>

<p align="center">可自行部署的个人 AI 助手，在后台执行任务，在同一段对话里交付结果。</p>

<p align="center">
  <a href="https://github.com/fukcrz/sbot/releases/latest"><img src="https://img.shields.io/github/v/release/fukcrz/sbot" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64 客户端">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24-43853D" alt="源码运行需要 Node.js 24 或更高版本">
</p>

<p align="center">
  <a href="https://github.com/fukcrz/sbot/releases/latest">下载 Windows 客户端</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#文档">文档</a>
</p>

## Sbot 能做什么？

每个 **Bot** 都有一个持续的主会话。你只需要和它对话，复杂工作由它分给一个或多个 **Worker**。Worker 在独立会话里读写文件、执行命令，Bot 负责跟你确认需求、汇总结果并发回文件。

比如，把几份会议记录发给 Bot，接着说：

> 按项目整理本周的决定和待办，给我一份 Markdown 周报。没有写明负责人的，单独列出来。

整理期间，你可以继续问别的问题，或补一句「把下周到期的事项放在最前面」。拿到初稿后，直接引用文件提出修改要求，Bot 可以让原来的 Worker 接着做。

## 功能特性

### 对话与协作

- **消息与附件**：流式查看回复，引用整条消息或单个附件、也可混合追加多条引用（引用块里直接显示图片缩略图），直接预览图片、音视频、PDF、Markdown 与 Mermaid 图表（含 `.mmd` 附件），用户上传的图片与 Bot 发送的图片附件按同一套单图/图集规则显示（用户带图消息与气泡整体靠右、Bot 靠左），文本类文档选区可复制纯文本（保留换行）或加批注（批注发送成功后自动回到聊天）；Bot 可直接发送 Markdown 文档消息（支持图表、多图与文字混排，可预览、批注、引用与加入待办）；已发送的文档批注与消息批注消息也可像普通消息一样整条引用回复（快照带文档名/批注原文、意见与整体回复摘要）。
- **失败后可继续**：模型请求失败会自动按原生退避重试，仍失败时在对话里给出简洁原因与脱敏详情；可直接「继续运行」接着本轮，或「切换模型并继续」换一个主模型继续，原批注与工具结果都保留。
- **并行工作**：Worker 可以互通进度、协调文件改动。任务结束后保留会话，后续可以沿用原来的上下文。
- **多 Bot 协作**：同一后端上的 Bot 能查看彼此的专长标签、互发消息，各自保留独立的会话和记忆。
- **复用配置**：新 Bot 可以继承已有 Bot 的工作规则、记忆、Skill 和模型配置，也可以用 `.sbot.zip` 导入或导出所选内容。

### 让助手适应你的工作方式

- **规则与记忆**：`AGENTS.md` 保存要求 Worker 长期遵守的工作规则（Bot 可见以了解执行约束）；`memory/` 是 Bot 专属记忆，保存重要事实、偏好与影响自身行为的约定，Bot 派工时把必要背景交给 Worker。
- **Skill**：通过对话把常用流程和配套脚本整理成技能，供 Worker 在类似任务中复用。
- **Routine**：用自然语言安排一次性或周期性任务。到点后唤醒 Bot，触发记录和结果都在原对话里。
- **模型与用量**：为 Bot 选择供应商、模型和思考等级；Worker 可使用不同模型。按时间和模型查看 Token 用量与响应耗时分段（接收→运行、准备、首段、单轮）。

### 桌面、浏览器与远程访问

- **Windows 客户端**：自带本地后端，支持托盘后台运行、桌面通知和打开本机附件所在目录；可在「设置 → 常规 → 空闲关机」按生效时段与键鼠空闲时长自动关机（默认关）。
- **Web 界面**：从电脑或手机浏览器连接同一后端，查看历史消息并继续对话。设置访问密码后，网页与远程客户端需要先密码登录。
- **多服务器**：在「设置 → 服务器」添加远程后端，按服务器切换 Bot。不同后端不共享会话或任务。
- **Bot 排序**：同一服务内可拖动 Bot 调整顺序（桌面按住拖动、手机长按后拖动），松开自动保存，多端同步；新 Bot 追加在末尾，不同服务的 Bot 不能互相拖动。

## 快速开始

### 安装桌面客户端

从 [GitHub Releases](https://github.com/fukcrz/sbot/releases/latest) 的 **Assets** 按平台下载，均无需另装 Node.js。各平台的安装、首次打开放行、更新方式见下：

#### Windows（x64）

- **下载安装**：`Sbot-Setup-<版本号>.exe`，运行后按向导安装（per-user 安装到 `%LOCALAPPDATA%\Programs\Sbot`，免管理员；支持 `/S` 静默安装）。
- **首次打开**：安装包未做代码签名，如出现 SmartScreen 提示，选择「更多信息 → 仍要运行」。
- **更新**：支持应用内自动更新——后台下载后左下角出现更新入口，可「更新并重启」；也可在「设置 → 常规」开启「空闲时自动安装更新」（默认关闭），或在聊天输入框发送 `/update-restart` 立即更新并重启。

#### macOS（Apple 芯片 arm64 / Intel x64）

- **下载安装**：`Sbot-<版本号>-arm64.dmg`（Apple 芯片）或 `Sbot-<版本号>-x64.dmg`（Intel），打开后把 Sbot 拖进「应用程序」。`Sbot-<版本号>-<架构>.zip` 为免挂载包，内容与 dmg 相同。
- **首次打开（未签名/未公证，属预期）**：首次打开会被 Gatekeeper 拦截。
  1. macOS 15 及以上：先双击一次（提示无法验证开发者），再到「系统设置 → 隐私与安全性」，在底部点击「仍要打开」并确认；
  2. macOS 13/14：在「应用程序」里右键 Sbot → 选择「打开」；
  3. 如仍提示已损坏或无法验证，在终端执行 `xattr -dr com.apple.quarantine /Applications/Sbot.app` 后重试。
- **更新**：不支持应用内自动更新，请到 Release 页面手动下载新版本安装包覆盖安装。

#### Linux（x64 / arm64：AppImage / deb / rpm）

- **下载安装**：按架构选择 `Sbot-<版本号>-x86_64.AppImage`、`Sbot-<版本号>-amd64.deb`、`Sbot-<版本号>-x86_64.rpm`（arm64 对应文件同名替换架构）。
  - AppImage（免安装）：`chmod +x Sbot-<版本号>-x86_64.AppImage && ./Sbot-<版本号>-x86_64.AppImage`；若提示缺少 FUSE，安装 `libfuse2` 或改用 `./Sbot-<版本号>-x86_64.AppImage --appimage-extract-and-run`。
  - deb（Debian / Ubuntu）：`sudo apt install ./Sbot-<版本号>-amd64.deb`（或 `sudo dpkg -i` 后 `sudo apt -f install`）。
  - rpm（Fedora / openSUSE 等）：`sudo dnf install ./Sbot-<版本号>-x86_64.rpm`（或 `sudo zypper install`）；包未做 GPG 签名，包管理器提示未签名时按提示确认即可。
- **更新**：不支持应用内自动更新，请到 Release 页面手动下载新版本安装包覆盖安装。

#### 数据目录与共存限制

- 数据目录：Windows `%APPDATA%\Sbot\sbot-data`，macOS `~/Library/Application Support/Sbot/sbot-data`，Linux `~/.config/Sbot/sbot-data`（可用 `SBOT_DATA_DIR` 覆盖）；卸载不会自动删除该目录。
- 共存限制：同一系统上 AppImage 与 deb/rpm 共用同一数据目录与单实例锁，不能同时运行两个版本（第二个启动只会唤起已在运行的实例）。

### 创建第一个 Bot

1. 点击「新建 Bot」，为它取名。
2. 打开「Bot 资料 → 模型列表 → 添加供应商」，按供应商要求填写 API Key 等信息，并添加可用模型。
3. 返回「Bot 资料」，在「使用模型」中选定模型，按需调整「思考等级」。
4. 回到聊天窗口，试着发送：**「请在 5 分钟后提醒我检查周报。」**

在「Bot 资料 → Routine」里可以查看下次运行时间。要准时收到提醒，请保持后端运行；使用桌面版时可以把窗口收进托盘。

> [!IMPORTANT]
> Worker 能以运行后端的系统账户权限读写文件、执行命令，工作目录不是安全沙箱。仅向可信用户开放访问。使用远程模型时，请留意发给模型供应商的内容。

## 本地开发

准备 **Node.js 24 或更高版本** 和 npm，克隆仓库并安装依赖：

```bash
git clone https://github.com/fukcrz/sbot.git
cd sbot
npm install --include=dev
```

### 运行 Web 版

如果桌面客户端已占用 `7268`，请先从托盘退出，避免开发界面连到日常使用的后端。

打开两个终端，分别在仓库根目录启动后端和 Web 开发服务：

```bash
# 终端 1：后端，默认监听 127.0.0.1:7268
npm run dev:backend
```

```bash
# 终端 2：Vite，代理 API 和 WebSocket 到本机后端
npm run dev:web
```

在浏览器中打开 `http://127.0.0.1:7269`。

### 构建与运行桌面版

首次从源码启动桌面版，先构建 Web 界面，再启动 Electron：

```bash
npm run build
npm run desktop
```

桌面版会启动或复用本机后端。构建后也可以单独运行 `npm run dev:backend`，直接访问 `http://127.0.0.1:7268`，无需另开 Vite。

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 对提供类型检查脚本的工作区执行检查 |
| `npm run build` | 构建 Web 界面，输出到 `packages/web/dist/` |
| `npm run desktop:build` | 在 Windows 上构建 NSIS 安装包、`latest.yml` 和差分更新文件，输出到 `dist/desktop/` |

维护者可用 `npm run release:prepare -- <x.y.z> [push]` 同步版本、提交并打标签。加上 `push` 会推送分支和标签，触发 [GitHub Actions 发布流程](.github/workflows/release-desktop.yml)。

## 配置与数据

单独启动源码后端时，数据默认保存在仓库根目录的 `sbot-data/`。桌面版自行启动后端时使用 Electron 的 `userData/sbot-data/`，Windows 安装版通常在 `%APPDATA%\Sbot\sbot-data`。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `SBOT_DATA_DIR` | 见上文 | 指定数据目录，开发时可用独立目录隔离数据 |
| `SBOT_HOST` | `127.0.0.1` | 后端监听地址，默认仅本机可访问 |
| `SBOT_PORT` | `7268` | 后端端口；修改时注意同步调整 [Vite 代理](packages/web/vite.config.ts) |
| `SBOT_SECRET` | 未设置 | 启用 API 访问鉴权，`/api/health` 除外；设置后优先于桌面端设置的访问密码 |
| `SBOT_STATIC_DIR` | `packages/web/dist` | 源码后端托管的 Web 静态文件目录 |
| `SBOT_LOG_LEVEL` | `info` | 后端日志级别 |
| `SBOT_VERSION` | 后端内置版本 | 覆盖健康检查和日志中的版本号，桌面版传入应用版本 |

每个 Bot 的数据位于 `bots/<bot-id>/`：`runtime.sqlite` 保存主会话、Worker 和任务，`bot.json` 保存配置，`memory/`、`skills/`、`files/` 分别保存记忆、技能和附件。同一服务内 Bot 列表的手动顺序保存在数据目录根下的 `bot-order.json`。

数据目录可能包含 API Key 和远程服务器凭据，请勿公开分享。分享 `.sbot.zip` 前，请在导出时取消勾选「包含供应商 API Key」。

远程访问前请先设置访问密码：在 Sbot 桌面端「设置 → 访问密码」里设置（也可用环境变量 `SBOT_SECRET`），并通过可信网络或加密连接访问。网页登录接受 HTTP 与 HTTPS，HTTPS 下会话 Cookie 带 `Secure`。API 请求使用 `Authorization: Bearer <secret>`，详情见[接口契约](docs/接口契约.md)。

## 项目结构

Sbot 使用 npm workspaces。后端通过 Pi Durable 持久化每个 Bot 的会话与任务，启动时恢复运行状态；桌面版与 Web 版共用一套界面，通过 HTTP 和 WebSocket 与后端通信。

| 目录 | 职责 |
| --- | --- |
| [packages/web](packages/web/) | React + Vite 界面、对话与 Bot 管理 |
| [packages/desktop](packages/desktop/) | Windows Electron 客户端、本地后端启动与自动更新 |
| [packages/backend](packages/backend/) | Fastify API、实时事件、文件服务与远程后端代理 |
| [packages/bot-core](packages/bot-core/) | Bot 定义、继承、工具、Worker 协调与 Routine 调度 |
| [packages/runtime](packages/runtime/) | Pi Durable 运行时、模型接入、Worker 生命周期与用量采集 |
| [packages/protocol](packages/protocol/) | 前后端共享的请求、响应与事件类型 |

## 文档

- [产品规则](docs/产品规则.md) · [用量统计](docs/用量统计.md)
- [技术方案](docs/技术方案.md) · [接口契约](docs/接口契约.md)
- [桌面客户端](packages/desktop/README.md) · [客户端自动更新方案](docs/客户端自动更新方案.md) · [空闲关机方案](docs/空闲关机方案.md)
- [验收场景](docs/验收场景.md) · [验收记录](docs/验收记录.md) · [运行验证记录](docs/运行验证记录.md)

## 反馈与贡献

欢迎通过 [GitHub Issues](https://github.com/fukcrz/sbot/issues) 报告问题或提出建议。反馈问题时请附上版本、运行环境和复现步骤，并移除日志或截图中的敏感信息。

提交 Pull Request 前请阅读 [AGENTS.md](AGENTS.md)。项目通过实际运行、接口调用和页面操作验证改动，不新增自动化测试代码。请在 PR 中说明改动及验证结果。

## 许可

仓库目前未声明许可证。
