# Sbot

可自行部署的个人 AI 助手。一个长期存在的 Bot 持有持续主会话，复杂工作交给它自己创建的 Worker，运行机制基于 [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) 1.10.0。

产品行为见 [docs/产品规则.md](docs/产品规则.md)，实现见 [docs/技术方案.md](docs/技术方案.md)，HTTP/WS 接口见 [docs/接口契约.md](docs/接口契约.md)，真实验收结果见 [docs/验收记录.md](docs/验收记录.md)。

## 结构

```text
packages/
├── protocol/    前后端共享的请求、响应与 watch 事件类型
├── runtime/     单个 Bot 的 Pi Durable Harness、模型接线、用量采集、Worker 生命周期
├── bot-core/    Bot 定义、继承、工具、Routine 与服务编排
├── backend/     HTTP API、watch 汇聚、多后端代理、偏好与服务器登记、附件与静态资源
├── web/         Web 界面
└── desktop/     Windows/Electron 客户端壳（见 packages/desktop/README.md）
```

`packages/desktop` 是 Windows Electron 客户端：源码态启动本地 `tsx` 后端，打包态用 Electron 内置 Node 启动随包分发的 `backend.mjs` 与 `web` 静态资源；自绘窗口标题栏（右上角窗口控制与顶栏图标统一悬停样式）；同时通过预加载桥提供同机文件路径（`window.sbotDesktop.getPathForFile`）、打开附件所在目录（`showItemInFolder`）和自动更新（`electron-updater`）。客户端打包态数据目录为 Electron `userData/sbot-data`（可用 `SBOT_DATA_DIR` 覆盖）。

数据目录（`SBOT_DATA_DIR`，默认仓库根下的 `sbot-data`）：

```text
sbot-data/
├── server.json           本机后端 serverId 与创建时间
├── servers.json          已登记的远程后端（地址、secret、顺序）
├── client-prefs.json     客户端偏好（theme、settings）
└── bots/<bot-id>/
    ├── runtime.sqlite    该 Bot 与其 Worker 的 Durable 存储
    ├── bot.json          身份、供应商、模型、继承、Routine、附件索引
    ├── credentials.json  OAuth 凭据（仅账号登录使用）
    ├── deleting-workers.json  待删 Worker 标记（清理前崩溃时启动补清）
    ├── AGENTS.md  memory/  skills/  files/
    └── usage.jsonl       逐请求用量明细
```

实现细节见 [docs/技术方案.md](docs/技术方案.md) §7、§8、§9、§11 与 §14。

## 运行

需要 Node.js 24 及以上。本机 npm 若配置了 `omit=dev`，安装时带上 `--include=dev`。

```bash
npm install --include=dev
npm run dev:backend     # http://127.0.0.1:7268，同时托管 packages/web/dist
npm run dev:web         # Vite 开发服务 http://127.0.0.1:7269
npm run desktop         # Electron 客户端（源码态，自动启动或复用本地后端）
npm run desktop:build   # Windows NSIS 安装包与 latest.yml，输出到 dist/desktop
npm run release:prepare -- 0.1.1 push  # 更新版本号、提交 chore(release)、打 v<x.y.z> 标签并推送
```

环境变量：

| 变量 | 默认 | 作用 |
|---|---|---|
| `SBOT_PORT` | `7268` | 后端端口 |
| `SBOT_HOST` | `127.0.0.1` | 监听地址 |
| `SBOT_DATA_DIR` | `<仓库根>/sbot-data` | 数据目录（以源码位置锚定，不随 cwd 变化） |
| `SBOT_SECRET` | 空 | 设置后 `/api/*`（`/api/health` 除外）需要 `Authorization: Bearer <secret>`；WebSocket 与文件 URL 可用 `?secret=` |
| `SBOT_STATIC_DIR` | `packages/web/dist` | 前端构建产物目录，不存在时不托管静态页；打包态由桌面端指向随包 `web` |
| `SBOT_LOG_LEVEL` | `info` | 后端日志级别（Fastify/pino） |
| `SBOT_VERSION` | `packages/backend/src/app.ts` 内置的 `VERSION`（随发版号同步） | 后端健康检查与日志使用的版本号；桌面端传入 `app.getVersion()` |

默认端口为 `7268`（Vite 开发端口 `7269`，两者相邻）；`SBOT_PORT` 仍可覆盖后端默认端口。升级兼容：旧版本默认端口 `37459` 的 `servers.json` 记录在启动时自动迁移到 `http://127.0.0.1:7268`（指向当前本机自身的重复条目并入「本机服务」，其余服务器配置保留）；本机服务自身不落盘 URL（客户端用当前 origin），无需迁移。

```bash
npm run typecheck       # 全部包类型检查（typecheck 脚本存在则执行）
npm run build           # 构建前端（packages/web/dist）
```

## 客户端发布与自动更新

- 触发：推送 `v<x.y.z>` 标签后，`.github/workflows/release-desktop.yml` 在 `windows-latest` 上执行 `npm ci --include=dev`、`npm run typecheck`、`npm run build`、`npm run desktop:build`，并把 `Sbot-Setup-<version>.exe`、`latest.yml`、`*.blockmap` 发布到公开 GitHub Release。
- 版本号：根目录与各 workspace 的 `package.json` 及后端默认版本由 `npm run release:prepare -- <version> [push]` 同步更新；标签版本必须与 `packages/desktop/package.json` 一致。
- 客户端：打包态启动 3 秒后静默检查 GitHub 最新 Release，有新版本在后台下载并显示更新窗口；下载完成显示“更新并重启”，调用 `electron-updater` 的 `quitAndInstall`；失败可在更新页重试或打开最新 Release 下载。
- 详细方案见 [docs/客户端自动更新方案.md](docs/客户端自动更新方案.md)，验证记录见 [docs/运行验证记录.md](docs/运行验证记录.md)。

改动验证靠实际运行后端/前端或直接调用真实接口，不写自动化测试代码。

数据默认存于 `./sbot-data`，后端启动时加载其中所有 Bot 并恢复；详见 [docs/验收记录.md](docs/验收记录.md) 中已验证与未覆盖的范围。

## 验证记录

运行时机制（删除 Worker、用量采集、工具隔离、自定义 entry）的验证见 [docs/运行验证记录.md](docs/运行验证记录.md)。
