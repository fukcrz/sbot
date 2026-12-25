/** 逐请求用量采集（fetch 边界）与聚合查询，见 docs/用量统计.md。 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Models } from "@earendil-works/pi-ai/models";
import type { UsageBucket, UsageModelRow, UsageRange, UsageSource, UsageSourceFilter, UsageSummary } from "@sbot/protocol";

export interface UsageNumbers {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsageRecord {
  id: string;
  kind: "generation" | "compaction";
  provider: string;
  model: string;
  sessionId?: string;
  conversationId?: string;
  sentAt: string;
  endedAt?: string;
  httpStatus?: number;
  status: "pending" | "completed" | "error" | "aborted";
  usage?: UsageNumbers;
  unknown: boolean;
  error?: string;
}

type UsageLine =
  | ({ t: "req" } & Partial<UsageRecord> & { id: string })
  | ({ t: "res"; id: string } & Partial<UsageRecord>);

export class UsageStore {
  private records = new Map<string, UsageRecord>();
  private loaded = false;

  constructor(
    private readonly filePath: string,
    private readonly resolveConversationId?: (sessionId: string) => string | undefined,
    private readonly resolveSourceByConversation?: (conversationId: string) => Promise<UsageSource | undefined>,
  ) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  load(): void {
    this.records.clear();
    let text = "";
    try {
      text = fs.readFileSync(this.filePath, "utf8");
    } catch {
      this.loaded = true;
      return;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let parsed: UsageLine;
      try {
        parsed = JSON.parse(line) as UsageLine;
      } catch {
        continue;
      }
      if (!parsed || typeof parsed.id !== "string") continue;
      if (parsed.t === "req") {
        const { t: _t, ...rest } = parsed;
        this.records.set(parsed.id, { ...(rest as UsageRecord) });
      } else if (parsed.t === "res") {
        const current = this.records.get(parsed.id);
        if (current) {
          const { t: _t, id: _id, ...patch } = parsed;
          this.records.set(parsed.id, { ...current, ...patch });
        }
      }
    }
    this.loaded = true;
  }

  private ensureLoaded(): void {
    if (!this.loaded) this.load();
  }

  private appendLine(line: UsageLine): void {
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(line) + "\n", "utf8");
    } catch {
      /* 统计写入失败不应影响模型请求 */
    }
  }

  /** 以真实 fetch 调用为“已发出”边界创建记录；此刻用量未知。 */
  createPending(input: {
    kind: "generation" | "compaction";
    provider: string;
    model: string;
    sessionId?: string;
  }): UsageRecord {
    this.ensureLoaded();
    const record: UsageRecord = {
      id: crypto.randomUUID(),
      kind: input.kind,
      provider: input.provider,
      model: input.model,
      sessionId: input.sessionId,
      conversationId: input.sessionId ? this.resolveConversationId?.(input.sessionId) : undefined,
      sentAt: new Date().toISOString(),
      status: "pending",
      unknown: true,
    };
    this.records.set(record.id, record);
    this.appendLine({ t: "req", ...record });
    return record;
  }

  finalize(
    id: string,
    patch: {
      status: UsageRecord["status"];
      endedAt?: string;
      httpStatus?: number;
      usage?: UsageNumbers;
      error?: string;
    },
  ): void {
    this.ensureLoaded();
    const current = this.records.get(id);
    if (!current) return;
    const usageKnown = patch.usage ? !allZero(patch.usage) : false;
    const next: UsageRecord = {
      ...current,
      ...patch,
      conversationId:
        current.conversationId ?? (current.sessionId ? this.resolveConversationId?.(current.sessionId) : undefined),
      unknown: !usageKnown,
    };
    this.records.set(id, next);
    this.appendLine({
      t: "res",
      id,
      status: next.status,
      endedAt: next.endedAt,
      httpStatus: next.httpStatus,
      usage: next.usage,
      unknown: next.unknown,
      error: next.error,
    });
  }

  async query(range: UsageRange, now: Date = new Date(), source: UsageSourceFilter = "all", provider = ""): Promise<UsageSummary> {
    this.ensureLoaded();
    const sourceCache = new Map<string, UsageSource | undefined>();
    const sourceOf = async (rec: UsageRecord): Promise<UsageSource | undefined> => {
      if (!rec.conversationId || !this.resolveSourceByConversation) return undefined;
      if (sourceCache.has(rec.conversationId)) return sourceCache.get(rec.conversationId);
      const value = await this.resolveSourceByConversation(rec.conversationId);
      sourceCache.set(rec.conversationId, value);
      return value;
    };
    const inRange: Array<{ rec: UsageRecord; origin: UsageSource | undefined }> = [];
    for (const rec of this.records.values()) {
      const origin = await sourceOf(rec);
      if (source !== "all" && origin !== source) continue;
      inRange.push({ rec, origin });
    }
    const { start, end, buckets } = rangeWindow(range, now, inRange.map((item) => item.rec));
    const providerSet = new Set<string>();
    const bucketIndex = new Map<string, number>();
    buckets.forEach((b, i) => bucketIndex.set(b.key, i));
    const series: UsageBucket[] = buckets.map((b) => ({
      label: b.label,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    }));
    const models = new Map<string, UsageModelRow>();
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, unknownRequests: 0, unknownSourceRequests: 0, requests: 0 };

    for (const { rec, origin } of inRange) {
      const sent = Date.parse(rec.sentAt);
      if (!Number.isFinite(sent)) continue;
      if (sent < start.getTime() || sent >= end.getTime()) continue;
      providerSet.add(rec.provider);
      if (provider && rec.provider !== provider) continue;
      totals.requests += 1;
      if (!origin) totals.unknownSourceRequests += 1;
      const known = !!rec.usage && !allZero(rec.usage);
      if (!known || rec.unknown) totals.unknownRequests += 1;
      const input = known ? rec.usage!.input ?? 0 : 0;
      const output = known ? rec.usage!.output ?? 0 : 0;
      const cacheRead = known ? rec.usage!.cacheRead ?? 0 : 0;
      const cacheWrite = known ? rec.usage!.cacheWrite ?? 0 : 0;
      totals.input += input;
      totals.output += output;
      totals.cacheRead += cacheRead;
      totals.cacheWrite += cacheWrite;

      const idx = bucketIndex.get(bucketKeyFor(rec.sentAt, range));
      if (idx !== undefined) {
        series[idx].input += input;
        series[idx].output += output;
        series[idx].cacheRead += cacheRead;
        series[idx].cacheWrite += cacheWrite;
      }

      const modelKey = `${rec.provider}/${rec.model}`;
      const row = models.get(modelKey) ?? {
        provider: rec.provider,
        model: rec.model,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        requests: 0,
      };
      row.input += input;
      row.output += output;
      row.cacheRead += cacheRead;
      row.cacheWrite += cacheWrite;
      row.requests += 1;
      models.set(modelKey, row);
    }

    if (provider) providerSet.add(provider);
    return {
      range,
      source,
      provider,
      input: totals.input,
      output: totals.output,
      cacheRead: totals.cacheRead,
      cacheWrite: totals.cacheWrite,
      unknownRequests: totals.unknownRequests,
      unknownSourceRequests: totals.unknownSourceRequests,
      requests: totals.requests,
      series,
      models: [...models.values()].sort((a, b) => modelTotal(b) - modelTotal(a)),
      providers: [...providerSet].sort((a, b) => a.localeCompare(b)),
    };
  }
}

