/** Routine 的后台任务调度 */
import { createHash } from "node:crypto";
import type { RoutineView } from "@sbot/protocol";
import { writeBotJson, type StoredBot, type StoredRoutine } from "../botData.ts";
import { computeNextRun, parseSchedule } from "../schedule.ts";
import { ROUTINE_TASK_NAME, type RoutineProgressPatch, type SchedulerPriority } from "../tasks.ts";
import { encodeSchedulerPayload } from "./messages.ts";
import { badRequest, errMessage, logJson, newId, notFound } from "../util.ts";
import type { Core } from "./types.ts";

async function submitLowPriorityWake(core: Core, botId: string, input: { requestId: string; type: string; text: string; wake: string }): Promise<void> {
  await core.enqueueSchedulerEvent(botId, {
    requestId: input.requestId,
    type: input.type,
    source: "system",
    priority: "routine" satisfies SchedulerPriority,
    payload: { text: input.text, visible: true, from: "wake", wake: input.wake },
  });
}

export function createRoutines(core: Core) {
  return {
    requireRoutine(bot: StoredBot, routineId: string): StoredRoutine {
      const routine = bot.routines.find((item) => item.id === routineId);
      if (!routine) throw notFound(`Routine 不存在：${routineId}`, "routine_not_found");
      return routine;
    },

    /** 只在 withDefsLock 内同步调用：重读 bot.json，只合并该 Routine 的调度字段，不写整份旧快照 */
    async saveRoutineProgress(botId: string, routineId: string, patch: RoutineProgressPatch): Promise<boolean> {
      return core.withDefsLock(async () => {
        const bot = core.assertActive(botId);
        const routine = bot.routines.find((item) => item.id === routineId);
        if (!routine) return false;
        if (patch.lastRun !== undefined) routine.lastRun = patch.lastRun;
        if (patch.nextRun !== undefined) routine.nextRun = patch.nextRun === null ? undefined : patch.nextRun;
        if (patch.enabled !== undefined) routine.enabled = patch.enabled;
        writeBotJson(core.botDirOf(botId), bot);
        return true;
      });
    },

    /** 调用方必须已持有 withRoutineLock（或启动流程中仅此一处调度）；等待运行时任务终结的 await 不得放在 withDefsLock 内 */
    async scheduleRoutineTaskUnlocked(botId: string, routineId: string, abortExisting: boolean): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
      const bot = core.readBot(botId);
      if (bot.archivedAt) return;
      const routine = bot.routines.find((item) => item.id === routineId);
      const previousTaskId = bot.routineTasks[routineId];
      if (previousTaskId && (abortExisting || !routine || !routine.enabled)) {
        try {
          await handle.runtime.abortTask(previousTaskId);
        } catch (error) {
          logJson("warn", "core.abort_routine_task_failed", { botId, routineId, taskId: previousTaskId, error: errMessage(error) });
        }
      }
      if (!routine || !routine.enabled) {
        await core.withDefsLock(async () => {
          const fresh = core.readBot(botId);
          const current = fresh.routines.find((item) => item.id === routineId);
          if ((!current || !current.enabled) && fresh.routineTasks[routineId] !== undefined) {
            delete fresh.routineTasks[routineId];
            writeBotJson(core.botDirOf(botId), fresh);
          }
        });
        return;
      }
      let taskId: string;
      try {
        ({ taskId } = await handle.runtime.createBackgroundTask({
          taskName: ROUTINE_TASK_NAME,
          input: { routineId },
          key: `routine:${routineId}`,
        }));
      } catch (error) {
        logJson("error", "core.schedule_routine_failed", { botId, routineId, error: errMessage(error) });
        return;
      }
      const kept = await core.withDefsLock(async () => {
        const fresh = core.readBot(botId);
        const current = fresh.routines.find((item) => item.id === routineId);
        if (!current || !current.enabled) {
          if (fresh.routineTasks[routineId] !== undefined) {
            delete fresh.routineTasks[routineId];
            writeBotJson(core.botDirOf(botId), fresh);
          }
          return false;
        }
        fresh.routineTasks[routineId] = taskId;
        writeBotJson(core.botDirOf(botId), fresh);
        return true;
      });
      if (!kept) {
        try {
          await handle.runtime.abortTask(taskId);
        } catch (error) {
          logJson("warn", "core.abort_routine_task_failed", { botId, routineId, taskId, error: errMessage(error) });
        }
      }
    },

    async ensureSchedules(botId: string): Promise<void> {
      await core.withRoutineLock(async () => {
        const bot = core.readBot(botId);
        if (bot.archivedAt) return;
        for (const routine of bot.routines) {
          await core.scheduleRoutineTaskUnlocked(botId, routine.id, false);
        }
      });
    },

    async submitStartupCheck(botId: string): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
      const bot = core.readBotOrNull(botId);
      if (!bot) return;
      if (!core.hasUsableModel(bot)) {
        logJson("info", "core.startup_check_skipped", { botId, reason: "no_usable_model" });
        return;
      }
      const resume = handle.resumeResult;
      let activeWorkers: Array<{ conversationId: string; title: string }> = [];
      try {
        const workers = await handle.runtime.listWorkers();
        // 只有 Worker 会话自身有活跃 run/generation（或 anchor 正在执行）才算未结束；等待中的 anchor 不计入。
        activeWorkers = workers
          .filter((worker) => worker.status === "running" || worker.status === "waiting_reply")
          .map((worker) => ({ conversationId: worker.conversationId, title: worker.title }));
      } catch (error) {
        logJson("warn", "core.list_workers_failed", { botId, error: errMessage(error) });
      }
      const now = Date.now();
      const dueRoutines = bot.routines.filter((routine) => routine.enabled && routine.nextRun && Date.parse(routine.nextRun) <= now);
      // 没有残留时服务恢复本身不构成事件：不发唤醒、也不在对话里留一条空清单。
      if (activeWorkers.length === 0 && (resume?.failedTasks ?? 0) === 0 && dueRoutines.length === 0) {
        logJson("info", "core.startup_check_skipped", { botId, reason: "nothing_pending" });
        return;
      }
      const lines = ["启动检查：服务已恢复，有待处理的工作。"];
      if (activeWorkers.length > 0) {
        const names = activeWorkers.slice(0, 10).map((worker) => `${worker.conversationId} ${worker.title || ""}`.trim()).join("；");
        lines.push(`- 未结束 Worker：${activeWorkers.length} 个（${names}）`);
      }
      if ((resume?.failedTasks ?? 0) > 0) lines.push(`- 恢复失败任务：${resume?.failedTasks ?? 0} 个`);
      if (dueRoutines.length > 0) {
        const names = dueRoutines.slice(0, 10).map((routine) => routine.name).join("、");
        lines.push(`- 到期 Routine：${dueRoutines.length} 个（${names}）`);
      }
      lines.push("请检查未完成工作，决定继续、重试、重新安排或告知用户。");
      // 请求 id 由待处理项指纹决定：同一批残留跨重启只提醒一次，残留变化才产生新的启动检查。
      const pendingKey = JSON.stringify({
        workers: activeWorkers.map((worker) => worker.conversationId).sort(),
        failedTasks: resume?.failedTasks ?? 0,
        routines: dueRoutines.map((routine) => `${routine.id}:${routine.nextRun ?? ""}`).sort(),
      });
      const fingerprint = createHash("sha1").update(pendingKey).digest("hex").slice(0, 16);
      await submitLowPriorityWake(core, botId, {
        type: "startup_check",
        text: lines.join("\n"),
        wake: "启动检查",
        requestId: `startup:${botId}:${fingerprint}`,
      });
    },

    async createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView> {
      return core.withRoutineLock(async () => {
        const routine = await core.withDefsLock(async () => {
          core.assertActive(botId);
          const name = (input.name ?? "").trim();
          const schedule = (input.schedule ?? "").trim();
          const prompt = (input.prompt ?? "").trim();
          if (name === "") throw badRequest("Routine 名称不能为空");
          if (prompt === "") throw badRequest("Routine 内容不能为空");
          if (schedule === "") throw badRequest("定时表达不能为空");
          let next: { at: number; kind: "once" | "recurring" };
          try {
            next = computeNextRun(schedule, Date.now());
          } catch (error) {
            throw badRequest(errMessage(error), "invalid_schedule");
          }
          if (next.kind === "once" && next.at <= Date.now()) throw badRequest("一次性时间必须在将来", "invalid_schedule");
          const bot = core.readBot(botId);
          const created: StoredRoutine = {
            id: newId("rt_"),
            name,
            schedule,
            prompt,
            enabled: input.enabled !== false,
            nextRun: input.enabled === false ? undefined : new Date(next.at).toISOString(),
          };
          bot.routines.push(created);
          writeBotJson(core.botDirOf(botId), bot);
          return created;
        });
        await core.scheduleRoutineTaskUnlocked(botId, routine.id, false);
        core.emitRoutines(botId);
        core.emitBotUpdated(botId);
        return core.routineViews(core.readBot(botId)).find((item) => item.id === routine.id) as RoutineView;
      });
    },

    async updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView> {
      return core.withRoutineLock(async () => {
        const reschedule = await core.withDefsLock(async () => {
          const bot = core.assertActive(botId);
          const routine = core.requireRoutine(bot, id);
          if (patch.name !== undefined) {
            if (patch.name.trim() === "") throw badRequest("Routine 名称不能为空");
            routine.name = patch.name.trim();
          }
          if (patch.prompt !== undefined) {
            if (patch.prompt.trim() === "") throw badRequest("Routine 内容不能为空");
            routine.prompt = patch.prompt.trim();
          }
          const scheduleChanged = patch.schedule !== undefined && patch.schedule.trim() !== routine.schedule;
          if (patch.schedule !== undefined) {
            const schedule = patch.schedule.trim();
            if (schedule === "") throw badRequest("定时表达不能为空");
            try {
              parseSchedule(schedule);
            } catch (error) {
              throw badRequest(errMessage(error), "invalid_schedule");
            }
            routine.schedule = schedule;
          }
          const enabledBefore = routine.enabled;
          if (patch.enabled !== undefined) routine.enabled = patch.enabled;
          const enabledChanged = enabledBefore !== routine.enabled;
          if (routine.enabled && (scheduleChanged || enabledChanged || !routine.nextRun)) {
            const next = computeNextRun(routine.schedule, Date.now());
            routine.nextRun = new Date(next.at).toISOString();
          }
          if (!routine.enabled) routine.nextRun = undefined;
          writeBotJson(core.botDirOf(botId), bot);
          return scheduleChanged || enabledChanged;
        });
        if (reschedule) await core.scheduleRoutineTaskUnlocked(botId, id, true);
        core.emitRoutines(botId);
        core.emitBotUpdated(botId);
        return core.routineViews(core.readBot(botId)).find((item) => item.id === id) as RoutineView;
      });
    },

    async deleteRoutine(botId: string, id: string): Promise<void> {
      await core.withRoutineLock(async () => {
        const taskId = await core.withDefsLock(async () => {
          const bot = core.assertActive(botId);
          core.requireRoutine(bot, id);
          bot.routines = bot.routines.filter((item) => item.id !== id);
          const previous = bot.routineTasks[id];
          delete bot.routineTasks[id];
          writeBotJson(core.botDirOf(botId), bot);
          return previous;
        });
        const handle = core.handles.get(botId);
        if (handle && taskId) {
          try {
            await handle.runtime.abortTask(taskId);
          } catch (error) {
            logJson("warn", "core.abort_routine_task_failed", { botId, routineId: id, error: errMessage(error) });
          }
        }
        core.emitRoutines(botId);
        core.emitBotUpdated(botId);
      });
    },

    async runRoutineNow(botId: string, id: string): Promise<void> {
      const bot = core.assertActive(botId);
      const routine = core.requireRoutine(bot, id);
      const handle = core.handles.get(botId);
      if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
      await handle.runtime.submitInput({
        text: `定时任务「${routine.name}」（立即执行）：\n${routine.prompt}`,
        visible: true,
        from: "wake",
        wake: `定时唤醒 · ${routine.name}`,
        requestId: `routine:${routine.id}:manual:${Date.now()}`,
      });
    },
  };
}
