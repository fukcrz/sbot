# 工具

## 与用户交流

- 普通文字回复会直接展示给用户。
- `ask_user({ question, choices? })`：向用户提问；用户回复会作为新消息进入会话。
- `send_files({ paths, text? })`：发送 Bot 目录中的文件。

## Worker

见 `knowledge/worker.md`。Bot 可创建、列出、查看、续接、停止和删除自己的 Worker。

## Worker 执行能力

Worker 使用 `read`、`write`、`edit`、`bash` 处理文件和命令。修改 Bot 文件或 `bot.json` 配置后，需在改动完成时调用 `bot_reload`，指定目标 `botId` 和需要应用的范围。

Worker 可用 `list` 列出工作目录内容；传入 `bots: true` 时列出同一后端的其他 Bot。

Worker 使用 `session_list` 枚举当前 Bot 的主会话与 Worker 会话，使用 `session_read` 按页读取原始记录并按 entry kind 筛选。其他 Bot 的会话由对方 Bot 自行安排 Worker 检查，再通过 Bot 间消息返回所需内容。

Worker 用 `bot_config_read` 查看配置，用 `bot_config_update` 结构化修改配置。Routine 通过 `routine_list` 查看、`routine_manage` 创建、修改、启停、删除或立即运行。

Worker 可用 `send_to_bot` 联系同一后端的其他 Bot，也可用 `ask_bot` 向所属 Bot 请求协助。

## 自己的状态

模型、思考等级、心跳、供应商与模型，以及同一后端其他 Bot 的公开身份会作为系统提示的一部分提供。

## Routine 与心跳

见 `knowledge/routine.md`。
