import { defineTask, type TaskOutcome, type TaskRuntime } from "@earendil-works/pi-durable";
import type { BotRuntime } from "@sbot/runtime";
import { DEFAULT_HEARTBEAT_MINUTES, type StoredBot } from "./botData.ts";
import { errMessage } from "./util.ts";
import { nextOccurrence, parseSchedule } from "./schedule.ts";

export const ROUTINE_TASK_NAME = "sbot.routine";
export const HEARTBEAT_TASK_NAME = "sbot.heartbeat";

export interface TaskHost {
  readBot(botId: string): StoredBot;
  saveBot(botId: string, bot: StoredBot): void;
  runtimeOf(botId: string): BotRuntime;
  emitRoutines(botId: string): void;
}

export interface RoutineTaskInput {
  routineId: string;
}

export type RoutineTaskState = { phase: "schedule" } | { phase: "fire"; at: number };

export interface TaskDone {
  done: boolean;
}

export type HeartbeatTaskState = { phase: "schedule" } | { phase: "fire"; at: number };

type TaskContext = Parameters<TaskRuntime<RoutineTaskInput, RoutineTaskState, TaskDone, object>["commit"]>[1];
type TerminalChange = () => { status: "terminal"; outcome: TaskOutcome<TaskDone> };
/** 只依赖 commit 的提交者接口：两种任务（Routine / 心跳）的 runtime 都满足 */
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

/** 心跳间隔缺省值：未设置（<=0）时回落到默认分钟数 */
function heartbeatMinutes(bot: StoredBot): number {
  return bot.heartbeat.minutes > 0 ? bot.heartbeat.minutes : DEFAULT_HEARTBEAT_MINUTES;
}

/** 读 Routine 并按当前状态提交下一次唤醒；不存在/停用则终止该任务 */
function findActiveRoutine(host: TaskHost, botId: string, routineId: string): { bot: StoredBot; routine: StoredBot["routines"][number] } | null {
  const bot = host.readBot(botId);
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
        const { bot, routine } = found;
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
          routine.nextRun = new Date(next).toISOString();
          host.saveBot(botId, bot);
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
        const { bot, routine } = found;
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
        await host.runtimeOf(botId).submitInput({
          text: `定时任务「${routine.name}」：\n${routine.prompt}`,
          visible: true,
          from: "wake",
          wake: `定时唤醒 · ${routine.name}`,
          requestId: `routine:${routine.id}:${at}`,
        });
        const nowMs = rt.now();
        routine.lastRun = new Date(nowMs).toISOString();
        let nextAt: number | undefined;
        if (parsed.kind === "once") {
          // 一次性 Routine 到点即完成：清除下次时间并停用（保留记录供查看 lastRun）
          routine.nextRun = undefined;
          routine.enabled = false;
        } else {
          nextAt = nextOccurrence(parsed, nowMs);
          routine.nextRun = new Date(nextAt).toISOString();
        }
        host.saveBot(botId, bot);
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

export function createHeartbeatTask(host: TaskHost, botId: string) {
  return defineTask<Record<string, never>, HeartbeatTaskState, TaskDone>({
    name: HEARTBEAT_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "schedule" }),
    phases: {
      schedule: async (_task, rt, ctx) => {
        const bot = host.readBot(botId);
        if (!bot.heartbeat.enabled) {
          await finishAborted(rt, ctx, "心跳已关闭");
          return;
        }
        const next = rt.now() + heartbeatMinutes(bot) * 60_000;
        await rt.sleepUntil(next, { phase: "fire", at: next }, ctx);
      },
      fire: async (task, rt, ctx) => {
        const bot = host.readBot(botId);
        if (!bot.heartbeat.enabled) {
          await finishAborted(rt, ctx, "心跳已关闭");
          return;
        }
        const at = task.state.checkpoint.at;
        await host.runtimeOf(botId).submitInput({
          text: "心跳：检查是否有待处理的工作、未完成的 Worker 或需要跟进的事项；没有就保持安静。",
          visible: true,
          from: "wake",
          wake: "心跳",
          requestId: `heartbeat:${at}`,
        });
        const next = rt.now() + heartbeatMinutes(bot) * 60_000;
        await rt.sleepUntil(next, { phase: "fire", at: next }, ctx);
      },
    },
    abort: async (_task, rt, ctx) => {
      await finishAborted(rt, ctx);
    },
  });
}
