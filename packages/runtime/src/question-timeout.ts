/** 提问超时后台任务：到期未回答则标记过期并通知 Bot。 */
import { defineTask } from "@earendil-works/pi-durable";

export const QUESTION_TIMEOUT_TASK_NAME = "sbot.question_timeout";

export interface QuestionTimeoutInput {
  messageId: string;
  /** 到期时间戳（毫秒） */
  until: number;
}

export type QuestionTimeoutState = { phase: "wait" } | { phase: "fire" };

export interface QuestionTimeoutResult {
  expired: boolean;
}

export interface QuestionTimeoutHost {
  /** 提问当前状态：已回答 / 已过期 / 仍待回答 */
  questionState(messageId: string): Promise<"answered" | "expired" | "open">;
  /** 标记提问过期并向 Bot 提交超时通知 */
  expireQuestion(messageId: string): Promise<void>;
}

export function createQuestionTimeoutTask(host: QuestionTimeoutHost) {
  return defineTask<QuestionTimeoutInput, QuestionTimeoutState, QuestionTimeoutResult>({
    name: QUESTION_TIMEOUT_TASK_NAME,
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
              outcome: { status: "aborted", reason: state === "answered" ? "提问已回答" : "提问已过期" },
            }),
            ctx,
          );
          return;
        }
        await host.expireQuestion(task.input.messageId);
        await rt.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result: { expired: true } } }),
          ctx,
        );
      },
    },
    abort: async (_task, rt, ctx) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
  });
}
