/** Worker 目录：WorkerIndexDoc 的读取、状态推导、进度摘要与 Worker 元数据清理。 */
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  Conversation,
  ConversationId,
  EntryId,
  Harness,
  TaskGraph,
  TaskId,
  TaskRecord,
} from "@earendil-works/pi-durable";
import { AgentDoc, LiveDoc } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { WorkerInfo, WorkerNote } from "./types.ts";
import { LIVE_DOC_KEY, ENTRY_KIND } from "./kinds.ts";
import { extractAssistantText, firstModelMessage } from "./entries.ts";
import { redact, type Logger } from "./log.ts";
import {
  WORKER_ANCHOR_NAME,
  WorkerIndexDoc,
  parseWorkerMeta,
  readLastAssistantText,
  workerMetaMap,
  type LastAssistantAnswer,
  type WorkerMeta,
} from "./worker-task.ts";

const ROOT = BACKGROUND_CONTEXT;

const iso = (ms?: number) => new Date(ms ?? Date.now()).toISOString();

/** Worker 侧等 Bot 回复的工具名（与 bot-core 的 ask_bot 对应） */
const ASK_BOT_TOOL_NAME = "ask_bot";

/** 停在 ask_bot 等 Bot 回复的调用：进度展示用的提问内容、提问时刻与等待上限 */
interface PendingWorkerAsk {
  taskId: string;
  question?: string;
  askedAt?: number;
  timeoutMinutes?: number;
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

export interface WorkerDirectoryHost {
  /** Harness 未打开或已关闭时抛错 */
  requireHarness(): Harness;
  /** Bot 主会话（写入 Worker 元数据文档用）；未打开或已关闭时抛错 */
  requireRoot(): Conversation;
  /** 当前任务图快照（countActive 与 Worker 状态推导用） */
  graph(): TaskGraph;
  rootConversationId(): string;
  isPendingDelete(conversationId: string): boolean;
  /** 该 anchor 任务对应的 Worker 会话 id（用于按 Worker 去重计数） */
  workerIdForTask(taskId: string): string | undefined;
  /** 把会话 `pi.agent` 存下的模型引用转成展示文本（供应商名/模型名）；引用失效返回 undefined */
  describeModel(ref: { provider?: string; modelId?: string } | undefined): string | undefined;
  logger: Logger;
}

export class WorkerDirectory {
  constructor(private readonly host: WorkerDirectoryHost) {}

  /** 属于 Bot 主会话、尚未结束的 Worker 数量（同一 Worker 的多个 anchor 只计一次） */
  countActive(): number {
    const rootId = this.host.rootConversationId();
    const workers = new Set<string>();
    for (const node of Object.values(this.host.graph().tasks)) {
      if (node.kind !== WORKER_ANCHOR_NAME || String(node.conversationId) !== rootId) continue;
      workers.add(this.host.workerIdForTask(String(node.id)) ?? `task:${node.id}`);
    }
    return workers.size;
  }

  async list(): Promise<WorkerInfo[]> {
    const harness = this.host.requireHarness();
    const workers = await this.workers(harness);
    const active = [...workers].filter(([conversationId]) => !this.host.isPendingDelete(conversationId));
    const infos = await Promise.all(active.map(([, meta]) => this.infoOf(harness, meta)));
    infos.sort((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""));
    return infos;
  }

  async get(conversationId: string): Promise<WorkerInfo | null> {
    if (this.host.isPendingDelete(conversationId)) return null;
    const harness = this.host.requireHarness();
    const meta = await this.metaOf(conversationId);
    if (!meta) return null;
    return this.infoOf(harness, meta);
  }

  async metaOf(conversationId: string): Promise<WorkerMeta | null> {
    const workers = await this.workers(this.host.requireHarness());
    return workers.get(conversationId) ?? null;
  }

  async metaByTask(taskId: string): Promise<WorkerMeta | null> {
    const workers = await this.workers(this.host.requireHarness());
    for (const meta of workers.values()) {
      if (meta.anchorTaskId === taskId) return meta;
    }
    return null;
  }

