/**
 * Worker 物理删除：在 Harness 关闭后，按闭包清理 Durable 1.10.0 SQLite 行。
 * 依赖固定 1.10.0 表结构（见 docs/技术方案.md §7）。
 */
import { DatabaseSync } from "node:sqlite";

interface ConversationRow {
  id: number;
  owner_conversation_id: number | null;
  owner_task_id: number | null;
}
interface TaskRow {
  id: number;
  conversation_id: number;
  record: string;
}

export interface DeleteWorkerResult {
  conversationIds: number[];
  taskIds: number[];
  deletedEntries: number;
  deletedSubmissions: number;
  deletedDocuments: number;
  integrity: string;
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

function groupIds<T>(rows: T[], keyOf: (row: T) => number | null): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) continue;
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return map;
}

/** tasks.record 是 JSON，owner 字段指向拥有该任务的父任务 */
function taskOwnerOf(record: string): number | null {
  try {
    const parsed = JSON.parse(record) as { owner?: unknown };
    return typeof parsed.owner === "number" ? parsed.owner : null;
  } catch {
    return null;
  }
}

interface ClosureIndex {
  /** 拥有该会话的会话（owner_conversation_id） */
  convsByOwnerConv: Map<number, ConversationRow[]>;
  /** 拥有该会话的任务（owner_task_id） */
  convsByOwnerTask: Map<number, ConversationRow[]>;
  /** 该会话下的任务（conversation_id） */
  tasksByConv: Map<number, TaskRow[]>;
  /** 该任务拥有的子任务（record.owner） */
  tasksByOwner: Map<number, TaskRow[]>;
  /** 会话 → 拥有它的任务 */
  ownerTaskOfConv: Map<number, number>;
}

function buildClosureIndex(conversations: ConversationRow[], tasks: TaskRow[]): ClosureIndex {
  const ownerTaskOfConv = new Map<number, number>();
  for (const c of conversations) {
    if (c.owner_task_id != null) ownerTaskOfConv.set(c.id, c.owner_task_id);
  }
  return {
    convsByOwnerConv: groupIds(conversations, (c) => c.owner_conversation_id),
    convsByOwnerTask: groupIds(conversations, (c) => c.owner_task_id),
    tasksByConv: groupIds(tasks, (t) => t.conversation_id),
    tasksByOwner: groupIds(tasks, (t) => taskOwnerOf(t.record)),
    ownerTaskOfConv,
  };
}

/** 从 Worker 会话出发，按会话/任务所有权关系求要删除的闭包（BFS，每行只解析一次） */
function computeClosure(db: DatabaseSync, workerConversationId: number): { convIds: number[]; taskIds: number[] } {
  const conversations = db
    .prepare("SELECT id, owner_conversation_id, owner_task_id FROM conversations")
    .all() as unknown as ConversationRow[];
  const tasks = db.prepare("SELECT id, conversation_id, record FROM tasks").all() as unknown as TaskRow[];
  const index = buildClosureIndex(conversations, tasks);

  const convSet = new Set<number>([workerConversationId]);
  const taskSet = new Set<number>();
  const convQueue: number[] = [workerConversationId];
  const taskQueue: number[] = [];
  const addConv = (id: number) => {
    if (convSet.has(id)) return;
    convSet.add(id);
    convQueue.push(id);
  };
  const addTask = (id: number) => {
    if (taskSet.has(id)) return;
    taskSet.add(id);
    taskQueue.push(id);
  };

  let convCursor = 0;
  let taskCursor = 0;
  while (convCursor < convQueue.length || taskCursor < taskQueue.length) {
    while (convCursor < convQueue.length) {
      const convId = convQueue[convCursor++];
      const owningTask = index.ownerTaskOfConv.get(convId);
      if (owningTask != null) addTask(owningTask);
      for (const child of index.convsByOwnerConv.get(convId) ?? []) addConv(child.id);
      for (const task of index.tasksByConv.get(convId) ?? []) addTask(task.id);
    }
    while (taskCursor < taskQueue.length) {
      const taskId = taskQueue[taskCursor++];
      for (const child of index.convsByOwnerTask.get(taskId) ?? []) addConv(child.id);
      for (const owned of index.tasksByOwner.get(taskId) ?? []) addTask(owned.id);
    }
  }
  return { convIds: [...convSet], taskIds: [...taskSet] };
}

