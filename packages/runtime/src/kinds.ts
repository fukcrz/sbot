/**
 * pi-durable 1.10.0 内置 entry / 任务 / 文档 kind 字面量。
 * SDK 升级改名字面量时只改这一处，避免散落在投影、Worker 与删除逻辑里各写一份。
 */
export const ENTRY_KIND = {
  /** 模型可见的用户输入 entry */
  user: "pi.user",
  /** 模型回复 entry */
  assistant: "pi.assistant",
} as const;

export const TASK_KIND = {
  /** 工具调用对应的任务节点 */
  tool: "pi.tool",
} as const;

/** 会话视图 `docs` 中 pi-durable 实时状态文档的 key（LiveDoc） */
export const LIVE_DOC_KEY = "pi.live";