  /** 读取 Worker 会话最后一条 assistant 文本（供 Worker anchor 任务汇总结果；默认全文，可用 maxChars 截断摘要） */
  async lastAnswer(workerId: string, options?: { maxChars?: number; answerId?: EntryId }): Promise<LastAssistantAnswer | undefined> {
    const harness = this.host.requireHarness();
    const conv = await harness.conversation(Number(workerId) as unknown as ConversationId, ROOT);
    return readLastAssistantText(conv, ROOT, options);
  }

  /** 更新 Worker 协作备注：只覆盖传入字段，空串/空数组清除对应字段 */
  async setNote(conversationId: string, note: WorkerNote): Promise<void> {
    const existing = await this.metaOf(conversationId);
    if (!existing) throw new Error(`找不到 Worker：${conversationId}`);
    const next: WorkerNote = { ...(existing.note ?? {}) };
    if (note.focus !== undefined) {
      const focus = note.focus.trim();
      if (focus === "") delete next.focus;
      else next.focus = focus;
    }
    if (note.paths !== undefined) {
      const paths = note.paths.map((item) => item.trim()).filter((item) => item !== "");
      if (paths.length === 0) delete next.paths;
      else next.paths = paths;
    }
    if (note.blockers !== undefined) {
      const blockers = note.blockers.trim();
      if (blockers === "") delete next.blockers;
      else next.blockers = blockers;
    }
    await this.host.requireRoot().commit(async (tx) => {
      const draft = await tx.doc(WorkerIndexDoc);
      const workers = { ...((draft.workers ?? {}) as Record<string, JsonValue>) };
      const raw = workers[conversationId];
      const meta = parseWorkerMeta(raw);
      if (!meta) return;
      const { note: _old, ...rest } = meta;
      workers[conversationId] = {
        ...rest,
        ...(Object.keys(next).length > 0 ? { note: next as unknown as JsonValue } : {}),
      } as unknown as JsonValue;
      draft.workers = workers;
    }, ROOT);
  }

  /** 删除 Worker 成功后，从 WorkerIndexDoc 移除其元数据（失败只记日志） */
  async dropMeta(conversationId: string): Promise<void> {
    await this.host
      .requireRoot()
      .commit(async (tx) => {
        const draft = await tx.doc(WorkerIndexDoc);
        const workers = { ...((draft.workers ?? {}) as Record<string, JsonValue>) };
        delete workers[conversationId];
        draft.workers = workers;
      }, ROOT)
      .catch((err) => this.host.logger.warn("failed to drop worker meta", { conversationId, error: err }));
  }

  private async workers(harness: Harness): Promise<Map<string, WorkerMeta>> {
    const doc = await harness.snapshot(WorkerIndexDoc, ROOT);
    return workerMetaMap(doc);
  }

  /** 非运行中的 Worker 最后活跃时间：取元数据更新时间与 Worker 会话近期 entry 时间的较大者 */
  private async lastActivityAt(harness: Harness, conversationId: string, fallback: string): Promise<string> {
    let latest = Date.parse(fallback);
    if (!Number.isFinite(latest)) latest = 0;
    try {
      const conv = await harness.conversation(Number(conversationId) as unknown as ConversationId, ROOT);
      if (conv) {
        const page = await conv.entries({ order: "descending" }, 12, undefined, ROOT);
        for (const entry of page.items) {
          const dataTime = (entry.data as { time?: unknown } | undefined)?.time;
          const modelTime = firstModelMessage(entry)?.timestamp;
          for (const value of [dataTime, modelTime]) {
            if (typeof value === "number" && Number.isFinite(value) && value > latest) latest = value;
          }
        }
      }
    } catch {
      /* 会话不可读时回退到元数据时间 */
    }
    return latest > 0 ? iso(latest) : fallback;
  }

