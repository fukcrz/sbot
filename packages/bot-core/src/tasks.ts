import { defineTask, type TaskOutcome, type TaskRuntime } from "@earendil-works/pi-durable";
import type { BotRuntime } from "@sbot/runtime";
import type { StoredBot } from "./botData.ts";
import { errMessage } from "./util.ts";
import { nextOccurrence, parseSchedule } from "./schedule.ts";

export const ROUTINE_TASK_NAME = "sbot.routine";

/** Scheduling policy shared by admission paths. Lower numeric value wins. */
export const SCHEDULER_PRIORITY = {
  user: 0,
  urgent: 1,
  acceptance: 2,
  worker: 3,
  routine: 4,
} as const;

export type SchedulerPriority = keyof typeof SCHEDULER_PRIORITY;

export interface TaskHost {
  readBot(botId: string): StoredBot;
  saveBot(botId: string, bot: StoredBot): void;
  /** 串行地重读 bot.json，只合并该 Routine 的调度字段；Routine 已删除时返回 false */
  saveRoutineProgress(botId: string, routineId: string, patch: RoutineProgressPatch): Promise<boolean>;
  runtimeOf(botId: string): BotRuntime;
  emitRoutines(botId: string): void;
  appendMatterEvent(botId: string, input: { id: string; type: string; source: string; priority: SchedulerPriority }): Promise<import("@sbot/protocol").MatterEvent>;
  updateMatterEvent(botId: string, id: string, status: import("@sbot/protocol").MatterEvent["handledStatus"]): Promise<import("@sbot/protocol").MatterEvent>;
  enqueueSchedulerEvent(botId: string, input: { requestId: string; type: string; source: string; priority: SchedulerPriority; payload: { text: string; wake?: string; visible?: boolean; from?: "user" | "wake" } }): Promise<string>;
}

export interface RoutineTaskInput {
  routineId: string;
}

/** 任务推进 Routine 调度字段的补丁；nextRun 传 null 表示清除 */
export type RoutineProgressPatch = { lastRun?: string; nextRun?: string | null; enabled?: boolean };

export type RoutineTaskState = { phase: "schedule" } | { phase: "fire"; at: number };

export interface TaskDone {
  done: boolean;
}

type TaskContext = Parameters<TaskRuntime<RoutineTaskInput, RoutineTaskState, TaskDone, object>["commit"]>[1];
type TerminalChange = () => { status: "terminal"; outcome: TaskOutcome<TaskDone> };
/** 只依赖 commit 的提交者接口：任务 runtime 满足 */
interface TerminalCommitter {
  commit(change: TerminalChange, context: TaskContext): Promise<void>;
}

/** 以 terminal 状态结束任务：aborted */
async function finishAborted(rt: TerminalCommitter, ctx: TaskContext, reason?: string): Promise<void> {
  await rt.commit(() => ({ status: "terminal", outcome: reason === undefined ? { status: "aborted" } : { status: "aborted", reason } }), ctx);
}

/** 以 terminal 状态结束任务：failed（带错误消息） */
async function finishFailed(rt: TerminalCommitter, ctx: TaskContext, error: unknown): Promise<void> {
  await rt.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: errMessage(error) } } }), ctx);
}

async function submitScheduledWake(host: TaskHost, botId: string, input: { requestId: string; type: string; text: string; wake: string }): Promise<void> {
  await host.enqueueSchedulerEvent(botId, {
    requestId: input.requestId,
    type: input.type,
    source: "system",
    priority: "routine",
    payload: { text: input.text, visible: true, from: "wake", wake: input.wake },
  });
}

/** 读 Routine 并按当前状态提交下一次唤醒；不存在/停用则终止该任务 */
function findActiveRoutine(host: TaskHost, botId: string, routineId: string): { bot: StoredBot; routine: StoredBot["routines"][number] } | null {
  const bot = host.readBot(botId);
  if (bot.archivedAt) return null;
  const routine = bot.routines.find((item) => item.id === routineId);
  if (!routine || !routine.enabled) return null;
  return { bot, routine };
}

export function createRoutineTask(host: TaskHost, botId: string) {
  return defineTask<RoutineTaskInput, RoutineTaskState, TaskDone>({
    name: ROUTINE_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "schedule" }),
    phases: {
      schedule: async (task, rt, ctx) => {
        const found = findActiveRoutine(host, botId, task.input.routineId);
        if (!found) {
          await finishAborted(rt, ctx, "routine 已停用或删除");
          return;
        }
        const { routine } = found;
        const now = rt.now();
        let next = routine.nextRun ? Date.parse(routine.nextRun) : Number.NaN;
        if (!Number.isFinite(next) || next <= now) {
          let computed: number;
          try {
            computed = nextOccurrence(parseSchedule(routine.schedule), now);
          } catch (error) {
            await finishFailed(rt, ctx, error);
            return;
          }
          next = computed;
          const saved = await host.saveRoutineProgress(botId, routine.id, { nextRun: new Date(next).toISOString() });
          if (!saved) {
            await finishAborted(rt, ctx, "routine 已停用或删除");
            return;
          }
          host.emitRoutines(botId);
        }
        await rt.sleepUntil(next, { phase: "fire", at: next }, ctx);
      },
      fire: async (task, rt, ctx) => {
        const found = findActiveRoutine(host, botId, task.input.routineId);
        if (!found) {
          await finishAborted(rt, ctx, "routine 已停用或删除");
          return;
        }
        const { routine } = found;
        let parsed: ReturnType<typeof parseSchedule>;
        try {
          parsed = parseSchedule(routine.schedule);
        } catch (error) {
          await finishFailed(rt, ctx, error);
          return;
        }
        const at = task.state.checkpoint.at;
        // 先投递唤醒再推进定时器状态：收件箱（submissions）是唯一事实来源，requestId 幂等。
        // 若在两步之间崩溃，重启后本 fire 阶段重跑，submit 命中原记录，不会漏掉这一轮。
        await submitScheduledWake(host, botId, {
          text: `定时任务「${routine.name}」：\n${routine.prompt}`,
          wake: `定时唤醒 · ${routine.name}`,
          requestId: `routine:${routine.id}:${at}`,
          type: "routine",
        });
        const nowMs = rt.now();
        const patch: RoutineProgressPatch = { lastRun: new Date(nowMs).toISOString() };
        let nextAt: number | undefined;
        if (parsed.kind === "once") {
          // 一次性 Routine 到点即完成：清除下次时间并停用（保留记录供查看 lastRun）
          patch.nextRun = null;
          patch.enabled = false;
        } else {
          nextAt = nextOccurrence(parsed, nowMs);
          patch.nextRun = new Date(nextAt).toISOString();
        }
        // 推进定时器状态前重读 bot.json，只合并该 Routine 的字段，不覆盖重载/建任务期间写入的 routineTasks 等
        const saved = await host.saveRoutineProgress(botId, routine.id, patch);
        if (!saved) {
          await finishAborted(rt, ctx, "routine 已停用或删除");
          return;
        }
        host.emitRoutines(botId);
        if (parsed.kind === "once" || nextAt === undefined) {
          await rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { done: true } } }), ctx);
        } else {
          await rt.sleepUntil(nextAt, { phase: "fire", at: nextAt }, ctx);
        }
      },
    },
    abort: async (_task, rt, ctx) => {
      await finishAborted(rt, ctx);
    },
  });
}
