/** Worker 后台 anchor 任务、Worker 元数据文档与 Worker↔Bot 回复信号。 */
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, defineSignal, defineTask, configure, SubmissionSettled } from "@earendil-works/pi-durable";
import type {
  AgentChange,
  CompactionSettings,
  Conversation,
  ConversationId,
  EntryId,
  Extension,
  RegistrySnapshot,
  TaskId,
  TaskRuntime,
  ToolRegistration,
  Tx,
} from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import { InternalInputEntry, NO_OUTPUT_MARKERS, extractText, firstModelMessage } from "./entries.ts";
import { withInternalEventMarker } from "./internal-input.ts";
import { ENTRY_KIND } from "./kinds.ts";
import type { Logger } from "./log.ts";
import type { WorkerNote } from "./types.ts";

export const WORKER_ANCHOR_NAME = "sbot.worker.anchor";

/** Worker 的 ask_bot 工具 park 时等待该信号；Bot 回复经 harness.signal 投递。 */
export const WorkerBotReplySignal = defineSignal({
  name: "sbot.worker.bot_reply",
  version: 1,
  schema: obj({ text: str() }),
});
export const WORKER_BOT_REPLY_KEY = "bot_reply";

export interface WorkerMeta {
  conversationId: string;
  title: string;
  anchorTaskId?: string;
  createdAt: string;
  updatedAt: string;
  cwd?: string;
  lastStatus?: string;
  note?: WorkerNote;
}

export type WorkerIndexState = { workers: { [key: string]: JsonValue } };

/**
 * 从 WorkerIndexDoc 的持久化 JsonValue 解析 WorkerMeta（边界只校验这一次）。
 * 形状不符返回 null，调用方跳过坏数据，不抛错。
 */
export function parseWorkerNote(value: JsonValue | undefined): WorkerNote | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, JsonValue>;
  const note: WorkerNote = {};
  if (typeof raw.focus === "string" && raw.focus.trim() !== "") note.focus = raw.focus;
  if (Array.isArray(raw.paths)) {
    const paths = raw.paths.filter((item): item is string => typeof item === "string" && item.trim() !== "");
    if (paths.length > 0) note.paths = paths;
  }
  if (typeof raw.blockers === "string" && raw.blockers.trim() !== "") note.blockers = raw.blockers;
  return Object.keys(note).length > 0 ? note : null;
}

export function parseWorkerMeta(value: JsonValue | undefined): WorkerMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, JsonValue>;
  const conversationId = typeof raw.conversationId === "string" && raw.conversationId !== "" ? raw.conversationId : null;
  if (!conversationId) return null;
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : "";
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt;
  const note = parseWorkerNote(raw.note);
  return {
    conversationId,
    title: typeof raw.title === "string" && raw.title !== "" ? raw.title : "Worker",
    createdAt,
    updatedAt,
    ...(typeof raw.anchorTaskId === "string" ? { anchorTaskId: raw.anchorTaskId } : {}),
    ...(typeof raw.cwd === "string" ? { cwd: raw.cwd } : {}),
    ...(typeof raw.lastStatus === "string" ? { lastStatus: raw.lastStatus } : {}),
    ...(note ? { note } : {}),
  };
}

/** 解析 WorkerIndexDoc 的 workers 映射：逐条校验，坏条目跳过。 */
export function workerMetaMap(doc: WorkerIndexState | undefined): Map<string, WorkerMeta> {
  const out = new Map<string, WorkerMeta>();
  for (const [key, value] of Object.entries(doc?.workers ?? {})) {
    const meta = parseWorkerMeta(value);
    if (meta) out.set(key, meta);
  }
  return out;
}

/** Bot 级 Worker 索引（Durable session 文档，随 Bot SQLite 一起删除）。 */
export const WorkerIndexDoc = defineDoc<WorkerIndexState>({
  kind: "sbot.worker_index",
  version: 1,
  scope: "session",
  initial: () => ({ workers: {} }),
  checkpointWhen: () => false,
});

