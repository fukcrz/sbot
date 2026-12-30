import fs from "node:fs";
import path from "node:path";
import type { Matter, MatterCreateInput, MatterEvent, MatterEventInput, MatterPatch, MatterState, MatterStatus } from "@sbot/protocol";
import { badRequest, errMessage, logJson, newId, notFound } from "../util.ts";
import type { Core } from "./types.ts";
import { writeJsonFile, readJsonFile } from "../util.ts";

const MATTER_STATUSES = ["active", "waiting_user", "delivered", "cancelled"] as const;
const MATTER_PRIORITIES = ["user", "urgent", "acceptance", "worker", "routine"] as const;
const MATTER_HANDLED_STATUSES = ["pending", "processing", "handled"] as const;
const MATTER_FIELDS = new Set(["id", "title", "goal", "goalRevision", "status", "createdAt", "updatedAt", "messageRefs", "workerRefs", "pendingDecision"]);

function assertOne<T extends readonly string[]>(value: string, values: T, name: string): asserts value is T[number] {
  if (!values.includes(value)) throw badRequest(`${name} 无效：${value}；可选值：${values.join(" / ")}`, "invalid_matter_state");
}

type RawObject = Record<string, unknown>;

/** 旧状态迁移：blocked 归入等你决定，reviewing/ready_to_deliver 归入进行中；未知值兜底进行中。 */
function normalizeMatterStatus(value: unknown): MatterStatus {
  if (value === "active" || value === "waiting_user" || value === "delivered" || value === "cancelled") return value;
  if (value === "blocked") return "waiting_user";
  if (value === "reviewing" || value === "ready_to_deliver") return "active";
  return "active";
}

const emptyRaw = (): RawObject => ({});
const emptyState = (): MatterState => ({ matters: [], events: [], nextSequence: 1 });

type RawMatterState = RawObject & { matters: RawObject[]; events: MatterEvent[]; nextSequence: number };

const isRawMatterState = (value: unknown): value is RawMatterState => {
  const state = value as RawObject | null;
  return (
    !!state &&
    typeof state === "object" &&
    !Array.isArray(state) &&
    Array.isArray(state.matters) &&
    Array.isArray(state.events) &&
    typeof state.nextSequence === "number"
  );
};

type StoredMatterState = {
  /** 保持旧文件顶层字段（含旧 deliverables）原样，只替换事项、事件与序号 */
  raw: RawObject;
  matters: Matter[];
  /** 保留旧事项上已不再解析的字段（如 deliverableRefs），写回文件时不丢失 */
  legacyByMatter: Map<string, RawObject>;
  events: MatterEvent[];
  nextSequence: number;
};

function normalizeMatter(raw: RawObject): { matter: Matter; legacy: RawObject } {
  const legacy: RawObject = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!MATTER_FIELDS.has(key)) legacy[key] = value;
  }
  const pendingDecision = typeof raw.pendingDecision === "string" ? { pendingDecision: raw.pendingDecision } : {};
  const matter: Matter = {
    id: typeof raw.id === "string" ? raw.id : "",
    title: typeof raw.title === "string" ? raw.title : "",
    goal: typeof raw.goal === "string" ? raw.goal : "",
    goalRevision: typeof raw.goalRevision === "number" ? raw.goalRevision : 1,
    status: normalizeMatterStatus(raw.status),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    messageRefs: Array.isArray(raw.messageRefs) ? raw.messageRefs.filter((item): item is string => typeof item === "string") : [],
    workerRefs: Array.isArray(raw.workerRefs) ? raw.workerRefs.filter((item): item is string => typeof item === "string") : [],
    ...pendingDecision,
  };
  return { matter, legacy };
}

