/** Bot 归档与恢复：只切实例生命周期，保留定义、继承关系与历史。 */
import type { BotSummary } from "@sbot/protocol";
import { AnswerEntry, QuestionEntry, entryData } from "@sbot/runtime";
import { ROUTINE_TASK_NAME } from "../tasks.ts";
import { computeNextRun, parseSchedule } from "../schedule.ts";
import { conflict, logJson, errMessage } from "../util.ts";
import type { Core } from "./types.ts";
import { decodeSchedulerPayload } from "./messages.ts";

type BusyReason = { code: string; message: string };

function pendingSchedulerEvents(core: Core, botId: string): number {
  try {
    return core.listMatterEvents(botId).filter((event) =>
      event?.handledStatus === "pending" &&
      typeof event.source === "string" &&
      decodeSchedulerPayload(event.source) !== null,
    ).length;
  } catch {
    return 1;
  }
}

/** 只读检查是否存在实际待执行工作；普通未来定时器和休眠任务不算忙碌。 */
async function busyReason(core: Core, botId: string): Promise<BusyReason | null> {
  const bot = core.readBot(botId);
  const handle = core.handles.get(botId);
  if (!handle) return null;
  try {
    const status = handle.runtime.getStatus();
    if (status.status !== "idle") return { code: "bot_busy", message: "Bot 正在执行任务，暂不能归档" };
  } catch {
    return { code: "bot_state_unknown", message: "无法确认 Bot 空闲状态，暂不能归档" };
  }
  try {
    const workers = await handle.runtime.listWorkers();
    if (workers.some((worker) => worker.status === "running" || worker.status === "waiting_reply")) {
      return { code: "workers_active", message: "仍有运行中的 Worker，暂不能归档" };
    }
  } catch {
    return { code: "bot_state_unknown", message: "无法确认 Worker 状态，暂不能归档" };
  }
  try {
    const asked = new Map<string, string>();
    const answered = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10_000; page += 1) {
      const result = await handle.runtime.readSessionEntries(handle.runtime.rootConversationId, {
        limit: 100,
        kinds: [QuestionEntry.kind, AnswerEntry.kind],
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of result.items) {
        if (entry.kind === QuestionEntry.kind) {
          const data = entryData<{ question?: string }>(entry);
          if (data?.question) asked.set(String(entry.id), data.question);
        } else if (entry.kind === AnswerEntry.kind) {
          const id = entryData<{ messageId?: string }>(entry)?.messageId;
          if (id) answered.add(id);
        }
      }
      if (!result.next) break;
      cursor = result.next;
    }
    if ([...asked.keys()].some((id) => !answered.has(id))) {
      return { code: "question_pending", message: "仍有待回答的提问，暂不能归档" };
    }
  } catch {
    return { code: "bot_state_unknown", message: "无法确认待答状态，暂不能归档" };
  }
  try {
    const tasks = await handle.runtime.listTasks();
    const active = tasks.filter((task) => task.status === "pending" || task.status === "running" || task.status === "waiting");
    if (active.length > 0) return { code: "background_task_active", message: "仍有待执行的后台工作，暂不能归档" };
  } catch {
    return { code: "bot_state_unknown", message: "无法确认后台任务状态，暂不能归档" };
  }
  try {
    const compaction = await handle.runtime.getRootCompactionStatus();
    if (compaction.active) return { code: "compaction_active", message: "上下文压缩进行中，暂不能归档" };
  } catch {
    return { code: "bot_state_unknown", message: "无法确认压缩状态，暂不能归档" };
  }
  if (pendingSchedulerEvents(core, botId) > 0) {
    return { code: "scheduler_pending", message: "仍有待投递消息或定时唤醒，暂不能归档" };
  }
  const now = Date.now();
  if (bot.routines.some((routine) => routine.enabled && routine.nextRun && Date.parse(routine.nextRun) <= now)) {
    return { code: "routine_due", message: "有已到点的定时任务，暂不能归档" };
  }
  return null;
}

/** 归档时暂停定时：只停止未来排程并保留启用意愿；一次性原时间留在 pausedNextRun。 */
function pauseRoutines(bot: { routines: Array<{ enabled: boolean; nextRun?: string; pausedNextRun?: string }> }): void {
  for (const routine of bot.routines) {
    if (!routine.enabled) continue;
    if (routine.nextRun) routine.pausedNextRun = routine.nextRun;
    routine.nextRun = undefined;
  }
}