function modelTotal(row: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return row.input + row.output + row.cacheRead + row.cacheWrite;
}

function allZero(usage: UsageNumbers): boolean {
  return (
    (usage.input ?? 0) === 0 &&
    (usage.output ?? 0) === 0 &&
    (usage.cacheRead ?? 0) === 0 &&
    (usage.cacheWrite ?? 0) === 0
  );
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dayLabel = (d: Date) => `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const monthKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
const hourKey = (d: Date) => `${dayKey(d)}T${pad2(d.getHours())}`;

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

function startOfWeek(d: Date): Date {
  const day = (d.getDay() + 6) % 7; // Monday = 0
  return addDays(startOfDay(d), -day);
}

type UsageBucketKey = { key: string; label: string };

function hourBuckets(start: Date): UsageBucketKey[] {
  const buckets: UsageBucketKey[] = [];
  for (let h = 0; h < 24; h++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate(), h);
    buckets.push({ key: hourKey(d), label: `${pad2(h)}:00` });
  }
  return buckets;
}

function dayBuckets(start: Date, end: Date): UsageBucketKey[] {
  const buckets: UsageBucketKey[] = [];
  for (let d = new Date(start); d < end; d = addDays(d, 1)) {
    buckets.push({ key: dayKey(d), label: dayLabel(d) });
  }
  return buckets;
}

function monthBuckets(start: Date, end: Date): UsageBucketKey[] {
  const buckets: UsageBucketKey[] = [];
  for (let d = new Date(start); d < end; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    buckets.push({ key: monthKey(d), label: monthKey(d) });
  }
  return buckets;
}

/** 每个区间的统计窗口 [start, end) 与分桶；all 的起点取最早一条记录所在月份 */
function rangeWindow(
  range: UsageRange,
  now: Date,
  records: Iterable<UsageRecord>,
): { start: Date; end: Date; buckets: UsageBucketKey[] } {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  if (range === "today" || range === "yesterday") {
    const start = range === "today" ? today : addDays(today, -1);
    const end = range === "today" ? tomorrow : today;
    return { start, end, buckets: hourBuckets(start) };
  }
  if (range === "week" || range === "lastWeek") {
    const monday = startOfWeek(now);
    const start = range === "week" ? monday : addDays(monday, -7);
    const end = addDays(start, 7);
    return { start, end, buckets: dayBuckets(start, end) };
  }
  if (range === "month" || range === "lastMonth") {
    const firstThis = new Date(now.getFullYear(), now.getMonth(), 1);
    const firstNext = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const start = range === "month" ? firstThis : new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = range === "month" ? firstNext : firstThis;
    return { start, end, buckets: dayBuckets(start, end) };
  }
  // all：从最早记录月份到当前月份
  let earliest: Date | null = null;
  for (const rec of records) {
    const t = Date.parse(rec.sentAt);
    if (!Number.isFinite(t)) continue;
    if (!earliest || t < earliest.getTime()) earliest = new Date(t);
  }
  const start = earliest
    ? new Date(earliest.getFullYear(), earliest.getMonth(), 1)
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { start, end, buckets: monthBuckets(start, end) };
}

/** 记录时间戳 → 该区间内的分桶 key */
const BUCKET_KEY_OF: Record<UsageRange, (d: Date) => string> = {
  today: hourKey,
  yesterday: hourKey,
  week: dayKey,
  lastWeek: dayKey,
  month: dayKey,
  lastMonth: dayKey,
  all: monthKey,
};

function bucketKeyFor(iso: string, range: UsageRange): string {
  return BUCKET_KEY_OF[range](new Date(iso));
}

function stripBotPrefix(provider: string, botId: string): string {
  return provider.startsWith(`${botId}:`) ? provider.slice(botId.length + 1) : provider;
}

interface InvocationState {
  kind: "generation" | "compaction";
  provider: string;
  model: string;
  sessionId?: string;
  fetches: string[];
}

function toUsageNumbers(usage: unknown): UsageNumbers | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Record<string, unknown>;
  return {
    input: Number(u.input ?? 0) || 0,
    output: Number(u.output ?? 0) || 0,
    cacheRead: Number(u.cacheRead ?? 0) || 0,
    cacheWrite: Number(u.cacheWrite ?? 0) || 0,
  };
}

/**
 * 包装 pi-ai Models：拦截 streamSimple（生成/重试）与 completeSimple（压缩），
 * 注入 options.fetch，以真实 fetch 调用为“已发出”边界记录用量。不 clone/读 body。
 */
export interface StreamTap {
  /** 已缓存的 sessionId → conversationId 映射 */
  getConversationBySession?: (sessionId: string) => string | undefined;
  /** 解析 sessionId 所属会话（ProviderDoc 查询）；在事件被消费前等待完成 */
  resolveConversation?: (sessionId: string) => Promise<string | undefined>;
  /** 模型流式文本增量（text_delta 事件的 delta），只透传文本块，不改变原事件流 */
  onTextDelta?: (conversationId: string, delta: string) => void;
}

/**
 * 包一层事件迭代器：每条事件交给上游前先等待所属会话解析完成（仅首次等待），
 * 并把到达时的 conversationId 传给 onEvent；不改变事件、结果与流结束语义。
 */
function tapStreamEvents<T extends object>(
  stream: T,
  ready: Promise<string | undefined>,
  onEvent: (conversationId: string, event: unknown) => void,
): T {
  return new Proxy(stream, {
    get(target, prop, receiver) {
      if (prop === Symbol.asyncIterator) {
        return () => {
          const it = (target as { [Symbol.asyncIterator]: () => AsyncIterator<unknown> })[Symbol.asyncIterator]();
          return {
            next: async () => {
              const conversationId = await ready;
              const result = await it.next();
              if (!result.done && conversationId) {
                try {
                  onEvent(conversationId, result.value);
                } catch {
                  /* tap 失败不影响模型事件流 */
                }
              }
              return result;
            },
            return: it.return ? (...args: never[]) => it.return!(...args) : async () => ({ done: true, value: undefined }),
            throw: it.throw ? (...args: never[]) => it.throw!(...args) : async (error: unknown) => { throw error; },
            [Symbol.asyncIterator]() {
              return this;
            },
          };
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export function wrapModelsWithUsage(base: Models, store: UsageStore, botId: string, tap?: StreamTap): Models {
  const trackedFetch = (inv: InvocationState, prevFetch: unknown) => {
    return async (url: unknown, init: unknown) => {
      const record = store.createPending({
        kind: inv.kind,
        provider: stripBotPrefix(inv.provider, botId),
        model: inv.model,
        sessionId: inv.sessionId,
      });
      inv.fetches.push(record.id);
      const fetchImpl = (typeof prevFetch === "function" ? prevFetch : globalThis.fetch) as (
        u: unknown,
        i: unknown,
      ) => Promise<Response>;
      try {
        const res = await fetchImpl(url, init);
        store.finalize(record.id, { status: "pending", httpStatus: res.status });
        return res;
      } catch (err) {
        store.finalize(record.id, {
          status: "error",
          endedAt: new Date().toISOString(),
          error: String((err as Error)?.message ?? err),
        });
        throw err;
      }
    };
  };

  const finalizeInvocation = (inv: InvocationState, msg: unknown, err: unknown) => {
    const lastId = inv.fetches.at(-1);
    if (!lastId) return; // 未到 fetch：不产生记录
    const endedAt = new Date().toISOString();
    if (msg && typeof msg === "object") {
      const m = msg as { stopReason?: string; usage?: unknown; errorMessage?: string };
      const status = m.stopReason === "aborted" ? "aborted" : m.stopReason === "error" ? "error" : "completed";
      store.finalize(lastId, { status, endedAt, usage: toUsageNumbers(m.usage), error: m.errorMessage ?? undefined });
    } else {
      store.finalize(lastId, {
        status: "error",
        endedAt,
        error: String((err as Error)?.message ?? err ?? "unknown error"),
      });
    }
  };

  const proxyTarget = base as unknown as Record<string, unknown>;
  const proxy = new Proxy(proxyTarget, {
    get(t, prop, receiver) {
      if (prop === "streamSimple") {
        return (model: { provider: string; id: string }, context: unknown, options?: Record<string, unknown>) => {
          const inv: InvocationState = {
            kind: "generation",
            provider: String(model.provider ?? ""),
            model: String(model.id ?? ""),
            sessionId: typeof options?.sessionId === "string" ? options.sessionId : undefined,
            fetches: [],
          };
          const fetch = trackedFetch(inv, options?.fetch);
          const stream = (t.streamSimple as (...a: unknown[]) => { result(): Promise<unknown> })(model, context, {
            ...options,
            fetch,
          });
          void stream.result().then(
            (msg) => finalizeInvocation(inv, msg, null),
            (err) => finalizeInvocation(inv, null, err),
          );
          if (tap?.onTextDelta) {
            const sessionId = typeof options?.sessionId === "string" ? options.sessionId : undefined;
            const known = sessionId ? tap.getConversationBySession?.(sessionId) : undefined;
            const ready: Promise<string | undefined> = known
              ? Promise.resolve(known)
              : sessionId && tap.resolveConversation
                ? Promise.resolve(tap.resolveConversation(sessionId)).catch(() => undefined)
                : Promise.resolve(undefined);
            return tapStreamEvents(stream, ready, (conversationId, event) => {
              const e = event as { type?: string; delta?: unknown };
              if (e?.type === "text_delta" && typeof e.delta === "string" && e.delta !== "") {
                tap.onTextDelta!(conversationId, e.delta);
              }
            });
          }
          return stream;
        };
      }
      if (prop === "completeSimple") {
        return async (model: { provider: string; id: string }, context: unknown, options?: Record<string, unknown>) => {
          const inv: InvocationState = {
            kind: "compaction",
            provider: String(model.provider ?? ""),
            model: String(model.id ?? ""),
            sessionId: typeof options?.sessionId === "string" ? options.sessionId : undefined,
            fetches: [],
          };
          const fetch = trackedFetch(inv, options?.fetch);
          try {
            const msg = await (t.completeSimple as (...a: unknown[]) => Promise<unknown>)(model, context, {
              ...options,
              fetch,
            });
            finalizeInvocation(inv, msg, null);
            return msg;
          } catch (err) {
            finalizeInvocation(inv, null, err);
            throw err;
          }
        };
      }
      const value = Reflect.get(t, prop, receiver === proxy ? t : receiver);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(t) : value;
    },
  });
  return proxy as unknown as Models;
}
