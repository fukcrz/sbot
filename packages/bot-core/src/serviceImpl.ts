import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRegistry, defineExtension, type AnyTask } from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { openBotRuntime, type BotRuntime, type RuntimeEvent, type RuntimeProviderInput, type ResumeResult } from "@sbot/runtime";
import type {
  AnswerQuestionRequest,
  Attachment,
  BotDefinitionExport,
  BotSummary,
  CreateBotRequest,
  CreateProviderRequest,
  Heartbeat,
  ImportDefinitionRequest,
  ImportDefinitionResult,
  InheritanceView,
  LoginAction,
  LoginStartResponse,
  MemoryFileView,
  MessageQuote,
  MessagesPage,
  ProviderAuthMethod,
  ProviderDefinition,
  ProviderModelInput,
  ProviderView,
  RoutineView,
  SaveInheritanceRequest,
  SendMessageRequest,
  SendMessageResponse,
  SkillView,
  ThinkingLevel,
  UpdateBotProfileRequest,
  UpdateProviderRequest,
  UsageRange,
  UsageSummary,
  WatchEvent,
  WatchEventPayload,
} from "@sbot/protocol";
import {
  botDirOf as makeBotDir,
  botJsonPath,
  defaultBot,
  initBotFiles,
  MEMORY_CORE,
  readBotJson,
  SHAPES,
  THINKING_LEVELS,
  writeBotJson,
  type StoredBot,
  type StoredProvider,
  type StoredRoutine,
} from "./botData.ts";
import { createBotExtension, BOT_EXTENSION_NAME, botToolNames } from "./botTools.ts";
import { createWorkerExtension, WORKER_EXTENSION_NAME, workerToolNames } from "./workerTools.ts";
import { EventBus } from "./eventBus.ts";
import type { ConfigUpdatePatch, CoreHost, DefinitionScope } from "./host.ts";
import { inheritItemsOf, providerKey, RULES_KEY, skillKey, SOUL_KEY } from "./inherit.ts";
import { computeNextRun, parseSchedule } from "./schedule.ts";
import type { SbotService, SbotServiceOptions, UploadFileInput, RegisterFileRequest } from "./service.ts";
import { createHeartbeatTask, createRoutineTask, HEARTBEAT_TASK_NAME, ROUTINE_TASK_NAME, type TaskHost } from "./tasks.ts";
import {
  badRequest,
  classifyKind,
  conflict,
  copyDirRecursive,
  ensureDir,
  HttpError,
  isDirectory,
  isFile,
  listFilesRecursive,
  logJson,
  newId,
  notFound,
  nowIso,
  readJsonFile,
  resolveInside,
  sanitizeFileName,
  writeJsonFile,
  writeTextFileAtomic,
} from "./util.ts";
import { acquireDataDirLock, type DataDirLock } from "./lock.ts";

const PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const AUTH_METHODS: ProviderAuthMethod[] = ["api_key", "oauth", "none"];
/** 引用回复保存的原文快照上限（字符），超出部分截断加省略号 */
const QUOTE_MAX_CHARS = 2000;

interface BotHandle {
  id: string;
  dir: string;
  runtime: BotRuntime;
  resumeResult?: ResumeResult;
}