export interface WorkerAnchorInput {
  /** 已有 Worker 会话（继续执行）；缺省时在 spawn 阶段新建会话 */
  conversationId?: string;
  title: string;
  message: string;
  model?: { provider: string; modelId: string } | null;
  thinking?: string;
  cwd?: string;
  workerExtensions?: string[];
  workerTools?: string[];
  requestId?: string;
  /** 本次任务原请求来自其他 Bot（完成汇报仍回主会话，但该轮默认不向用户投影） */
  peerOrigin?: { botId: string; name: string };
}

export type WorkerAnchorState =
  | { phase: "spawn" }
  | { phase: "launch"; workerId: string }
  | { phase: "report"; workerId: string };

export interface WorkerAnchorResult {
  workerId: string;
  status: string;
}

export interface AgentSelection {
  extensions: Extension[];
  tools: ToolRegistration[];
}

export type WorkerReportEnqueue = (input: {
  requestId: string;
  type: "worker_report" | "worker_help" | "worker_acceptance";
  priority: "urgent" | "acceptance" | "worker";
  text: string;
  wake: string;
  peerOrigin?: WorkerAnchorInput["peerOrigin"];
}) => Promise<void>;

export interface WorkerAnchorHost {
  /** 从 registry 按名字解析出扩展与工具对象（Bot 与 Worker 都显式选择，不默认全选） */
  resolveSelection(registry: RegistrySnapshot, extensionNames: string[], toolNames: string[]): AgentSelection;
  /** 按结算的回复条目读取 Worker 正文和截断标记。 */
  lastAssistantText(workerId: string, options: { answerId: EntryId }): Promise<LastAssistantAnswer | undefined>;
  /** Worker 会话的上下文压缩设置（创建会话时写入 Agent 配置） */
  compaction(): CompactionSettings | undefined;
  /** 记录刚提交的输入的来源（供当前轮次判断是否来自其他 Bot） */
  trackSubmissionOrigin(submissionId: string, peerOrigin?: { botId: string; name: string }): void;
  /** 可选：由 bot-core 注入，将 Worker 通知送入 Bot 的持久调度队列。 */
  enqueueWorkerReport?: WorkerReportEnqueue;
  logger: Logger;
}

export async function registerWorkerMeta(
  tx: Tx,
  meta: {
    conversationId: string;
    anchorTaskId: string;
    title?: string;
    cwd?: string;
    createdAt?: string;
  },
): Promise<void> {
  const draft = await tx.doc(WorkerIndexDoc);
  const workers = (draft.workers ?? {}) as Record<string, JsonValue>;
  const existing = parseWorkerMeta(workers[meta.conversationId]) ?? undefined;
  const now = new Date().toISOString();
  workers[meta.conversationId] = {
    ...(existing ?? {}),
    conversationId: meta.conversationId,
    title: meta.title ?? existing?.title ?? "Worker",
    anchorTaskId: meta.anchorTaskId,
    createdAt: meta.createdAt ?? existing?.createdAt ?? now,
    updatedAt: now,
    ...(meta.cwd ?? existing?.cwd ? { cwd: meta.cwd ?? existing?.cwd } : {}),
  } as unknown as JsonValue;
  draft.workers = workers;
}

export async function updateWorkerMetaStatus(tx: Tx, conversationId: string, status: string): Promise<void> {
  const draft = await tx.doc(WorkerIndexDoc);
  const workers = (draft.workers ?? {}) as Record<string, JsonValue>;
  const existing = parseWorkerMeta(workers[conversationId]);
  if (!existing) return;
  workers[conversationId] = { ...existing, lastStatus: status, updatedAt: new Date().toISOString() } as unknown as JsonValue;
  draft.workers = workers;
}