const EXPECTED_TABLES = [
  "conversations",
  "tasks",
  "entries",
  "submissions",
  "documents",
  "document_revisions",
  "record_ids",
];

function assertSchema(db: DatabaseSync): void {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as unknown as Array<{ name: string }>;
  const names = new Set(rows.map((row) => row.name));
  const missing = EXPECTED_TABLES.filter((table) => !names.has(table));
  if (missing.length > 0) {
    throw new Error(`runtime.sqlite 缺少表（pi-durable 1.10.0 表结构）：${missing.join(", ")}`);
  }
}

function readIntegrity(db: DatabaseSync): string {
  const rows = db.prepare("PRAGMA integrity_check").all() as unknown as Array<Record<string, string>>;
  return Object.values(rows[0] ?? { integrity_check: "unknown" })[0] ?? "unknown";
}

/**
 * 在单事务中删除 Worker 会话及其闭包（会话、entries、submissions、tasks、documents、document_revisions、record_ids）。
 * 不触碰 Bot 主会话、其他 Worker、session 级文档、durable_metadata 与 durable_schema。
 */
export function deleteWorkerRows(dbPath: string, workerConversationId: number): DeleteWorkerResult {
  const db = new DatabaseSync(dbPath);
  try {
    assertSchema(db);
    const exists = db
      .prepare("SELECT count(*) AS c FROM conversations WHERE id = ?")
      .all(workerConversationId) as unknown as Array<{ c: number }>;
    let result: DeleteWorkerResult = {
      conversationIds: [],
      taskIds: [],
      deletedEntries: 0,
      deletedSubmissions: 0,
      deletedDocuments: 0,
      integrity: "skipped",
    };
    if (!exists[0] || Number(exists[0].c) === 0) {
      result.integrity = readIntegrity(db);
      return result;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const closure = computeClosure(db, workerConversationId);
      const { convIds, taskIds } = closure;

      const docRows = db
        .prepare(
          `SELECT id FROM documents WHERE (scope_kind='conversation' AND owner_id IN (${placeholders(convIds.length)})) OR (scope_kind='task' AND owner_id IN (${placeholders(taskIds.length)}))`,
        )
        .all(...convIds, ...taskIds) as unknown as Array<{ id: number }>;
      const docIds = docRows.map((r) => r.id);
      const entryIds = (
        db
          .prepare(`SELECT id FROM entries WHERE conversation_id IN (${placeholders(convIds.length)})`)
          .all(...convIds) as unknown as Array<{ id: number }>
      ).map((r) => r.id);
      const submissionIds = (
        db
          .prepare(`SELECT id FROM submissions WHERE conversation_id IN (${placeholders(convIds.length)})`)
          .all(...convIds) as unknown as Array<{ id: number }>
      ).map((r) => r.id);

      if (docIds.length) {
        db.prepare(`DELETE FROM document_revisions WHERE document_id IN (${placeholders(docIds.length)})`).run(...docIds);
        db.prepare(`DELETE FROM documents WHERE id IN (${placeholders(docIds.length)})`).run(...docIds);
      }
      if (entryIds.length) {
        db.prepare(`DELETE FROM entries WHERE id IN (${placeholders(entryIds.length)})`).run(...entryIds);
      }
      if (submissionIds.length) {
        db.prepare(`DELETE FROM submissions WHERE id IN (${placeholders(submissionIds.length)})`).run(...submissionIds);
      }
      if (taskIds.length) {
        db.prepare(`DELETE FROM tasks WHERE id IN (${placeholders(taskIds.length)})`).run(...taskIds);
      }
      db.prepare(`DELETE FROM conversations WHERE id IN (${placeholders(convIds.length)})`).run(...convIds);
      const recordIds = [...new Set([...docIds, ...entryIds, ...submissionIds, ...taskIds, ...convIds])];
      if (recordIds.length) {
        db.prepare(`DELETE FROM record_ids WHERE id IN (${placeholders(recordIds.length)})`).run(...recordIds);
      }
      db.exec("COMMIT");

      const integrity = readIntegrity(db);
      result = {
        conversationIds: convIds,
        taskIds,
        deletedEntries: entryIds.length,
        deletedSubmissions: submissionIds.length,
        deletedDocuments: docIds.length,
        integrity,
      };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw err;
    }
    return result;
  } finally {
    db.close();
  }
}