/** 恢复时重算排程：只安排恢复时刻之后的触发点，过期一次性任务停用不补跑。 */
function resumeRoutines(bot: { routines: Array<{ enabled: boolean; schedule: string; nextRun?: string; pausedNextRun?: string }> }, now: number): void {
  for (const routine of bot.routines) {
    if (!routine.enabled) {
      routine.nextRun = undefined;
      routine.pausedNextRun = undefined;
      continue;
    }
    const planned = routine.pausedNextRun;
    routine.pausedNextRun = undefined;
    try {
      const parsed = parseSchedule(routine.schedule);
      if (parsed.kind === "once") {
        if (planned && Date.parse(planned) > now) routine.nextRun = planned;
        else {
          routine.enabled = false;
          routine.nextRun = undefined;
        }
        continue;
      }
      routine.nextRun = new Date(computeNextRun(routine.schedule, now).at).toISOString();
    } catch (error) {
      logJson("warn", "core.restore_routine_schedule_failed", { schedule: routine.schedule, error: errMessage(error) });
      routine.enabled = false;
      routine.nextRun = undefined;
    }
  }
}

export function createArchiveLifecycle(core: Core) {
  return {
    async archiveBot(botId: string): Promise<BotSummary> {
      return core.withLifecycleLock(async () => {
        const existing = core.readBot(botId);
        if (existing.archivedAt) return core.summaryOf(existing);
        const busy = await busyReason(core, botId);
        if (busy) throw conflict(busy.message, busy.code);
        const handle = core.handles.get(botId);
        // 先停未来定时任务并清排程；用户队列和运行工作已在上面确认空闲，最终封口在准入锁内复核。
        await core.withRoutineLock(async () => {
          if (handle) {
            for (const taskId of Object.values(existing.routineTasks)) {
              try {
                await handle.runtime.abortTask(taskId);
              } catch (error) {
                logJson("warn", "core.archive_abort_routine_failed", { botId, taskId, error: errMessage(error) });
              }
            }
          }
          await core.withDefsLock(async () => {
            const bot = core.readBot(botId);
            bot.routineTasks = {};
            pauseRoutines(bot);
            core.saveBot(botId, bot);
          });
        });
        // 最终复核与封口在同一准入锁内：此后不再接收任何消息或定时唤醒。
        const committed = await core.withAdmissionLock(async () => {
          const after = await busyReason(core, botId);
          if (after) return { after, archived: null as null | typeof existing };
          const archived = await core.withDefsLock(async () => {
            const bot = core.readBot(botId);
            bot.archivedAt = new Date().toISOString();
            core.saveBot(botId, bot);
            return bot;
          });
          const currentHandle = core.handles.get(botId);
          if (currentHandle) {
            try {
              await currentHandle.runtime.close();
            } finally {
              core.handles.delete(botId);
            }
          }
          core.lastMessages.delete(botId);
          return { after: null, archived };
        });
        if (committed.after) {
          // 极端竞态：已经清理定时器但复查发现待处理工作，恢复原排程后返回忙。
          await core.withDefsLock(async () => {
            const bot = core.readBot(botId);
            resumeRoutines(bot, Date.now());
            core.saveBot(botId, bot);
          });
          await core.ensureSchedules(botId);
          throw conflict(committed.after.message, committed.after.code);
        }
        core.emitBotUpdated(botId);
        logJson("info", "core.bot_archived", { botId });
        return core.summaryOf(committed.archived!);
      });
    },

    async restoreBot(botId: string): Promise<BotSummary> {
      return core.withLifecycleLock(async () => {
        const existing = core.readBot(botId);
        if (!existing.archivedAt) return core.summaryOf(existing);
        await core.withAdmissionLock(async () => {
          const now = Date.now();
          await core.withDefsLock(async () => {
            const bot = core.readBot(botId);
            resumeRoutines(bot, now);
            delete bot.archivedAt;
            core.saveBot(botId, bot);
          });
          try {
            await core.openBot(botId);
          } catch (error) {
            await core.withDefsLock(async () => {
              core.saveBot(botId, existing);
            });
            core.emitBotUpdated(botId);
            throw error;
          }
        });
        await core.ensureSchedules(botId);
        core.emitBotUpdated(botId);
        logJson("info", "core.bot_restored", { botId });
        return core.summaryOf(core.readBot(botId));
      });
    },
  };
}