const REPORT_FIELD_ALIASES: Record<string, string[]> = {
  summary: ["summary", "摘要", "总结"],
  issues: ["issues", "issue", "问题", "风险"],
  artifacts: ["artifacts", "artifact", "产物", "成果", "文件"],
  selfCheck: ["selfCheck", "self-check", "workerSelfCheck", "自检", "检查"],
  nextAction: ["nextAction", "next action", "下一步"],
};
/** 结构化字段（summary/issues/workerSelfCheck/nextAction）单字段长度上限。 */
const REPORT_MAX_FIELD = 2_000;
/** artifacts 路径列表长度上限；与其他字段共用同一截断口径。 */
const REPORT_MAX_ARTIFACTS = 360;
/** 通知里附带的完整回复长度上限；超过时截断并注明去 Worker 会话查原文。 */
const REPORT_MAX_FULL_TEXT = 12_000;
const ALL_REPORT_FIELD_KEYS = new Set(
  Object.values(REPORT_FIELD_ALIASES).flat().map((name) => name.trim().toLowerCase()),
);

/** 去掉行首 markdown 装饰：引用 >、标题 #、列表符号、序号 1. 或 1) 或 1、（可叠加）。 */
function stripLineLead(line: string): string {
  let out = line.trim();
  for (;;) {
    const next = out
      .replace(/^>+\s*/, "")
      .replace(/^#{1,6}\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)、]\s*/, "")
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

/** 归一化字段名：去行首装饰与首尾加粗/下划线标记，转小写。 */
function normalizeFieldKey(raw: string): string {
  let out = stripLineLead(raw);
  for (;;) {
    const next = out.replace(/^[*_]+/, "").replace(/[*_]+$/, "").trim();
    if (next === out) break;
    out = next;
  }
  return out.toLowerCase();
}

/** 只有标题没有正文的行：ATX 标题（`## 标题`）或整行只有一个加粗/下划线词（`**根因**`）。 */
function isHeadingOnly(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^(?:>\s*)*#{1,6}\s+\S/.test(trimmed)) return true;
  const core = trimmed.replace(/^(?:>\s*)+/, "");
  return /^(?:\*\*|__)[^*_]+(?:\*\*|__)[:：]?$/.test(core);
}

/** 去掉字段值首尾空行（保留段落之间的一个空行）。 */
function trimBlankLines(values: string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (value === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(value);
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

type ReportFieldMatch = {
  value: string;
  /** 构成该字段值的原文行号（含字段名所在行），只有整块未被截断时才可用于去重 */
  lines: Set<number>;
  /** 原文行是否没有会丢失的 markdown 行首装饰（仅行首装饰被去掉的 fallback 才不参与去重） */
  plain: boolean;
};

function reportFieldMatch(text: string, names: string[]): ReportFieldMatch | undefined {
  const wanted = new Set(names.map((name) => name.trim().toLowerCase()));
  let collecting = false;
  let fieldLine = -1;
  let plain = true;
  const values: string[] = [];
  const lines = new Set<number>();
  const rawLines = text.split(/\r?\n/);
  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index]!;
    const line = rawLine.trim();
    if (!line) {
      if (collecting) values.push("");
      continue;
    }
    const separator = line.search(/[:：]/);
    const key = separator >= 0 ? normalizeFieldKey(line.slice(0, separator)) : normalizeFieldKey(line);
    // 字段名可带 markdown 装饰：`**摘要**：...`、`## 摘要`、`1) 摘要：...`
    if (wanted.has(key) && (separator >= 0 || isHeadingOnly(line))) {
      collecting = true;
      values.length = 0;
      lines.clear();
      fieldLine = index;
      plain = true;
      const value = separator >= 0 ? line.slice(separator + 1).trim() : "";
      if (value) values.push(value);
      continue;
    }
    if (collecting) {
      // 命中其他已知字段或新的 markdown 标题 → 当前字段结束
      if (isHeadingOnly(line) || (separator >= 0 && ALL_REPORT_FIELD_KEYS.has(key))) break;
      values.push(line);
      lines.add(index);
    }
  }
  const trimmed = trimBlankLines(values);
  if (trimmed.length === 0) return undefined;
  if (fieldLine >= 0) lines.add(fieldLine);
  return { value: trimmed.join("\n"), lines, plain };
}

function reportField(text: string, names: string[]): string | undefined {
  return reportFieldMatch(text, names)?.value;
}

/** 摘要兜底：取第一段正文（跳过标题行、空行与列表符号），保留段内换行。 */
function fallbackSummaryMatch(source: string): ReportFieldMatch | undefined {
  const rawLines = source.split(/\r?\n/);
  const picked: string[] = [];
  const pickedLines = new Set<number>();
  let plain = true;
  let started = false;
  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index]!;
    const line = rawLine.trim();
    if (!started) {
      if (!line || isHeadingOnly(line)) continue;
      started = true;
    } else if (!line || isHeadingOnly(line)) {
      break;
    }
    const stripped = stripLineLead(line);
    if (stripped !== line) plain = false;
    picked.push(stripped);
    pickedLines.add(index);
  }
  const paragraph = picked.join("\n").trim();
  if (paragraph) return { value: paragraph, lines: pickedLines, plain };
  // 整篇只有标题/空行时退回第一个非空行的标题文字
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index]!.trim();
    if (line) return { value: normalizeFieldKey(line) || line, lines: new Set([index]), plain: false };
  }
  return undefined;
}

