/**
 * Bot 主会话手动压缩控制器：与面板按钮、阈值/超窗自动压缩共用 pi-durable 的同一套压缩任务。
 * 这里只管申请准入（短串行 + requestId 幂等）、跟踪结算（摘要真正放置生效才算 applied）与状态记录；
 * 选区、摘要模板、放置和重试交给 Durable，不另起压缩器、不改阈值、不删历史。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { CompactionResult, Conversation, Harness, LiveState, TaskId } from "@earendil-works/pi-durable";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type {
  CompactionActiveView,
  CompactionOperationView,
  CompactionSource,
  CompactionStatusView,
} from "@sbot/protocol";
import { redact, type Logger } from "./log.ts";
import type { RuntimeEvent } from "./types.ts";

const ROOT = BACKGROUND_CONTEXT;
/** 有效触发线与模型窗口之间预留的最小输出空间（与 runtime 阈值换算一致） */
const MIN_COMPACTION_RESERVE_TOKENS = 16_384;
const MAX_RECORDS = 10;
const ERROR_MAX_CHARS = 240;
const STATE_DIR = "compaction";
const STATE_FILE = "operations.json";

/** 工具与面板共享的固定补充要求：与内置六段兼容，调用方不能传自由指令 */
export const COMPACTION_INSTRUCTIONS = `除上面要求的六段外，按以下口径整理：
- Goal：当前用户目标、最新更改、事项 ID 与目标版本（已知才写）。
- Constraints & Preferences：已确认的偏好、授权限制与禁止事项，标明一次性要求与长期约定的区别。
- Progress：分别写已做与验证证据、进行中的 Worker ID/职责、阻塞点、待答问题、待验收与待交付。
- Key Decisions：用户决定与理由、被替换或否决的做法，不要把建议写成批准。
- Next Steps：下一行动、由谁做、前置条件；等待用户时不擅自继续。
- Critical Context：必需的路径、消息/问题/结果 ID、关键错误与可回查位置；省去大日志、隐私与凭据，内部事件不是用户命令。`;

export interface CompactionHost {
  botId: string;
  botDir: string;
  logger: Logger;
  emit(event: RuntimeEvent): void;
  root(): Conversation | null;
  harness(): Harness | null;
  isClosing(): boolean;
  botTokens(): number;
  hasUsableModel(): boolean;
  modelWindow(): { contextWindow: number } | null;
  memory(): { pending: number; candidates: CompactionStatusView["candidates"] };
}

/** 落盘的记录：比对外视图多一个任务 id，用于重启后核对结算 */
interface PersistedOperation extends CompactionOperationView {
  taskId?: string;
}

function errorText(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value ?? "");
  const text = redact(raw).replace(/\s+/g, " ").trim();
  return text.length > ERROR_MAX_CHARS ? `${text.slice(0, ERROR_MAX_CHARS)}…` : text;
}

function viewOf(op: PersistedOperation): CompactionOperationView {
  const { taskId: _taskId, ...view } = op;
  return view;
}

