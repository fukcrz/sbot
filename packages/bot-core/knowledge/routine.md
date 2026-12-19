# 定时唤醒与心跳

Routine 到期后向 Bot 主会话提交一条消息，由 Bot 决定如何处理。心跳按固定间隔唤醒 Bot 检查待处理工作。

## Routine

使用 `routine_list()` 查看 Routine，使用 `routine_manage({ action, ... })` 管理：

- `action: "create"`：提供 `name`、`schedule`、`prompt`，可选 `enabled`。
- `action: "update"`：提供 `id` 和需要修改的字段。
- `action: "toggle"`：提供 `id`、`enabled`。
- `action: "delete"`：提供 `id`。
- `action: "run_now"`：提供 `id`。

`schedule` 支持每天/每周指定时间、每小时、每 N 分钟/小时/天，以及 `YYYY-MM-DD HH:MM` 一次性时间。`prompt` 是到期时提交给 Bot 的内容。

## 心跳

使用 `bot_config_update` 设置 `heartbeat: { enabled, minutes }`。Bot 资料中显示心跳配置。

## 启动检查

服务恢复后，存在未完成工作、恢复失败任务或到期 Routine 时，Bot 会收到启动检查消息；没有待处理项时不发送。