function fallbackSummary(source: string): string | undefined {
  return fallbackSummaryMatch(source)?.value;
}

/**
 * 报告各处统一的截断口径：未超上限原样返回；超出时在上限内取最后一段的边界截断
 * （换行 → 句末标点 → 逗号/分号 → 空白，边界太靠前则退到下一级，都没有才硬截），
 * 追加省略号与去向说明，避免把一句话或一个路径截成半截。
 */
function clipReportText(text: string, max: number, note: string): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const minKeep = Math.floor(max / 3);
  let cut = max;
  for (const marks of ["\n", "。！？!?…", "，,;；", " \t"]) {
    let index = -1;
    for (let i = head.length - 1; i >= minKeep; i -= 1) {
      if (marks.includes(head[i]!)) {
        index = i + 1;
        break;
      }
    }
    if (index > 0) {
      cut = index;
      break;
    }
  }
  const kept = head.slice(0, cut).replace(/\s+$/, "") || head;
  return `${kept}…${note}`;
}

function artifactPaths(text: string): string | undefined {
  const field = reportField(text, REPORT_FIELD_ALIASES.artifacts);
  if (field) return field;
  const paths = text.match(/`[^`]+`|[A-Za-z]:[\\/][^\s)\],;]+|(?:files|dist|docs|src)[\\/][^\s)\],;]+/g);
  return paths?.filter((value, index, all) => all.indexOf(value) === index).join(", ");
}

export function buildReportText(input: {
  title: string;
  workerId: string;
  status: string;
  reason?: string;
  detail?: string;
  answer?: LastAssistantAnswer;
}): string {
  const source = input.answer?.text?.trim() ?? "";
  const structuredStatus = input.status === "done" ? "done" : input.status === "truncated" ? "partial" : input.status === "missing" ? "failed" : input.status === "blocked" ? "blocked" : "failed";
  const fieldNote = `（超过 ${REPORT_MAX_FIELD} 字符已截断，完整内容见回复全文或 Worker 会话 ${input.workerId} 的回复）`;
  const clipField = (value: string | undefined) => (value === undefined ? undefined : clipReportText(value, REPORT_MAX_FIELD, fieldNote));
  const summaryField = reportFieldMatch(source, REPORT_FIELD_ALIASES.summary);
  const summaryFallback = summaryField ? undefined : fallbackSummaryMatch(source);
  const summaryRaw = summaryField?.value ?? summaryFallback?.value;
  const summary = clipField(summaryRaw);
  const issuesField = reportFieldMatch(source, REPORT_FIELD_ALIASES.issues);
  const issuesRaw = issuesField?.value ?? (input.status === "done" ? undefined : `${input.reason ?? "unanswered"}${input.detail ? `: ${input.detail}` : ""}`);
  const issues = clipField(issuesRaw);
  const artifactsField = reportFieldMatch(source, REPORT_FIELD_ALIASES.artifacts);
  const rawArtifacts = artifactsField?.value ?? artifactPaths(source);
  const artifacts = rawArtifacts === undefined
    ? undefined
    : clipReportText(rawArtifacts, REPORT_MAX_ARTIFACTS, `（超过 ${REPORT_MAX_ARTIFACTS} 字符已截断，完整清单见回复全文或 Worker 会话 ${input.workerId} 的回复）`);
  const selfCheckField = reportFieldMatch(source, REPORT_FIELD_ALIASES.selfCheck);
  const selfCheckRaw = selfCheckField?.value;
  const selfCheck = clipField(selfCheckRaw);
  const nextActionField = reportFieldMatch(source, REPORT_FIELD_ALIASES.nextAction);
  const nextActionRaw = nextActionField?.value;
  const nextAction = clipField(nextActionRaw);
  const header = [
    `worker: ${input.title} (session ${input.workerId})`,
    `status: ${structuredStatus}`,
    `summary: ${summary ?? (input.status === "done" ? "Worker completed without a summary." : "Worker result unavailable.")}`,
    `issues: ${issues ?? "none reported"}`,
    `artifacts: ${artifacts ?? "none reported"}`,
    `workerSelfCheck: ${selfCheck ?? "not reported"}`,
    `nextAction: ${nextAction ?? (input.status === "done" ? "Bot should inspect artifacts and validate the result." : "Bot should inspect the Worker transcript and decide whether to retry or continue.")}`,
  ].join("\n");
  if (!source) return header;
  // 摘要已覆盖整段回复时不再重复附原文（比较前去掉字段行自己的字段名前缀）
  const flatten = (value: string) => value.replace(/\s+/g, " ").trim();
  const sourceBody = source
    .split(/\r?\n/)
    .map((line) => {
      const separator = line.search(/[:：]/);
      if (separator < 0) return line;
      return ALL_REPORT_FIELD_KEYS.has(normalizeFieldKey(line.slice(0, separator))) ? line.slice(separator + 1) : line;
    })
    .join("\n");
  if (summary !== undefined && flatten(summary) === flatten(sourceBody)) return header;
  // 仅当头部字段完整（未截断）且正是从这些原文行提取时，才省略这些同源行；其他正文与有意重复原样保留。
  const covered = new Set<number>();
  const cover = (match: ReportFieldMatch | undefined, raw: string | undefined, final: string | undefined) => {
    if (!match || !match.plain || raw === undefined || final !== raw) return;
    for (const line of match.lines) covered.add(line);
  };
  cover(summaryField ?? summaryFallback, summaryRaw, summary);
  cover(issuesField, issuesField?.value, issues);
  cover(artifactsField, artifactsField?.value, artifacts);
  cover(selfCheckField, selfCheckRaw, selfCheck);
  cover(nextActionField, nextActionRaw, nextAction);
  const remaining = source
    .split(/\r?\n/)
    .filter((_, index) => !covered.has(index))
    .join("\n")
    .trim();
  if (!remaining) return header;
  const fullText = clipReportText(remaining, REPORT_MAX_FULL_TEXT, `\n（回复超过 ${REPORT_MAX_FULL_TEXT} 字符已截断，完整原文见会话 ${input.workerId} 的回复）`);
  return `${header}\n\n回复全文:\n${fullText}`;
}

export function createWorkerAnchorTask(host: WorkerAnchorHost) {
  return defineTask<WorkerAnchorInput, WorkerAnchorState, WorkerAnchorResult>({
    name: WORKER_ANCHOR_NAME,
    version: 1,
    initial: () => ({ phase: "spawn" }),
    phases: {
      spawn: async (task, runtime, ctx) => {
        const input = task.input;
        if (input.conversationId) {
          await runtime.commit(async (tx) => {
            await registerWorkerMeta(tx, {
              conversationId: input.conversationId!,
              anchorTaskId: String(runtime.taskId),
              title: input.title,
            });
            return { status: "running", checkpoint: { phase: "launch", workerId: input.conversationId! } };
          }, ctx);
          return;
        }
        const selection = host.resolveSelection(
          runtime.registry,
          input.workerExtensions ?? [],
          input.workerTools ?? [],
        );
        const compaction = host.compaction();
        const agentChange: AgentChange = {
          model: input.model ?? null,
          thinkingLevel: (input.thinking ?? "low") as ModelThinkingLevel,
          extensions: selection.extensions,
          tools: selection.tools,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(compaction ? { compaction } : {}),
        };
        await runtime.commit(async (tx) => {
          const conv = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
          await configure(tx, conv.id, agentChange);
          const workerId = String(conv.id);
          await registerWorkerMeta(tx, {
            conversationId: workerId,
            anchorTaskId: String(runtime.taskId),
            title: input.title,
            cwd: input.cwd,
            createdAt: new Date().toISOString(),
          });
          return { status: "running", checkpoint: { phase: "launch", workerId } };
        }, ctx);
      },

      launch: async (task, runtime, ctx) => {
        const workerId = task.state.checkpoint.workerId;
        const convIdNum = Number(workerId);
        if (!Number.isFinite(convIdNum)) throw new Error(`invalid worker conversation id: ${workerId}`);
        const handle = await runtime.conversation(convIdNum as unknown as ConversationId, ctx);
        if (!handle) throw new Error(`worker conversation missing: ${workerId}`);
        const requestId = task.input.requestId ?? `worker:${task.id}`;
        await handle.submit(
          {
            type: "input",
            content: task.input.message,
            requestId,
            notify: { taskId: runtime.taskId, key: "answered" },
          },
          ctx,
        );
        await runtime.commit(
          () => ({
            status: "sleeping" as const,
            signals: [SubmissionSettled.key("answered")],
            checkpoint: { phase: "report" as const, workerId },
          }),
          ctx,
        );
      },

      report: async (task, runtime, ctx) => {
        const workerId = task.state.checkpoint.workerId;
        const sig = await runtime.readSignal(SubmissionSettled, "answered", ctx);
        let status = "missing";
        let reason: string | undefined;
        let detail: string | undefined;
        if (sig?.kind === "value") {
          status = sig.value.status;
          if (sig.value.status === "unanswered") {
            reason = sig.value.reason;
            const d = sig.value.detail;
            detail = d === undefined ? undefined : typeof d === "string" ? d : JSON.stringify(d);
          }
        }
        // 以本次提交的结算条目为准，不把前后轮回复当成本轮结果。
        const answerId = sig?.kind === "value" && sig.value.status === "done" ? sig.value.answer : undefined;
        const answer = answerId === undefined ? undefined : await host.lastAssistantText(workerId, { answerId }).catch(() => undefined);
        const effectiveStatus = status === "done" && answer?.truncated ? "truncated" : status;
        const report = buildReportText({ title: task.input.title, workerId, status: effectiveStatus, reason, detail, answer });
        if (effectiveStatus !== "done") {
          host.logger.warn("worker anchor reported failure", {
            workerId,
            title: task.input.title,
            status: effectiveStatus,
            reason,
            detail,
          });
        }
        // 直接 submit 路径不走 submitInput：在这里统一加内部输入来源标记，仅影响模型内容。
        const origin = task.input.peerOrigin;
        const baseLabel = effectiveStatus === "done" ? `Worker 回复 · 标题 ${task.input.title}` : `Worker 执行结果 · status=${effectiveStatus} · 标题 ${task.input.title}`;
        const label = origin ? `${baseLabel} · 原请求来自 ${origin.name}` : baseLabel;
        const text = withInternalEventMarker(label, report);
        const requestId = `worker-report:${task.id}`;
        // 优先级只看结构化字段（summary/issues 等），不让回复全文正文里的词误判为求助/验收
        const reportHeader = report.split("\n\n回复全文:\n")[0];
        const normalized = `${effectiveStatus} ${reason ?? ""} ${reportHeader}`.toLowerCase();
        const priority = effectiveStatus === "blocked" || /help|block|risk|阻塞|求助|风险/.test(normalized)
          ? "urgent" as const
          : /accept|deliver|验收|交付/.test(normalized)
            ? "acceptance" as const
            : "worker" as const;
        const type = priority === "urgent" ? "worker_help" as const : priority === "acceptance" ? "worker_acceptance" as const : "worker_report" as const;
        if (host.enqueueWorkerReport) {
          await host.enqueueWorkerReport({ requestId, type, priority, text, wake: label, peerOrigin: origin });
        } else {
          const bot = await runtime.conversation(runtime.conversationId, ctx);
          if (bot) {
            const submission = await bot.submit(
              {
                type: "input",
                content: text,
                requestId,
                onAbort: "keep",
                entry: {
                  kind: InternalInputEntry.kind,
                  data: {
                    from: "worker",
                    workerId,
                    title: task.input.title,
                    status: reason ? `${effectiveStatus}:${reason}` : effectiveStatus,
                    ...(origin ? { peerOrigin: origin } : {}),
                    time: Date.now(),
                  },
                },
              },
              ctx,
            );
            host.trackSubmissionOrigin(String(submission.id), origin);
          }
        }
        await runtime.commit(async (tx) => {
          await updateWorkerMetaStatus(tx, workerId, effectiveStatus === "done" ? "completed" : "failed");
          return {
            status: "terminal",
            outcome: { status: "completed", result: { workerId, status: reason ? `${effectiveStatus}:${reason}` : effectiveStatus } },
          };
        }, ctx);
      },
    },
    abort: async (task, runtime, ctx) => {
      const checkpoint = task.state.checkpoint as Partial<WorkerAnchorState>;
      const workerId = (checkpoint as { workerId?: string }).workerId;
      if (workerId && Number.isFinite(Number(workerId))) {
        const handle = await runtime
          .conversation(Number(workerId) as unknown as ConversationId, ctx)
          .catch(() => undefined);
        await handle?.abort(ctx).catch(() => undefined);
      }
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted", result: workerId ? { workerId, status: "aborted" } : undefined } }),
        ctx,
      );
    },
  });
}

export interface LastAssistantAnswer {
  text: string;
  truncated: boolean;
}

/**
 * 读取 Worker 最后一条 assistant 文本（供 host 实现参考）。
 * 默认返回全文，不按字符数截断（完成通知需要 Worker 最终回复全文）；
 * 只需要摘要的调用方可传 `maxChars` 主动截断。
 * `truncated` 只表示模型自身输出达到单次输出上限（stopReason=length），与字符截断无关。
 */
export async function readLastAssistantText(
  conv: Conversation | undefined,
  ctx: import("@earendil-works/chord/context").Context,
  options?: { maxChars?: number; answerId?: EntryId },
): Promise<LastAssistantAnswer | undefined> {
  if (!conv) return undefined;
  try {
    const answerId = options?.answerId;
    const page = answerId === undefined
      ? await conv.entries({ order: "descending" }, 60, undefined, ctx)
      : await conv.entries({ minEntryId: answerId, maxEntryId: answerId }, 1, undefined, ctx);
    for (const entry of page.items) {
      if (entry.kind !== ENTRY_KIND.assistant) continue;
      const msg = firstModelMessage(entry);
      if (!msg) continue;
      const stopReason = msg.stopReason ?? "stop";
      if (stopReason !== "stop" && stopReason !== "length") continue;
      const raw = extractText(msg.content).trim();
      const text = NO_OUTPUT_MARKERS.includes(raw) ? "" : raw;
      if (!text && stopReason !== "length") return undefined;
      const maxChars = options?.maxChars;
      const clipped =
        typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0
          ? clipReportText(text, maxChars, "")
          : text;
      return { text: clipped, truncated: stopReason === "length" };
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

export type { TaskRuntime, TaskId };
