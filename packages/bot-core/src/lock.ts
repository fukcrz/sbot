import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { conflict, ensureDir, logJson, nowIso } from "./util.ts";

const LOCK_FILE = ".sbot-lock";

/** 本进程已占用的数据目录，用于区分“自己持有”与“自己进程里的残留文件”。 */
const heldDirs = new Set<string>();

export interface DataDirLock {
  release(): void;
}

/** 进程是否仍存活：EPERM 视为存活（存在但无权限）。 */
function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * 读锁文件的持有者。无法解析内容也算存活：宁可拒绝启动，也不要在对方可能正在写库时接管。
 * 只有内容里的 pid 确认已退出，或读了多次仍不可解析且文件很久没变动，才当作陈旧。
 */
function readOwner(file: string): { alive: boolean; pid?: number; readable: boolean } {
  try {
    const raw = fs.readFileSync(file, "utf8");
    try {
      const holder = JSON.parse(raw) as { pid?: unknown };
      const pid = typeof holder.pid === "number" ? holder.pid : undefined;
      if (pid === undefined) return { alive: true, readable: false };
      return { alive: pid === process.pid ? heldDirs.size > 0 : processAlive(pid), pid, readable: true };
    } catch {
      return { alive: true, readable: false };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { alive: false, readable: true };
    throw error;
  }
}

/**
 * 占用数据目录的写者身份。同一数据目录同时只允许一个进程写入：多个进程各自持有内存中的 ID 计数器，
 * 会铸造出相同 record id，写入静默覆盖对方记录，并让会话收件箱出现同 id 的重复条目，
 * 之后放置提交时整个 commit 因 `Submission N is not queued` 失败回滚，该会话再也提不进输入。
 *
 * 占位用 `link()`：先写好带内容的临时文件，再原子链接成锁文件，链接失败即表示已有人持有。
 * 这样读到锁文件时内容一定完整，不存在“刚创建还没写入”的空窗。
 */
export function acquireDataDirLock(dataDir: string): DataDirLock {
  ensureDir(dataDir);
  const file = path.join(dataDir, LOCK_FILE);
  const key = path.resolve(dataDir);
  if (heldDirs.has(key)) {
    throw conflict(`数据目录已被本进程占用：${dataDir}`, "data_dir_locked");
  }
  const nonce = randomUUID();
  const tmp = path.join(dataDir, `.sbot-lock.${process.pid}.${nonce}`);
  fs.writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, at: nowIso(), nonce })}\n`, "utf8");
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.linkSync(tmp, file);
        heldDirs.add(key);
        logJson("info", "core.data_dir_locked", { dataDir, file, pid: process.pid });
        let released = false;
        return {
          release() {
            if (released) return;
            released = true;
            heldDirs.delete(key);
            try {
              // 只删自己写入的那份，避免误删接管者的锁。
              if (fs.readFileSync(file, "utf8").includes(nonce)) fs.rmSync(file, { force: true });
            } catch (error) {
              logJson("warn", "core.data_dir_unlock_failed", {
                file,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = readOwner(file);
        if (owner.alive) {
          const who = owner.pid === undefined ? "另一个进程" : `另一个进程（pid ${owner.pid}）`;
          throw conflict(`数据目录正被${who}使用：${dataDir}`, "data_dir_locked");
        }
        logJson("warn", "core.data_dir_lock_stale", { dataDir, file, pid: owner.pid });
        fs.rmSync(file, { force: true });
      }
    }
    throw conflict(`无法获取数据目录锁：${dataDir}`, "data_dir_locked");
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
