import type { BotRuntime, OpenBotRuntimeOptions } from "./types.ts";
import { Runtime } from "./runtime.ts";

/** 打开一个 Bot 的运行时（单个 SQLite Harness）。调用方负责其后 resume()/close()。 */
export async function openBotRuntime(options: OpenBotRuntimeOptions): Promise<BotRuntime> {
  const runtime = new Runtime(options);
  await runtime.init();
  return runtime;
}

export * from "./types.ts";
export {
  WorkerBotReplySignal,
  WORKER_BOT_REPLY_KEY,
  WORKER_ANCHOR_NAME,
  WorkerIndexDoc,
} from "./worker-task.ts";
export type { WorkerMeta, WorkerAnchorInput, WorkerAnchorState, WorkerAnchorResult } from "./worker-task.ts";
export { UsageStore, wrapModelsWithUsage } from "./usage.ts";
export type { UsageRecord } from "./usage.ts";
export {
  UserMessageEntry,
  AdmittedUserInputEntry,
  InternalInputEntry,
  BotMessageEntry,
  QuestionEntry,
  AnswerEntry,
  ExpiredEntry,
  SystemStatusEntry,
  entryData,
} from "./entries.ts";
export { deleteWorkerRows } from "./delete-worker.ts";
export { QUESTION_TIMEOUT_TASK_NAME } from "./question-timeout.ts";
export type { QuestionTimeoutHost, QuestionTimeoutInput, QuestionTimeoutResult } from "./question-timeout.ts";
export { redact } from "./log.ts";
export { messageIdFor } from "./runtime.ts";
export { localTimeText } from "./time.ts";
export {
  withInternalEventMarker,
  TRUNCATED_CONTINUATION_LABEL,
  isTruncatedContinuationText,
} from "./internal-input.ts";