  private async infoOf(harness: Harness, meta: WorkerMeta): Promise<WorkerInfo> {
    let status: WorkerInfo["status"] = "idle";
    let lastActiveAt: string | undefined = meta.updatedAt;
    let taskId: string | undefined;
    const convId = Number(meta.conversationId) as unknown as ConversationId;
    const workerLive = await harness.snapshot(LiveDoc, convId, ROOT).catch(() => undefined);
    const workerBusy = !!workerLive?.run || !!workerLive?.generation;
    // 停在 ask_bot 等 Bot 回复：与「真在跑」区分，且最后活跃取真实活动时间而不是查询时刻。
    const parkedAsk = await this.parkedAskOf(harness, workerLive);
    if (meta.anchorTaskId) {
      taskId = meta.anchorTaskId;
      const rec = await harness
        .getTask(Number(meta.anchorTaskId) as unknown as TaskId, ROOT)
        .catch(() => undefined as TaskRecord<JsonValue, JsonValue, unknown> | undefined);
      if (rec) {
        if (rec.state.status === "terminal") {
          lastActiveAt = iso(rec.endedAt ?? rec.startedAt);
          const outcome = rec.state.outcome?.status;
          if (outcome === "completed") status = meta.lastStatus === "failed" ? "failed" : "completed";
          else if (outcome === "aborted") status = "aborted";
          else status = "failed";
        } else {
          const node = this.host.graph().tasks[meta.anchorTaskId];
          const nodeStatus = node?.state.status;
          // anchor 任务在 Worker 提交消息后即 park，不能反映 Worker 是否在跑：以 Worker 会话自身的 run/generation 为准。
          if (parkedAsk) {
            status = "waiting_reply";
            lastActiveAt = await this.lastActivityAt(harness, meta.conversationId, meta.updatedAt);
          } else if (workerBusy) {
            status = "running";
            // 正在执行时最新活动就是现在，不能用最后几条 entry 的旧时间充当“最后活跃”。
            lastActiveAt = iso();
          } else if (nodeStatus === "sleeping" || nodeStatus === "waiting") {
            status = "sleeping";
            lastActiveAt = await this.lastActivityAt(harness, meta.conversationId, meta.updatedAt);
          } else {
            status = "running";
            lastActiveAt = meta.updatedAt;
          }
        }
      } else if (meta.lastStatus === "failed") status = "failed";
      else if (meta.lastStatus === "completed") status = "completed";
    } else if (meta.lastStatus === "failed") status = "failed";
    else if (meta.lastStatus === "completed") status = "completed";
    const progress =
      status === "running" || status === "sleeping" || status === "waiting_reply"
        ? await this.progressOf(meta.conversationId, parkedAsk)
        : undefined;
    const agentDoc = await harness.snapshot(AgentDoc, convId, ROOT).catch(() => undefined);
    const model = this.host.describeModel(agentDoc?.model);
    return {
      conversationId: meta.conversationId,
      ...(taskId ? { taskId } : {}),
      title: meta.title,
      status,
      ...(meta.createdAt ? { createdAt: meta.createdAt } : {}),
      ...(lastActiveAt ? { lastActiveAt } : {}),
      ...(meta.cwd ? { cwd: meta.cwd } : {}),
      ...(progress ? { progress } : {}),
      ...(meta.note ? { note: meta.note } : {}),
      ...(model ? { model } : {}),
    };
  }

  /**
   * 停在 ask_bot 等 Bot 回复的工具调用：从 `pi.live` 的 parked 工具槽取任务，再读该任务 checkpoint 里的
   * 提问内容、提问时刻与等待上限。缺字段时只用已能拿到的部分，不影响状态展示。
   */
  private async parkedAskOf(
    harness: Harness,
    live: { tools?: Array<{ name: string; status: string; taskId?: TaskId }> } | undefined,
  ): Promise<PendingWorkerAsk | undefined> {
    const slot = live?.tools?.find(
      (item) => item.name === ASK_BOT_TOOL_NAME && (item.status === "sleeping" || item.status === "waiting") && item.taskId !== undefined,
    );
    if (!slot || slot.taskId === undefined) return undefined;
    const taskId = slot.taskId;
    let question: string | undefined;
    let askedAt: number | undefined;
    let timeoutMinutes: number | undefined;
    const rec = await harness
      .getTask(taskId, ROOT)
      .catch(() => undefined as TaskRecord<JsonValue, JsonValue, unknown> | undefined);
    if (rec && rec.state.status === "sleeping") {
      const checkpoint = (rec.state as { checkpoint?: { checkpoint?: Record<string, JsonValue> } }).checkpoint;
      const inner = checkpoint?.checkpoint;
      if (typeof inner?.question === "string" && inner.question.trim() !== "") question = inner.question;
      if (typeof inner?.askedAt === "number" && Number.isFinite(inner.askedAt)) askedAt = inner.askedAt;
      if (typeof inner?.timeoutMinutes === "number" && Number.isFinite(inner.timeoutMinutes)) timeoutMinutes = inner.timeoutMinutes;
    }
    if (askedAt === undefined && typeof rec?.startedAt === "number") askedAt = rec.startedAt;
    return { taskId: String(taskId), ...(question ? { question } : {}), ...(askedAt ? { askedAt } : {}), ...(timeoutMinutes ? { timeoutMinutes } : {}) };
  }

