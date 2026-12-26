/** 生命周期：启动/停止、打开 Bot、runtime 事件转发 */
import fs from "node:fs";
import path from "node:path";
import { createRegistry, defineExtension, type AnyTask } from "@earendil-works/pi-durable";
import { openBotRuntime, type RuntimeEvent } from "@sbot/runtime";
import type { WatchEventPayload } from "@sbot/protocol";
import { botJsonPath, compactionOf, initBotFiles, questionTimeoutOf, readBotJson } from "../botData.ts";
import { createBotExtension, BOT_EXTENSION_NAME, botToolNames } from "../botTools.ts";
import { createWorkerExtension, WORKER_EXTENSION_NAME, workerCodingTools, workerToolNames } from "../workerTools.ts";
import { createRoutineTask, ROUTINE_TASK_NAME } from "../tasks.ts";
import { ensureDir, errMessage, logJson, newId, notFound, nowIso, readJsonFile, writeJsonFile } from "../util.ts";
import { acquireDataDirLock } from "../lock.ts";
import type { BotHandle, Core } from "./types.ts";
import { PREVIEW_MAX_CHARS, messagePreview } from "./shared.ts";
import { decodeSchedulerPayload } from "./messages.ts";
import { SCHEDULER_PRIORITY } from "../tasks.ts";

