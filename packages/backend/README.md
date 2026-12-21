# Sbot 后端

Sbot 单后端进程的 HTTP/WebSocket 服务：对外提供 [接口契约](../../docs/接口契约.md) 中定义的全部路由与 watch 流，调用 `@sbot/bot-core` 的 `SbotService`，并由 `@fastify/static` 同源托管 `packages/web/dist`（若存在）。

## 运行

开发（`tsx watch`）：

```bash
npm run dev:backend    # 根目录执行，等同 npm run dev -w @sbot/backend
```

直接启动：`npx tsx packages/backend/src/index.ts`。开发时 `tsx watch` 排除 `**/sbot-data/**`，避免数据写入触发重启。

环境变量（`resolveOptions` 读取，见 `src/app.ts`）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `SBOT_PORT` | `37459` | 监听端口 |
| `SBOT_HOST` | `127.0.0.1` | 监听地址 |
| `SBOT_DATA_DIR` | `<仓库根>/sbot-data` | 传给 `createSbotService` 的数据目录（以源码位置锚定，不依赖进程 cwd） |
| `SBOT_SECRET` | 空 | 设置后除 `/api/health` 外的 `/api/*` 需 `Authorization: Bearer <secret>`；WebSocket 与文件 URL 可用 `?secret=` |
| `SBOT_STATIC_DIR` | `packages/web/dist` | 前端构建产物目录；为空或不存在时不托管静态页 |
| `SBOT_LOG_LEVEL` | `info` | Fastify/pino 日志级别 |

## 源码结构

- `src/index.ts`：可执行入口与 `startBackend(options)`；创建 service（测试可注入 `service`）、启动应用、监听，信号退出时先关应用再 `service.stop()`，总耗时超过 8 秒则记录日志并强制退出。
- `src/app.ts`：`createApp(service, options)`；Fastify 应用、CORS、multipart、鉴权 `onRequest` 钩子、`/api/health`、静态托管与 SPA 回退、日志序列化（脱敏）与 watch 挂载；导出 `resolveOptions`、`redactSecretInUrl` 等。
- `src/routes.ts`：全部 HTTP 路由，按 `docs/接口契约.md` 解析请求体/查询参数并调用 `SbotService`；文件下载按 `Range` 返回 206/416，支持 `download=1`。
- `src/watchAggregate.ts`：`GET /api/watch` 单连接汇聚（`ws` 无 server 模式，挂在 HTTP `upgrade`）；本机与各远程后端事件带 `serverId`，控制帧 `servers`/`server.status`/`resync`，`since` 续传、30s ping、1MB 单条上限，并维持对各远程 `/api/watch` 的订阅与重连。
- `src/serverRegistry.ts`、`src/serverRoutes.ts`、`src/remoteClient.ts`：多后端登记表（`dataDir/servers.json`）、`/api/servers` 与 `/api/remote/:serverId` 代理（注入 secret、透传字节流与 `Range`、重组 multipart）。
- `src/prefs.ts`：`GET|PUT /api/prefs`，偏好落在 `dataDir/client-prefs.json`。
- `src/mime.ts`：扩展名/MIME 推断与文件流（Range）；`src/errors.ts`：错误映射（`statusCode`/已知 `code` → 4xx，无 `code` 的 5xx 统一 `{ error: "internal_error" }`，带 `code` 的 5xx 原样返回）。

## 行为要点

- 请求体 JSON 上限 10MB；multipart 单文件 50MB、最多 20 文件、50 字段；超出返回 4xx 错误。
- 多后端：除本机自身外，已登记的远程后端可通过 `/api/remote/:serverId/api/...` 代理访问；客户端只连一条 `/api/watch`，事件用 `serverId` 区分。
- 访问日志使用 `req` 序列化把 URL 查询串中的 `secret` 参数值替换为 `***`，不记录 `Authorization` 头与请求体；错误日志不携带凭据。
- SPA 回退只对非 `/api/` 的 GET/HEAD 生效并带 `Cache-Control: no-cache`；`/api/*` 未命中返回 404 JSON；静态目录 `wildcard: true` 动态读取文件（重建前端后无需重启后端）。
- CORS 默认仅允许 `http://127.0.0.1:37458` 与 `http://localhost:37458`（Vite 开发源），方法包含 GET/POST/PUT/PATCH/DELETE/OPTIONS，允许 `Authorization`/`Content-Type`。

## 验证

- 类型检查：`npx tsc --noEmit -p packages/backend/tsconfig.json`。
- 路由、上传/文件/Range、watch、鉴权、静态托管与错误映射的测试通过注入 fake `SbotService` 的 `createApp` 验证；真实 bot-core 联调记录见 [docs/验收记录.md](../../docs/验收记录.md)。