  /**
   * 一句话进度：当前轮次、正在执行的工具、最近一段输出。全部来自 `pi.live` 与近期 entry，只读。
   * 内容硬截断，供 Bot 直接读，不需要再做加工。
   */
  private async progressOf(conversationId: string, parkedAsk?: PendingWorkerAsk): Promise<string | undefined> {
    const harness = this.host.requireHarness();
    const parts: string[] = [];
    try {
      const live = await harness.snapshot(LiveDoc, Number(conversationId) as unknown as ConversationId, ROOT);
      if (live?.run) parts.push(`轮次 ${live.run.turns}`);
      const slots = live?.tools ?? [];
      const active = slots.filter(
        (slot) =>
          slot.status === "pending" || slot.status === "running" || slot.status === "sleeping" || slot.status === "waiting",
      );
      if (active.length > 0) {
        const labels = active.map((slot) => {
          if (slot.name === ASK_BOT_TOOL_NAME && (slot.status === "sleeping" || slot.status === "waiting")) return ASK_BOT_TOOL_NAME;
          const state =
            slot.status === "sleeping" || slot.status === "waiting"
              ? "等待中"
              : slot.status === "pending"
                ? "未开始"
                : "执行中";
          return `${slot.name}（${state}）`;
        });
        parts.push(`正在执行 ${labels.join("、")}`);
        const output = active.map((slot) => slot.output ?? "").find((text) => text.trim() !== "");
        if (output) parts.push(`输出：${clip(output, 200)}`);
      }
      if (parkedAsk) {
        const waited = parkedAsk.askedAt ? Math.max(0, Math.round((Date.now() - parkedAsk.askedAt) / 60_000)) : undefined;
        const limit = parkedAsk.timeoutMinutes !== undefined ? `（上限 ${parkedAsk.timeoutMinutes} 分钟）` : "";
        const since = waited === undefined ? "" : waited === 0 ? `已等不足 1 分钟${limit} · ` : `已等 ${waited} 分钟${limit} · `;
        const question = parkedAsk.question ? `问题：${clip(parkedAsk.question, 80)}` : "问题见该 Worker 会话";
        parts.push(`等 Bot 回复 · ${since}${question}`);
      }
      if (slots.length > 0 && active.length === 0) parts.push(`本轮 ${slots.length} 个工具调用已完成`);
      if (live?.runFailure) parts.push(`上次运行失败：${redact(live.runFailure.reason)}`);
    } catch {
      /* 快照不可用时只报状态 */
    }
    try {
      const conv = await harness.conversation(Number(conversationId) as unknown as ConversationId, ROOT);
      if (conv) {
        const page = await conv.entries({ order: "descending" }, 12, undefined, ROOT);
        const said = page.items
          .filter((entry) => entry.kind === ENTRY_KIND.assistant)
          .map((entry) => extractAssistantText(firstModelMessage(entry)))
          .find((text) => text.trim() !== "");
        if (said) parts.push(`最近一句：${clip(said, 160)}`);
      }
    } catch {
      /* ignore */
    }
    if (parts.length === 0) return undefined;
    return clip(parts.join(" · "), 400);
  }
}
