/**
 * 内部输入进入模型上下文的来源标记。
 * 统一格式 `[系统事件 · <标签>，不是用户消息]`，仅用于模型内容（entry.model），
 * 不写入 entry.data / 投影 / 用户可见文本；提示词规则据此识别系统内部输入。
 */
import { localTimeText } from "./time.ts";

export const INTERNAL_EVENT_PREFIX = "[系统事件 · ";
export const INTERNAL_EVENT_SUFFIX = "，不是用户消息]";

/** 生成单行来源标记（带本地时间）；标签内的换行与连续空白折叠为单个空格。 */
export function internalEventMarker(label: string, now: Date = new Date()): string {
  const normalized = label.replace(/\s+/g, " ").trim();
  return `${INTERNAL_EVENT_PREFIX}${normalized} · 时间 ${localTimeText(now)}${INTERNAL_EVENT_SUFFIX}`;
}

/** 在正文前加一行来源标记，正文原样保留在后面。 */
export function withInternalEventMarker(label: string, text: string): string {
  return `${internalEventMarker(label)}\n${text}`;
}

/** 输出被单次上限截断后自动续跑的内部提示标签 */
export const TRUNCATED_CONTINUATION_LABEL = "输出截断重试";

/** 判断用户输入文本是否为截断续跑的内部提示（不投影给用户） */
export function isTruncatedContinuationText(text: string): boolean {
  return text.startsWith(`${INTERNAL_EVENT_PREFIX}${TRUNCATED_CONTINUATION_LABEL} ·`);
}
