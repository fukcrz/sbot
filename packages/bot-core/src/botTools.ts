/** Bot 主会话扩展：只与用户对话、管理 Worker、把文件发给用户；其余操作交给 Worker 执行。 */
import fs from "node:fs";
import path from "node:path";
import { defineExtension, defineTool, section, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { THINKING_LEVELS, type StoredBot } from "./botData.ts";
import type { CompactionOperationView } from "@sbot/protocol";
import type { CoreHost } from "./host.ts";
import { BOT_BASE_PROMPT, platformText } from "./prompts.ts";
import { localTimeText } from "@sbot/runtime";
import { truncatedToolCallRecoveryHook } from "./truncationRecovery.ts";
import { createCompactionHooks } from "./compactionHooks.ts";
import { sharedBotPromptSections } from "./sharedPrompts.ts";
import { fail, ok } from "./toolResult.ts";
import { TOOL_NAME_PROBE, extensionToolNames } from "./toolNames.ts";
import { formatEnvConfig, formatOtherBot, formatOtherBotIdentity, formatWorkerInfo, timeText } from "./infoFormat.ts";
import { badRequest, isDirectory } from "./util.ts";

function readIfPresent(file: string): string | undefined {
  try {
    const text = fs.readFileSync(file, "utf8").trim();
    return text.length > 0 ? text : undefined;

  } catch {
    // 文件不存在或不可读：视为没有该内容
    return undefined;
  }
}

function askUserTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "ask_user",
    description: "向用户发出结构化提问（可带选项）。发出后结束本轮，用户回复会作为新消息进入会话。",
    parameters: obj({ question: str(), choices: opt(arr(str())) }),
    execute: async (args) => {
      try {
        if (args.question.trim() === "") throw badRequest("问题内容为空");
        const choices = (args.choices ?? []).map((choice) => choice.trim()).filter((choice) => choice.length > 0);
        await host.runtimeOf(botId).appendQuestion({ question: args.question, choices });
        return ok("已向用户提问，等待用户回复。");
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function sendFilesTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "send_files",
    description:
      "把 Bot 目录内的文件作为附件发给用户（支持多个文件，图片自动以图集展示）。paths 用相对 Bot 目录的路径（如 files/report.pdf）或 Bot 目录内的绝对路径。text 为随附件一起发出的说明。",
    parameters: obj({ paths: arr(str()), text: opt(str()) }),
    execute: async (args) => {
      try {
        const paths = (args.paths ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
        if (paths.length === 0) throw badRequest("paths 不能为空");
        const attachments = await host.sendFilesToUser(botId, { paths, text: args.text });
        return ok(`已发给用户 ${attachments.length} 个文件：${attachments.map((item) => item.name).join("、")}`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function notifyUserTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "notify_user",
    description: "给用户发一条简短可见消息（不进入模型上下文）。只在其他 Bot 触发的轮次里需要告知用户时使用；用户主动对话时直接回复即可。",
    parameters: obj({ text: str() }),
    execute: async (args) => {
      try {
        const text = args.text.trim();
        if (text === "") throw badRequest("消息内容为空");
        await host.runtimeOf(botId).appendBotMessage({ text });
        return ok("已通知用户。");
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function sendToBotTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "send_to_bot",
    description:
      "给同一后端上的另一个 Bot 发消息（Bot 间消息）。回复其他 Bot 的消息或主动联系其他 Bot 时使用；发送后会在当前 Bot 的聊天记录里留一条单行回信记录。聊天里直接输出的文字不会发给对方。",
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
  });
}

function botDirectoryTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "bot_directory",
    description: "查看其他 Bot 的标签与实时状态（运行中/空闲、活跃 Worker 数）。固定名单（id、名称、标签）已在 sbot-env，需要忙闲时再查。",
    parameters: obj({}),
    execute: async () => {
      try {
        const bots = host.listOtherBots(botId);
        return ok(bots.length === 0 ? "没有其他 Bot。" : bots.map(formatOtherBot).join("\n"));
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function workerCreate(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "worker_create",
    description:
      "创建并启动一个新 Worker 执行任务；只在没有合适的现有会话（同项目、同事项、同职责、授权一致）、需要隔离或独立审查时才新建，同事项同职责的后续优先用 worker_send 续已有 Worker；职责变了（如编码转发布/部署/审查）不机械复用，另派新 Worker 并在任务里给阶段结果与准确文件路径。title 写 项目/域/职责（如 sbot/调度/队列），不把日期或轮次当主键；task 为首条任务消息；cwd 为工作目录（绝对路径，缺省为 Bot 目录）；model 用『供应商/模型』，缺省沿用主模型；thinking 缺省 low。",
    parameters: obj({
      title: str(),
      task: str(),
      model: opt(str()),
      thinking: opt(str()),
      cwd: opt(str()),
    }),
    execute: async (args) => {
      try {
        const title = args.title.trim();
        const task = args.task.trim();
        if (title === "") throw badRequest("title 不能为空");
        if (task === "") throw badRequest("task 不能为空");
        const thinking = (args.thinking ?? "low").trim() as StoredBot["thinking"];
        if (!THINKING_LEVELS.includes(thinking)) {
          throw badRequest(`thinking 只能是 ${THINKING_LEVELS.join("、")}`);
        }
        const modelRef = host.resolveWorkerModel(botId, args.model);
        if (!modelRef) throw badRequest("尚未设置可用的主模型，请通过 model 指定『供应商/模型』");
        let cwd = (args.cwd ?? "").trim();
        if (cwd === "") cwd = host.botDirOf(botId);
        else if (!path.isAbsolute(cwd) || !isDirectory(cwd)) throw badRequest(`cwd 必须是已存在的绝对目录：${cwd}`);
        const peerOrigin = await host.runtimeOf(botId).currentPeerOrigin();
        const { conversationId } = await host.runtimeOf(botId).createWorker({
          modelRef,
          thinking,
          cwd,
          title,
          message: task,
          ...(peerOrigin ? { peerOrigin } : {}),
        });
        return ok(`已创建 Worker ${conversationId}（${title}），执行完成后会通知你。\n发送时间：${localTimeText()}`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

const MATTER_STATUSES = ["active", "waiting_user", "blocked", "reviewing", "ready_to_deliver", "delivered", "cancelled"] as const;
const MATTER_PRIORITIES = ["user", "urgent", "acceptance", "worker", "routine"] as const;
const MATTER_HANDLED_STATUSES = ["pending", "processing", "handled"] as const;
const VALIDATION_STATUSES = ["pending", "passed", "rejected", "stale"] as const;
const DELIVERY_STATUSES = ["pending", "delivered"] as const;

function enumValue<T extends readonly string[]>(value: string, values: T, name: string): T[number] {
  if (!values.includes(value)) throw badRequest(`${name} 无效：${value}；可选值：${values.join(" / ")}`, "invalid_matter_state");
  return value as T[number];
}

const MATTER_EVENT_PAYLOAD_MARK = "|payload:";
const MATTER_LIST_EVENT_LIMIT = 20;

/** 展示用事件来源：去掉调度事件 source 附带的 base64url 负载；存储与回放仍用原文。 */
function readableEventSource(source: string): string {
  const index = source.indexOf(MATTER_EVENT_PAYLOAD_MARK);
  return index < 0 ? source : source.slice(0, index);
}

function memoryTools(host: CoreHost, botId: string): ToolRegistration[] {
  const run = async <T>(operation: () => Promise<T> | T) => {
    try {
      return ok(JSON.stringify(await operation()));
    } catch (error) {
      return fail(error);
    }
  };
  return [
    defineTool({
      name: "memory_list",
      description: "列出 Bot 的长期记忆 Markdown 文件及其内容。事项状态、待答问题、Worker 执行和交付状态不依赖记忆文件。",
      parameters: obj({}),
      execute: async () => run(() => host.listMemory(botId)),
    }),
    defineTool({
      name: "memory_read",
      description: "读取指定的长期记忆 Markdown 文件。name 是相对 memory/ 的 .md 路径。",
      parameters: obj({ name: str() }),
      execute: async (args) => run(async () => {
        const files = await host.listMemory(botId);
        const file = files.find((item) => item.name === args.name.trim());
        if (!file) throw badRequest(`记忆文件不存在：${args.name}`, "memory_not_found");
        return file;
      }),
    }),
    defineTool({
      name: "memory_write",
      description: "原子写入或改名后写入长期记忆 Markdown 文件；只接受相对 .md 路径。不要写入密码、口令、密钥、Token 等敏感凭据。成功只返回文件名与字符数，不回传记忆内容；要看内容用 memory_read。",
      parameters: obj({ name: str(), content: str(), oldName: opt(str()) }),
      execute: async (args) => run(async () => {
        const name = args.name.trim();
        const oldName = args.oldName?.trim() || undefined;
        await host.saveMemory(botId, { name, content: args.content, ...(oldName ? { oldName } : {}) });
        return { name, ...(oldName && oldName !== name ? { oldName } : {}), chars: args.content.length };
      }),
    }),
    defineTool({
      name: "memory_delete",
      description: "删除指定的长期记忆 Markdown 文件；核心记忆文件不能删除。",
      parameters: obj({ name: str() }),
      execute: async (args) => run(() => host.deleteMemory(botId, args.name.trim())),
    }),
  ];
}

function matterTools(host: CoreHost, botId: string): ToolRegistration[] {
  const run = async <T>(operation: () => Promise<T> | T) => {
    try {
      return ok(JSON.stringify(await operation()));
    } catch (error) {
      return fail(error);
    }
  };
  return [
    defineTool({
      name: "matter_list",
      description: "列出当前 Bot 的事项、目标版本、状态、待决定项与交付物。默认只含未结事项（delivered/cancelled 不含；includeClosed=true 才含）及其交付物；事件只给未处理（pending/processing）中最近的 eventLimit 条（默认 20，0 为不含事件；includeClosed=true 时含已处理事件，同样受 eventLimit 限制），事件 source 只留来源前缀、不输出 |payload: 后的编码负载。返回值 omitted 写明省略了什么、各多少条；被省略的数据仍在持久记录里。",
      parameters: obj({ includeClosed: opt(bool()), eventLimit: opt(num()) }),
      execute: async (args) => run(() => {
        const state = host.listMatterState(botId);
        const includeClosed = args.includeClosed === true;
        const eventLimit = args.eventLimit === undefined ? MATTER_LIST_EVENT_LIMIT : Math.max(0, Math.floor(args.eventLimit));
        const isClosed = (status: string) => status === "delivered" || status === "cancelled";
        const matters = includeClosed ? state.matters : state.matters.filter((item) => !isClosed(item.status));
        const deliverableIds = new Set(matters.flatMap((item) => item.deliverableRefs));
        const deliverables = state.deliverables.filter((item) => deliverableIds.has(item.id));
        const scopedEvents = includeClosed ? state.events : state.events.filter((item) => item.handledStatus !== "handled");
        const keptEvents = eventLimit === 0 ? [] : scopedEvents.slice(-eventLimit);
        return {
          matters,
          events: keptEvents.map((item) => ({ ...item, source: readableEventSource(item.source) })),
          deliverables,
          nextSequence: state.nextSequence,
          omitted: {
            closedMatters: state.matters.length - matters.length,
            closedMatterDeliverables: state.deliverables.length - deliverables.length,
            eventsByStatus: state.events.length - scopedEvents.length,
            eventsByLimit: scopedEvents.length - keptEvents.length,
            eventSourcePayload: "事件 source 的 payload 编码负载已省略（存储未改动）",
          },
        };
      }),
    }),
    defineTool({
      name: "matter_create",
      description: "创建一个事项（初始状态 active）。只建用户明确交办的任务；事项可以没有 Worker；worker 自检不等于验收。",
      parameters: obj({ title: str(), goal: str() }),
      execute: async (args) => run(() => host.createMatter(botId, { title: args.title, goal: args.goal })),
    }),
    defineTool({
      name: "matter_update",
      description: "更新事项目标或状态；修改 goal 会产生新的目标版本。status 合法值：active（进行中）/ waiting_user（待用户决定或外部条件）/ blocked（已阻塞）/ reviewing（验收中）/ ready_to_deliver（待交付）/ delivered（已交付用户，关闭）/ cancelled（被取消、被取代或不再跟进，关闭）。交付给用户或确认取消/被取代时才改为 delivered/cancelled；尚待验收、待交付或等用户决定的不要误改为关闭态。",
      parameters: obj({ matterId: str(), title: opt(str()), goal: opt(str()), status: opt(str()), pendingDecision: opt(str()) }),
      execute: async (args) => run(() => host.updateMatter(botId, args.matterId, {
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.goal !== undefined ? { goal: args.goal } : {}),
        ...(args.status !== undefined ? { status: enumValue(args.status, MATTER_STATUSES, "事项状态") } : {}),
        ...(args.pendingDecision !== undefined ? { pendingDecision: args.pendingDecision } : {}),
      })),
    }),
    defineTool({
      name: "matter_event_append",
      description: "为事项记录一个事件；用于调度和恢复，不代表事件已经处理。",
      parameters: obj({ type: str(), source: str(), priority: str(), matterId: opt(str()), eventId: opt(str()) }),
      execute: async (args) => run(() => host.appendMatterEvent(botId, {
        type: args.type, source: args.source, priority: enumValue(args.priority, MATTER_PRIORITIES, "事件优先级"),
        ...(args.matterId ? { matterId: args.matterId } : {}), ...(args.eventId ? { id: args.eventId } : {}),
      })),
    }),
    defineTool({
      name: "matter_event_handle",
      description: "更新事项事件的处理状态。",
      parameters: obj({ eventId: str(), status: str() }),
      execute: async (args) => run(() => host.updateMatterEvent(botId, args.eventId, enumValue(args.status, MATTER_HANDLED_STATUSES, "事件处理状态"))),
    }),
    defineTool({
      name: "matter_deliverable_add",
      description: "记录 Worker 产物和 Worker 自检；这不会自动通过 Bot 验收或交付。",
      parameters: obj({ matterId: str(), path: str(), summary: str(), workerCheck: opt(str()) }),
      execute: async (args) => run(() => host.addDeliverable(botId, args.matterId, {
        path: args.path, summary: args.summary, ...(args.workerCheck !== undefined ? { workerCheck: args.workerCheck } : {}),
      })),
    }),
    defineTool({
      name: "matter_deliverable_update",
      description: "独立更新交付物的摘要、自检、Bot 验收状态或用户交付状态。validationStatus 合法值：pending（待验收）/ passed（已验收）/ rejected（验收未通过）/ stale（目标已变更，旧版本结果过期）；deliveryStatus 合法值：pending（未交付）/ delivered（已交付用户）。",
      parameters: obj({ deliverableId: str(), path: opt(str()), summary: opt(str()), workerCheck: opt(str()), validationStatus: opt(str()), deliveryStatus: opt(str()) }),
      execute: async (args) => run(() => host.updateDeliverable(botId, args.deliverableId, {
        ...(args.path !== undefined ? { path: args.path } : {}), ...(args.summary !== undefined ? { summary: args.summary } : {}),
        ...(args.workerCheck !== undefined ? { workerCheck: args.workerCheck } : {}),
        ...(args.validationStatus !== undefined ? { validationStatus: enumValue(args.validationStatus, VALIDATION_STATUSES, "验收状态") } : {}),
        ...(args.deliveryStatus !== undefined ? { deliveryStatus: enumValue(args.deliveryStatus, DELIVERY_STATUSES, "交付状态") } : {}),
      })),
    }),
  ];
}

function workerTools(host: CoreHost, botId: string): ToolRegistration[] {
  const requireWorker = async (workerId: string) => {
    const runtime = host.runtimeOf(botId);
    const worker = await runtime.getWorker(workerId.trim());
    if (!worker) throw badRequest(`找不到 Worker：${workerId}`, "not_found");
    return { runtime, worker };
  };
  return [
    workerCreate(host, botId),
    defineTool({
      name: "worker_list",
      description: "列出同 Bot 的 Worker（可按标题关键字或状态过滤），含已完成与空闲，带状态、模型、进度与协作备注。忘了 workerId 时按任务域或标题关键字搜，不要只筛 idle。",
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
      description: "查看某个 Worker 的状态、当前模型与进度。优先看它自报的产物与证据；需要独立审查时才另派 Worker，把 workerId 交给它用 session_list 与 session_read 读会话记录。",
      parameters: obj({ workerId: str() }),
      execute: async (args) => {
        try {
          const { worker } = await requireWorker(args.workerId);
          return ok(`${formatWorkerInfo(worker)}\ntaskId: ${worker.taskId ?? "（无）"}\n创建：${timeText(worker.createdAt)}\n最后活跃：${timeText(worker.lastActiveAt)}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_send",
      description:
        "给已有 Worker 发消息：同项目、同事项、同职责且授权一致的后续续派优先用它，只给变化量；职责变了（如编码转发布/部署/审查）不机械复用，改派新 Worker 并给准确文件路径。也可用于补充信息、调整要求或让它继续执行。Worker 正在执行时会在当前工具轮结束后收到并加入当前执行，原任务与已完成的进度保留，消息里写清补充或改动的内容；Worker 正在等 Bot 答复（ask_bot）时只作回答。可用 model/thinking 同时换该 Worker 的模型与思考等级（model 用『供应商/模型』，原会话上下文保留，从下一次请求生效）；Worker 因模型服务不可用失败（model_error / no_model）时就换模型续跑原会话，不必重派新 Worker。",
      parameters: obj({ workerId: str(), message: str(), model: opt(str()), thinking: opt(str()) }),
      execute: async (args) => {
        try {
          const message = args.message.trim();
          if (message === "") throw badRequest("消息内容为空");
          const { runtime, worker } = await requireWorker(args.workerId);
          const patch: { modelRef?: string; thinking?: StoredBot["thinking"] } = {};
          const thinking = (args.thinking ?? "").trim();
          if (thinking !== "") {
            if (!THINKING_LEVELS.includes(thinking as StoredBot["thinking"])) {
              throw badRequest(`thinking 只能是 ${THINKING_LEVELS.join("、")}`);
            }
            patch.thinking = thinking as StoredBot["thinking"];
          }
          const modelSpec = (args.model ?? "").trim();
          if (modelSpec !== "") patch.modelRef = host.resolveWorkerModel(botId, modelSpec);
          let switched = "";
          if (patch.modelRef !== undefined || patch.thinking !== undefined) {
            const applied = await runtime.setWorkerModel(worker.conversationId, patch);
            const parts = [
              applied.model ? `模型：${applied.model}` : "",
              applied.thinking ? `思考等级：${applied.thinking}` : "",
            ].filter((item) => item !== "");
            switched = parts.length > 0 ? `（已改为 ${parts.join("、")}，从下一次请求生效）` : "";
          }
          const peerOrigin = await runtime.currentPeerOrigin();
          await runtime.sendWorkerMessage(worker.conversationId, message, undefined, peerOrigin ?? undefined);
          return ok(`已发送给 Worker ${worker.conversationId}${switched}\n发送时间：${localTimeText()}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_stop",
      description: "终止 Worker 当前执行并保留会话。",
      parameters: obj({ workerId: str() }),
      execute: async (args) => {
        try {
          const { runtime, worker } = await requireWorker(args.workerId);
          await runtime.abortWorker(worker.conversationId);
          return ok(`已停止 Worker ${worker.conversationId}（会话保留）`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_delete",
      description: "删除 Worker（连同其会话）。",
      parameters: obj({ workerId: str() }),
      execute: async (args) => {
        try {
          const { runtime, worker } = await requireWorker(args.workerId);
          await runtime.deleteWorker(worker.conversationId);
          return ok(`已删除 Worker ${worker.conversationId}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

const COMPACTION_REASONS = ["handoff", "topic_switch", "long_history", "user_request"] as const;

function describeCompactionResult(result: { operation: CompactionOperationView; merged: boolean }): string {
  const op = result.operation;
  if (result.merged) {
    return `已有压缩任务在途（${op.state === "awaiting_apply" ? "摘要已生成，等待本轮结束后生效" : "正在压缩"}），本次申请已合并；继续当前工作即可。`;
  }
  switch (op.state) {
    case "running":
      return "已受理：正在压缩主会话上下文，摘要会在安全边界生效（本轮不会中断）。继续当前工作即可。";
    case "awaiting_apply":
      return "已受理：摘要已生成，等待本轮结束后生效。";
    case "applied":
      return "已完成：主会话上下文已压缩，聊天记录保留。";
    case "skipped":
      return `无需压缩：${op.error ?? "暂无可压缩的历史"}。`;
    case "stale":
      return `未生效：${op.error ?? "摘要已过时"}。`;
    case "aborted":
      return "未生效：压缩任务被取消。";
    default:
      return `无法压缩：${op.error ?? "未知原因"}`;
  }
}

function compactContextTool(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "compact_context",
    description:
      "申请压缩当前 Bot 主会话的上下文：保留聊天记录与近期原文，较早细节由摘要代替，不中断正在执行的 Worker。在你判断值得压时才用：阶段收尾交接、切换主题、历史已经很长、或用户明确要求。先保存业务进度（matter_*）再申请。本工具只申请，摘要可能在当前轮结束后的安全边界才生效，不会立刻完成；同一轮不要等待它。",
    parameters: obj({ reason: str() }),
    execute: async (args, api) => {
      try {
        const reason = args.reason.trim();
        if (!COMPACTION_REASONS.includes(reason as (typeof COMPACTION_REASONS)[number])) {
          throw badRequest(`reason 只能是 ${COMPACTION_REASONS.join("、")}`);
        }
        const result = await host.requestContextCompaction(botId, {
          source: "tool",
          reason,
          requestId: `tool:${api.callId}`,
        });
        return ok(describeCompactionResult(result));
      } catch (error) {
        return fail(error);
      }
    },
  });
}

export const BOT_EXTENSION_NAME = "sbot-bot";

/** Bot 主会话扩展：提问、发文件、Worker 管理与动态 system sections */
export function createBotExtension(host: CoreHost, botId: string): Extension {
  const tools: ToolRegistration[] = [
    askUserTool(host, botId),
    sendFilesTool(host, botId),
    notifyUserTool(host, botId),
    sendToBotTool(host, botId),
    botDirectoryTool(host, botId),
    ...matterTools(host, botId),
    ...memoryTools(host, botId),
    ...workerTools(host, botId),
    compactContextTool(host, botId),
  ];
  return defineExtension({
    name: BOT_EXTENSION_NAME,
    tools,
    hooks: [truncatedToolCallRecoveryHook(), ...createCompactionHooks(host, botId)],
    sections: [
      section("sbot-runtime", () => BOT_BASE_PROMPT),
      ...sharedBotPromptSections(host, botId),
      section("sbot-memory", () => {
        const dir = path.join(host.botDirOf(botId), "memory");
        if (!isDirectory(dir)) return undefined;
        const parts: string[] = [];
        for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".md")).sort()) {
          const text = readIfPresent(path.join(dir, name));
          if (text) parts.push(`## ${name}\n${text}`);
        }
        return parts.length > 0 ? parts.join("\n\n") : undefined;
      }),
      section("sbot-model-catalog", () => {
        const models = host.availableModels?.(botId) ?? [];
        if (models.length === 0) return "当前没有配置完整且凭据就绪的可调度模型。";
        return [
          "可调度模型目录（不含凭据）：",
          ...models.map((model) =>
            `- ${model.providerName}/${model.modelId}（模型 ${model.model}，上下文 ${model.contextWindow}，输出上限 ${model.maxTokens ?? "默认"}，输入 ${model.inputModalities.join("/") || "未知"}）`,
          ),
        ].join("\n");
      }),
      section("sbot-env", async () => {
        const lines: string[] = [
          `系统：${platformText()}`,
          `Bot 目录：${host.botDirOf(botId)}`,
          "",
          formatEnvConfig(host.readBot(botId), host.availableModels?.(botId) ?? []),
          "",
          host.describeInheritance(botId),
          "",
          "其他 Bot（实时状态用 bot_directory 查）：",
        ];
        const others = host.listOtherBots(botId);
        if (others.length === 0) lines.push("- （无）");
        for (const bot of others) lines.push(formatOtherBotIdentity(bot));
        return lines.join("\n");
      }),
    ],
  });
}

export function botToolNames(): string[] {
  return extensionToolNames(createBotExtension(TOOL_NAME_PROBE, ""));
}