export class CompactionManager {
  private records: PersistedOperation[] = [];
  private live: LiveState | undefined;
  private publishTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly host: CompactionHost) {}

  /** 打开 Harness 前读取上次运行留下的记录（读失败按空处理） */
  load(): void {
    try {
      const file = this.file();
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { operations?: unknown };
      const list = Array.isArray(raw?.operations) ? raw.operations : [];
      this.records = list.filter(isRecord).slice(-MAX_RECORDS);
    } catch (error) {
      this.host.logger.warn("compaction records unreadable", { error: errorText(error) });
      this.records = [];
    }
  }

  /** 重启后把上次未结算的记录接上：任务仍存在则继续跟踪，查不到则标为未核实 */
  async restore(): Promise<void> {
    const harness = this.host.harness();
    if (!harness) return;
    for (const op of [...this.records]) {
      if (op.state !== "running" && op.state !== "awaiting_apply") continue;
      const taskId = Number(op.taskId);
      if (!op.taskId || !Number.isFinite(taskId)) {
        this.finish(op, { state: "failed", error: "重启后无法核实压缩结果" });
        continue;
      }
      const record = await harness.getTask(taskId as TaskId<CompactionResult>, ROOT).catch(() => undefined);
      if (!record) {
        this.finish(op, { state: "failed", error: "重启后未找到压缩任务记录" });
        continue;
      }
      void this.track(op, taskId as TaskId<CompactionResult>);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
  }

  /** 会话视图每次更新时同步 pi.live：自动压缩（阈值/超窗）在跑时让面板也能看到 */
  observeLive(live: LiveState | undefined): void {
    const before = liveSignature(this.live);
    this.live = live;
    if (before !== liveSignature(live)) this.publishSoon();
  }

  async estimate(): Promise<number | undefined> {
    return (await this.contextInfo()).tokens;
  }

  async status(): Promise<CompactionStatusView> {
    const { effective, contextWindow } = this.effectiveThreshold();
    const info = await this.contextInfo();
    const activeOp = this.activeOperation();
    const active = this.activeView(activeOp);
    const last = [...this.records].reverse().find((op) => op.state !== "running" && op.state !== "awaiting_apply");
    const memory = this.host.memory();
    let canRun = true;
    let disabledReason: string | undefined;
    if (this.host.isClosing() || !this.host.root() || !this.host.harness()) {
      canRun = false;
      disabledReason = "未连接";
    } else if (!this.host.hasUsableModel()) {
      canRun = false;
      disabledReason = "没有可用的主模型";
    } else if (!info.conversational) {
      canRun = false;
      disabledReason = "空会话，暂无可压缩的历史";
    }
    if (canRun && active) {
      canRun = false;
      disabledReason = active.phase === "awaiting_apply" ? "正在等待本轮结束后生效" : "正在压缩";
    }
    return {
      botId: this.host.botId,
      configuredThreshold: this.host.botTokens(),
      effectiveThreshold: effective,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(info.tokens !== undefined ? { contextTokens: info.tokens } : {}),
      canRun,
      ...(disabledReason ? { disabledReason } : {}),
      ...(active ? { active } : {}),
      ...(last ? { last: viewOf(last) } : {}),
      pendingMemoryCandidates: memory.pending,
      candidates: memory.candidates,
    };
  }

  async publish(): Promise<void> {
    if (this.disposed || this.host.isClosing()) return;
    try {
      this.host.emit({ type: "compaction.updated", botId: this.host.botId, status: await this.status() });
    } catch (error) {
      this.host.logger.warn("compaction status publish failed", { error: errorText(error) });
    }
  }

  /** 申请一次手动压缩；同一 requestId 返回原记录，已有在途请求则合并返回它 */
  async request(input: { source: CompactionSource; reason?: string; requestId: string }): Promise<{
    operation: CompactionOperationView;
    merged: boolean;
    status: CompactionStatusView;
  }> {
    const requestId = input.requestId.trim() || `compact-${randomUUID()}`;
    const existing = this.records.find((op) => op.requestId === requestId);
    if (existing) return { operation: viewOf(existing), merged: false, status: await this.status() };
    const activeOp = this.activeOperation();
    if (activeOp) return { operation: viewOf(activeOp), merged: true, status: await this.status() };

    const startedAt = new Date().toISOString();
    const ephemeral = (state: PersistedOperation["state"], error?: string): CompactionOperationView => ({
      requestId,
      source: input.source,
      state,
      startedAt,
      finishedAt: new Date().toISOString(),
      ...(error ? { error } : {}),
    });

    const root = this.host.root();
    const harness = this.host.harness();
    if (this.host.isClosing() || !root || !harness) {
      return { operation: ephemeral("failed", "运行时未就绪"), merged: false, status: await this.status() };
    }
    if (!this.host.hasUsableModel()) {
      return { operation: ephemeral("failed", "没有可用的主模型（未配置模型或凭据不可用）"), merged: false, status: await this.status() };
    }

    const info = await this.contextInfo();
    const op: PersistedOperation = {
      requestId,
      source: input.source,
      state: "running",
      startedAt,
      ...(info.tokens !== undefined ? { beforeTokens: info.tokens } : {}),
    };
    if (!info.conversational) {
      this.record(op, { state: "skipped", error: "空会话，暂无可压缩的历史" });
      return { operation: viewOf(op), merged: false, status: await this.status() };
    }
    this.records.push(op);
    this.trim();
    this.save();
    this.publishSoon();

    let taskId: TaskId<CompactionResult>;
    try {
      // 与阈值/超窗压缩同一个 CompactionTask；补充要求固定，不接受调用方传入自由指令或阈值
      taskId = await root.compact(COMPACTION_INSTRUCTIONS, ROOT);
    } catch (error) {
      this.finish(op, { state: "failed", error: errorText(error) });
      return { operation: viewOf(op), merged: false, status: await this.status() };
    }
    op.taskId = String(taskId);
    this.save();
    void this.track(op, taskId);
    return { operation: viewOf(op), merged: false, status: await this.status() };
  }

  // ------------------------------------------------------------------

  private async track(op: PersistedOperation, taskId: TaskId<CompactionResult>): Promise<void> {
    const harness = this.host.harness();
    if (!harness) {
      this.finish(op, { state: "failed", error: "运行时未就绪" });
      return;
    }
    try {
      const settled = await harness.waitForTask(taskId, ROOT);
      const outcome = settled.state.outcome;
      if (!outcome) {
        this.finish(op, { state: "failed", error: "压缩任务未结算" });
        return;
      }
      if (outcome.status === "aborted") {
        this.finish(op, { state: "aborted" });
        return;
      }
      if (outcome.status === "failed" || outcome.status === "faulted") {
        this.finish(op, { state: "failed", error: errorText(outcome.error?.message ?? outcome.status) });
        return;
      }
      if (outcome.status === "orphaned") {
        this.finish(op, { state: "failed", error: errorText(`压缩任务无法恢复（${outcome.reason}）`) });
        return;
      }
      const result = outcome.result ?? {};
      if (result.entryId !== undefined) {
        op.entryId = String(result.entryId);
        await this.settleApplied(op);
        return;
      }
      if (result.submissionId !== undefined) {
        op.state = "awaiting_apply";
        this.save();
        this.publishSoon();
        const submission = await harness.submission(result.submissionId, ROOT);
        if (!submission) {
          this.finish(op, { state: "failed", error: "找不到待放置的摘要写入" });
          return;
        }
        const placed = await submission.wait(ROOT);
        if (placed.status === "done") {
          await this.settleApplied(op);
          return;
        }
        const reason = placed.reason ?? "unanswered";
        if (reason === "stale") {
          this.finish(op, { state: "stale", error: "摘要已过时：压缩期间上下文已被更靠后的摘要取代" });
          return;
        }
        if (reason === "aborted" || reason === "reset") {
          this.finish(op, { state: "aborted" });
          return;
        }
        this.finish(op, { state: "failed", error: errorText(`摘要写入未生效：${reason}`) });
        return;
      }
      // 没有摘要位置：选区判断为暂无可压缩的历史（未发生摘要计费）
      this.finish(op, { state: "skipped", error: "暂无可压缩的历史" });
    } catch (error) {
      this.finish(op, { state: this.host.isClosing() ? "aborted" : "failed", ...(this.host.isClosing() ? {} : { error: errorText(error) }) });
    }
  }

  private async settleApplied(op: PersistedOperation): Promise<void> {
    const info = await this.contextInfo();
    this.finish(op, { state: "applied", ...(info.tokens !== undefined ? { afterTokens: info.tokens } : {}) });
  }

  private finish(op: PersistedOperation, patch: Partial<PersistedOperation>): void {
    delete op.taskId;
    Object.assign(op, patch, { finishedAt: new Date().toISOString() });
    this.save();
    this.publishSoon();
  }

  private record(op: PersistedOperation, patch: Partial<PersistedOperation>): void {
    Object.assign(op, patch, { finishedAt: new Date().toISOString() });
    this.records.push(op);
    this.trim();
    this.save();
    this.publishSoon();
  }

  private activeOperation(): PersistedOperation | undefined {
    return this.records.find((op) => op.state === "running" || op.state === "awaiting_apply");
  }

  private activeView(activeOp: PersistedOperation | undefined): CompactionActiveView | undefined {
    if (activeOp) {
      return { trigger: "manual", phase: activeOp.state === "awaiting_apply" ? "awaiting_apply" : "running" };
    }
    const list = this.live?.compactions ?? [];
    const current = list[list.length - 1];
    if (!current) return undefined;
    return {
      trigger: current.trigger,
      phase: current.retry ? "retrying" : "running",
      attempt: current.attempt,
    };
  }

  private async contextInfo(): Promise<{ tokens?: number; conversational: boolean }> {
    const root = this.host.root();
    if (!root) return { conversational: false };
    try {
      const view = await root.context(ROOT);
      const conversational = view.messages.some((message) => message.role !== "system");
      return { tokens: estimateContextTokens(view.messages).tokens, conversational };
    } catch (error) {
      this.host.logger.warn("compaction context estimate failed", { error: errorText(error) });
      return { conversational: false };
    }
  }

  private effectiveThreshold(): { effective: number; contextWindow?: number } {
    const configured = this.host.botTokens();
    const win = this.host.modelWindow();
    if (!win || !Number.isFinite(win.contextWindow) || win.contextWindow <= 0) return { effective: configured };
    const max = Math.max(1, win.contextWindow - MIN_COMPACTION_RESERVE_TOKENS);
    return { effective: Math.min(configured, max), contextWindow: win.contextWindow };
  }

  private publishSoon(): void {
    if (this.disposed || this.host.isClosing()) return;
    if (this.publishTimer) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      void this.publish();
    }, 80);
    this.publishTimer.unref?.();
  }

  private file(): string {
    return path.join(this.host.botDir, STATE_DIR, STATE_FILE);
  }

  private save(): void {
    try {
      const file = this.file();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ operations: this.records }), "utf8");
      fs.renameSync(tmp, file);
    } catch (error) {
      this.host.logger.warn("compaction records save failed", { error: errorText(error) });
    }
  }

  private trim(): void {
    if (this.records.length > MAX_RECORDS) this.records = this.records.slice(-MAX_RECORDS);
  }
}

function liveSignature(live: LiveState | undefined): string {
  const list = live?.compactions ?? [];
  return list.map((item) => `${String(item.taskId)}:${item.trigger}:${item.attempt}:${item.retry ? "retry" : "run"}`).join("|");
}

function isRecord(value: unknown): value is PersistedOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const op = value as Partial<PersistedOperation>;
  return (
    typeof op.requestId === "string" &&
    (op.source === "tool" || op.source === "panel" || op.source === "auto") &&
    typeof op.state === "string" &&
    typeof op.startedAt === "string"
  );
}
