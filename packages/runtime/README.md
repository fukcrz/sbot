# Sbot runtime

单个 Bot 的 Pi Durable 1.10.0 接入层，由 `@sbot/bot-core` 使用；对外契约在 `src/types.ts`，导出 `openBotRuntime(options): Promise<BotRuntime>`、`WorkerBotReplySignal` 等。

- `src/runtime.ts`：Harness 生命周期（`runtime.sqlite`）、root/Worker agent 显式配置、`sbot.*` 消息 entry 投影与流式事件、run 失败系统状态消息、Worker 创建/续跑/删除（延迟安全清理 + `deleting-workers.json`）、后台任务 key 去重（`sbot.task_keys`）、启动 `resume()`。
- `src/entries.ts`：自定义 entry 定义（`sbot.user_message`/`sbot.internal_input`/`sbot.bot_message`/`sbot.question`/`sbot.answer`/`sbot.system_status`）与投影。
- `src/worker-task.ts`：Worker anchor 后台任务 `sbot.worker.anchor`、`WorkerIndexDoc`、`WorkerBotReplySignal`（`sbot.worker.bot_reply`）。
- `src/providers.ts`：按 `${botId}:` 前缀构造 pi-ai provider（四协议、API Key / 无认证 / OAuth），OAuth 凭据存 `<botDir>/credentials.json`。
- `src/usage.ts`：`streamSimple`/`completeSimple` 的 fetch 注入用量采集（`<botDir>/usage.jsonl`，`t:"req"`/`t:"res"`）与本地时区聚合查询。
- `src/delete-worker.ts`：按 Durable 1.10.0 表结构做 Worker 行闭包清理（单事务 + `integrity_check`，升级 Durable 必须重跑回归）。
- `src/log.ts`：JSON 日志与凭据脱敏。

约定与验证见 [docs/技术方案.md](../../docs/技术方案.md)（§14 实现现状）与 [docs/运行验证记录.md](../../docs/运行验证记录.md)。
