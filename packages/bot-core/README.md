# Sbot bot-core

Bot 领域层：定义文件、继承、供应商/模型配置、工具扩展、Routine/心跳调度与对 backend 的 `SbotService` 编排。对外契约在 `src/service.ts`，导出 `createSbotService(options)`。

- `src/serviceImpl.ts`：`SbotService` 实现（Bot CRUD、定义/记忆/Skill、供应商与模型、继承同步、导出/导入、Routine/心跳、消息与附件、用量、事件总线）。
- `src/botData.ts`：`bot.json` 结构与默认内容（默认 SOUL/AGENTS/USER/MEMORY、thinking、heartbeat、ID 前缀等）。
- `src/inherit.ts`：继承项 key 与标签（`soul`、`rules`、`providers:<id>`、`skills:<id>`）。
- `src/botTools.ts`：Bot 扩展 `sbot-bot` 的 8 个工具（`ask_user`、`send_files` 与 Worker 管理）与动态 sections（`sbot-runtime`、`sbot-soul`、`sbot-rules`、`sbot-skills`、`sbot-memory`、`sbot-env`）；`src/workerTools.ts`：Worker 扩展 `sbot-worker` 的 15 个工具（Bot 定义读写、Routine、配置、Bot 间通信、`ask_bot`）与 `sbot-worker-runtime`/`sbot-rules`/`sbot-skills` sections；Windows 上 Worker 的 `coding-tools` 额外附带 `powershell`。
- `src/tasks.ts`、`src/schedule.ts`：Durable 任务 `sbot.routine`、`sbot.heartbeat` 与定时表达式解析。
- `src/eventBus.ts`：watch 事件序号与 2000 条环形缓冲（`eventsSince` 返回 null 表示需 `resync`）。
- `src/util.ts`：`HttpError`、原子写、realpath 路径限定、文件名清理与类型归类、结构化日志。
- `src/prompts.ts`：Bot 与 Worker 的内置基线提示词、平台名与本地时间格式化（注入各扩展的动态 section）。

实现约定见 [docs/技术方案.md](../../docs/技术方案.md)、[docs/接口契约.md](../../docs/接口契约.md) 与 [docs/未确认业务规则.md](../../docs/未确认业务规则.md)。
