# Sbot bot-core

Bot 领域层：定义文件、继承、供应商/模型配置、工具扩展、Routine 调度与对 backend 的 `SbotService` 编排。对外契约在 `src/service.ts`，导出 `createSbotService(options)`。

- `src/serviceImpl.ts`：`SbotService` 实现（Bot CRUD、定义/记忆/Skill、供应商与模型、继承同步、导出/导入、Routine、消息与附件、用量、事件总线）。
- `src/botData.ts`：`bot.json` 结构与默认内容（默认 AGENTS/MEMORY、thinking、ID 前缀等）。
- `src/inherit.ts`：继承项 key 与标签（`soul`、`rules`、`providers:<id>`、`skills:<id>`）。
- `src/botTools.ts`：Bot 扩展 `sbot-bot` 的工具（`ask_user`、`silent_finish` 静默结束本轮、`send_files`、`notify_user`、`send_to_bot`、子命令式 `matter`（`list`/`create`/`update`/`event_append`/`event_handle`/`help`，交付物登记子命令已移除、旧调用返回迁移提示）/`memory`/`routine`（`action` + `help`）、`compact_context`、`history_search` 与 Worker 管理；`worker_create`/`worker_send` 带可选 `endTurn`，派工成功且本轮无需再说话时直接结束、不再请求模型，失败不结束）与动态 sections（`sbot-runtime`、`sbot-rules`、`sbot-skills`、`sbot-memory`、`sbot-env`）；`src/workerTools.ts`：Worker 扩展 `sbot-worker` 的 12 个工具（目录与会话自省、Bot 定义读写、配置、Bot 间通信、同行 Worker、`ask_bot`；不含 Routine 工具）与 `sbot-worker-runtime`/`sbot-rules`/`sbot-skills` sections；Windows 上 Worker 的 `coding-tools` 额外附带 `powershell`。
- `src/tasks.ts`、`src/schedule.ts`：Durable 任务 `sbot.routine` 与定时表达式解析。
- `src/eventBus.ts`：watch 事件序号与 2000 条环形缓冲（`eventsSince` 返回 null 表示需 `resync`）。
- `src/util.ts`：`HttpError`、原子写、realpath 路径限定、文件名清理与类型归类、结构化日志。
- `src/prompts.ts`：Bot 与 Worker 的内置基线提示词、平台名与本地时间格式化（注入各扩展的动态 section）。

实现约定见 [docs/技术方案.md](../../docs/技术方案.md)、[docs/接口契约.md](../../docs/接口契约.md) 与 [docs/未确认业务规则.md](../../docs/未确认业务规则.md)。
