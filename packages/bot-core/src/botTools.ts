import fs from "node:fs";
import path from "node:path";
import { defineExtension, defineTool, section, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { THINKING_LEVELS, type StoredBot } from "./botData.ts";
import type { CoreHost } from "./host.ts";
import { knowledgeIndexText, KNOWLEDGE_DIR } from "./knowledge.ts";
import { badRequest, isDirectory, isFile, resolveInside } from "./util.ts";

type ToolResult = { output: Array<{ type: "text"; text: string }>; isError?: boolean };

function ok(text: string): ToolResult {
  return { output: [{ type: "text", text }] };
}

function fail(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { output: [{ type: "text", text: `错误：${message}` }], isError: true };
}

const WRITABLE_PREFIXES = ["memory/", "skills/"];
const WRITABLE_FILES = ["SOUL.md", "AGENTS.md"];

function resolveBotPath(host: CoreHost, botId: string, rel: string, mode: "read" | "write"): string {
  const normalized = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  if (mode === "read") {
    if (normalized === "knowledge" || normalized.startsWith("knowledge/")) {
      const sub = normalized.slice("knowledge".length).replace(/^\/+/, "");
      if (!sub) throw badRequest("请指定 knowledge/ 下的文件", "invalid_path");
      return resolveInside(KNOWLEDGE_DIR, sub);
    }
    return resolveInside(host.botDirOf(botId), normalized);
  }
  if (normalized.startsWith("knowledge") || normalized.startsWith("files/")) {
    throw badRequest("该目录只读", "read_only");
  }
  if (WRITABLE_FILES.includes(normalized)) return resolveInside(host.botDirOf(botId), normalized);
  if (WRITABLE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return resolveInside(host.botDirOf(botId), normalized);
  }
  throw badRequest("只能写入 SOUL.md、AGENTS.md、memory/ 与 skills/ 下的文件", "invalid_path");
}

function readText(file: string, maxBytes = 512 * 1024): string {
  const stat = fs.statSync(file);
  if (stat.size > maxBytes) throw badRequest(`文件过大（${stat.size} 字节），上限 ${maxBytes}`, "too_large");
  return fs.readFileSync(file, "utf8");
}

function botRead(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "bot_read",
    description: "读取 Bot 自己目录中的文本文件（相对路径）。knowledge/ 下是只读的内置说明文档。",
    parameters: obj({ path: str() }),
    execute: async (args) => {
      try {
        const file = resolveBotPath(host, botId, args.path, "read");
        if (!isFile(file)) throw badRequest(`文件不存在：${args.path}`, "not_found");
        return ok(readText(file));
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function botList(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "bot_list",
    description: "列出 Bot 自己目录或子目录（相对路径，缺省根目录）的内容。",
    parameters: obj({ path: opt(str()) }),
    execute: async (args) => {
      try {
        const rel = (args.path ?? "").trim();
        let dir: string;
        if (rel === "" || rel === "." || rel === "./") dir = host.botDirOf(botId);
        else if (rel === "knowledge" || rel === "knowledge/") dir = KNOWLEDGE_DIR;
        else dir = resolveBotPath(host, botId, rel, "read");
        if (!isDirectory(dir)) throw badRequest(`目录不存在：${rel}`, "not_found");
        const entries = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => !entry.name.startsWith(".") && entry.name !== "runtime.sqlite" && !entry.name.endsWith("-wal") && !entry.name.endsWith("-shm"))
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
          .sort();
        return ok(entries.length > 0 ? entries.join("\n") : "（空目录）");
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function botWrite(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "bot_write",
    description: "整文件写入 Bot 自己目录中的文件（只允许 SOUL.md、AGENTS.md、memory/ 与 skills/ 下）。",
    parameters: obj({ path: str(), content: str() }),
    execute: async (args) => {
      try {
        const normalized = args.path.replace(/\\/g, "/").replace(/^\.\//, "");
        const file = resolveBotPath(host, botId, args.path, "write");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, args.content, "utf8");
        fs.renameSync(tmp, file);
        await host.afterDefinitionFileChange(botId, normalized);
        return ok(`已写入 ${normalized}（${args.content.length} 字符），下一次模型请求生效。`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function botEdit(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "bot_edit",
    description: "在 Bot 自己目录的文本文件中把唯一匹配的 oldText 替换为 newText。",
    parameters: obj({ path: str(), oldText: str(), newText: str() }),
    execute: async (args) => {
      try {
        const normalized = args.path.replace(/\\/g, "/").replace(/^\.\//, "");
        const file = resolveBotPath(host, botId, args.path, "write");
        if (!isFile(file)) throw badRequest(`文件不存在：${args.path}`, "not_found");
        const content = readText(file);
        const occurrences = content.split(args.oldText).length - 1;
        if (occurrences === 0) throw badRequest("未找到 oldText", "not_found");
        if (occurrences > 1) throw badRequest(`oldText 匹配 ${occurrences} 处，请给出更长的唯一片段`, "not_unique");
        const updated = content.replace(args.oldText, args.newText);
        fs.writeFileSync(file, updated, "utf8");
        await host.afterDefinitionFileChange(botId, normalized);
        return ok(`已修改 ${normalized}`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function sendUserMessage(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "send_user_message",
    description: "向用户额外发送一条独立可见消息（普通文字回复会自动展示给用户，通常直接说话即可）。纯文本/Markdown，一次运行中可多次调用。",
    parameters: obj({ text: str() }),
    execute: async (args) => {
      try {
        if (args.text.trim() === "") throw badRequest("消息内容为空");
        await host.runtimeOf(botId).appendBotMessage(args.text);
        return ok("已发送给用户");
      } catch (error) {
        return fail(error);
      }
    },
  });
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

function workerCreate(host: CoreHost, botId: string): ToolRegistration {
  return defineTool({
    name: "worker_create",
    description:
      "创建并启动一个 Worker 执行任务。title 为简短标题，task 为首条任务消息，cwd 为工作目录（绝对路径，缺省为 Bot 目录），model 用『供应商/模型』，thinking 缺省 low。",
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
        const { conversationId } = await host.runtimeOf(botId).createWorker({ modelRef, thinking, cwd, title, message: task });
        return ok(`已创建 Worker ${conversationId}（${title}），执行完成后会通知你。`);
      } catch (error) {
        return fail(error);
      }
    },
  });
}

function formatWorker(info: { conversationId: string; title: string; status: string; taskId?: string }): string {
  const label: Record<string, string> = {
    running: "运行中",
    sleeping: "等待中",
    idle: "空闲",
    completed: "已完成",
    failed: "失败",
    aborted: "已停止",
  };
  return `${info.conversationId}  ${info.title || "（无标题）"}  ${label[info.status] ?? info.status}`;
}

function workerTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    workerCreate(host, botId),
    defineTool({
      name: "worker_list",
      description: "列出近期 Worker（可按状态或标题关键字过滤）。",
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
          return ok(workers.length === 0 ? "没有 Worker。" : workers.map(formatWorker).join("\n"));
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_status",
      description: "查看某个 Worker 的状态。",
      parameters: obj({ workerId: str() }),
      execute: async (args) => {
        try {
          const worker = await host.runtimeOf(botId).getWorker(args.workerId.trim());
          if (!worker) throw badRequest(`找不到 Worker：${args.workerId}`, "not_found");
          return ok(`${formatWorker(worker)}\ntaskId: ${worker.taskId ?? "（无）"}\n最后活跃：${worker.lastActiveAt ?? "未知"}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "worker_send",
      description: "给已有 Worker 发消息：分配任务、补充信息、调整要求或让它继续执行。",
      parameters: obj({ workerId: str(), message: str() }),
      execute: async (args) => {
        try {
          const message = args.message.trim();
          if (message === "") throw badRequest("消息内容为空");
          const runtime = host.runtimeOf(botId);
          const worker = await runtime.getWorker(args.workerId.trim());
          if (!worker) throw badRequest(`找不到 Worker：${args.workerId}`, "not_found");
          await runtime.sendWorkerMessage(worker.conversationId, message);
          return ok(`已发送给 Worker ${worker.conversationId}`);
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
          const runtime = host.runtimeOf(botId);
          const worker = await runtime.getWorker(args.workerId.trim());
          if (!worker) throw badRequest(`找不到 Worker：${args.workerId}`, "not_found");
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
          const runtime = host.runtimeOf(botId);
          const worker = await runtime.getWorker(args.workerId.trim());
          if (!worker) throw badRequest(`找不到 Worker：${args.workerId}`, "not_found");
          await runtime.deleteWorker(worker.conversationId);
          return ok(`已删除 Worker ${worker.conversationId}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function routineTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({
      name: "routine_list",
      description: "列出当前 Routine 定时任务与上次/下次运行时间。",
      parameters: obj({}),
      execute: async () => {
        try {
          const routines = host.listRoutineViews(botId);
          if (routines.length === 0) return ok("没有 Routine。");
          return ok(
            routines
              .map(
                (routine) =>
                  `${routine.id}  ${routine.name}  ${routine.schedule}  ${routine.enabled ? "启用" : "暂停"}  上次：${routine.lastRun ?? "无"}  下次：${routine.nextRun ?? "无"}`,
              )
              .join("\n"),
          );
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "routine_create",
      description: "创建定时任务。schedule 支持：每天 HH:MM、每周X HH:MM、每小时、每 N 分钟、每 N 小时、N 分钟后、YYYY-MM-DD HH:MM。",
      parameters: obj({ name: str(), schedule: str(), prompt: str(), enabled: opt(bool()) }),
      execute: async (args) => {
        try {
          const routine = await host.createRoutine(botId, {
            name: args.name,
            schedule: args.schedule,
            prompt: args.prompt,
            enabled: args.enabled,
          });
          return ok(`已创建 Routine ${routine.id}「${routine.name}」，下次运行：${routine.nextRun ?? "无"}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "routine_update",
      description: "修改 Routine 的名称、定时表达、提示内容或启用状态。",
      parameters: obj({
        id: str(),
        name: opt(str()),
        schedule: opt(str()),
        prompt: opt(str()),
        enabled: opt(bool()),
      }),
      execute: async (args) => {
        try {
          const routine = await host.updateRoutine(botId, args.id, {
            name: args.name,
            schedule: args.schedule,
            prompt: args.prompt,
            enabled: args.enabled,
          });
          return ok(`已更新 Routine ${routine.id}「${routine.name}」，下次运行：${routine.nextRun ?? "无"}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "routine_toggle",
      description: "暂停或恢复 Routine。",
      parameters: obj({ id: str(), enabled: bool() }),
      execute: async (args) => {
        try {
          const routine = await host.updateRoutine(botId, args.id, { enabled: args.enabled });
          return ok(`Routine ${routine.id} 已${args.enabled ? "启用" : "暂停"}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "routine_delete",
      description: "删除 Routine。",
      parameters: obj({ id: str() }),
      execute: async (args) => {
        try {
          await host.deleteRoutine(botId, args.id);
          return ok(`已删除 Routine ${args.id}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "routine_run_now",
      description: "立即执行一次 Routine（不影响之后的计划）。",
      parameters: obj({ id: str() }),
      execute: async (args) => {
        try {
          await host.runRoutineNow(botId, args.id);
          return ok("已触发立即执行");
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function configTools(host: CoreHost, botId: string): ToolRegistration[] {
  return [
    defineTool({
      name: "bot_config_read",
      description: "查看自己的主模型、思考等级、心跳、供应商与模型清单（API Key 打码）。",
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
        "修改自身配置。可改：model（『供应商/模型』）、thinking、heartbeat、新增/修改 provider、新增/修改 providerModel、deleteProvider、deleteProviderModel。",
      parameters: obj({
        model: opt(str()),
        thinking: opt(str()),
        heartbeat: opt(obj({ enabled: bool(), minutes: num() })),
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
            image: opt(bool()),
          }),
        ),
        deleteProvider: opt(str()),
        deleteProviderModel: opt(obj({ providerId: str(), modelId: str() })),
      }),
      execute: async (args) => {
        try {
          const patch = {
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.thinking !== undefined ? { thinking: args.thinking } : {}),
            ...(args.heartbeat !== undefined ? { heartbeat: args.heartbeat } : {}),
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
      name: "list_bots",
      description: "列出同一后端上其他 Bot 的公开身份信息（id、名称、角色）。",
      parameters: obj({}),
      execute: async () => {
        try {
          const bots = host.listOtherBots(botId);
          if (bots.length === 0) return ok("没有其他 Bot。");
          return ok(bots.map((bot) => `${bot.id}  ${bot.name}${bot.role ? `  ${bot.role}` : ""}`).join("\n"));
        } catch (error) {
          return fail(error);
        }
      },
    }),
    defineTool({
      name: "send_to_bot",
      description: "向同一后端上的另一个 Bot 发送消息。",
      parameters: obj({ botId: str(), message: str() }),
      execute: async (args) => {
        try {
          if (args.message.trim() === "") throw badRequest("消息内容为空");
          await host.sendBotMessage(botId, args.botId.trim(), args.message);
          return ok(`已发送给 Bot ${args.botId}`);
        } catch (error) {
          return fail(error);
        }
      },
    }),
  ];
}

function readIfPresent(file: string): string | undefined {
  try {
    const text = fs.readFileSync(file, "utf8").trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

export const BOT_EXTENSION_NAME = "sbot-bot";
export const WORKER_EXTENSION_NAME = "sbot-worker";

/** Bot 主会话扩展：受限文件工具、消息、Worker、Routine、配置、Bot 间通信与动态 system sections */
export function createBotExtension(host: CoreHost, botId: string): Extension {
  const tools: ToolRegistration[] = [
    botRead(host, botId),
    botList(host, botId),
    botWrite(host, botId),
    botEdit(host, botId),
    sendUserMessage(host, botId),
    askUserTool(host, botId),
    ...workerTools(host, botId),
    ...routineTools(host, botId),
    ...configTools(host, botId),
    ...botToBotTools(host, botId),
  ];
  return defineExtension({
    name: BOT_EXTENSION_NAME,
    tools,
    sections: [
      section("sbot-knowledge", () => knowledgeIndexText()),
      section("sbot-soul", () => readIfPresent(path.join(host.botDirOf(botId), "SOUL.md"))),
      section("sbot-rules", () => readIfPresent(path.join(host.botDirOf(botId), "AGENTS.md"))),
      section("sbot-memory", () => {
        const dir = path.join(host.botDirOf(botId), "memory");
        const parts: string[] = [];
        for (const name of ["USER.md", "MEMORY.md"]) {
          const text = readIfPresent(path.join(dir, name));
          if (text) parts.push(`## ${name}\n${text}`);
        }
        return parts.length > 0 ? parts.join("\n\n") : undefined;
      }),
    ],
  });
}

export function botToolNames(): string[] {
  return [
    "bot_read",
    "bot_list",
    "bot_write",
    "bot_edit",
    "send_user_message",
    "ask_user",
    "worker_create",
    "worker_list",
    "worker_status",
    "worker_send",
    "worker_stop",
    "worker_delete",
    "routine_list",
    "routine_create",
    "routine_update",
    "routine_toggle",
    "routine_delete",
    "routine_run_now",
    "bot_config_read",
    "bot_config_update",
    "list_bots",
    "send_to_bot",
  ];
}

export function workerToolNames(): string[] {
  return ["read", "write", "edit", "bash", "ask_bot"];
}

