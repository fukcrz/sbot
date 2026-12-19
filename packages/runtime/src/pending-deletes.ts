/**
 * 待删 Worker 的持久化标记（deleting-workers.json）、延迟清理调度与启动补清。
 * 真正的行删除与 Harness 重开由调用方通过 runFinalize 回调完成。
 */
import fs from "node:fs";
import path from "node:path";
import { deleteWorkerRows } from "./delete-worker.ts";
import type { Logger } from "./log.ts";

const PENDING_DELETE_FILE = "deleting-workers.json";

interface PendingDeleteFile {
  conversations?: unknown[];
}

export class PendingDeleteStore {
  private readonly pending = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly botDir: string,
    private readonly dbPath: string,
    private readonly logger: Logger,
    private readonly isClosing: () => boolean,
    private readonly runFinalize: () => Promise<void>,
  ) {}

  get size(): number {
    return this.pending.size;
  }

  has(conversationId: string): boolean {
    return this.pending.has(conversationId);
  }

  ids(): string[] {
    return [...this.pending];
  }

  /** 标记删除：内存集合与持久化文件同时记录，覆盖清理前崩溃 */
  mark(conversationId: string): void {
    this.pending.add(conversationId);
    this.addToFile(conversationId);
  }

  /** 清理成功后从内存集合与持久化文件移除 */
  clear(conversationId: string): void {
    this.pending.delete(conversationId);
    this.writeFile((this.readFile() ?? []).filter((id) => id !== conversationId));
  }

  /** 延后触发清理（等 root run 结束后）：去抖后串行执行 */
  schedule(delayMs = 150): void {
    if (this.isClosing() || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.finalizeNow().catch((err) => {
        this.logger.error("deferred worker delete failed", { error: err });
      });
    }, delayMs);
    this.timer.unref?.();
  }

  /** 立即串行执行清理；单次失败不阻断后续排队任务 */
  finalizeNow(): Promise<void> {
    const run = this.chain.then(() => this.runFinalize());
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** close 时取消定时器并等待进行中的清理结束 */
  async stop(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.chain;
  }

  /** 启动时扫描残留删除标记，补做 SQL 清理（Harness 尚未打开） */
  processStartup(): void {
    const filePath = this.pendingDeleteFile;
    if (!fs.existsSync(filePath)) return;
    const list = this.readFile();
    if (list === null) {
      this.logger.warn("pending delete file unreadable; leaving it untouched");
      return;
    }
    if (list.length === 0) {
      this.writeFile([]);
      return;
    }
    if (!fs.existsSync(this.dbPath)) {
      this.writeFile([]);
      return;
    }
    const remaining: string[] = [];
    for (const id of list) {
      const convNum = Number(id);
      if (!Number.isFinite(convNum)) continue;
      try {
        const result = deleteWorkerRows(this.dbPath, convNum);
        this.logger.info("pending worker delete completed on startup", {
          conversationId: id,
          integrity: result.integrity,
          entries: result.deletedEntries,
        });
      } catch (err) {
        this.logger.error("pending worker delete failed on startup", { conversationId: id, error: err });
        remaining.push(id);
      }
    }
    this.writeFile(remaining);
  }

  private get pendingDeleteFile(): string {
    return path.join(this.botDir, PENDING_DELETE_FILE);
  }

  /** 读取标记文件；文件缺失、内容无法解析或形状不符时返回 null */
  private readFile(): string[] | null {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.pendingDeleteFile, "utf8")) as unknown;
    } catch {
      return null;
    }
    if (Array.isArray(raw)) return raw.map(String);
    if (raw && typeof raw === "object" && Array.isArray((raw as PendingDeleteFile).conversations)) {
      return ((raw as PendingDeleteFile).conversations ?? []).map(String);
    }
    return null;
  }

  private writeFile(list: string[]): void {
    try {
      if (list.length === 0) {
        fs.rmSync(this.pendingDeleteFile, { force: true });
      } else {
        fs.writeFileSync(this.pendingDeleteFile, JSON.stringify({ conversations: list }), "utf8");
      }
    } catch (err) {
      this.logger.warn("failed to update pending delete file", { error: err });
    }
  }

  private addToFile(conversationId: string): void {
    const list = this.readFile() ?? [];
    if (!list.includes(conversationId)) list.push(conversationId);
    this.writeFile(list);
  }
}
