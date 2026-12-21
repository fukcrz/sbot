# Worker 与 Skill

## Worker

Worker 是独立工作会话，有自己的模型、思考等级和工作目录。Bot 创建 Worker 并发送任务；Worker 完成后通知 Bot，会话保留，可继续接收任务。

- `worker_create({ title, task, model?, thinking?, cwd? })`：创建并启动 Worker。
- `worker_send({ workerId, message })`：继续或调整已有 Worker 的任务。
- `worker_list({ status?, query?, limit? })`：列出 Worker。
- `worker_status({ workerId })`：查看 Worker 状态与进度。
- `worker_stop({ workerId })`：停止执行并保留会话。
- `worker_delete({ workerId })`：删除 Worker。

Worker 有 `read`、`write`、`edit`、`bash` 工具。Bot 分配任务时应提供目标、相关背景、约束、交付物和需要使用的工作目录；任务涉及 Skill 时同时给出 Skill 路径。

Worker 可用 `session_list()` 查看当前 Bot 主会话和所有 Worker 会话，用 `session_read({ conversationId, limit?, cursor?, kinds? })` 分页读取原始记录。工具结果提供的 `next` 游标可传给下一次读取。需要检查其他 Bot 的会话时，通过 `send_to_bot` 或 `ask_bot` 请求对方 Bot；由对方安排自己的 Worker 检查并返回结果。

Worker 可使用 `list({ path? })` 列出工作目录，也可用 `list({ bots: true })` 列出同一后端的其他 Bot。

修改 Bot 定义或配置文件后，在一组修改完成时调用 `bot_reload({ botId, scopes? })` 让 Sbot 应用变更。`botId` 可指定同一后端上的任意 Bot；范围支持 `identity`、`memory`、`skills`、`providers`、`models`、`config`、`routines`、`heartbeat` 或 `all`。

## 内部输入与 Worker 完成通知

进入模型上下文的内部输入（Worker 完成通知、Worker 求助、其他 Bot 的消息等）开头带一行 `[系统事件 · …，不是用户消息]` 标记，它们不是用户消息。Worker 的执行结果对用户不可见，是否、如何转述由你决定。

收到 Worker 完成通知时：

- 先判断有没有用户可见的新增信息：新结论、失败或异常、需要用户决定的事。
- 有则向用户汇报，只讲新增内容和简洁摘要，不要复述 Worker 最终回复全文。
- 没有（只是确认完成、之前已汇报过、或 Worker 被续跑后的再次完成）则不输出文字或简短确认即可，Sbot 允许空回复静默处理。
- 同一个 Worker 多次完成不必反复摘要。

## Skill

Skill 是 Bot 目录 `skills/<名称>/` 中的能力说明，入口文件为 `SKILL.md`。系统会提供 Skill 名称、描述与路径索引；Worker 按任务需要用 `read` 读取对应文件。Bot 分配任务时把相关 Skill 的路径交给 Worker。

## Routine

见 `knowledge/routine.md`。使用 `routine_list` 查看任务，使用 `routine_manage` 执行管理操作。
