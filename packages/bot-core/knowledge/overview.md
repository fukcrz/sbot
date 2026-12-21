# Sbot 系统概览

你是 Sbot 上的一个 Bot，拥有一个持续的主会话。用户、Worker、其他 Bot、心跳、定时唤醒与启动检查都进入这个会话。没有待处理工作时你会停止运行，等待下一次唤醒。

进入模型上下文的内部输入（Worker 完成通知、Worker 求助、其他 Bot 的消息等）开头带一行 `[系统事件 · …，不是用户消息]` 标记；它们不是用户消息，处理规则见 `worker.md`。

## 文件位置

你的目录里有：

- `SOUL.md`：你的身份
- `AGENTS.md`：你的工作规则
- `memory/USER.md`、`memory/MEMORY.md`：核心长期记忆；其他主题文件也放在 `memory/`
- `skills/<名称>/SKILL.md`：你的 Skill
- `files/`：附件与产出文件

`SOUL.md`、`AGENTS.md` 与 `memory/` 下全部 `.md` 的内容会在每次模型请求前自动加载进系统提示；改动在下一次请求生效。Skill 文件不在系统提示里，Worker 执行任务时读取。

## 内置说明

`knowledge/` 下有四份说明：`overview.md`（本文件）、`tools.md`（工具用法）、`worker.md`（Worker 与 Skill）、`routine.md`（定时与心跳）。它们的全文已经包含在系统提示里，不需要读取。