export function createMatters(core: Core) {
  const fileOf = (botId: string) => path.join(core.botDirOf(botId), "matters.json");
  // 文件存在但不可用（解析失败或形状不对）：把原文件改名为 matters.json.corrupt.bak 留存，按空集合继续，
  // 避免事项接口 500 与调度回放反复重试。
  const backupCorrupt = (botId: string, file: string, error: unknown) => {
    const backup = `${file}.corrupt.bak`;
    try {
      if (fs.existsSync(backup)) fs.rmSync(file, { force: true });
      else fs.renameSync(file, backup);
    } catch {
      /* 备份失败也按空状态继续 */
    }
    logJson("warn", "core.matters_unreadable", { botId, file, backup, error: errMessage(error) });
  };
  const emptyStored = (): StoredMatterState => ({ raw: emptyRaw(), matters: [], legacyByMatter: new Map(), events: [], nextSequence: 1 });
  const readStored = (botId: string): StoredMatterState => {
    const file = fileOf(botId);
    try {
      const raw = readJsonFile<unknown>(file, undefined);
      if (raw === undefined) return emptyStored();
      if (!isRawMatterState(raw)) throw new Error("matters.json 内容不是有效的事项状态");
      const legacyByMatter = new Map<string, RawObject>();
      const matters: Matter[] = [];
      for (const item of raw.matters) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const normalized = normalizeMatter(item);
        matters.push(normalized.matter);
        legacyByMatter.set(normalized.matter.id, normalized.legacy);
      }
      return { raw, matters, legacyByMatter, events: raw.events, nextSequence: raw.nextSequence };
    } catch (error) {
      backupCorrupt(botId, file, error);
      return emptyStored();
    }
  };
  const saveStored = (botId: string, stored: StoredMatterState) => {
    const matters = stored.matters.map((matter) => ({ ...(stored.legacyByMatter.get(matter.id) ?? {}), ...matter }));
    writeJsonFile(fileOf(botId), { ...stored.raw, matters, events: stored.events, nextSequence: stored.nextSequence });
  };
  const matterOf = (state: StoredMatterState, id: string) => {
    const found = state.matters.find((item) => item.id === id);
    if (!found) throw notFound(`事项不存在：${id}`, "matter_not_found");
    return found;
  };
  return {
    listMatterState(botId: string): MatterState {
      const state = readStored(botId);
      return { ...emptyState(), matters: state.matters, events: state.events, nextSequence: state.nextSequence };
    },
    getMatter(botId: string, id: string): Matter { return matterOf(readStored(botId), id); },
    async createMatter(botId: string, input: MatterCreateInput): Promise<Matter> {
      return core.withDefsLock(async () => {
        const state = readStored(botId); const now = new Date().toISOString();
        const item: Matter = { id: newId("matter_"), title: input.title, goal: input.goal, goalRevision: 1, status: "active", createdAt: now, updatedAt: now, messageRefs: [...(input.messageRefs ?? [])], workerRefs: [...(input.workerRefs ?? [])] };
        state.matters.push(item); saveStored(botId, state); return item;
      });
    },
    async updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter> {
      return core.withDefsLock(async () => {
        const state = readStored(botId); const item = matterOf(state, id); const goalChanged = patch.goal !== undefined && patch.goal !== item.goal;
        if (patch.title !== undefined) item.title = patch.title;
        if (patch.goal !== undefined) item.goal = patch.goal;
        if (patch.status !== undefined) { assertOne(patch.status, MATTER_STATUSES, "事项状态"); item.status = patch.status; }
        if (patch.messageRefs) item.messageRefs = [...patch.messageRefs]; if (patch.workerRefs) item.workerRefs = [...patch.workerRefs];
        if (patch.pendingDecision !== undefined) item.pendingDecision = patch.pendingDecision === null ? undefined : patch.pendingDecision;
        if (goalChanged) item.goalRevision += 1;
        item.updatedAt = new Date().toISOString(); saveStored(botId, state); return item;
      });
    },
    async deleteMatter(botId: string, id: string): Promise<void> {
      await core.withDefsLock(async () => {
        const state = readStored(botId); matterOf(state, id);
        state.matters = state.matters.filter((matterItem) => matterItem.id !== id);
        state.legacyByMatter.delete(id);
        state.events = state.events.filter((event) => event.matterId !== id);
        saveStored(botId, state);
      });
    },
    listMatterEvents(botId: string, matterId?: string): MatterEvent[] { const items = readStored(botId).events; return matterId ? items.filter((e) => e.matterId === matterId) : items; },
    async appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent> {
      return core.withDefsLock(async () => {
        const state = readStored(botId); const existing = input.id ? state.events.find((e) => e.id === input.id) : undefined; if (existing) return existing;
        assertOne(input.priority, MATTER_PRIORITIES, "事件优先级");
        const event: MatterEvent = { id: input.id ?? newId("event_"), type: input.type, source: input.source, priority: input.priority, ...(input.matterId ? { matterId: input.matterId } : {}), sequence: state.nextSequence++, handledStatus: "pending" };
        state.events.push(event); saveStored(botId, state); return event;
      });
    },
    async updateMatterEvent(botId: string, id: string, handledStatus: MatterEvent["handledStatus"]): Promise<MatterEvent> {
      return core.withDefsLock(async () => {
        const state = readStored(botId); const event = state.events.find((e) => e.id === id); if (!event) throw notFound(`事件不存在：${id}`, "matter_event_not_found");
        assertOne(handledStatus, MATTER_HANDLED_STATUSES, "事件处理状态"); event.handledStatus = handledStatus; saveStored(botId, state); return event;
      });
    },
  };
}