export function createLifecycle(core: Core) {
  return {
    async start(): Promise<void> {
      if (core.started) return;
      const botsRoot = path.join(core.dataDir, "bots");
      ensureDir(botsRoot);
      core.initIdentity();
      // 进入任何 Bot 目录、铸造任何 record id 之前先占用数据目录，避免第二个进程同时写入。
      const lock = acquireDataDirLock(core.dataDir);
      core.dataDirLock = lock;
      try {
        await core.startUnlocked(botsRoot);
      } catch (error) {
        lock.release();
        core.dataDirLock = null;
        throw error;
      }
      core.started = true;
    },

    /** 确定本机身份（dataDir/server.json 的 serverId）；可重复调用，不占用目录锁 */
    initIdentity(): void {
      if (core.serverId) return;
      const serverFile = path.join(core.dataDir, "server.json");
      const meta = readJsonFile<{ serverId?: string; createdAt?: string }>(serverFile, {});
      if (!meta.serverId) {
        meta.serverId = newId("srv_");
        meta.createdAt = nowIso();
        writeJsonFile(serverFile, meta);
      }
      core.serverId = meta.serverId;
    },

    async startUnlocked(botsRoot: string): Promise<void> {
      const ids = fs
        .readdirSync(botsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(botJsonPath(path.join(botsRoot, entry.name))))
        .map((entry) => entry.name);
      for (const id of ids) {
        try {
          const bot = JSON.parse(fs.readFileSync(botJsonPath(path.join(botsRoot, id)), "utf8")) as { archivedAt?: string };
          if (bot.archivedAt) continue;
          await core.openBot(id);
        } catch (error) {
          logJson("error", "core.open_bot_failed", { botId: id, error: errMessage(error) });
        }
      }
      for (const botId of [...core.handles.keys()]) {
        try {
          await core.ensureSchedules(botId);
        } catch (error) {
          logJson("error", "core.ensure_schedules_failed", { botId, error: errMessage(error) });
        }
        try {
          await core.replayPendingSchedulerEvents(botId);
        } catch (error) {
          logJson("error", "core.replay_scheduler_failed", { botId, error: errMessage(error) });
        }
        try {
          await core.submitStartupCheck(botId);
        } catch (error) {
          logJson("error", "core.startup_check_failed", { botId, error: errMessage(error) });
        }
      }
      logJson("info", "core.started", { serverId: core.serverId, bots: core.handles.size, dataDir: core.dataDir });
    },

    async stop(): Promise<void> {
      const handles = [...core.handles.values()];
      for (const handle of handles) {
        try {
          await handle.runtime.close();
        } catch (error) {
          logJson("error", "core.close_bot_failed", { botId: handle.id, error: errMessage(error) });
        }
      }
      core.handles.clear();
      core.started = false;
      core.dataDirLock?.release();
      core.dataDirLock = null;
      logJson("info", "core.stopped", {});
    },

    async openBot(botId: string): Promise<BotHandle> {
      const dir = core.botDirOf(botId);
      const bot = readBotJson(dir);
      if (!bot || !bot.id) throw notFound(`Bot 数据缺失：${botId}`);
      if (bot.archivedAt) throw notFound(`Bot 已归档：${botId}`, "bot_archived");
      initBotFiles(dir);
      const registry = createRegistry();
      registry.install(createBotExtension(core, botId));
      registry.install(createWorkerExtension(core, botId));
      registry.install(workerCodingTools());
      const taskDefs: Record<string, AnyTask> = {
        [ROUTINE_TASK_NAME]: createRoutineTask(core, botId),
      };
      registry.install(
        defineExtension({
          name: "sbot-tasks",
          tasks: Object.values(taskDefs),
        }),
      );
      const runtime = await openBotRuntime({
        botId,
        botDir: dir,
        dataDir: core.dataDir,
        providers: core.toRuntimeProviders(bot),
        registry,
        botExtensions: [BOT_EXTENSION_NAME],
        botTools: botToolNames(),
        workerExtensions: ["coding-tools", WORKER_EXTENSION_NAME],
        workerTools: workerToolNames(),
        onEvent: (event) => core.handleRuntimeEvent(botId, event),
        onProviderLogin: (providerId) => {
          // 登录态/提示变化：重发该供应商视图（ProviderView 含 loginState 与 loginHint）
          const latest = core.readBotOrNull(botId);
          const provider = latest?.providers.find((item) => item.id === providerId);
          if (latest && provider) core.bus.emit({ type: "provider.updated", botId, provider: core.providerView(latest, provider) });
        },
        enqueueWorkerReport: async ({ requestId, type, priority, text, wake, peerOrigin }) => {
          await core.enqueueSchedulerEvent(botId, {
            requestId,
            type,
            source: "worker",
            priority,
            payload: { text, visible: false, from: "wake", wake, peerOrigin },
          });
        },
        compaction: compactionOf(bot),
        questionTimeout: questionTimeoutOf(bot).minutes,
        taskDefs,
      });
      const handle: BotHandle = { id: botId, dir, runtime };
      core.handles.set(botId, handle);
      try {
        handle.resumeResult = await runtime.resume();
        await runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
        await runtime.configureCompaction(compactionOf(bot));
        runtime.configureQuestionTimeout(questionTimeoutOf(bot).minutes);
        try {
          const page = await runtime.listMessages({ limit: 30 });
          const last = [...page.items]
            .reverse()
            .find(
              (item) =>
                (item.role === "user" || (item.role === "bot" && !item.wake && !item.peer)) &&
                (item.text.trim() !== "" || (item.attachments ?? []).length > 0 || !!item.docQuote || !!item.messageNotes?.length),
            );
          if (last) {
            const preview = messagePreview(last.text, last.attachments, last.docQuote, last.messageNotes);
            core.setLastMessage(botId, { text: preview, time: last.time, out: last.role === "user" });
          }
        } catch (error) {
          logJson("warn", "core.initial_messages_failed", { botId, error: errMessage(error) });
        }
        return handle;
      } catch (error) {
        core.handles.delete(botId);
        try {
          await runtime.close();
        } catch (closeError) {
          logJson("warn", "core.close_failed_after_open_error", { botId, error: errMessage(closeError) });
        }
        throw error;
      }
    },

    handleRuntimeEvent(botId: string, event: RuntimeEvent): void {
      if (!core.handles.has(botId)) return;
      if (event.type === "message.append" || event.type === "message.done") {
        const message = event.message;
        // 只带附件的消息也更新侧栏预览，用文件名代替正文；Bot 间协作记录不更新侧栏
        const preview = messagePreview(message.text, message.attachments, message.docQuote, message.messageNotes);
        const peer = message.role === "bot" && (!!message.wake || !!message.peer);
        if (message.role !== "system" && !peer && preview !== "") {
          core.setLastMessage(botId, {
            text: preview,
            time: message.time,
            out: message.role === "user",
          });
        }
      }
      core.bus.emit(event as WatchEventPayload);
    },

    setLastMessage(botId: string, value: { text: string; time: string; out: boolean }): void {
      const text =
        value.text.length > PREVIEW_MAX_CHARS ? `${value.text.slice(0, PREVIEW_MAX_CHARS)}…` : value.text;
      core.lastMessages.set(botId, { text, time: value.time, out: value.out });
    },

    /** 在占用数据目录之前确定本机身份（server.json 的 serverId），供 createApp 装配路由与 watch 使用 */
    getServerId(): string {
      return core.serverId;
    },
  };
}
