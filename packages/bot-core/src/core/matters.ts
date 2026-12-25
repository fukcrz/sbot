import fs from "node:fs";
import path from "node:path";
import type { Matter, MatterCreateInput, MatterDeliverable, MatterDeliverableInput, MatterEvent, MatterEventInput, MatterPatch, MatterState } from "@sbot/protocol";
import { badRequest, errMessage, logJson, newId, notFound } from "../util.ts";

const MATTER_STATUSES = ["active", "waiting_user", "blocked", "reviewing", "ready_to_deliver", "delivered", "cancelled"] as const;
const MATTER_PRIORITIES = ["user", "urgent", "acceptance", "worker", "routine"] as const;
const MATTER_HANDLED_STATUSES = ["pending", "processing", "handled"] as const;
const VALIDATION_STATUSES = ["pending", "passed", "rejected", "stale"] as const;
const DELIVERY_STATUSES = ["pending", "delivered"] as const;

function assertOne<T extends readonly string[]>(value: string, values: T, name: string): asserts value is T[number] {
  if (!values.includes(value)) throw badRequest(`${name} 无效：${value}；可选值：${values.join(" / ")}`, "invalid_matter_state");
}
import type { Core } from "./types.ts";
import { writeJsonFile, readJsonFile } from "../util.ts";

const emptyState = (): MatterState => ({ matters: [], events: [], deliverables: [], nextSequence: 1 });

