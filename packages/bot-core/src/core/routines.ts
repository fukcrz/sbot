/** Routine 与心跳的后台任务调度 */
import { createHash } from "node:crypto";
import type { Heartbeat, RoutineView } from "@sbot/protocol";
import { writeBotJson, type StoredBot, type StoredRoutine } from "../botData.ts";
import { computeNextRun, parseSchedule } from "../schedule.ts";
import { HEARTBEAT_TASK_NAME, ROUTINE_TASK_NAME } from "../tasks.ts";
import { badRequest, errMessage, logJson, newId, notFound } from "../util.ts";
import { validateHeartbeat } from "./shared.ts";
import type { Core } from "./types.ts";

export function createRoutines(core: Core) {
  return {
    requireRoutine(bot: StoredBot, routineId: string): StoredRoutine {
      const routine = bot.routines.find((item) => item.id === routineId);
      if (!routine) throw notFound(`Routine 不存在：${routineId}`, "routine_not_found");
      return routine;
    },

    async scheduleRoutineTaskUnlocked(botId: string, routineId: string, bot: StoredBot, abortExisting: boolean): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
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
        if (bot.routineTasks[routineId] !== undefined) {
          delete bot.routineTasks[routineId];
          writeBotJson(core.botDirOf(botId), bot);
        }
        return;
      }
      try {
        const { taskId } = await handle.runtime.createBackgroundTask({
          taskName: ROUTINE_TASK_NAME,
          input: { routineId },
          key: `routine:${routineId}`,
        });
        bot.routineTasks[routineId] = taskId;
        writeBotJson(core.botDirOf(botId), bot);
      } catch (error) {
        logJson("error", "core.schedule_routine_failed", { botId, routineId, error: errMessage(error) });
      }
    },

    async scheduleHeartbeatTaskUnlocked(botId: string, bot: StoredBot, abortExisting: boolean): Promise<void> {
      const handle = core.handles.get(botId);
      if (!handle) return;
      const previousTaskId = bot.heartbeatTaskId;
      if (previousTaskId && (abortExisting || !bot.heartbeat.enabled)) {
        try {
          await handle.runtime.abortTask(previousTaskId);
        } catch (error) {
          logJson("warn", "core.abort_heartbeat_task_failed", { botId, taskId: previousTaskId, error: errMessage(error) });
        }
      }
      if (!bot.heartbeat.enabled) {
        if (bot.heartbeatTaskId !== undefined) {
          delete bot.heartbeatTaskId;
          writeBotJson(core.botDirOf(botId), bot);
        }
        return;
      }
      try {
        const { taskId } = await handle.runtime.createBackgroundTask({ taskName: HEARTBEAT_TASK_NAME, input: {}, key: "heartbeat" });
        bot.heartbeatTaskId = taskId;
        writeBotJson(core.botDirOf(botId), bot);
      } catch (error) {
        logJson("error", "core.schedule_heartbeat_failed", { botId, error: errMessage(error) });
      }
    },

    async ensureSchedules(botId: string): Promise<void> {
      await core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        for (const routine of bot.routines) {
          await core.scheduleRoutineTaskUnlocked(botId, routine.id, bot, false);
        }
        await core.scheduleHeartbeatTaskUnlocked(botId, bot, false);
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
        activeWorkers = workers.filter((worker) => worker.status === "running").map((worker) => ({ conversationId: worker.conversationId, title: worker.title }));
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
      await handle.runtime.submitInput({
        text: lines.join("\n"),
        visible: true,
        from: "wake",
        wake: "启动检查",
        requestId: `startup:${botId}:${fingerprint}`,
      });
    },

    async createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView> {
      return core.withDefsLock(async () => {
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
        const routine: StoredRoutine = {
          id: newId("rt_"),
          name,
          schedule,
          prompt,
          enabled: input.enabled !== false,
          nextRun: input.enabled === false ? undefined : new Date(next.at).toISOString(),
        };
        bot.routines.push(routine);
        writeBotJson(core.botDirOf(botId), bot);
        await core.scheduleRoutineTaskUnlocked(botId, routine.id, bot, false);
        core.emitRoutines(botId);
        core.emitBotUpdated(botId);
        return core.routineViews(bot).find((item) => item.id === routine.id) as RoutineView;
      });
    },

    async updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView> {
      return core.withDefsLock(async () => {
        const bot = core.readBot(botId);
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
        if (scheduleChanged || enabledChanged) {
          await core.scheduleRoutineTaskUnlocked(botId, routine.id, bot, true);
        }
        core.emitRoutines(botId);
        core.emitBotUpdated(botId);
        return core.routineViews(bot).find((item) => item.id === routine.id) as RoutineView;
      });
    },

    async deleteRoutine(botId: string, id: string): Promise<void> {
      await core.withDefsLock(async () => {
        const bot = core.readBot(botId);
        core.requireRoutine(bot, id);
        bot.routines = bot.routines.filter((item) => item.id !== id);
        const taskId = bot.routineTasks[id];
        delete bot.routineTasks[id];
        writeBotJson(core.botDirOf(botId), bot);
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
      const bot = core.readBot(botId);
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

    async saveHeartbeat(botId: string, heartbeat: Heartbeat): Promise<Heartbeat> {
      return core.withDefsLock(async () => {
        validateHeartbeat(heartbeat);
        const bot = core.readBot(botId);
        const changed = bot.heartbeat.enabled !== heartbeat.enabled || bot.heartbeat.minutes !== heartbeat.minutes;
        bot.heartbeat = { enabled: heartbeat.enabled, minutes: heartbeat.minutes };
        writeBotJson(core.botDirOf(botId), bot);
        if (changed) await core.scheduleHeartbeatTaskUnlocked(botId, bot, true);
        core.emitDefinition(botId, "heartbeat");
        core.emitBotUpdated(botId);
        return { ...bot.heartbeat };
      });
    },
  };
}
