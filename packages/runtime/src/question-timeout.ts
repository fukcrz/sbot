/** 提问超时后台任务：到期未回答则持久化提醒并通知 Bot，问题仍可回答。 */
import { defineTask } from "@earendil-works/pi-durable";

export const QUESTION_TIMEOUT_TASK_NAME = "sbot.question_timeout";

export interface QuestionTimeoutInput {
  messageId: string;
  /** 到期时间戳（毫秒） */
  until: number;
}

export type QuestionTimeoutState = { phase: "wait" } | { phase: "fire" };

export interface QuestionTimeoutResult {
  nudged: boolean;
}

export interface QuestionTimeoutHost {
  /** 提问当前状态：已回答 / 已提醒 / 仍待回答 */
  questionState(messageId: string): Promise<"answered" | "nudged" | "open">;
  /** 持久化一次超时提醒并向 Bot 提交通知；不得关闭或禁用问题 */
  nudgeQuestion(messageId: string): Promise<void>;
}

export function createQuestionTimeoutTask(host: QuestionTimeoutHost) {
  return defineTask<QuestionTimeoutInput, QuestionTimeoutState, QuestionTimeoutResult>({
    name: QUESTION_TIMEOUT_TASK_NAME,
    // 保持 version 1：input 与 checkpoint 形状从未变化（只有终态 result 字段名改过，终态记录不会再跑），
    // 升版本而不提供 migrate 会让升级时仍在睡眠的旧任务被永久判为 blocked(migration_failed)。
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: async (task, rt, ctx) => {
        await rt.sleepUntil(task.input.until, { phase: "fire" }, ctx);
      },
      fire: async (task, rt, ctx) => {
        const state = await host.questionState(task.input.messageId);
        if (state !== "open") {
          await rt.commit(
            () => ({
              status: "terminal",
              outcome: { status: "aborted", reason: state === "answered" ? "提问已回答" : "提醒已发送" },
            }),
            ctx,
          );
          return;
        }
        await host.nudgeQuestion(task.input.messageId);
        await rt.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result: { nudged: true } } }),
          ctx,
        );
      },
    },
    abort: async (_task, rt, ctx) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
  });
}
