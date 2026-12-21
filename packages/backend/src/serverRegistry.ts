import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { badRequest, httpError, notFound } from "./errors.ts";
import { normalizeServerUrl, type ResultServer } from "./remoteClient.ts";

/**
 * 后端保存的「服务器」登记表：本机自身 + 用户添加的其他后端。
 * 客户端只认自己直连的后端，服务器列表与远程凭据都由这里持久化，不下发到浏览器。
 */

export interface ServerRecord {
  /** 本地登记 id，不对外暴露 */
  id: string;
  name: string;
  /** 远程基址（无尾斜杠）；本机自身为空字符串 */
  url: string;
  secret?: string;
  /** 远程后端自身 serverId（健康检查得到），对外的稳定标识 */
  remoteServerId?: string;
  /** 本机自身条目：不探测、不可删除、不可改 url */
  self: boolean;
  /** 本机自身条目附带的主机名与版本（由调用方注入，不落盘） */
  hostname?: string;
  version?: string;
}

interface RegistryFile {
  version: 1;
  servers: Array<Omit<ServerRecord, "self"> & { self?: boolean }>;
}

const PROBE_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 5000;

export function newServerId(): string {
  return `srv_${randomBytes(9).toString("base64url")}`;
}

export { normalizeServerUrl };

function isRecordFileEntry(value: unknown): value is ServerRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<ServerRecord>;
  return typeof record.id === "string" && typeof record.url === "string";
}

export class ServerRegistry {
  private readonly file: string;
  private readonly selfName: string;
  private readonly selfSecret?: string;
  /** 当前本机后端可用 origin（loopback 地址别名），用于识别迁移后指向本机自身的条目 */
  private readonly selfOrigins: string[];
  /** 升级后的本机默认 origin（旧默认端口条目迁移到这里） */
  private readonly localDefaultOrigin: string;
  /** 旧默认端口的本机 origin 列表，启动时把这些记录迁移到 localDefaultOrigin */
  private readonly legacyLocalOrigins: string[];
  private records: ServerRecord[] = [];
  private readonly probes = new Map<string, { at: number; info: ResultServer | null }>();
  private readonly listeners = new Set<() => void>();
  private flushChain: Promise<void> = Promise.resolve();

  constructor(
    dataDir: string,
    options: {
      selfName?: string;
      selfSecret?: string;
      localDefaultOrigin?: string;
      legacyLocalOrigins?: string[];
      selfOrigins?: string[];
    } = {},
  ) {
    this.file = join(resolve(dataDir), "servers.json");
    this.selfName = options.selfName || "本机服务";
    this.selfSecret = options.selfSecret;
    this.localDefaultOrigin = normalizeServerUrl(options.localDefaultOrigin || "");
    this.selfOrigins = (options.selfOrigins || []).map((item) => normalizeServerUrl(item)).filter(Boolean);
    this.legacyLocalOrigins = (options.legacyLocalOrigins || [])
      .map((item) => normalizeServerUrl(item))
      .filter(Boolean);
  }

  /** 本机自身条目：id 用后端自己的 serverId，url 留空表示「客户端当前 origin」 */
  selfId = "";

