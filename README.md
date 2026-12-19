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

`packages/desktop` 启动本地后端（`node --import tsx packages/backend/src/index.ts`）并把 Web UI 作为窗口加载，同时通过预加载桥提供同机文件路径（`window.sbotDesktop.getPathForFile`）。

数据目录（`SBOT_DATA_DIR`，默认 `./sbot-data`）：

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
    ├── SOUL.md  AGENTS.md  memory/  skills/  files/
    └── usage.jsonl       逐请求用量明细
```

实现细节见 [docs/技术方案.md](docs/技术方案.md) §7、§8、§9、§11 与 §14。

## 运行

需要 Node.js 24 及以上。本机 npm 若配置了 `omit=dev`，安装时带上 `--include=dev`。

```bash
npm install --include=dev
npm run dev:backend     # http://127.0.0.1:37459，同时托管 packages/web/dist
npm run dev:web         # Vite 开发服务 http://127.0.0.1:37458
npm run desktop         # Electron 客户端（自动启动或复用本地后端）
```

环境变量：

| 变量 | 默认 | 作用 |
|---|---|---|
| `SBOT_PORT` | `37459` | 后端端口 |
| `SBOT_HOST` | `127.0.0.1` | 监听地址 |
| `SBOT_DATA_DIR` | `./sbot-data` | 数据目录 |
| `SBOT_SECRET` | 空 | 设置后 `/api/*`（`/api/health` 除外）需要 `Authorization: Bearer <secret>`；WebSocket 与文件 URL 可用 `?secret=` |
| `SBOT_STATIC_DIR` | `packages/web/dist` | 前端构建产物目录，不存在时不托管静态页 |
| `SBOT_LOG_LEVEL` | `info` | 后端日志级别（Fastify/pino） |

```bash
npm run typecheck       # 全部包类型检查（typecheck 脚本存在则执行）
npm run build           # 构建前端（packages/web/dist）
npm test -w @sbot/runtime    # runtime 包单元测试（tsx --test）
npm test -w @sbot/bot-core  # bot-core 包单元测试（tsx --test）
```

数据默认存于 `./sbot-data`，后端启动时加载其中所有 Bot 并恢复；详见 [docs/验收记录.md](docs/验收记录.md) 中已验证与未覆盖的范围。

## 验证记录

运行时机制（删除 Worker、用量采集、工具隔离、自定义 entry）的验证见 [docs/运行验证记录.md](docs/运行验证记录.md)。