const isMatterState = (value: unknown): value is MatterState => {
  const state = value as MatterState | null;
  return (
    !!state &&
    typeof state === "object" &&
    Array.isArray(state.matters) &&
    Array.isArray(state.events) &&
    Array.isArray(state.deliverables) &&
    typeof state.nextSequence === "number"
  );
};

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
  const read = (botId: string): MatterState => {
    const file = fileOf(botId);
    try {
      const state = readJsonFile<MatterState>(file, emptyState());
      if (isMatterState(state)) return state;
      throw new Error("matters.json 内容不是有效的事项状态");
    } catch (error) {
      backupCorrupt(botId, file, error);
      return emptyState();
    }
  };
  const save = (botId: string, state: MatterState) => writeJsonFile(fileOf(botId), state);
  const matter = (state: MatterState, id: string) => {
    const found = state.matters.find((item) => item.id === id);
    if (!found) throw notFound(`事项不存在：${id}`, "matter_not_found");
    return found;
  };
  return {
    listMatterState(botId: string): MatterState { return read(botId); },
    getMatter(botId: string, id: string): Matter { return matter(read(botId), id); },
    async createMatter(botId: string, input: MatterCreateInput): Promise<Matter> {
      return core.withDefsLock(async () => { const state = read(botId); const now = new Date().toISOString();
        const item: Matter = { id: newId("matter_"), title: input.title, goal: input.goal, goalRevision: 1, status: "active", createdAt: now, updatedAt: now, messageRefs: [...(input.messageRefs ?? [])], workerRefs: [...(input.workerRefs ?? [])], deliverableRefs: [] };
        state.matters.push(item); save(botId, state); return item; });
    },
    async updateMatter(botId: string, id: string, patch: MatterPatch): Promise<Matter> {
      return core.withDefsLock(async () => { const state = read(botId); const item = matter(state, id); const goalChanged = patch.goal !== undefined && patch.goal !== item.goal;
      if (patch.title !== undefined) item.title = patch.title;
      if (patch.goal !== undefined) item.goal = patch.goal;
      if (patch.status !== undefined) { assertOne(patch.status, MATTER_STATUSES, "事项状态"); item.status = patch.status; }
      if (patch.messageRefs) item.messageRefs = [...patch.messageRefs]; if (patch.workerRefs) item.workerRefs = [...patch.workerRefs];
      if (patch.pendingDecision !== undefined) item.pendingDecision = patch.pendingDecision === null ? undefined : patch.pendingDecision;
      if (goalChanged) { item.goalRevision += 1; for (const d of state.deliverables) if (d.goalRevision < item.goalRevision && item.deliverableRefs.includes(d.id)) d.validationStatus = "stale"; }
      item.updatedAt = new Date().toISOString(); save(botId, state); return item; });
    },
    async deleteMatter(botId: string, id: string): Promise<void> { await core.withDefsLock(async () => { const state = read(botId); const item = matter(state, id); const deliverableIds = new Set(item.deliverableRefs); state.matters = state.matters.filter((matterItem) => matterItem.id !== id); state.events = state.events.filter((event) => event.matterId !== id); state.deliverables = state.deliverables.filter((deliverable) => !deliverableIds.has(deliverable.id)); save(botId, state); }); },
    listMatterEvents(botId: string, matterId?: string): MatterEvent[] { const items = read(botId).events; return matterId ? items.filter((e) => e.matterId === matterId) : items; },
    async appendMatterEvent(botId: string, input: MatterEventInput): Promise<MatterEvent> { return core.withDefsLock(async () => { const state = read(botId); const existing = input.id ? state.events.find((e) => e.id === input.id) : undefined; if (existing) return existing; assertOne(input.priority, MATTER_PRIORITIES, "事件优先级"); const event: MatterEvent = { id: input.id ?? newId("event_"), type: input.type, source: input.source, priority: input.priority, ...(input.matterId ? { matterId: input.matterId } : {}), sequence: state.nextSequence++, handledStatus: "pending" }; state.events.push(event); save(botId, state); return event; }); },
    async updateMatterEvent(botId: string, id: string, handledStatus: MatterEvent["handledStatus"]): Promise<MatterEvent> { return core.withDefsLock(async () => { const state = read(botId); const event = state.events.find((e) => e.id === id); if (!event) throw notFound(`事件不存在：${id}`, "matter_event_not_found"); assertOne(handledStatus, MATTER_HANDLED_STATUSES, "事件处理状态"); event.handledStatus = handledStatus; save(botId, state); return event; }); },
    listDeliverables(botId: string, matterId?: string): MatterDeliverable[] { const state = read(botId); const ids = matterId ? matter(state, matterId).deliverableRefs : undefined; return state.deliverables.filter((d) => !ids || ids.includes(d.id)); },
    async addDeliverable(botId: string, matterId: string, input: MatterDeliverableInput): Promise<MatterDeliverable> { return core.withDefsLock(async () => { const state = read(botId); const item = matter(state, matterId); const goalRevision = input.goalRevision ?? item.goalRevision; if (goalRevision !== item.goalRevision) throw badRequest(`交付物目标版本 ${goalRevision} 已不是当前版本 ${item.goalRevision}`, "stale_goal_revision"); const d: MatterDeliverable = { id: newId("deliverable_"), path: input.path, summary: input.summary, ...(input.workerCheck !== undefined ? { workerCheck: input.workerCheck } : {}), validationStatus: "pending", deliveryStatus: "pending", goalRevision }; state.deliverables.push(d); item.deliverableRefs.push(d.id); item.updatedAt = new Date().toISOString(); save(botId, state); return d; }); },
    async updateDeliverable(botId: string, id: string, patch: Partial<Pick<MatterDeliverable, "path" | "summary" | "workerCheck" | "validationStatus" | "deliveryStatus">>): Promise<MatterDeliverable> { return core.withDefsLock(async () => { const state = read(botId); const d = state.deliverables.find((x) => x.id === id); if (!d) throw notFound(`交付物不存在：${id}`, "matter_deliverable_not_found"); if (patch.validationStatus !== undefined) assertOne(patch.validationStatus, VALIDATION_STATUSES, "验收状态"); if (patch.deliveryStatus !== undefined) assertOne(patch.deliveryStatus, DELIVERY_STATUSES, "交付状态"); Object.assign(d, patch); save(botId, state); return d; }); },
  };
}
