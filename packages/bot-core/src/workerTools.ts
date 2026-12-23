/**
 * Worker 会话扩展：执行任务、修改 Bot 的定义与配置、管理 Routine 与 Bot 间消息、向 Bot 提问。
 * Bot 不做这些事，只有 Worker 有执行面，因此这些能力都在这里。
 * 新增、改名或删除这里的工具时，同步更新 prompts.ts 里 BOT_BASE_PROMPT 的「Worker 能做什么」清单。
 */
import fs from "node:fs";
import path from "node:path";
import { defineExtension, defineTool, section, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { CodingTools, createPowerShellTool } from "@earendil-works/pi-durable/tools";
import { arr, bool, num, obj, opt, oneOf, str } from "@earendil-works/pi-schema";
import { WorkerBotReplySignal } from "@sbot/runtime";
import { truncatedToolCallRecoveryHook } from "./truncationRecovery.ts";
import type { CoreHost } from "./host.ts";
import { workerBasePrompt } from "./prompts.ts";
import { sharedBotPromptSections } from "./sharedPrompts.ts";
import { fail, ok } from "./toolResult.ts";
import { TOOL_NAME_PROBE, extensionToolNames } from "./toolNames.ts";
import { formatOtherBot, formatWorkerInfo, timeText } from "./infoFormat.ts";
import { badRequest, isDirectory } from "./util.ts";

export const WORKER_EXTENSION_NAME = "sbot-worker";
const REPLY_KEY = "bot_reply";

/** Worker 命令默认超时（秒）：模型未显式传 timeout 时使用，避免卡死；模型可按需覆盖 */
const WORKER_COMMAND_TIMEOUT_SEC = 180;

/** 给 bash/powershell 注入默认 timeout，不覆盖调用方显式给出的值 */
function withDefaultTimeout(tool: ToolRegistration): ToolRegistration {
  if (tool.name !== "bash" && tool.name !== "powershell") return tool;
  const execute = tool.execute;
  return {
    ...tool,
    execute: (args, api, context) => {
      const input = args as Record<string, unknown>;
      const next = input.timeout === undefined ? { ...input, timeout: WORKER_COMMAND_TIMEOUT_SEC } : input;
      return execute(next as never, api, context);
    },
  };
}

/** Worker 的通用文件/命令工具：Windows 另加 powershell；命令默认 180 秒超时 */
export function workerCodingTools(): Extension {
  const tools = [
    ...(CodingTools.tools ?? []),
    ...(process.platform === "win32" ? [createPowerShellTool()] : []),
  ].map(withDefaultTimeout);
  return defineExtension({ name: CodingTools.name, tools });
}

function configTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({
      name: "bot_config_read",
      description: "查看 Bot 的标签、主模型、思考等级、心跳、供应商与模型清单（API Key 打码）。",
      parameters: obj({}),
      execute: async () => {
        try {
          return ok(await host.describeConfig(botId));
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "bot_config_update",
      description:
        "修改 Bot 配置。可改：role（标签，供其他 Bot 发现能力）、model（『供应商/模型』）、thinking、heartbeat、compaction（botTokens 与 workerTokens 压缩阈值）、questionTimeout（提问超时分钟数）、新增/修改 provider、新增/修改 providerModel、deleteProvider、deleteProviderModel。配置模型前先查上游 /models 或官方文档，用 context 填上下文窗口、output 填单次输出上限；上游没给才用默认，不要从其他配置原样复制。",
      parameters: obj({
        role: opt(str()),
        model: opt(str()),
        thinking: opt(str()),
        heartbeat: opt(obj({ enabled: bool(), minutes: num() })),
        compaction: opt(obj({ botTokens: num(), workerTokens: num() })),
        questionTimeout: opt(obj({ minutes: num() })),
        provider: opt(
          obj({
            id: opt(str()),
            name: str(),
            preset: opt(str()),
            api: str(),
            baseUrl: str(),
            headers: opt(arr(obj({ name: str(), value: str() }))),
            authMethod: opt(oneOf(["api_key", "oauth", "none"] as const)),
            apiKey: opt(str()),
          }),
        ),
        providerModel: opt(
          obj({
            providerId: str(),
            id: opt(str()),
            name: str(),
            model: str(),
            contextWindow: num(),
            maxTokens: opt(num()),
            image: opt(bool()),
          }),
        ),
        deleteProvider: opt(str()),
        deleteProviderModel: opt(obj({ providerId: str(), modelId: str() })),
      }),
      execute: async (args) => {
        try {
          const patch = {
            ...(args.role !== undefined ? { role: args.role } : {}),
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.thinking !== undefined ? { thinking: args.thinking } : {}),
            ...(args.heartbeat !== undefined ? { heartbeat: args.heartbeat } : {}),
            ...(args.compaction !== undefined ? { compaction: args.compaction } : {}),
            ...(args.questionTimeout !== undefined ? { questionTimeout: args.questionTimeout } : {}),
            ...(args.provider !== undefined ? { provider: args.provider } : {}),
            ...(args.providerModel !== undefined ? { providerModel: args.providerModel } : {}),
            ...(args.deleteProvider !== undefined ? { deleteProvider: args.deleteProvider } : {}),
            ...(args.deleteProviderModel !== undefined ? { deleteProviderModel: args.deleteProviderModel } : {}),
          } as Parameters<CoreHost["applyConfigUpdate"]>[1];
          const message = await host.applyConfigUpdate(botId, patch);
          return ok(message);
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function botToBotTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({
      name: "send_to_bot",
      description: "向同一后端上的另一个 Bot 发送消息（Bot 间消息）。",
      parameters: obj({ botId: str(), message: str() }),
      execute: async (args, api) => {
        try {
          const target = args.botId.trim();
          const message = args.message.trim();
          if (target === "") throw badRequest("botId 不能为空");
          if (message === "") throw badRequest("消息内容为空");
          await host.sendBotMessage(botId, target, message, `bot-msg:${botId}:${target}:${api.callId}`);
          return ok(`已发送给 Bot ${target}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function peerWorkerTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({
      name: "worker_list",
      description: "列出当前 Bot 的 Worker（可按状态或标题关键字过滤），包含状态、当前模型、进度与协作备注。",
      parameters: obj({ status: opt(str()), query: opt(str()), limit: opt(num()) }),
      execute: async (args) => {
        try {
          let workers = await host.runtimeOf(botId).listWorkers();
          if (args.status) workers = workers.filter((worker) => worker.status === args.status);
          if (args.query) {
            const q = args.query.toLowerCase();
            workers = workers.filter((worker) => worker.title.toLowerCase().includes(q) || worker.conversationId.toLowerCase().includes(q));
          }
          workers = workers.slice(0, Math.max(1, Math.floor(args.limit ?? 20)));
          return ok(workers.length === 0 ? "没有 Worker。" : workers.map(formatWorkerInfo).join("\n"));
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_status",
      description: "查看当前 Bot 某个 Worker 的状态、模型、进度、工作目录与协作备注。",
      parameters: obj({ workerId: str() }),
      execute: async (args) => {
        try {
          const worker = await host.runtimeOf(botId).getWorker(args.workerId.trim());
          if (!worker) throw badRequest(`找不到 Worker：${args.workerId}`, "not_found");
          return ok(`${formatWorkerInfo(worker)}\n创建：${timeText(worker.createdAt)}\n最后活跃：${timeText(worker.lastActiveAt)}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "message_worker",
      description:
        "给同一 Bot 的另一个 Worker 发消息（信息同步、避让文件、请求协助）。不能改变对方的任务安排；对方运行中会在当前工具轮结束后收到，保留原任务与进度。需要决策或协商不成时用 ask_bot 找 Bot。",
      parameters: obj({ workerId: str(), message: str() }),
      execute: async (args, api) => {
        try {
          const from = String(api.conversationId);
          const target = args.workerId.trim();
          const message = args.message.trim();
          if (target === "") throw badRequest("workerId 不能为空");
          if (target === from) throw badRequest("不能给自己发消息");
          if (message === "") throw badRequest("消息内容为空");
          await host.runtimeOf(botId).sendPeerWorkerMessage(from, target, message, `worker-peer:${from}:${target}:${api.callId}`);
          return ok(`已发送给 Worker ${target}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_note",
      description: "更新自己的协作备注（供 Bot 和同 Bot 其他 Worker 查看）：focus 当前重点、paths 正在改动的路径范围、blockers 卡点。只传要改的字段，传空串或空数组清除。",
      parameters: obj({ focus: opt(str()), paths: opt(arr(str())), blockers: opt(str()) }),
      execute: async (args, api) => {
        try {
          const patch: { focus?: string; paths?: string[]; blockers?: string } = {};
          if (args.focus !== undefined) patch.focus = args.focus;
          if (args.paths !== undefined) patch.paths = args.paths;
          if (args.blockers !== undefined) patch.blockers = args.blockers;
          await host.runtimeOf(botId).setWorkerNote(String(api.conversationId), patch);
          return ok(Object.keys(patch).length > 0 ? "已更新协作备注。" : "协作备注未改动。");
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function askBot(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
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
          internalLabel: "Worker 请求协助",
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
}

export function workerToolNames(): string[] {
  return [...extensionToolNames(workerCodingTools()), ...extensionToolNames(createWorkerExtension(TOOL_NAME_PROBE, ""))];
}

function listTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "list",
    description: "列出目录内容，或列出同一后端上的其他 Bot（含标签、状态与活跃 Worker 数）。",
    parameters: obj({ path: opt(str()), bots: opt(bool()) }),
    execute: async (args, api) => {
      try {
        if (args.bots) {
          const bots = host.listOtherBots(botId);
          return ok(bots.length ? bots.map(formatOtherBot).join("\n") : "没有其他 Bot。");
        }
        const dir = path.resolve(api.env?.cwd ?? host.botDirOf(botId), args.path ?? ".");
        if (!isDirectory(dir)) throw badRequest(`目录不存在：${dir}`, "not_found");
        return ok(fs.readdirSync(dir, { withFileTypes: true }).map((entry) => entry.isDirectory() ? `${entry.name}/` : entry.name).sort().join("\n"));
      } catch (error) { return fail(error); }
    },
  });
}

function sessionTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({ name: "session_list", description: "列出当前 Bot 主会话及其全部 Worker 会话。", parameters: obj({}), execute: async () => {
      try { return ok(JSON.stringify(await host.runtimeOf(botId).listSessions())); } catch (error) { return fail(error); }
    } }),
    defineTool({ name: "session_read", description: "按页读取当前 Bot 主会话或 Worker 会话的原始 Durable entries，可按 kind 过滤。", parameters: obj({ conversationId: str(), limit: opt(num()), cursor: opt(str()), kinds: opt(arr(str())) }), execute: async (args) => {
      try { return ok(JSON.stringify(await host.runtimeOf(botId).readSessionEntries(args.conversationId, { limit: args.limit, cursor: args.cursor, kinds: args.kinds }))); } catch (error) { return fail(error); }
    } }),
  ];
}

function routineManage(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "routine_manage",
    description:
      "创建、修改、启停、删除或立即运行 Routine。create 需要 name、schedule、prompt。schedule 写法：每天 HH:MM、每周X HH:MM、每小时、每 N 分钟、每 N 小时、每 N 天 HH:MM、N 分钟后、YYYY-MM-DD HH:MM（一次性）。prompt 为到期时提交给 Bot 的消息。",
    parameters: obj({ action: oneOf(["create", "update", "toggle", "delete", "run_now"] as const), id: opt(str()), name: opt(str()), schedule: opt(str()), prompt: opt(str()), enabled: opt(bool()) }),
    execute: async (args) => {
      try {
        if (args.action === "create") {
          if (!args.name || !args.schedule || !args.prompt) throw badRequest("create 需要 name、schedule、prompt");
          const item = await host.createRoutine(botId, { name: args.name, schedule: args.schedule, prompt: args.prompt, enabled: args.enabled });
          return ok(`已创建 Routine ${item.id}`);
        }
        if (!args.id) throw badRequest(`${args.action} 需要 id`);
        if (args.action === "update" || args.action === "toggle") {
          const item = await host.updateRoutine(botId, args.id, args.action === "toggle" ? { enabled: args.enabled } : { name: args.name, schedule: args.schedule, prompt: args.prompt, enabled: args.enabled });
          return ok(`已更新 Routine ${item.id}`);
        }
        if (args.action === "delete") { await host.deleteRoutine(botId, args.id); return ok(`已删除 Routine ${args.id}`); }
        await host.runRoutineNow(botId, args.id);
        return ok(`已触发 Routine ${args.id}`);
      } catch (error) { return fail(error); }
    },
  });
}

function botReload(host: CoreHost): ToolRegistration {
  return defineTool({
    name: "bot_reload",
    description:
      "修改 Bot 的定义文件或配置后，一组修改完成时调用一次，按范围重新加载。scopes 可选 identity、memory、skills、providers、models、config、routines、heartbeat 或 all（缺省 all）。",
    parameters: obj({ botId: str(), scopes: opt(arr(str())) }), execute: async (args) => {
    try { return ok(await host.reloadBot(args.botId, args.scopes)); } catch (error) { return fail(error); }
  } });
}

/** Worker 会话扩展：Bot 定义与配置写入、Routine、Bot 间通信与向 Bot 提问 */
export function createWorkerExtension(host: CoreHost, botId: string): Extension {
  return defineExtension({
    name: WORKER_EXTENSION_NAME,
    hooks: [truncatedToolCallRecoveryHook()],
    sections: [
      section("sbot-worker-runtime", async (input) => {
        const botDir = host.botDirOf(botId);
        const worker = await host.runtimeOf(botId).getWorker(String(input.conversationId)).catch(() => null);
        return workerBasePrompt({
          cwd: worker?.cwd ?? botDir,
          botDir,
          powershell: process.platform === "win32",
          workerId: String(input.conversationId),
          title: worker?.title ?? "",
        });
      }),
      ...sharedBotPromptSections(host, botId),
    ],
    tools: [
      listTool(host, botId),
      ...sessionTools(host, botId),
      defineTool({ name: "routine_list", description: "列出 Routine 与上次、下次运行时间。", parameters: obj({}), execute: async () => {
        try { return ok(JSON.stringify(host.listRoutineViews(botId))); } catch (error) { return fail(error); }
      } }),
      routineManage(host, botId),
      ...configTools(host, botId),
      botReload(host),
      ...botToBotTools(host, botId),
      ...peerWorkerTools(host, botId),
      askBot(host, botId),
    ],
  });
}
