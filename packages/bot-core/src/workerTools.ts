import { defineExtension, defineTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { WorkerBotReplySignal } from "@sbot/runtime";
import type { CoreHost } from "./host.ts";

export const WORKER_EXTENSION_NAME = "sbot-worker";
const REPLY_KEY = "bot_reply";

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { output: [{ type: "text" as const, text: `错误：${message}` }], isError: true };
}

/** Worker 会话扩展：向 Bot 提问 / 请求协助，可等待 Bot 回复（park 等待信号） */
export function createWorkerExtension(host: CoreHost, botId: string): Extension {
  const askBot: ToolRegistration = defineTool({
    name: "ask_bot",
    description:
      "向 Bot 提问或请求协助。wait 缺省为 true：等待 Bot 回复后继续；wait 为 false 时不等待，Bot 之后的回复会作为新消息到达。",
    parameters: obj({ question: str(), wait: opt(bool()) }),
    execute: async (args, api, context) => {
      try {
        const question = args.question.trim();
        if (question === "") {
          return { output: [{ type: "text" as const, text: "错误：question 不能为空" }], isError: true };
        }
        const workerId = String(api.conversationId);
        if (api.wake?.reason === "signal") {
          const state = await api.readSignal(WorkerBotReplySignal, REPLY_KEY, context);
          if (state && state.kind === "value" && typeof state.value.text === "string") {
            return { output: [{ type: "text" as const, text: `Bot 回复：\n${state.value.text}` }] };
          }
          return { output: [{ type: "text" as const, text: "没有收到 Bot 的回复。" }], isError: true };
        }
        if (api.wake?.reason === "expired") {
          return { output: [{ type: "text" as const, text: "等待 Bot 回复超时，未收到回复。" }], isError: true };
        }
        const text =
          `来自 Worker ${workerId} 的请求：\n${question}\n\n` +
          `（需要用 worker_send 把回复发给 ${workerId}）`;
        await host.runtimeOf(botId).submitInput({
          text,
          visible: false,
          from: "worker",
          requestId: `worker-ask:${api.callId}`,
        });
        if (args.wait === false) {
          return { output: [{ type: "text" as const, text: "已把问题发给 Bot（不等待回复）。" }] };
        }
        return {
          kind: "sleep" as const,
          signals: [WorkerBotReplySignal.key(REPLY_KEY)],
          checkpoint: { kind: "ask_bot", workerId, question },
        };
      } catch (error) {
        return fail(error);
      }
    },
  });

  return defineExtension({
    name: WORKER_EXTENSION_NAME,
    tools: [askBot],
  });
}