function normalizeRel(input: string): string {
  return String(input ?? "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function isCoreMemory(name: string): boolean {
  return (MEMORY_CORE as readonly string[]).includes(name);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function dirsEqual(a: string, b: string): boolean {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  const filesA = listFilesRecursive(a).sort();
  const filesB = listFilesRecursive(b).sort();
  if (filesA.length !== filesB.length) return false;
  for (let i = 0; i < filesA.length; i++) {
    if (filesA[i] !== filesB[i]) return false;
    const bufA = fs.readFileSync(path.join(a, ...filesA[i].split("/")));
    const bufB = fs.readFileSync(path.join(b, ...filesB[i].split("/")));
    if (!bufA.equals(bufB)) return false;
  }
  return true;
}

function parseFrontMatter(text: string): { name?: string; description?: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return {};
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return {};
  const block = normalized.slice(4, end);
  const out: { name?: string; description?: string } = {};
  for (const line of block.split("\n")) {
    const match = /^\s*(name|description)\s*:\s*(.+?)\s*$/.exec(line);
    if (match) {
      const value = match[2].replace(/^["']|["']$/g, "").trim();
      if (match[1] === "name") out.name = value;
      else out.description = value;
    }
  }
  return out;
}

export class BotCoreService implements SbotService, CoreHost, TaskHost {
  private readonly dataDir: string;
  private readonly version: string;
  private readonly bus = new EventBus();
  private readonly handles = new Map<string, BotHandle>();
  private readonly lastMessages = new Map<string, BotSummary["lastMessage"]>();
  private readonly bootId = newId("boot_");
  private lock: Promise<void> = Promise.resolve();
  private serverId = "";
  private started = false;
  private dataDirLock: DataDirLock | null = null;

  constructor(options: SbotServiceOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.version = options.version ?? "0.1.0";
  }

  private withDefsLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // ------------------------------------------------------------------ lifecycle

  async start(): Promise<void> {
    if (this.started) return;
    const botsRoot = path.join(this.dataDir, "bots");
    ensureDir(botsRoot);
    // 进入任何 Bot 目录、铸造任何 record id 之前先占用数据目录，避免第二个进程同时写入。
    const lock = acquireDataDirLock(this.dataDir);
    this.dataDirLock = lock;
    try {
      await this.startUnlocked(botsRoot);
    } catch (error) {
      lock.release();
      this.dataDirLock = null;
      throw error;
    }
    this.started = true;
  }

  private async startUnlocked(botsRoot: string): Promise<void> {
    const serverFile = path.join(this.dataDir, "server.json");
    const meta = readJsonFile<{ serverId?: string; createdAt?: string }>(serverFile, {});
    if (!meta.serverId) {
      meta.serverId = newId("srv_");
      meta.createdAt = nowIso();
      writeJsonFile(serverFile, meta);
    }
    this.serverId = meta.serverId;
    const ids = fs
      .readdirSync(botsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(botJsonPath(path.join(botsRoot, entry.name))))
      .map((entry) => entry.name);
    for (const id of ids) {
      try {
        await this.openBot(id);
      } catch (error) {
        logJson("error", "core.open_bot_failed", { botId: id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const botId of [...this.handles.keys()]) {
      try {
        await this.ensureSchedules(botId);
      } catch (error) {
        logJson("error", "core.ensure_schedules_failed", { botId, error: error instanceof Error ? error.message : String(error) });
      }
      try {
        await this.submitStartupCheck(botId);
      } catch (error) {
        logJson("error", "core.startup_check_failed", { botId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.started = true;
    logJson("info", "core.started", { serverId: this.serverId, bots: this.handles.size, dataDir: this.dataDir });
  }

  async stop(): Promise<void> {
    const handles = [...this.handles.values()];
    for (const handle of handles) {
      try {
        await handle.runtime.close();
      } catch (error) {
        logJson("error", "core.close_bot_failed", { botId: handle.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    this.handles.clear();
    this.started = false;
    this.dataDirLock?.release();
    this.dataDirLock = null;
    logJson("info", "core.stopped", {});
  }

  private async openBot(botId: string): Promise<BotHandle> {
    const dir = this.botDirOf(botId);
    const bot = readBotJson(dir);
    if (!bot || !bot.id) throw notFound(`Bot 数据缺失：${botId}`);
    initBotFiles(dir);
    const registry = createRegistry();
    registry.install(createBotExtension(this, botId));
    registry.install(createWorkerExtension(this, botId));
    registry.install(CodingTools);
    const taskDefs: Record<string, unknown> = {
      [ROUTINE_TASK_NAME]: createRoutineTask(this, botId),
      [HEARTBEAT_TASK_NAME]: createHeartbeatTask(this, botId),
    };
    registry.install(
      defineExtension({
        name: "sbot-tasks",
        tasks: Object.values(taskDefs) as unknown as AnyTask[],
      }),
    );
    const handle = { id: botId, dir, runtime: undefined as unknown as BotRuntime } as BotHandle;
    this.handles.set(botId, handle);
    try {
      const runtime = await openBotRuntime({
        botId,
        botDir: dir,
        providers: this.toRuntimeProviders(bot),
        registry,
        botExtensions: [BOT_EXTENSION_NAME],
        botTools: botToolNames(),
        workerExtensions: ["coding-tools", WORKER_EXTENSION_NAME],
        workerTools: workerToolNames(),
        onEvent: (event) => this.handleRuntimeEvent(botId, event),
        onProviderLogin: (providerId, loginState, extra) => {
          this.bus.emit({
            type: "provider.login",
            botId,
            providerId,
            loginState,
            ...(extra?.authUrl ? { authUrl: extra.authUrl } : {}),
            ...(extra?.instructions ? { instructions: extra.instructions } : {}),
          });
        },
        taskDefs,
      });
      handle.runtime = runtime;
      handle.resumeResult = await runtime.resume();
      await runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
      try {
        const page = await runtime.listMessages({ limit: 30 });
        const last = [...page.items]
          .reverse()
          .find((item) => (item.role === "user" || item.role === "bot") && (item.text.trim() !== "" || (item.attachments ?? []).length > 0));
        if (last) {
          const preview = last.text.trim() !== "" ? last.text : (last.attachments ?? []).map((item) => item.name).join("、");
          this.setLastMessage(botId, { text: preview, time: last.time, out: last.role === "user" });
        }
      } catch (error) {
        logJson("warn", "core.initial_messages_failed", { botId, error: error instanceof Error ? error.message : String(error) });
      }
      return handle;
    } catch (error) {
      this.handles.delete(botId);
      throw error;
    }
  }

  private handleRuntimeEvent(botId: string, event: RuntimeEvent): void {
    if (!this.handles.has(botId)) return;
    if (event.type === "provider.login") return; // 由 onProviderLogin 统一发出
    if (event.type === "message.append" || event.type === "message.done") {
      const message = event.message;
      // 只带附件的消息也更新侧栏预览，用文件名代替正文
      const preview = message.text.trim() !== "" ? message.text : (message.attachments ?? []).map((item) => item.name).join("、");
      if (message.role !== "system" && preview !== "") {
        this.setLastMessage(botId, {
          text: preview.length > 200 ? `${preview.slice(0, 200)}…` : preview,
          time: message.time,
          out: message.role === "user",
        });
      }
    }
    this.bus.emit(event as WatchEventPayload);
  }

  private setLastMessage(botId: string, value: { text: string; time: string; out: boolean }): void {
    const text = value.text.length > 200 ? `${value.text.slice(0, 200)}…` : value.text;
    this.lastMessages.set(botId, { text, time: value.time, out: value.out });
  }

  // ------------------------------------------------------------------ host helpers

  botDirOf(botId: string): string {
    return makeBotDir(this.dataDir, botId);
  }

  readBot(botId: string): StoredBot {
    const bot = readBotJson(this.botDirOf(botId));
    if (!bot || !bot.id) throw notFound(`Bot 不存在：${botId}`, "bot_not_found");
    return bot;
  }

  private readBotOrNull(botId: string): StoredBot | null {
    try {
      return this.readBot(botId);
    } catch {
      return null;
    }
  }

  saveBot(botId: string, bot: StoredBot): void {
    writeBotJson(this.botDirOf(botId), bot);
  }

  runtimeOf(botId: string): BotRuntime {
    const handle = this.handles.get(botId);
    if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
    return handle.runtime;
  }

  emitBotUpdated(botId: string): void {
    const bot = this.readBotOrNull(botId);
    if (!bot) return;
    try {
      this.bus.emit({ type: "bot.updated", bot: this.summaryOf(bot) });
    } catch (error) {
      logJson("warn", "core.emit_bot_updated_failed", { botId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  emitDefinition(botId: string, scope: DefinitionScope): void {
    this.bus.emit({ type: "definition.changed", botId, scope });
  }

  emitRoutines(botId: string): void {
    const bot = this.readBotOrNull(botId);
    if (!bot) return;
    this.bus.emit({ type: "routine.updated", botId, routines: this.routineViews(bot) });
  }

  private allBotIds(): string[] {
    const botsRoot = path.join(this.dataDir, "bots");
    if (!fs.existsSync(botsRoot)) return [];
    return fs
      .readdirSync(botsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  }

  // ------------------------------------------------------------------ summaries / views

  private skillDirsOf(botId: string): Array<{ id: string; dir: string }> {
    return this.findSkillDirs(path.join(this.botDirOf(botId), "skills"));
  }

  private findSkillDirs(root: string): Array<{ id: string; dir: string }> {
    const out: Array<{ id: string; dir: string }> = [];
    if (!isDirectory(root)) return out;
    const walk = (dir: string, rel: string, depth: number): void => {
      if (depth > 4) return;
      if (isFile(path.join(dir, "SKILL.md"))) {
        out.push({ id: rel, dir });
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name, depth + 1);
      }
    };
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      walk(path.join(root, entry.name), entry.name, 0);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  private skillMeta(dir: string, id: string): { id: string; name: string; description: string } {
    let text = "";
    try {
      text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    } catch {
      return { id, name: id, description: "" };
    }
    const front = parseFrontMatter(text);
    const heading = text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .find((line) => line.trim().startsWith("# "));
    const name = front.name || (heading ? heading.replace(/^#\s*/, "").trim() : id) || id;
    let description = front.description ?? "";
    if (!description) {
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      let inFront = lines[0]?.trim() === "---";
      for (const line of lines) {
        const trimmed = line.trim();
        if (inFront) {
          if (trimmed === "---" && lines.indexOf(line) > 0) inFront = false;
          continue;
        }
        if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("---")) continue;
        description = trimmed;
        break;
      }
    }
    return { id, name, description: description.slice(0, 300) };
  }

  private memoryNames(botId: string): string[] {
    return listFilesRecursive(path.join(this.botDirOf(botId), "memory"))
      .filter((file) => file.endsWith(".md"))
      .sort();
  }

  private memoryViews(botId: string): MemoryFileView[] {
    const dir = path.join(this.botDirOf(botId), "memory");
    return this.memoryNames(botId).map((name) => ({
      name,
      content: fs.readFileSync(path.join(dir, ...name.split("/")), "utf8"),
    }));
  }

  private routineViews(bot: StoredBot): RoutineView[] {
    return bot.routines.map((routine) => ({
      id: routine.id,
      name: routine.name,
      schedule: routine.schedule,
      prompt: routine.prompt,
      enabled: routine.enabled,
      lastRun: routine.lastRun,
      nextRun: routine.nextRun,
    }));
  }

  listRoutineViews(botId: string): RoutineView[] {
    return this.routineViews(this.readBot(botId));
  }

  private loginStateOf(botId: string, providerId: string): ProviderView["loginState"] {
    const handle = this.handles.get(botId);
    if (!handle) return "idle";
    try {
      return handle.runtime.getLoginState(providerId);
    } catch {
      return "idle";
    }
  }

  private providerView(bot: StoredBot, provider: StoredProvider): ProviderView {
    return {
      id: provider.id,
      name: provider.name,
      preset: provider.preset,
      api: provider.api,
      baseUrl: provider.baseUrl,
      headers: provider.headers ?? [],
      authMethod: provider.authMethod,
      hasApiKey: provider.apiKey.trim().length > 0,
      loginState: this.loginStateOf(bot.id, provider.id),
      models: provider.models.map((model) => ({ ...model, inputModalities: [...model.inputModalities] })),
    };
  }

  async providerViews(botId: string): Promise<ProviderView[]> {
    const bot = this.readBot(botId);
    return bot.providers.map((provider) => this.providerView(bot, provider));
  }

  async skillViews(botId: string): Promise<SkillView[]> {
    return this.skillDirsOf(botId).map(({ id, dir }) => {
      const meta = this.skillMeta(dir, id);
      const files: Record<string, string> = {};
      for (const rel of listFilesRecursive(dir)) {
        const abs = path.join(dir, ...rel.split("/"));
        const buffer = fs.readFileSync(abs);
        const isBinary = buffer.includes(0);
        files[rel] = isBinary ? `（二进制文件，${buffer.length} 字节）` : buffer.toString("utf8");
      }
      return { id, name: meta.name, description: meta.description, files };
    });
  }

  private toRuntimeProviders(bot: StoredBot): RuntimeProviderInput[] {
    return bot.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      preset: provider.preset,
      api: provider.api,
      baseUrl: provider.baseUrl,
      headers: provider.headers ?? [],
      authMethod: provider.authMethod,
      apiKey: provider.apiKey,
      loginState: this.loginStateOf(bot.id, provider.id),
      models: provider.models,
    }));
  }

  private summaryOf(bot: StoredBot): BotSummary {
    const handle = this.handles.get(bot.id);
    let status: BotSummary["status"] = "idle";
    let workers = 0;
    if (handle) {
      try {
        const value = handle.runtime.getStatus();
        status = value.status;
        workers = value.workers;
      } catch {
        /* keep defaults */
      }
    }
    const models = bot.providers.reduce((count, provider) => count + provider.models.length, 0);
    return {
      id: bot.id,
      name: bot.name,
      role: bot.role ?? "",
      color: bot.color,
      shape: bot.shape,
      status,
      workers,
      modelRef: bot.modelRef,
      thinking: bot.thinking,
      parentId: bot.parentId,
      links: [...bot.links],
      overrides: [...bot.overrides],
      heartbeat: { ...bot.heartbeat },
      counts: {
        memory: this.memoryNames(bot.id).length,
        skills: this.skillDirsOf(bot.id).length,
        routines: bot.routines.length,
        models,
      },
      lastMessage: this.lastMessages.get(bot.id),
    };
  }

  // ------------------------------------------------------------------ model helpers

  private findModel(bot: StoredBot, modelRef: string): { provider: StoredProvider; model: StoredProvider["models"][number] } | null {
    if (!modelRef.startsWith("model:")) return null;
    const modelId = modelRef.slice("model:".length);
    for (const provider of bot.providers) {
      const model = provider.models.find((item) => item.id === modelId);
      if (model) return { provider, model };
    }
    return null;
  }

  private credentialUsable(bot: StoredBot, provider: StoredProvider): boolean {
    if (provider.authMethod === "none") return true;
    if (provider.authMethod === "api_key") return provider.apiKey.trim().length > 0;
    return this.loginStateOf(bot.id, provider.id) === "connected";
  }

  private hasUsableModel(bot: StoredBot): boolean {
    const found = this.findModel(bot, bot.modelRef);
    return !!found && this.credentialUsable(bot, found.provider);
  }

  private resolveModelSpecInBot(bot: StoredBot, spec: string): string {
    const wanted = spec.trim();
    if (wanted === "") return "";
    if (wanted.startsWith("model:")) {
      const found = this.findModel(bot, wanted);
      if (!found) throw badRequest(`找不到模型：${wanted}`, "model_not_found");
      if (!this.credentialUsable(bot, found.provider)) {
        throw badRequest(`供应商「${found.provider.name}」尚未配置有效凭据`, "credential_missing");
      }
      return wanted;
    }
    const slash = wanted.indexOf("/");
    if (slash > 0) {
      const provPart = wanted.slice(0, slash).trim();
      const modelPart = wanted.slice(slash + 1).trim();
      const provider = bot.providers.find((item) => item.name === provPart || item.id === provPart);
      if (!provider) throw badRequest(`找不到供应商：${provPart}`, "provider_not_found");
      const model = provider.models.find(
        (item) => item.name === modelPart || item.model === modelPart || item.id === modelPart || `model:${item.id}` === modelPart,
      );
      if (!model) throw badRequest(`供应商「${provider.name}」下找不到模型：${modelPart}`, "model_not_found");
      if (!this.credentialUsable(bot, provider)) throw badRequest(`供应商「${provider.name}」尚未配置有效凭据`, "credential_missing");
      return `model:${model.id}`;
    }
    const matches: Array<{ provider: StoredProvider; model: StoredProvider["models"][number] }> = [];
    for (const provider of bot.providers) {
      for (const model of provider.models) {
        if (model.name === wanted || model.model === wanted || model.id === wanted || `model:${model.id}` === wanted) {
          matches.push({ provider, model });
        }
      }
    }
    if (matches.length === 0) throw badRequest(`找不到模型：${wanted}`, "model_not_found");
    if (matches.length > 1) throw badRequest(`模型名「${wanted}」不唯一，请用『供应商/模型』指定`, "ambiguous_model");
    const { provider, model } = matches[0];
    if (!this.credentialUsable(bot, provider)) throw badRequest(`供应商「${provider.name}」尚未配置有效凭据`, "credential_missing");
    return `model:${model.id}`;
  }

  resolveWorkerModel(botId: string, spec?: string): string {
    const bot = this.readBot(botId);
    const wanted = (spec ?? "").trim();
    if (wanted === "") {
      if (!this.hasUsableModel(bot)) {
        throw badRequest("尚未设置可用的主模型：请配置供应商凭据并设置主模型，或用 model 参数指定『供应商/模型』", "model_missing");
      }
      return bot.modelRef;
    }
    return this.resolveModelSpecInBot(bot, wanted);
  }

  private async applyRootConfig(botId: string): Promise<void> {
    const handle = this.handles.get(botId);
    if (!handle) return;
    const bot = this.readBot(botId);
    await handle.runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
  }

  // ------------------------------------------------------------------ inheritance

  private inheritKeysOf(bot: StoredBot, botId?: string): string[] {
    const skills = this.skillDirsOf(botId ?? bot.id)
      .map(({ id, dir }) => ({ id, name: this.skillMeta(dir, id).name }));
    return inheritItemsOf(bot.providers, skills).map((item) => item.key);
  }

  private canBeParent(botId: string, candidateId: string): boolean {
    if (candidateId === botId) return false;
    let cursor: StoredBot | null = this.readBotOrNull(candidateId);
    const seen = new Set<string>();
    while (cursor) {
      if (cursor.id === botId) return false;
      if (seen.has(cursor.id)) return false;
      seen.add(cursor.id);
      cursor = cursor.parentId ? this.readBotOrNull(cursor.parentId) : null;
    }
    return true;
  }

  private async applyRuntimeAfterDefinitionChange(botId: string, changed: Set<string>): Promise<void> {
    const handle = this.handles.get(botId);
    if (!handle) return;
    const bot = this.readBot(botId);
    if (changed.has("providers") || changed.has("models")) {
      handle.runtime.updateProviders(this.toRuntimeProviders(bot));
      await handle.runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
    }
  }

  /** 把父级当前定义按未覆盖的 links 同步到该 Bot；返回发生变化的 scope 集合 */
  private async reconcileChildUnlocked(childId: string): Promise<Set<string>> {
    const changed = new Set<string>();
    const childDir = this.botDirOf(childId);
    const child = readBotJson(childDir);
    if (!child || !child.id || !child.parentId) return changed;
    const parentDir = this.botDirOf(child.parentId);
    const parent = readBotJson(parentDir);
    if (!parent || !parent.id) return changed;
    let childDirty = false;
    for (const key of [...child.links]) {
      if (child.overrides.includes(key)) continue;
      if (key === SOUL_KEY || key === RULES_KEY) {
        const fileName = key === SOUL_KEY ? "SOUL.md" : "AGENTS.md";
        const parentFile = path.join(parentDir, fileName);
        if (!isFile(parentFile)) continue;
        const parentText = fs.readFileSync(parentFile, "utf8");
        const childFile = path.join(childDir, fileName);
        const childText = isFile(childFile) ? fs.readFileSync(childFile, "utf8") : "";
        if (childText !== parentText) {
          writeTextFileAtomic(childFile, parentText);
          changed.add(key);
        }
      } else if (key.startsWith("providers:")) {
        const providerId = key.slice("providers:".length);
        const parentProvider = parent.providers.find((item) => item.id === providerId);
        const index = child.providers.findIndex((item) => item.id === providerId);
        if (!parentProvider) {
          if (index >= 0) {
            child.providers.splice(index, 1);
            childDirty = true;
            changed.add("providers");
            if (child.modelRef && !this.findModel(child, child.modelRef)) {
              child.modelRef = "";
              changed.add("models");
            }
          }
          continue;
        }
        const clone: StoredProvider = JSON.parse(JSON.stringify(parentProvider));
        if (index < 0) {
          child.providers.push(clone);
          childDirty = true;
          changed.add("providers");
        } else if (!jsonEqual(child.providers[index], clone)) {
          child.providers[index] = clone;
          childDirty = true;
          changed.add("providers");
        }
        if (child.modelRef && !this.findModel(child, child.modelRef)) {
          child.modelRef = "";
          childDirty = true;
          changed.add("models");
        }
      } else if (key.startsWith("skills:")) {
        const skillId = key.slice("skills:".length);
        const parentSkillDir = path.join(parentDir, "skills", ...skillId.split("/"));
        const childSkillDir = path.join(childDir, "skills", ...skillId.split("/"));
        const parentHasSkill = isFile(path.join(parentSkillDir, "SKILL.md"));
        if (!parentHasSkill) {
          if (fs.existsSync(childSkillDir)) {
            fs.rmSync(childSkillDir, { recursive: true, force: true });
            changed.add("skills");
          }
          continue;
        }
        if (!dirsEqual(parentSkillDir, childSkillDir)) {
          fs.rmSync(childSkillDir, { recursive: true, force: true });
          copyDirRecursive(parentSkillDir, childSkillDir);
          changed.add("skills");
        }
      }
    }
    const prunedOverrides = child.overrides.filter((key) => child.links.includes(key));
    if (prunedOverrides.length !== child.overrides.length) {
      child.overrides = prunedOverrides;
      childDirty = true;
    }
    if (childDirty) writeBotJson(childDir, child);
    return changed;
  }

  /** 沿继承链向下逐级同步（不含自身） */
  private async syncDescendantsUnlocked(botId: string): Promise<void> {
    const children = this.allBotIds().filter((id) => {
      const bot = this.readBotOrNull(id);
      return !!bot && bot.parentId === botId;
    });
    for (const childId of children) {
      const changed = await this.reconcileChildUnlocked(childId);
      if (changed.size > 0) {
        await this.applyRuntimeAfterDefinitionChange(childId, changed);
        for (const scope of changed) {
          const mapped: DefinitionScope = scope === "soul" || scope === "rules" ? scope : scope === "models" ? "models" : scope === "skills" ? "skills" : "providers";
          this.emitDefinition(childId, mapped);
        }
        this.emitBotUpdated(childId);
      }
      await this.syncDescendantsUnlocked(childId);
    }
  }

  private inheritanceViewOf(bot: StoredBot): InheritanceView {
    const parent = bot.parentId ? this.readBotOrNull(bot.parentId) : null;
    const items = parent
      ? inheritItemsOf(
          parent.providers,
          this.skillDirsOf(parent.id).map(({ id, dir }) => ({ id, name: this.skillMeta(dir, id).name })),
        ).map((item) => ({ key: item.key, label: item.label, overridden: bot.overrides.includes(item.key) }))
      : [];
    const candidates = this.allBotIds()
      .filter((id) => id !== bot.id && this.canBeParent(bot.id, id))
      .map((id) => this.readBotOrNull(id))
      .filter((item): item is StoredBot => !!item)
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { parentId: bot.parentId, links: [...bot.links], overrides: [...bot.overrides], candidates, items };
  }

  async getInheritance(botId: string): Promise<InheritanceView> {
    return this.inheritanceViewOf(this.readBot(botId));
  }

  async saveInheritance(botId: string, req: SaveInheritanceRequest): Promise<InheritanceView> {
    return this.withDefsLock(async () => {
      const dir = this.botDirOf(botId);
      const bot = this.readBot(botId);
      const parentId = (req.parentId ?? "").trim();
      if (parentId === botId) throw badRequest("不能继承自己", "cycle");
      if (parentId === "") {
        bot.parentId = "";
        bot.links = [];
        bot.overrides = [];
        writeBotJson(dir, bot);
        this.emitDefinition(botId, "inheritance");
        this.emitBotUpdated(botId);
        return this.inheritanceViewOf(this.readBot(botId));
      }
      const parent = this.readBotOrNull(parentId);
      if (!parent) throw notFound(`父 Bot 不存在：${parentId}`, "parent_not_found");
      if (!this.canBeParent(botId, parentId)) throw badRequest("继承链不能成环", "cycle");
      const parentKeys = this.inheritKeysOf(parent);
      const links = Array.from(new Set((req.links ?? []).filter((key) => parentKeys.includes(key))));
      const parentChanged = bot.parentId !== parentId;
      bot.parentId = parentId;
      bot.links = links;
      bot.overrides = parentChanged ? [] : bot.overrides.filter((key) => links.includes(key));
      writeBotJson(dir, bot);
      const changed = await this.reconcileChildUnlocked(botId);
      await this.applyRuntimeAfterDefinitionChange(botId, changed);
      for (const scope of changed) this.emitDefinition(botId, scope === "models" ? "models" : scope === "soul" ? "soul" : scope === "rules" ? "rules" : scope === "skills" ? "skills" : "providers");
      this.emitDefinition(botId, "inheritance");
      this.emitBotUpdated(botId);
      await this.syncDescendantsUnlocked(botId);
      return this.inheritanceViewOf(this.readBot(botId));
    });
  }

  async resetInheritanceItem(botId: string, key: string): Promise<InheritanceView> {
    return this.withDefsLock(async () => {
      const dir = this.botDirOf(botId);
      const bot = this.readBot(botId);
      if (!bot.links.includes(key)) throw badRequest("该项未处于继承中", "not_inherited");
      const changed = new Set<string>();
      if (bot.overrides.includes(key)) {
        bot.overrides = bot.overrides.filter((item) => item !== key);
        writeBotJson(dir, bot);
        for (const scope of await this.reconcileChildUnlocked(botId)) changed.add(scope);
        await this.applyRuntimeAfterDefinitionChange(botId, changed);
      }
      for (const scope of changed) this.emitDefinition(botId, scope === "models" ? "models" : scope === "soul" ? "soul" : scope === "rules" ? "rules" : scope === "skills" ? "skills" : "providers");
      this.emitDefinition(botId, "inheritance");
      this.emitBotUpdated(botId);
      await this.syncDescendantsUnlocked(botId);
      return this.inheritanceViewOf(this.readBot(botId));
    });
  }

  private markOverride(bot: StoredBot, key: string): boolean {
    if (!bot.links.includes(key)) return false;
    if (bot.overrides.includes(key)) return false;
    bot.overrides.push(key);
    return true;
  }

  private skillIdForPath(botId: string, relPath: string): string | undefined {
    const rest = relPath.slice("skills/".length);
    const ids = this.skillDirsOf(botId).map((item) => item.id);
    let best: string | undefined;
    for (const id of ids) {
      if (rest.startsWith(`${id}/`) && (!best || id.length > best.length)) best = id;
    }
    if (best) return best;
    const first = rest.split("/")[0];
    return first || undefined;
  }

  async afterDefinitionFileChange(botId: string, relPath: string): Promise<void> {
    await this.withDefsLock(async () => {
      const normalized = normalizeRel(relPath);
      const bot = this.readBot(botId);
      let key: string | undefined;
      let scope: DefinitionScope = "memory";
      if (normalized === "SOUL.md") {
        key = SOUL_KEY;
        scope = "soul";
      } else if (normalized === "AGENTS.md") {
        key = RULES_KEY;
        scope = "rules";
      } else if (normalized.startsWith("skills/")) {
        scope = "skills";
        const skillId = this.skillIdForPath(botId, normalized);
        if (skillId) key = skillKey(skillId);
      }
      if (key && this.markOverride(bot, key)) writeBotJson(this.botDirOf(botId), bot);
      this.emitDefinition(botId, scope);
      await this.syncDescendantsUnlocked(botId);
      this.emitBotUpdated(botId);
    });
  }

  // ------------------------------------------------------------------ definitions (service)

  async getDefinition(botId: string, key: "soul" | "rules"): Promise<{ key: "soul" | "rules"; content: string }> {
    if (key !== "soul" && key !== "rules") throw badRequest(`未知定义项：${key}`);
    this.readBot(botId);
    const file = path.join(this.botDirOf(botId), key === "soul" ? "SOUL.md" : "AGENTS.md");
    const content = isFile(file) ? fs.readFileSync(file, "utf8") : "";
    return { key, content };
  }

  async saveDefinition(botId: string, key: "soul" | "rules", content: string): Promise<void> {
    if (key !== "soul" && key !== "rules") throw badRequest(`未知定义项：${key}`);
    if (typeof content !== "string") throw badRequest("content 必须是字符串");
    await this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const fileName = key === "soul" ? "SOUL.md" : "AGENTS.md";
      writeTextFileAtomic(path.join(this.botDirOf(botId), fileName), content);
      if (this.markOverride(bot, key === "soul" ? SOUL_KEY : RULES_KEY)) writeBotJson(this.botDirOf(botId), bot);
      this.emitDefinition(botId, key);
      this.emitDefinition(botId, "inheritance");
      this.emitBotUpdated(botId);
      await this.syncDescendantsUnlocked(botId);
    });
  }

  async listMemory(botId: string): Promise<MemoryFileView[]> {
    this.readBot(botId);
    return this.memoryViews(botId);
  }

  private validateMemoryName(input: string): string {
    const name = normalizeRel(input);
    if (name === "") throw badRequest("文件名不能为空", "invalid_path");
    if (name.includes("\0")) throw badRequest("文件名包含非法字符", "invalid_path");
    if (path.isAbsolute(name) || /^[a-zA-Z]:/.test(name) || name.startsWith("/")) throw badRequest("只接受相对路径", "invalid_path");
    const parts = name.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) throw badRequest("文件名不合法", "invalid_path");
    if (!name.endsWith(".md")) throw badRequest("记忆文件必须以 .md 结尾", "invalid_path");
    return name;
  }

  private memoryAbs(botId: string, name: string): string {
    const memoryRoot = path.join(this.botDirOf(botId), "memory");
    ensureDir(memoryRoot);
    const abs = path.resolve(memoryRoot, ...name.split("/"));
    const rootReal = fs.realpathSync(memoryRoot);
    let probe = abs;
    while (!fs.existsSync(probe) && probe !== memoryRoot) probe = path.dirname(probe);
    let real: string;
    try {
      real = fs.realpathSync(probe);
    } catch {
      throw badRequest("文件名不合法", "invalid_path");
    }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) throw badRequest("路径越界", "path_escape");
    return abs;
  }

  async saveMemory(botId: string, input: { name: string; content: string; oldName?: string }): Promise<MemoryFileView[]> {
    return this.withDefsLock(async () => {
      this.readBot(botId);
      const name = this.validateMemoryName(input.name);
      if (typeof input.content !== "string") throw badRequest("content 必须是字符串");
      const target = this.memoryAbs(botId, name);
      if (input.oldName !== undefined) {
        const oldName = this.validateMemoryName(input.oldName);
        if (oldName !== name) {
          if (isCoreMemory(oldName)) throw badRequest("核心记忆不能改名", "core_memory");
          const source = this.memoryAbs(botId, oldName);
          if (!isFile(source)) throw notFound(`记忆文件不存在：${oldName}`);
          if (fs.existsSync(target)) throw conflict(`目标文件已存在：${name}`);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.renameSync(source, target);
        }
      }
      writeTextFileAtomic(target, input.content);
      this.emitDefinition(botId, "memory");
      this.emitBotUpdated(botId);
      return this.memoryViews(botId);
    });
  }

  async deleteMemory(botId: string, name: string): Promise<MemoryFileView[]> {
    return this.withDefsLock(async () => {
      this.readBot(botId);
      const normalized = this.validateMemoryName(name);
      if (isCoreMemory(normalized)) throw badRequest("核心记忆不能删除", "core_memory");
      const abs = this.memoryAbs(botId, normalized);
      if (!isFile(abs)) throw notFound(`记忆文件不存在：${normalized}`);
      fs.unlinkSync(abs);
      this.emitDefinition(botId, "memory");
      this.emitBotUpdated(botId);
      return this.memoryViews(botId);
    });
  }

  async listSkills(botId: string): Promise<SkillView[]> {
    this.readBot(botId);
    return this.skillViews(botId);
  }

  async listRoutines(botId: string): Promise<RoutineView[]> {
    return this.routineViews(this.readBot(botId));
  }

  async getHeartbeat(botId: string): Promise<Heartbeat> {
    return { ...this.readBot(botId).heartbeat };
  }

  // ------------------------------------------------------------------ providers & models (helpers)

  private findProvider(bot: StoredBot, providerId: string): StoredProvider {
    const provider = bot.providers.find((item) => item.id === providerId);
    if (!provider) throw notFound(`供应商不存在：${providerId}`, "provider_not_found");
    return provider;
  }

  private validateProviderFields(input: {
    name?: string;
    api?: string;
    baseUrl?: string;
    headers?: Array<{ name: string; value: string }>;
    authMethod?: ProviderAuthMethod;
    preset?: string;
  }): void {
    if (input.name !== undefined && input.name.trim() === "") throw badRequest("供应商名称不能为空");
    if (input.api !== undefined && !PROTOCOLS.includes(input.api)) throw badRequest(`不支持的协议：${input.api}`);
    if (input.baseUrl !== undefined && input.baseUrl.trim() === "") throw badRequest("API 地址不能为空");
    if (input.headers !== undefined) {
      if (!Array.isArray(input.headers)) throw badRequest("headers 必须是数组");
      for (const header of input.headers) {
        if (typeof header?.name !== "string" || typeof header?.value !== "string") throw badRequest("请求头必须是 { name, value } 字符串");
      }
    }
    if (input.authMethod !== undefined && !AUTH_METHODS.includes(input.authMethod)) throw badRequest(`不支持的认证方式：${input.authMethod}`);
    if ((input.preset === "custom" || input.preset === "") && input.authMethod === "oauth") {
      throw badRequest("自定义供应商不支持账号登录", "oauth_unsupported");
    }
  }

  private validateModelInput(input: ProviderModelInput): void {
    if (typeof input.name !== "string" || input.name.trim() === "") throw badRequest("模型名称不能为空");
    if (typeof input.model !== "string" || input.model.trim() === "") throw badRequest("模型 ID 不能为空");
    if (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0) throw badRequest("上下文窗口必须是正整数");
    if (!Array.isArray(input.inputModalities) || input.inputModalities.length === 0) throw badRequest("inputModalities 不能为空");
    for (const modality of input.inputModalities) {
      if (modality !== "text" && modality !== "image") throw badRequest(`不支持的输入模态：${modality}`);
    }
  }

  private async afterProvidersChangedUnlocked(botId: string, bot: StoredBot): Promise<void> {
    const handle = this.handles.get(botId);
    if (handle) {
      handle.runtime.updateProviders(this.toRuntimeProviders(bot));
      await handle.runtime.configureRoot({ modelRef: bot.modelRef, thinking: bot.thinking });
    }
    this.emitDefinition(botId, "providers");
    this.emitDefinition(botId, "models");
    this.emitBotUpdated(botId);
    await this.syncDescendantsUnlocked(botId);
  }

  async afterProvidersChanged(botId: string): Promise<void> {
    await this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      await this.afterProvidersChangedUnlocked(botId, bot);
    });
  }

  async listProviders(botId: string): Promise<ProviderView[]> {
    return this.providerViews(botId);
  }

  async fetchProviderModels(botId: string, providerId: string): Promise<Array<{ id: string; name?: string }>> {
    const bot = this.readBot(botId);
    this.findProvider(bot, providerId);
    return this.runtimeOf(botId).fetchProviderModels(providerId);
  }

  async createProvider(botId: string, req: CreateProviderRequest): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      if (typeof req.name !== "string" || req.name.trim() === "") throw badRequest("供应商名称不能为空");
      const preset = req.preset ?? "custom";
      this.validateProviderFields({ ...req, preset });
      if (!req.api) throw badRequest("缺少协议");
      if (!req.baseUrl) throw badRequest("缺少 API 地址");
      if (!req.authMethod) throw badRequest("缺少认证方式");
      const provider: StoredProvider = {
        id: newId("prov_"),
        name: req.name.trim(),
        preset,
        api: req.api,
        baseUrl: req.baseUrl.trim(),
        headers: req.headers ?? [],
        authMethod: req.authMethod,
        apiKey: "",
        models: [],
      };
      bot.providers.push(provider);
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      this.bus.emit({ type: "provider.updated", botId, provider: this.providerView(bot, provider) });
      return this.providerView(bot, provider);
    });
  }

  async updateProvider(botId: string, providerId: string, req: UpdateProviderRequest): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      this.validateProviderFields({ ...req, preset: provider.preset });
      if (req.name !== undefined) provider.name = req.name.trim();
      if (req.api !== undefined) provider.api = req.api;
      if (req.baseUrl !== undefined) provider.baseUrl = req.baseUrl.trim();
      if (req.headers !== undefined) provider.headers = req.headers;
      this.markOverride(bot, providerKey(provider.id));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      this.bus.emit({ type: "provider.updated", botId, provider: this.providerView(bot, provider) });
      return this.providerView(bot, provider);
    });
  }

  async deleteProvider(botId: string, providerId: string): Promise<void> {
    await this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      const modelIds = new Set(provider.models.map((model) => `model:${model.id}`));
      bot.providers = bot.providers.filter((item) => item.id !== providerId);
      if (modelIds.has(bot.modelRef)) bot.modelRef = "";
      bot.links = bot.links.filter((key) => key !== providerKey(providerId));
      bot.overrides = bot.overrides.filter((key) => key !== providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      this.bus.emit({ type: "provider.deleted", botId, providerId });
      this.emitDefinition(botId, "inheritance");
    });
  }

  async setProviderAuth(botId: string, providerId: string, authMethod: ProviderAuthMethod): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      if (!AUTH_METHODS.includes(authMethod)) throw badRequest(`不支持的认证方式：${authMethod}`);
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      if ((provider.preset === "custom" || provider.preset === "") && authMethod === "oauth") {
        throw badRequest("自定义供应商不支持账号登录", "oauth_unsupported");
      }
      const previous = provider.authMethod;
      provider.authMethod = authMethod;
      if (previous === "api_key" && authMethod !== "api_key") provider.apiKey = "";
      if (previous === "oauth" && authMethod !== "oauth") {
        const handle = this.handles.get(botId);
        if (handle) {
          try {
            await handle.runtime.cancelProviderLogin(providerId);
            await handle.runtime.logoutProvider(providerId);
          } catch (error) {
            logJson("warn", "core.logout_on_auth_change_failed", { botId, providerId, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
      this.markOverride(bot, providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      const view = this.providerView(bot, provider);
      this.bus.emit({ type: "provider.updated", botId, provider: view });
      this.bus.emit({ type: "provider.login", botId, providerId, loginState: view.loginState });
      return view;
    });
  }

  async setProviderApiKey(botId: string, providerId: string, apiKey: string): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      if (typeof apiKey !== "string") throw badRequest("apiKey 必须是字符串");
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      provider.apiKey = apiKey.trim();
      this.markOverride(bot, providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      const view = this.providerView(bot, provider);
      this.bus.emit({ type: "provider.updated", botId, provider: view });
      return view;
    });
  }

  async providerLogin(botId: string, providerId: string, action: LoginAction, body?: { code?: string }): Promise<LoginStartResponse> {
    return this.withDefsLock(async () => {
      this.readBot(botId);
      const runtime = this.runtimeOf(botId);
      let result: LoginStartResponse;
      if (action === "start") {
        result = await runtime.startProviderLogin(providerId);
      } else if (action === "finish") {
        result = await runtime.finishProviderLogin(providerId, body?.code);
      } else if (action === "cancel") {
        await runtime.cancelProviderLogin(providerId);
        result = { loginState: "idle" };
      } else if (action === "logout") {
        await runtime.logoutProvider(providerId);
        result = { loginState: "idle" };
      } else {
        throw badRequest(`未知登录动作：${String(action)}`);
      }
      this.bus.emit({ type: "provider.login", botId, providerId, loginState: result.loginState, ...(result.authUrl ? { authUrl: result.authUrl } : {}), ...(result.instructions ? { instructions: result.instructions } : {}) });
      const provider = this.readBot(botId).providers.find((item) => item.id === providerId);
      if (provider) this.bus.emit({ type: "provider.updated", botId, provider: this.providerView(this.readBot(botId), provider) });
      return result;
    });
  }

  async addProviderModel(botId: string, providerId: string, input: ProviderModelInput): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      this.validateModelInput(input);
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      const model = {
        id: input.id ?? newId("m_"),
        name: input.name.trim(),
        model: input.model.trim(),
        contextWindow: input.contextWindow,
        inputModalities: [...input.inputModalities],
      };
      if (provider.models.some((item) => item.id === model.id)) throw conflict(`模型已存在：${model.id}`);
      provider.models.push(model);
      this.markOverride(bot, providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      const view = this.providerView(this.readBot(botId), provider);
      this.bus.emit({ type: "provider.updated", botId, provider: view });
      return view;
    });
  }

  async updateProviderModel(botId: string, providerId: string, modelId: string, input: ProviderModelInput): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      this.validateModelInput(input);
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      const model = provider.models.find((item) => item.id === modelId);
      if (!model) throw notFound(`模型不存在：${modelId}`, "model_not_found");
      model.name = input.name.trim();
      model.model = input.model.trim();
      model.contextWindow = input.contextWindow;
      model.inputModalities = [...input.inputModalities];
      this.markOverride(bot, providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      const view = this.providerView(this.readBot(botId), provider);
      this.bus.emit({ type: "provider.updated", botId, provider: view });
      return view;
    });
  }

  async deleteProviderModel(botId: string, providerId: string, modelId: string): Promise<ProviderView> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const provider = this.findProvider(bot, providerId);
      const index = provider.models.findIndex((item) => item.id === modelId);
      if (index < 0) throw notFound(`模型不存在：${modelId}`, "model_not_found");
      provider.models.splice(index, 1);
      if (bot.modelRef === `model:${modelId}`) bot.modelRef = "";
      this.markOverride(bot, providerKey(providerId));
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      const view = this.providerView(this.readBot(botId), provider);
      this.bus.emit({ type: "provider.updated", botId, provider: view });
      return view;
    });
  }

  async setBotModel(botId: string, input: { modelRef?: string; thinking?: ThinkingLevel }): Promise<BotSummary> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      if (input.thinking !== undefined) {
        if (!THINKING_LEVELS.includes(input.thinking)) throw badRequest(`不支持的思考等级：${String(input.thinking)}`, "invalid_thinking");
        bot.thinking = input.thinking;
      }
      if (input.modelRef !== undefined) {
        bot.modelRef = input.modelRef === "" ? "" : this.resolveModelSpecInBot(bot, input.modelRef);
      }
      writeBotJson(this.botDirOf(botId), bot);
      await this.applyRootConfig(botId);
      this.emitBotUpdated(botId);
      return this.summaryOf(this.readBot(botId));
    });
  }

  // ------------------------------------------------------------------ routines & heartbeat

  private requireRoutine(bot: StoredBot, routineId: string): StoredRoutine {
    const routine = bot.routines.find((item) => item.id === routineId);
    if (!routine) throw notFound(`Routine 不存在：${routineId}`, "routine_not_found");
    return routine;
  }

  private async scheduleRoutineTaskUnlocked(botId: string, routineId: string, bot: StoredBot, abortExisting: boolean): Promise<void> {
    const handle = this.handles.get(botId);
    if (!handle) return;
    const routine = bot.routines.find((item) => item.id === routineId);
    const previousTaskId = bot.routineTasks[routineId];
    if (previousTaskId && (abortExisting || !routine || !routine.enabled)) {
      try {
        await handle.runtime.abortTask(previousTaskId);
      } catch (error) {
        logJson("warn", "core.abort_routine_task_failed", { botId, routineId, taskId: previousTaskId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!routine || !routine.enabled) {
      if (bot.routineTasks[routineId] !== undefined) {
        delete bot.routineTasks[routineId];
        writeBotJson(this.botDirOf(botId), bot);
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
      writeBotJson(this.botDirOf(botId), bot);
    } catch (error) {
      logJson("error", "core.schedule_routine_failed", { botId, routineId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async scheduleHeartbeatTaskUnlocked(botId: string, bot: StoredBot, abortExisting: boolean): Promise<void> {
    const handle = this.handles.get(botId);
    if (!handle) return;
    const previousTaskId = bot.heartbeatTaskId;
    if (previousTaskId && (abortExisting || !bot.heartbeat.enabled)) {
      try {
        await handle.runtime.abortTask(previousTaskId);
      } catch (error) {
        logJson("warn", "core.abort_heartbeat_task_failed", { botId, taskId: previousTaskId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!bot.heartbeat.enabled) {
      if (bot.heartbeatTaskId !== undefined) {
        delete bot.heartbeatTaskId;
        writeBotJson(this.botDirOf(botId), bot);
      }
      return;
    }
    try {
      const { taskId } = await handle.runtime.createBackgroundTask({ taskName: HEARTBEAT_TASK_NAME, input: {}, key: "heartbeat" });
      bot.heartbeatTaskId = taskId;
      writeBotJson(this.botDirOf(botId), bot);
    } catch (error) {
      logJson("error", "core.schedule_heartbeat_failed", { botId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async ensureSchedules(botId: string): Promise<void> {
    await this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      for (const routine of bot.routines) {
        await this.scheduleRoutineTaskUnlocked(botId, routine.id, bot, false);
      }
      await this.scheduleHeartbeatTaskUnlocked(botId, bot, false);
    });
  }

  private async submitStartupCheck(botId: string): Promise<void> {
    const handle = this.handles.get(botId);
    if (!handle) return;
    const bot = this.readBotOrNull(botId);
    if (!bot) return;
    if (!this.hasUsableModel(bot)) {
      logJson("info", "core.startup_check_skipped", { botId, reason: "no_usable_model" });
      return;
    }
    const resume = handle.resumeResult;
    let activeWorkers: Array<{ conversationId: string; title: string }> = [];
    try {
      const workers = await handle.runtime.listWorkers();
      activeWorkers = workers.filter((worker) => worker.status === "running" || worker.status === "sleeping").map((worker) => ({ conversationId: worker.conversationId, title: worker.title }));
    } catch (error) {
      logJson("warn", "core.list_workers_failed", { botId, error: error instanceof Error ? error.message : String(error) });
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
    await handle.runtime.submitInput({
      text: lines.join("\n"),
      visible: true,
      from: "wake",
      wake: "启动检查",
      requestId: `startup:${this.bootId}:${botId}`,
    });
  }

  async createRoutine(botId: string, input: { name: string; schedule: string; prompt: string; enabled?: boolean }): Promise<RoutineView> {
    return this.withDefsLock(async () => {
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
        throw badRequest(error instanceof Error ? error.message : String(error), "invalid_schedule");
      }
      if (next.kind === "once" && next.at <= Date.now()) throw badRequest("一次性时间必须在将来", "invalid_schedule");
      const bot = this.readBot(botId);
      const routine: StoredRoutine = {
        id: newId("rt_"),
        name,
        schedule,
        prompt,
        enabled: input.enabled !== false,
        nextRun: input.enabled === false ? undefined : new Date(next.at).toISOString(),
      };
      bot.routines.push(routine);
      writeBotJson(this.botDirOf(botId), bot);
      await this.scheduleRoutineTaskUnlocked(botId, routine.id, bot, false);
      this.emitRoutines(botId);
      this.emitBotUpdated(botId);
      return this.routineViews(bot).find((item) => item.id === routine.id) as RoutineView;
    });
  }

  async updateRoutine(botId: string, id: string, patch: { name?: string; schedule?: string; prompt?: string; enabled?: boolean }): Promise<RoutineView> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const routine = this.requireRoutine(bot, id);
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
          throw badRequest(error instanceof Error ? error.message : String(error), "invalid_schedule");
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
      writeBotJson(this.botDirOf(botId), bot);
      if (scheduleChanged || enabledChanged) {
        await this.scheduleRoutineTaskUnlocked(botId, routine.id, bot, true);
      }
      this.emitRoutines(botId);
      this.emitBotUpdated(botId);
      return this.routineViews(bot).find((item) => item.id === routine.id) as RoutineView;
    });
  }

  async deleteRoutine(botId: string, id: string): Promise<void> {
    await this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      this.requireRoutine(bot, id);
      bot.routines = bot.routines.filter((item) => item.id !== id);
      const taskId = bot.routineTasks[id];
      delete bot.routineTasks[id];
      writeBotJson(this.botDirOf(botId), bot);
      const handle = this.handles.get(botId);
      if (handle && taskId) {
        try {
          await handle.runtime.abortTask(taskId);
        } catch (error) {
          logJson("warn", "core.abort_routine_task_failed", { botId, routineId: id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      this.emitRoutines(botId);
      this.emitBotUpdated(botId);
    });
  }

  async runRoutineNow(botId: string, id: string): Promise<void> {
    const bot = this.readBot(botId);
    const routine = this.requireRoutine(bot, id);
    const handle = this.handles.get(botId);
    if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
    await handle.runtime.submitInput({
      text: `定时任务「${routine.name}」（立即执行）：\n${routine.prompt}`,
      visible: true,
      from: "wake",
      wake: `定时唤醒 · ${routine.name}`,
      requestId: `routine:${routine.id}:manual:${Date.now()}`,
    });
  }

  async saveHeartbeat(botId: string, heartbeat: Heartbeat): Promise<Heartbeat> {
    return this.withDefsLock(async () => {
      if (typeof heartbeat?.enabled !== "boolean") throw badRequest("heartbeat.enabled 必须是布尔值");
      if (!Number.isInteger(heartbeat.minutes) || heartbeat.minutes < 1 || heartbeat.minutes > 10080) {
        throw badRequest("heartbeat.minutes 必须是 1 到 10080 的整数");
      }
      const bot = this.readBot(botId);
      const changed = bot.heartbeat.enabled !== heartbeat.enabled || bot.heartbeat.minutes !== heartbeat.minutes;
      bot.heartbeat = { enabled: heartbeat.enabled, minutes: heartbeat.minutes };
      writeBotJson(this.botDirOf(botId), bot);
      if (changed) await this.scheduleHeartbeatTaskUnlocked(botId, bot, true);
      this.emitDefinition(botId, "heartbeat");
      this.emitBotUpdated(botId);
      return { ...bot.heartbeat };
    });
  }

  // ------------------------------------------------------------------ host: config / bots

  async describeConfig(botId: string): Promise<string> {
    const bot = this.readBot(botId);
    const lines: string[] = [];
    const found = this.findModel(bot, bot.modelRef);
    lines.push(`主模型：${found ? `${found.provider.name}/${found.model.name}（${found.model.model}）` : "未设置"}`);
    lines.push(`思考等级：${bot.thinking}`);
    lines.push(`心跳：${bot.heartbeat.enabled ? `开启，每 ${bot.heartbeat.minutes} 分钟` : "关闭"}`);
    lines.push("供应商：");
    if (bot.providers.length === 0) lines.push("- （无）");
    for (const provider of bot.providers) {
      const key = provider.apiKey ? "已配置" : "未配置";
      const login = this.loginStateOf(botId, provider.id);
      lines.push(
        `- ${provider.name}（${provider.id}）协议 ${provider.api}，地址 ${provider.baseUrl}，认证 ${provider.authMethod}，API Key ${key}，登录态 ${login}`,
      );
      for (const model of provider.models) {
        lines.push(`  - ${model.name}（${model.model}，modelRef=model:${model.id}，上下文 ${model.contextWindow}，输入 ${model.inputModalities.join("/")}）`);
      }
      if (provider.models.length === 0) lines.push("  - （无模型）");
    }
    return lines.join("\n");
  }

  async reloadBot(botId: string, scopes: string[] = ["all"]): Promise<string> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const handle = this.handles.get(botId);
      if (!handle) throw notFound(`Bot 未运行：${botId}`, "bot_not_open");
      const selected = new Set(scopes.includes("all") || scopes.length === 0 ? ["all"] : scopes);
      const includes = (...names: string[]) => selected.has("all") || names.some((name) => selected.has(name));
      const refreshed: string[] = [];
      if (includes("identity", "memory", "skills")) {
        if (includes("identity")) {
          this.markOverride(bot, SOUL_KEY);
          this.markOverride(bot, RULES_KEY);
          this.emitDefinition(botId, "soul");
          this.emitDefinition(botId, "rules");
        }
        if (includes("memory")) this.emitDefinition(botId, "memory");
        if (includes("skills")) {
          for (const key of bot.links.filter((item) => item.startsWith("skills:"))) this.markOverride(bot, key);
          this.emitDefinition(botId, "skills");
        }
        writeBotJson(this.botDirOf(botId), bot);
        await this.syncDescendantsUnlocked(botId);
        refreshed.push("definitions");
      }
      if (includes("providers", "models", "config")) {
        await this.afterProvidersChangedUnlocked(botId, bot);
        refreshed.push("providers/models");
      }
      if (includes("routines", "all")) {
        const routineIds = new Set([...Object.keys(bot.routineTasks), ...bot.routines.map((routine) => routine.id)]);
        for (const routineId of routineIds) await this.scheduleRoutineTaskUnlocked(botId, routineId, bot, true);
        this.emitDefinition(botId, "routines");
        refreshed.push("routines");
      }
      if (includes("heartbeat", "config")) {
        await this.scheduleHeartbeatTaskUnlocked(botId, bot, true);
        this.emitDefinition(botId, "heartbeat");
        refreshed.push("heartbeat");
      }
      this.emitBotUpdated(botId);
      logJson("info", "core.bot_reloaded", { botId, scopes: [...selected], refreshed });
      return `已重载 Bot ${bot.name}：${refreshed.join("、") || "无变更范围"}`;
    });
  }

  async applyConfigUpdate(botId: string, patch: ConfigUpdatePatch): Promise<string> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const notes: string[] = [];
      if (patch.provider) {
        const input = patch.provider;
        const preset = input.preset ?? "custom";
        this.validateProviderFields({ ...input, preset });
        if (!PROTOCOLS.includes(input.api)) throw badRequest(`不支持的协议：${input.api}`);
        const authMethod = input.authMethod ?? "api_key";
        if (!AUTH_METHODS.includes(authMethod)) throw badRequest(`不支持的认证方式：${authMethod}`);
        if ((preset === "custom" || preset === "") && authMethod === "oauth") throw badRequest("自定义供应商不支持账号登录");
        if (input.id) {
          const provider = this.findProvider(bot, input.id);
          provider.name = input.name.trim();
          provider.api = input.api;
          provider.baseUrl = input.baseUrl.trim();
          if (input.headers) provider.headers = input.headers;
          if (input.authMethod) provider.authMethod = authMethod;
          if (input.apiKey !== undefined) provider.apiKey = input.apiKey.trim();
          this.markOverride(bot, providerKey(provider.id));
          notes.push(`已更新供应商 ${provider.name}（${provider.id}）`);
        } else {
          const provider: StoredProvider = {
            id: newId("prov_"),
            name: input.name.trim(),
            preset,
            api: input.api,
            baseUrl: input.baseUrl.trim(),
            headers: input.headers ?? [],
            authMethod,
            apiKey: (input.apiKey ?? "").trim(),
            models: [],
          };
          bot.providers.push(provider);
          notes.push(`已新增供应商 ${provider.name}（${provider.id}）`);
        }
      }
      if (patch.providerModel) {
        const input = patch.providerModel;
        const provider = this.findProvider(bot, input.providerId);
        const modalities = input.image ? (["text", "image"] as const) : (["text"] as const);
        if (input.id) {
          const model = provider.models.find((item) => item.id === input.id);
          if (!model) throw notFound(`模型不存在：${input.id}`, "model_not_found");
          model.name = input.name.trim();
          model.model = input.model.trim();
          model.contextWindow = input.contextWindow;
          model.inputModalities = [...modalities];
          notes.push(`已更新模型 ${model.name}（model:${model.id}）`);
        } else {
          if (input.name.trim() === "" || input.model.trim() === "") throw badRequest("模型名称与 ID 不能为空");
          if (!Number.isInteger(input.contextWindow) || input.contextWindow <= 0) throw badRequest("上下文窗口必须是正整数");
          const model = {
            id: newId("m_"),
            name: input.name.trim(),
            model: input.model.trim(),
            contextWindow: input.contextWindow,
            inputModalities: [...modalities],
          };
          provider.models.push(model);
          notes.push(`已新增模型 ${model.name}（model:${model.id}）`);
        }
        this.markOverride(bot, providerKey(provider.id));
      }
      if (patch.deleteProviderModel) {
        const provider = this.findProvider(bot, patch.deleteProviderModel.providerId);
        const index = provider.models.findIndex((item) => item.id === patch.deleteProviderModel!.modelId);
        if (index < 0) throw notFound(`模型不存在：${patch.deleteProviderModel.modelId}`, "model_not_found");
        const [removed] = provider.models.splice(index, 1);
        if (bot.modelRef === `model:${removed.id}`) bot.modelRef = "";
        this.markOverride(bot, providerKey(provider.id));
        notes.push(`已删除模型 ${removed.name}`);
      }
      if (patch.deleteProvider) {
        const provider = this.findProvider(bot, patch.deleteProvider);
        const modelIds = new Set(provider.models.map((item) => `model:${item.id}`));
        bot.providers = bot.providers.filter((item) => item.id !== provider.id);
        if (modelIds.has(bot.modelRef)) bot.modelRef = "";
        bot.links = bot.links.filter((key) => key !== providerKey(provider.id));
        bot.overrides = bot.overrides.filter((key) => key !== providerKey(provider.id));
        notes.push(`已删除供应商 ${provider.name}`);
      }
      if (patch.thinking !== undefined) {
        if (!THINKING_LEVELS.includes(patch.thinking)) throw badRequest(`不支持的思考等级：${String(patch.thinking)}`);
        bot.thinking = patch.thinking;
        notes.push(`思考等级已设为 ${patch.thinking}`);
      }
      if (patch.model !== undefined) {
        bot.modelRef = this.resolveModelSpecInBot(bot, patch.model);
        notes.push(`主模型已设为 ${patch.model}`);
      }
      if (patch.providerId && patch.modelId) {
        bot.modelRef = this.resolveModelSpecInBot(bot, `${patch.providerId}/${patch.modelId}`);
        notes.push(`主模型已设为 ${patch.providerId}/${patch.modelId}`);
      }
      const heartbeatBefore = `${bot.heartbeat.enabled}:${bot.heartbeat.minutes}`;
      if (patch.heartbeat) {
        if (typeof patch.heartbeat.enabled !== "boolean" || !Number.isInteger(patch.heartbeat.minutes) || patch.heartbeat.minutes < 1 || patch.heartbeat.minutes > 10080) {
          throw badRequest("heartbeat 参数不合法");
        }
        bot.heartbeat = { enabled: patch.heartbeat.enabled, minutes: patch.heartbeat.minutes };
        notes.push(`心跳：${personHeartbeat(bot.heartbeat)}`);
      }
      writeBotJson(this.botDirOf(botId), bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      if (patch.model !== undefined || patch.providerId) { /* configureRoot already done */ }
      if (`${bot.heartbeat.enabled}:${bot.heartbeat.minutes}` !== heartbeatBefore) {
        await this.scheduleHeartbeatTaskUnlocked(botId, bot, true);
        this.emitDefinition(botId, "heartbeat");
      }
      this.emitBotUpdated(botId);
      return notes.length > 0 ? notes.join("；") : "未做任何修改";
    });
  }

  listOtherBots(botId: string): Array<{ id: string; name: string; role: string }> {
    return this.allBotIds()
      .filter((id) => id !== botId)
      .map((id) => this.readBotOrNull(id))
      .filter((bot): bot is StoredBot => !!bot)
      .map((bot) => ({ id: bot.id, name: bot.name, role: bot.role ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async sendBotMessage(fromBotId: string, toBotId: string, message: string): Promise<void> {
    if (fromBotId === toBotId) throw badRequest("不能给自己发消息");
    const target = this.readBot(toBotId);
    const sender = this.readBot(fromBotId);
    await this.runtimeOf(toBotId).submitInput({
      text: message,
      visible: true,
      from: "bot",
      wake: `来自 ${sender.name} 的消息`,
      requestId: `bot-msg:${fromBotId}:${toBotId}:${Date.now()}`,
    });
    void target;
  }

  async sendFilesToUser(botId: string, input: { paths: string[]; text?: string }): Promise<Attachment[]> {
    const bot = this.readBot(botId);
    const attachments: Attachment[] = [];
    for (const rel of input.paths) {
      attachments.push(await this.resolveAttachmentInput(bot, { type: "path", path: rel }));
    }
    if (attachments.length === 0) throw badRequest("没有要发送的文件", "empty_attachments");
    const text = input.text?.trim() ?? "";
    await this.runtimeOf(botId).appendBotMessage({ text, attachments });
    logJson("info", "bot.files_sent", { botId, files: attachments.map((item) => item.id) });
    return attachments;
  }

  // ------------------------------------------------------------------ bots (service)

  listBots(): BotSummary[] {
    return this.allBotIds()
      .map((id) => this.readBotOrNull(id))
      .filter((bot): bot is StoredBot => !!bot)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((bot) => this.summaryOf(bot));
  }

  getBot(botId: string): BotSummary {
    return this.summaryOf(this.readBot(botId));
  }

  private validateBotBase(input: { name?: string; color?: string; shape?: string }): void {
    if (input.name !== undefined && input.name.trim() === "") throw badRequest("Bot 名称不能为空");
    if (input.color !== undefined && (typeof input.color !== "string" || input.color.trim() === "")) throw badRequest("颜色不能为空");
    if (input.shape !== undefined && !(SHAPES as readonly string[]).includes(input.shape)) throw badRequest(`不支持的外观：${input.shape}`);
  }

  private copySelectedDefinition(
    sourceId: string,
    source: StoredBot,
    destId: string,
    dest: StoredBot,
    keys: string[],
    keepApiKey: boolean,
  ): void {
    const destDir = this.botDirOf(destId);
    const sourceDir = this.botDirOf(sourceId);
    for (const key of keys) {
      if (key === SOUL_KEY || key === RULES_KEY) {
        const fileName = key === SOUL_KEY ? "SOUL.md" : "AGENTS.md";
        const sourceFile = path.join(sourceDir, fileName);
        if (isFile(sourceFile)) writeTextFileAtomic(path.join(destDir, fileName), fs.readFileSync(sourceFile, "utf8"));
      } else if (key.startsWith("providers:")) {
        const providerId = key.slice("providers:".length);
        const provider = source.providers.find((item) => item.id === providerId);
        if (!provider) continue;
        const clone: StoredProvider = JSON.parse(JSON.stringify(provider));
        if (!keepApiKey) clone.apiKey = "";
        dest.providers = dest.providers.filter((item) => item.id !== clone.id);
        dest.providers.push(clone);
      } else if (key.startsWith("skills:")) {
        const skillId = key.slice("skills:".length);
        const sourceSkill = path.join(sourceDir, "skills", ...skillId.split("/"));
        if (!isFile(path.join(sourceSkill, "SKILL.md"))) continue;
        const destSkill = path.join(destDir, "skills", ...skillId.split("/"));
        fs.rmSync(destSkill, { recursive: true, force: true });
        copyDirRecursive(sourceSkill, destSkill);
      }
    }
  }

  private applyImportDefinition(destId: string, dest: StoredBot, definition: BotDefinitionExport): void {
    if (!definition || definition.format !== "sbot-bot-definition") throw badRequest("导入内容不是 Bot 定义", "invalid_definition");
    if (definition.version !== 1) throw badRequest(`不支持的导出版本：${String(definition.version)}`, "invalid_definition");
    const destDir = this.botDirOf(destId);
    writeTextFileAtomic(path.join(destDir, "SOUL.md"), definition.soul ?? "");
    writeTextFileAtomic(path.join(destDir, "AGENTS.md"), definition.rules ?? "");
    dest.providers = [];
    for (const raw of definition.providers ?? []) {
      dest.providers.push(this.storedProviderOf(raw));
    }
    const skillsRoot = path.join(destDir, "skills");
    ensureDir(skillsRoot);
    for (const skill of definition.skills ?? []) {
      if (!skill || typeof skill.id !== "string" || skill.id.trim() === "") continue;
      const skillDir = resolveInside(skillsRoot, skill.id);
      for (const [rel, content] of Object.entries(skill.files ?? {})) {
        const file = resolveInside(skillDir, rel);
        writeTextFileAtomic(file, String(content));
      }
    }
  }

  async createBot(req: CreateBotRequest): Promise<BotSummary> {
    return this.withDefsLock(async () => {
      const name = (req.name ?? "").trim();
      if (name === "") throw badRequest("Bot 名称不能为空");
      this.validateBotBase({ color: req.color, shape: req.shape });
      const mode = req.mode ?? "blank";
      if (!["blank", "copy", "inherit", "import"].includes(mode)) throw badRequest(`不支持的创建方式：${String(mode)}`);
      const botId = newId("bot_");
      const dir = this.botDirOf(botId);
      let bot = defaultBot(botId, { name, role: req.role ?? "", color: req.color, shape: req.shape });
      let source: StoredBot | null = null;
      let selectedKeys: string[] = [];
      if (mode === "copy" || mode === "inherit") {
        if (!req.sourceBotId) throw badRequest("缺少来源 Bot", "source_required");
        source = this.readBot(req.sourceBotId);
        const sourceKeys = this.inheritKeysOf(source);
        selectedKeys = req.selectedKeys && req.selectedKeys.length > 0 ? req.selectedKeys.filter((key) => sourceKeys.includes(key)) : sourceKeys;
      }
      initBotFiles(dir);
      if (mode === "copy" || mode === "inherit") {
        this.copySelectedDefinition(source!.id, source!, botId, bot, selectedKeys, mode === "inherit");
        bot.thinking = source!.thinking;
        bot.modelRef = source!.modelRef && this.findModel(bot, source!.modelRef) ? source!.modelRef : "";
        if (mode === "inherit") {
          bot.parentId = source!.id;
          bot.links = [...selectedKeys];
        }
      } else if (mode === "import") {
        if (!req.definition) throw badRequest("缺少导入定义", "definition_required");
        this.applyImportDefinition(botId, bot, req.definition);
      }
      writeBotJson(dir, bot);
      try {
        await this.openBot(botId);
      } catch (error) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw error;
      }
      if (mode === "inherit") {
        const changed = await this.reconcileChildUnlocked(botId);
        await this.applyRuntimeAfterDefinitionChange(botId, changed);
      }
      bot = this.readBot(botId);
      const summary = this.summaryOf(bot);
      this.bus.emit({ type: "bot.created", bot: summary });
      this.emitDefinition(botId, "inheritance");
      return summary;
    });
  }

  async updateBotProfile(botId: string, req: UpdateBotProfileRequest): Promise<BotSummary> {
    return this.withDefsLock(async () => {
      this.validateBotBase({ name: req.name, color: req.color, shape: req.shape });
      const bot = this.readBot(botId);
      if (req.name !== undefined) bot.name = req.name.trim();
      if (req.role !== undefined) bot.role = req.role;
      if (req.color !== undefined) bot.color = req.color.trim();
      if (req.shape !== undefined) bot.shape = req.shape;
      writeBotJson(this.botDirOf(botId), bot);
      this.emitBotUpdated(botId);
      return this.summaryOf(this.readBot(botId));
    });
  }

  async deleteBot(botId: string): Promise<void> {
    await this.withDefsLock(async () => {
      this.readBot(botId);
      for (const otherId of this.allBotIds()) {
        if (otherId === botId) continue;
        const other = this.readBotOrNull(otherId);
        if (!other || other.parentId !== botId) continue;
        other.parentId = "";
        other.links = [];
        other.overrides = [];
        writeBotJson(this.botDirOf(otherId), other);
        this.emitDefinition(otherId, "inheritance");
        this.emitBotUpdated(otherId);
      }
      const handle = this.handles.get(botId);
      if (handle) {
        try {
          await handle.runtime.close();
        } catch (error) {
          logJson("error", "core.close_bot_failed", { botId, error: error instanceof Error ? error.message : String(error) });
        }
        this.handles.delete(botId);
      }
      this.lastMessages.delete(botId);
      fs.rmSync(this.botDirOf(botId), { recursive: true, force: true });
      this.bus.emit({ type: "bot.deleted", botId });
      logJson("info", "core.bot_deleted", { botId });
    });
  }

  async exportBot(botId: string, options: { includeKey?: boolean; keys?: string[] }): Promise<BotDefinitionExport> {
    const bot = this.readBot(botId);
    const allKeys = this.inheritKeysOf(bot);
    const keys = options.keys && options.keys.length > 0 ? options.keys.filter((key) => allKeys.includes(key)) : allKeys;
    const def = await this.definitionItemsOf(botId, keys, options.includeKey === true);
    return {
      format: "sbot-bot-definition",
      version: 1,
      name: bot.name,
      role: bot.role,
      color: bot.color,
      shape: bot.shape,
      soul: def.soul,
      rules: def.rules,
      providers: def.providers,
      skills: def.skills,
      memory: [],
    };
  }

  async importDefinition(botId: string, req: ImportDefinitionRequest): Promise<ImportDefinitionResult> {
    const definition = req.definition;
    if (!definition || definition.format !== "sbot-bot-definition" || definition.version !== 1) {
      throw badRequest("导入内容不是有效的 Bot 定义", "invalid_definition");
    }
    const wanted = Array.isArray(req.keys) ? req.keys.map((key) => String(key)) : [];
    if (wanted.length === 0) throw badRequest("未选择任何可导入内容", "nothing_selected");
    const keys = wanted;
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      const dir = this.botDirOf(botId);
      const imported: string[] = [];
      if (keys.includes(SOUL_KEY) && definition.soul) {
        writeTextFileAtomic(path.join(dir, "SOUL.md"), definition.soul);
        this.markOverride(bot, SOUL_KEY);
        imported.push(SOUL_KEY);
      }
      if (keys.includes(RULES_KEY) && definition.rules) {
        writeTextFileAtomic(path.join(dir, "AGENTS.md"), definition.rules);
        this.markOverride(bot, RULES_KEY);
        imported.push(RULES_KEY);
      }
      for (const raw of definition.providers ?? []) {
        if (!keys.includes(providerKey(raw.id))) continue;
        const provider = this.storedProviderOf(raw);
        // 同名即视为同一供应商：整块用来源配置替换，包括凭据与模型清单
        const sameName = bot.providers.find((item) => item.name === provider.name);
        if (sameName) {
          provider.id = sameName.id;
          this.mergeProviderInto(sameName, provider);
          imported.push(providerKey(sameName.id));
        } else {
          // 保留来源 id，两个 Bot 从同一来源导入时仍然指向同一个供应商
          bot.providers = bot.providers.filter((item) => item.id !== provider.id);
          bot.providers.push(provider);
          imported.push(providerKey(provider.id));
        }
      }      const skillsRoot = path.join(dir, "skills");
      for (const skill of definition.skills ?? []) {
        if (!keys.includes(skillKey(skill.id))) continue;
        const sameName = this.skillDirsOf(botId).find(
          (item) => this.skillMeta(item.dir, item.id).name === skill.name,
        );
        const targetId = sameName ? sameName.id : skill.id;
        const skillDir = resolveInside(skillsRoot, targetId);
        // 同名 Skill 直接替换，先清空避免残留旧文件
        fs.rmSync(skillDir, { recursive: true, force: true });
        for (const [rel, content] of Object.entries(skill.files ?? {})) {
          writeTextFileAtomic(resolveInside(skillDir, rel), String(content));
        }
        this.markOverride(bot, skillKey(targetId));
        imported.push(skillKey(targetId));
      }
      if (req.applyModel) {
        bot.modelRef = req.applyModel.modelRef && this.findModel(bot, req.applyModel.modelRef) ? req.applyModel.modelRef : "";
        bot.thinking = req.applyModel.thinking;
      }
      writeBotJson(dir, bot);
      await this.afterProvidersChangedUnlocked(botId, bot);
      if (imported.includes(SOUL_KEY)) this.emitDefinition(botId, "soul");
      if (imported.includes(RULES_KEY)) this.emitDefinition(botId, "rules");
      if ((definition.skills ?? []).length > 0) this.emitDefinition(botId, "skills");
      this.emitDefinition(botId, "inheritance");
      logJson("info", "core.import_definition", { botId, keys: imported });
      const updated = this.readBot(botId);
      return {
        imported,
        providers: updated.providers.map((provider) => this.providerView(updated, provider)),
        skills: await this.skillViews(botId),
      };
    });
  }

  /** 同名供应商被替换时保留目标 id，避免已有引用失效 */
  private mergeProviderInto(target: StoredProvider, source: StoredProvider): void {
    target.name = source.name;
    target.preset = source.preset;
    target.api = source.api;
    target.baseUrl = source.baseUrl;
    target.headers = source.headers;
    target.authMethod = source.authMethod;
    target.apiKey = source.apiKey;
    target.models = source.models;
  }

  /** 按 keys 读取定义内容；includeKey=false 时清空供应商 API Key */
  private async definitionItemsOf(
    botId: string,
    keys: string[],
    includeKey: boolean,
  ): Promise<Pick<BotDefinitionExport, "soul" | "rules" | "providers" | "skills">> {
    const bot = this.readBot(botId);
    const dir = this.botDirOf(botId);
    const readFile = (fileName: string): string => {
      const file = path.join(dir, fileName);
      return isFile(file) ? fs.readFileSync(file, "utf8") : "";
    };
    const skills = (await this.skillViews(botId))
      .filter((skill) => keys.includes(skillKey(skill.id)))
      .map((skill) => ({ id: skill.id, name: skill.name, description: skill.description, files: skill.files }));
    const providers = bot.providers
      .filter((provider) => keys.includes(providerKey(provider.id)))
      .map((provider) => ({
        id: provider.id,
        name: provider.name,
        preset: provider.preset,
        api: provider.api,
        baseUrl: provider.baseUrl,
        headers: provider.headers.map((header) => ({ ...header })),
        authMethod: provider.authMethod,
        apiKey: includeKey ? provider.apiKey : "",
        models: provider.models.map((model) => ({ ...model, inputModalities: [...model.inputModalities] })),
      }));
    return {
      soul: keys.includes(SOUL_KEY) ? readFile("SOUL.md") : "",
      rules: keys.includes(RULES_KEY) ? readFile("AGENTS.md") : "",
      providers,
      skills,
    };
  }

  /** 导入的供应商定义 → 存储形状（未提供的字段用既有默认值） */
  private storedProviderOf(raw: ProviderDefinition): StoredProvider {
    if (!raw || typeof raw.name !== "string" || typeof raw.api !== "string" || !PROTOCOLS.includes(raw.api)) {
      throw badRequest("导入的供应商配置不合法", "invalid_definition");
    }
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : newId("prov_"),
      name: raw.name,
      preset: typeof raw.preset === "string" && raw.preset ? raw.preset : "custom",
      api: raw.api,
      baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
      headers: Array.isArray(raw.headers) ? raw.headers.map((h) => ({ name: String(h.name ?? ""), value: String(h.value ?? "") })) : [],
      authMethod: AUTH_METHODS.includes(raw.authMethod) ? raw.authMethod : "api_key",
      apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
      models: Array.isArray(raw.models)
        ? raw.models.map((model) => ({
            id: typeof model.id === "string" && model.id ? model.id : newId("m_"),
            name: String(model.name ?? model.model ?? ""),
            model: String(model.model ?? ""),
            contextWindow: Number.isInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : 128000,
            inputModalities: Array.isArray(model.inputModalities)
              ? model.inputModalities.filter((m): m is "text" | "image" => m === "text" || m === "image")
              : ["text"],
          }))
        : [],
    };
  }

  // ------------------------------------------------------------------ messages & attachments

  async listMessages(botId: string, options: { before?: string; limit?: number }): Promise<MessagesPage> {
    return this.runtimeOf(botId).listMessages(options ?? {});
  }

  async sendMessage(botId: string, req: SendMessageRequest): Promise<SendMessageResponse> {
    const bot = this.readBot(botId);
    const text = typeof req.text === "string" ? req.text : "";
    const inputs = req.attachments ?? [];
    if (text.trim() === "" && inputs.length === 0) throw badRequest("消息内容为空");
    const attachments: Attachment[] = [];
    for (const input of inputs) {
      attachments.push(await this.resolveAttachmentInput(bot, input));
    }
    const quote = await this.resolveQuote(botId, req.quoteMessageId);
    const result = await this.runtimeOf(botId).submitInput({
      text,
      attachments,
      quote,
      visible: true,
      from: "user",
      requestId: req.requestId ?? newId("req_"),
    });
    return { accepted: true, messageId: result.messageId ?? "" };
  }

  /** 引用回复：按消息 id 取被引用消息的作者与文本摘要快照。 */
  private async resolveQuote(botId: string, messageId: string | undefined): Promise<MessageQuote | undefined> {
    if (!messageId) return undefined;
    const message = await this.runtimeOf(botId).getMessage(messageId);
    if (!message) throw notFound(`引用的消息不存在：${messageId}`, "quoted_message_not_found");
    if (message.role !== "user" && message.role !== "bot") {
      throw badRequest("只能引用用户消息或 Bot 消息", "quote_unsupported");
    }
    if (message.text.trim() === "") throw badRequest("被引用的消息没有文字内容", "quote_empty");
    return {
      id: message.id,
      role: message.role,
      text: message.text.length > QUOTE_MAX_CHARS ? `${message.text.slice(0, QUOTE_MAX_CHARS)}…` : message.text,
    };
  }

  private attachmentFromRecord(botId: string, record: StoredBot["attachments"][string]): Attachment {
    const abs = record.external ? record.path : path.resolve(this.botDirOf(botId), ...record.path.split("/"));
    return {
      id: record.id,
      name: record.name,
      size: record.size,
      kind: record.kind,
      path: abs,
      url: `/api/bots/${botId}/files/${record.id}`,
    };
  }

  private async resolveAttachmentInput(bot: StoredBot, input: NonNullable<SendMessageRequest["attachments"]>[number]): Promise<Attachment> {
    if (input.type === "uploaded") {
      const record = bot.attachments?.[input.attachmentId];
      if (!record) throw notFound(`附件不存在：${input.attachmentId}`, "attachment_not_found");
      return this.attachmentFromRecord(bot.id, record);
    }
    if (input.type === "local-path") {
      return this.registerFile(bot.id, {
        path: input.path,
        copy: input.copy,
        name: input.name,
        size: input.size,
        kind: input.kind,
      });
    }
    if (input.type === "path") {
      const rel = input.path;
      let abs: string;
      if (rel.startsWith("files/")) abs = resolveInside(this.botDirOf(bot.id), rel);
      else if (path.isAbsolute(rel)) {
        const botDir = fs.realpathSync(this.botDirOf(bot.id));
        const real = fs.realpathSync(rel);
        if (real !== botDir && !real.startsWith(botDir + path.sep)) throw badRequest("附件路径越界", "path_escape");
        abs = real;
      } else abs = resolveInside(this.botDirOf(bot.id), rel);
      if (!isFile(abs)) throw notFound(`文件不存在：${rel}`, "file_not_found");
      const botDir = this.botDirOf(bot.id);
      const relPath = path.relative(botDir, abs).split(path.sep).join("/");
      return this.withDefsLock(async () => {
        const fresh = this.readBot(bot.id);
        const existing = Object.values(fresh.attachments ?? {}).find((record) => record.path === relPath);
        if (existing) return this.attachmentFromRecord(bot.id, existing);
        const stat = fs.statSync(abs);
        const name = sanitizeFileName(input.name ?? path.basename(abs));
        const record = { id: newId("file_"), name, size: stat.size, kind: input.kind ?? classifyKind(name), path: relPath };
        fresh.attachments = { ...(fresh.attachments ?? {}), [record.id]: record };
        writeBotJson(this.botDirOf(bot.id), fresh);
        return this.attachmentFromRecord(bot.id, record);
      });
    }
    throw badRequest("未知的附件引用类型", "invalid_attachment");
  }

  async uploadFiles(botId: string, files: UploadFileInput[]): Promise<Attachment[]> {
    return this.withDefsLock(async () => {
      const bot = this.readBot(botId);
      bot.attachments = bot.attachments ?? {};
      const out: Attachment[] = [];
      const filesRoot = path.join(this.botDirOf(botId), "files");
      ensureDir(filesRoot);
      for (const file of files) {
        const name = sanitizeFileName(file.name || "file");
        const id = newId("file_");
        const relPath = `files/${id}__${name}`;
        const abs = path.join(filesRoot, `${id}__${name}`);
        fs.writeFileSync(abs, file.data);
        const record = {
          id,
          name,
          size: file.data.length,
          kind: classifyKind(name, file.mime),
          path: relPath,
        };
        bot.attachments[id] = record;
        out.push(this.attachmentFromRecord(botId, record));
      }
      writeBotJson(this.botDirOf(botId), bot);
      return out;
    });
  }

  async registerFile(botId: string, req: RegisterFileRequest): Promise<Attachment> {
    return this.withDefsLock(async () => {
      const rawPath = String(req.path ?? "").trim();
      if (rawPath === "" || rawPath.includes("\0")) throw badRequest("文件路径不合法", "invalid_path");
      if (!path.isAbsolute(rawPath)) throw badRequest("必须提供本机绝对路径", "invalid_path");
      let stat: fs.Stats;
      try {
        stat = fs.statSync(rawPath);
      } catch {
        throw notFound(`文件不存在：${rawPath}`, "file_not_found");
      }
      if (!stat.isFile()) throw badRequest("不是一个文件", "invalid_path");
      const bot = this.readBot(botId);
      bot.attachments = bot.attachments ?? {};
      const name = sanitizeFileName(req.name ?? path.basename(rawPath));
      const kind = req.kind ?? classifyKind(name);
      const id = newId("file_");
      let record: StoredBot["attachments"][string];
      if (req.copy) {
        if (stat.size > 200 * 1024 * 1024) throw badRequest("文件过大（上限 200MB）", "too_large");
        const filesRoot = path.join(this.botDirOf(botId), "files");
        ensureDir(filesRoot);
        const relPath = `files/${id}__${name}`;
        fs.copyFileSync(rawPath, path.join(filesRoot, `${id}__${name}`));
        record = { id, name, size: stat.size, kind, path: relPath };
      } else {
        record = { id, name, size: req.size && Number.isInteger(req.size) ? req.size : stat.size, kind, path: rawPath, external: true };
      }
      bot.attachments[id] = record;
      writeBotJson(this.botDirOf(botId), bot);
      return this.attachmentFromRecord(botId, record);
    });
  }

  async resolveFile(botId: string, fileId: string): Promise<{ path: string; name: string; kind: string } | null> {
    const bot = this.readBotOrNull(botId);
    if (!bot) return null;
    const record = bot.attachments?.[fileId];
    if (!record) return null;
    const abs = record.external ? record.path : path.resolve(this.botDirOf(botId), ...record.path.split("/"));
    if (!isFile(abs)) return null;
    return { path: abs, name: record.name, kind: record.kind };
  }

  async answerQuestion(botId: string, messageId: string, req: AnswerQuestionRequest): Promise<{ ok: true }> {
    if (typeof req?.choice !== "string" || req.choice.trim() === "") throw badRequest("请选择或输入回复内容");
    await this.runtimeOf(botId).answerQuestion(messageId, req.choice);
    return { ok: true };
  }

  async abortBot(botId: string): Promise<{ ok: true }> {
    await this.runtimeOf(botId).abortRoot();
    return { ok: true };
  }

  async queryUsage(botId: string, range: UsageRange): Promise<UsageSummary> {
    return this.runtimeOf(botId).queryUsage(range);
  }

  // ------------------------------------------------------------------ watch

  subscribe(listener: (event: WatchEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  currentSeq(): number {
    return this.bus.currentSeq();
  }

  eventsSince(since: number): WatchEvent[] | null {
    return this.bus.eventsSince(since);
  }

  hostname(): string {
    return os.hostname();
  }

  serverIdentity(): { serverId: string; hostname: string; version: string } {
    return { serverId: this.serverId, hostname: os.hostname(), version: this.version };
  }

  getServerId(): string {
    return this.serverId;
  }
}

function personHeartbeat(heartbeat: Heartbeat): string {
  return heartbeat.enabled ? `开启，每 ${heartbeat.minutes} 分钟` : "关闭";
}