  async start(selfId: string): Promise<void> {
    this.selfId = selfId;
    let raw: string | null = null;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        // 读取失败（权限、磁盘等）：保留原文件，不用空表不回写
        console.error("[sbot-backend] 读取 servers.json 失败，保留原文件", err);
        return;
      }
    }
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as RegistryFile;
        if (Array.isArray(parsed?.servers)) {
          this.records = parsed.servers.filter(isRecordFileEntry).filter((record) => !record.self);
        }
      } catch (err) {
        // 解析失败：备份损坏文件，保留内容供人工恢复，再以空表继续启动
        const backup = `${this.file}.corrupt-${Date.now()}`;
        console.error(`[sbot-backend] servers.json 解析失败，已备份到 ${backup}`, err);
        await rename(this.file, backup).catch(() => undefined);
        this.records = [];
      }
    }
    // 远程 id 可能与本机 id 冲突时以本机为准
    this.records = this.records.filter((record) => record.remoteServerId !== selfId);
    this.migrateLegacyLocalRecords();
    await this.flush();
  }

  /**
   * 升级兼容：旧默认端口（37459）的本机服务记录迁移到新默认地址 127.0.0.1:7268。
   * remoteServerId 持久化在各后端的 server.json，端口变化不影响它，因此保留并仍然有效。
   * 迁移后指向当前本机后端自身的条目与「本机服务」重复，予以移除；
   * 地址与已有条目重复时保留已有条目；用户其他服务器配置原样保留。
   */
  private migrateLegacyLocalRecords(): void {
    if (!this.localDefaultOrigin || this.legacyLocalOrigins.length === 0) return;
    const untouched: ServerRecord[] = [];
    const migrated: ServerRecord[] = [];
    for (const record of this.records) {
      if (this.legacyLocalOrigins.includes(record.url)) migrated.push(record);
      else untouched.push(record);
    }
    if (migrated.length === 0) return;
    const knownUrls = new Set(untouched.map((record) => record.url));
    const merged = [...untouched];
    for (const record of migrated) {
      record.url = this.localDefaultOrigin;
      if (this.selfOrigins.includes(record.url)) continue; // 本机自身，已由「本机服务」条目代表
      if (knownUrls.has(record.url)) continue; // 与已有条目地址重复时保留已有条目
      knownUrls.add(record.url);
      merged.push(record);
    }
    this.records = merged;
    console.info(
      `[sbot-backend] 已将旧默认端口 ${this.legacyLocalOrigins.join("/")} 的服务器记录迁移到 ${this.localDefaultOrigin}`,
    );
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async stop(): Promise<void> {
    this.listeners.clear();
  }

  private emitChange(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // 监听方异常不影响登记表
      }
    }
  }

  /** 落盘串行执行，避免并发 rename 互相覆盖；临时文件名唯一 */
  private flush(): Promise<void> {
    const run = this.flushChain.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const payload: RegistryFile = { version: 1, servers: this.records.map(({ self: _self, ...rest }) => rest) };
      const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      await rename(tmp, this.file);
    });
    this.flushChain = run.catch(() => undefined);
    return run;
  }

  /** 全部条目，本机自身排在最前 */
  list(selfInfo: { hostname?: string; version?: string } = {}): ServerRecord[] {
    const self: ServerRecord = {
      id: this.selfId,
      name: this.selfName,
      url: "",
      self: true,
      ...(this.selfSecret ? { secret: this.selfSecret } : {}),
      ...(selfInfo.hostname ? { hostname: selfInfo.hostname } : {}),
      ...(selfInfo.version ? { version: selfInfo.version } : {}),
    };
    return [self, ...this.records.map((r) => ({ ...r }))];
  }

  /** 按远程 serverId 或本地登记 id 查找；本机自身用 selfId 命中 */
  byId(id: string): ServerRecord | undefined {
    if (id === this.selfId) {
      const [self] = this.list();
      return self;
    }
    const record = this.records.find((item) => item.remoteServerId === id) ?? this.records.find((item) => item.id === id);
    return record ? { ...record } : undefined;
  }

  async probe(record: Pick<ServerRecord, "url" | "secret">): Promise<ResultServer | null> {
    if (!record.url) return null;
    const key = `${record.url}|${record.secret ?? ""}`;
    const hit = this.probes.get(key);
    const now = Date.now();
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.info;
    let info: ResultServer | null = null;
    try {
      const headers: Record<string, string> = {};
      if (record.secret) headers.Authorization = `Bearer ${record.secret}`;
      const response = await fetch(`${record.url}/api/health`, {
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (response.ok) info = (await response.json()) as ResultServer;
    } catch {
      info = null;
    }
    this.probes.set(key, { at: now, info });
    return info;
  }

  private duplicate(url: string, exceptId?: string): ServerRecord | undefined {
    return this.records.find((item) => item.url === url && item.id !== exceptId);
  }

  async add(input: { name?: string; url: string; secret?: string }): Promise<ServerRecord> {
    const url = normalizeServerUrl(input.url);
    if (!url) throw badRequest("服务器地址不能为空");
    const existing = this.duplicate(url);
    if (existing) return { ...existing };
    const record: ServerRecord = {
      id: newServerId(),
      name: input.name?.trim() || url,
      url,
      self: false,
      ...(input.secret?.trim() ? { secret: input.secret.trim() } : {}),
    };
    const info = await this.probe(record);
    if (!info) throw httpError(502, "无法连接到该服务器", "UNREACHABLE");
    if (info.serverId === this.selfId) {
      throw badRequest("这就是当前服务器");
    }
    record.remoteServerId = info.serverId;
    record.name = input.name?.trim() || info.hostname || url;
    this.records.push(record);
    await this.flush();
    this.emitChange();
    return { ...record };
  }

  async update(id: string, patch: { name?: string; url?: string; secret?: string | null }): Promise<ServerRecord> {
    if (id === this.selfId) throw badRequest("当前服务器不能在列表里修改");
    const index = this.records.findIndex((item) => item.id === id || item.remoteServerId === id);
    if (index < 0) throw notFound("服务器不存在");
    const current = this.records[index]!;
    const next: ServerRecord = { ...current };
    if (typeof patch.name === "string" && patch.name.trim()) next.name = patch.name.trim();
    if (typeof patch.url === "string" && patch.url.trim()) {
      const url = normalizeServerUrl(patch.url);
      if (url !== current.url) {
        const duplicate = this.duplicate(url, current.id);
        if (duplicate) throw httpError(409, "该服务器已存在", "CONFLICT");
        next.url = url;
        delete next.remoteServerId;
      }
    }
    if (patch.secret === null) delete next.secret;
    else if (typeof patch.secret === "string" && patch.secret.trim()) next.secret = patch.secret.trim();
    if (next.url !== current.url || next.secret !== current.secret) {
      const info = await this.probe(next);
      if (!info) throw httpError(502, "无法连接到该服务器", "UNREACHABLE");
      next.remoteServerId = info.serverId;
    }
    // probe 期间列表可能已被增删/移动，按 id 重新定位
    const target = this.records.findIndex((item) => item.id === current.id);
    if (target < 0) throw notFound("服务器不存在");
    this.records[target] = next;
    await this.flush();
    this.emitChange();
    return { ...next };
  }

  async remove(id: string): Promise<void> {
    if (id === this.selfId) throw badRequest("当前服务器不能删除");
    const index = this.records.findIndex((item) => item.id === id || item.remoteServerId === id);
    if (index < 0) throw notFound("服务器不存在");
    this.records.splice(index, 1);
    await this.flush();
    this.emitChange();
  }

  async move(id: string, direction: -1 | 1): Promise<void> {
    const index = this.records.findIndex((item) => item.id === id || item.remoteServerId === id);
    if (index < 0) throw notFound("服务器不存在");
    const target = index + direction;
    if (target < 0 || target >= this.records.length) return;
    const [item] = this.records.splice(index, 1);
    this.records.splice(target, 0, item!);
    await this.flush();
    this.emitChange();
  }
}
