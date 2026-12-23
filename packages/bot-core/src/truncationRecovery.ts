/**
 * 单次输出被截断（stopReason=length）且带工具调用时的自动续跑。
 * pi-durable 的 generation 会把 length 当最终答复结算，截断的工具调用不执行，
 * 对话随即结束；这里用 onYield 在同一 run 内续一条内部提示让模型拆分后重发，
 * 截断的工具调用仍不执行（历史里缺少的 tool result 由 pi-durable 补成错误结果）。
 */
import { GenerationTask, hook, type HookRegistration } from "@earendil-works/pi-durable";
import { TRUNCATED_CONTINUATION_LABEL, withInternalEventMarker } from "@sbot/runtime";

/** 同一对话连续截断最多自动续跑次数，超过后按原样结算为 truncated */
const MAX_CONTINUATIONS = 2;

export function truncatedToolCallRecoveryHook(): HookRegistration {
  const attempts = new Map<string, number>();
  return hook(GenerationTask, {
    onYield(answer, api) {
      const key = String(api.conversationId);
      const calls = answer.content.filter((block) => block.type === "toolCall");
      if (answer.stopReason !== "length" || calls.length === 0) {
        attempts.delete(key);
        return undefined;
      }
      const count = (attempts.get(key) ?? 0) + 1;
      if (count > MAX_CONTINUATIONS) return undefined;
      attempts.set(key, count);
      const names = [...new Set(calls.map((call) => call.name))].join("、");
      const body =
        `上一次回复达到单次输出上限被截断，其中包含的工具调用没有执行：${names}。` +
        "请把内容拆小后重新发起（大文件分多次写入），避免再次输出过长。";
      return {
        kind: "continue",
        continue: withInternalEventMarker(TRUNCATED_CONTINUATION_LABEL, body),
      };
    },
  });
}
