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

- **消息与附件**：流式查看回复，引用整条消息或单个附件，直接预览图片、音视频、PDF 和 Markdown。
- **并行工作**：Worker 可以互通进度、协调文件改动。任务结束后保留会话，后续可以沿用原来的上下文。
- **多 Bot 协作**：同一后端上的 Bot 能查看彼此的专长标签、互发消息，各自保留独立的会话和记忆。
- **复用配置**：新 Bot 可以继承已有 Bot 的工作规则、记忆、Skill 和模型配置，也可以用 `.sbot.zip` 导入或导出所选内容。

### 让助手适应你的工作方式

- **规则与记忆**：为每个 Bot 设定工作规则，告诉它要记住的项目路径、写作偏好或交付格式。
- **Skill**：通过对话把常用流程和配套脚本整理成技能，供 Worker 在类似任务中复用。
- **Routine**：用自然语言安排一次性或周期性任务。到点后唤醒 Bot，触发记录和结果都在原对话里。
- **模型与用量**：为 Bot 选择供应商、模型和思考等级；Worker 可使用不同模型。按时间和模型查看 Token 用量。

### 桌面、浏览器与远程访问

- **Windows 客户端**：自带本地后端，支持托盘后台运行、桌面通知和打开本机附件所在目录。
- **Web 界面**：从电脑或手机浏览器连接同一后端，查看历史消息并继续对话。
- **多服务器**：在「设置 → 服务器」添加远程后端，按服务器切换 Bot。不同后端不共享会话或任务。

## 快速开始

### 安装 Windows 客户端

从 [GitHub Releases](https://github.com/fukcrz/sbot/releases/latest) 的 **Assets** 下载 `Sbot-Setup-<版本号>.exe`，按向导安装。支持 Windows x64，无需另装 Node.js。

安装版会自动检查更新并在后台下载。点击左下角的更新入口可查看更新说明，下载完成后选择「更新并重启」。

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
| `SBOT_SECRET` | 未设置 | 启用 API 访问鉴权，`/api/health` 除外 |
| `SBOT_STATIC_DIR` | `packages/web/dist` | 源码后端托管的 Web 静态文件目录 |
| `SBOT_LOG_LEVEL` | `info` | 后端日志级别 |
| `SBOT_VERSION` | 后端内置版本 | 覆盖健康检查和日志中的版本号，桌面版传入应用版本 |

每个 Bot 的数据位于 `bots/<bot-id>/`：`runtime.sqlite` 保存主会话、Worker 和任务，`bot.json` 保存配置，`memory/`、`skills/`、`files/` 分别保存记忆、技能和附件。

数据目录可能包含 API Key 和远程服务器凭据，请勿公开分享。分享 `.sbot.zip` 前，请在导出时取消勾选「包含供应商 API Key」。

远程访问前请设置 `SBOT_SECRET`，并通过可信网络或加密连接访问。API 请求使用 `Authorization: Bearer <secret>`，详情见[接口契约](docs/接口契约.md)。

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
- [桌面客户端](packages/desktop/README.md) · [客户端自动更新方案](docs/客户端自动更新方案.md)
- [验收场景](docs/验收场景.md) · [验收记录](docs/验收记录.md) · [运行验证记录](docs/运行验证记录.md)

## 反馈与贡献

欢迎通过 [GitHub Issues](https://github.com/fukcrz/sbot/issues) 报告问题或提出建议。反馈问题时请附上版本、运行环境和复现步骤，并移除日志或截图中的敏感信息。

提交 Pull Request 前请阅读 [AGENTS.md](AGENTS.md)。项目通过实际运行、接口调用和页面操作验证改动，不新增自动化测试代码。请在 PR 中说明改动及验证结果。

## 许可

仓库目前未声明许可证。
