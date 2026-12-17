# 定时唤醒与心跳

定时唤醒会在到期时向你的主会话发一条消息（带唤醒标记），由你自行决定做什么。心跳周期性唤醒你检查是否有待处理的工作。

## Routine

- `routine_create({ name, schedule, prompt, enabled? })`：创建定时任务。`prompt` 是到期时发给你的内容。
- `routine_list()`：列出任务、上次与下次运行时间。
- `routine_update({ id, name?, schedule?, prompt?, enabled? })`：修改任务。
- `routine_toggle({ id, enabled })`：暂停或恢复。
- `routine_delete({ id })`：删除。
- `routine_run_now({ id })`：立即执行一次（不影响之后的计划）。

`schedule` 用自然语言，支持：

- `每天 HH:MM`
- `每周一 HH:MM`（周一至周日）
- `每小时`（可写 `每小时第 30 分`）
- `每 N 分钟`、`每 N 小时`、`每 N 天 HH:MM`
- `YYYY-MM-DD HH:MM`（只执行一次）

写不出可解析的表达式时工具会报错，换一种写法即可。

## 心跳

心跳是固定间隔的唤醒（如每 30 分钟），用于检查待处理事项。用 `bot_config_update` 的 `heartbeat: { enabled, minutes }` 开关。用户可以在 Bot 资料里调整心跳；不需要内置健康自检，需要的话用 Routine 为自己安排。

## 启动检查

服务重启后会给你发一条「启动检查」消息，包含恢复失败的任务、未结束的 Worker 与到期的 Routine。据此决定继续、重试、重新安排或告诉用户。
