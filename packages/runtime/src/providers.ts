/** Bot 级 provider 接线、账号登录（OAuth）与凭据存储 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  createModels,
  createProvider,
  type Models,
  type MutableModels,
} from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  Credential,
  CredentialInfo,
  CredentialStore,
  LoginOptions,
  Provider,
  ProviderAuth,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import type {
  ProviderLoginDevice,
  ProviderLoginHint,
  ProviderLoginPrompt,
  ProviderLoginState,
} from "@sbot/protocol";
import type { RuntimeProviderInput } from "./types.ts";
import { redact, type Logger } from "./log.ts";

const API_FACTORIES: Record<string, () => ProviderStreams> = {
  "openai-completions": openAICompletionsApi,
  "openai-responses": openAIResponsesApi,
  "anthropic-messages": () => anthropicMessagesApi(),
  "google-generative-ai": googleGenerativeAIApi,
};

const MODEL_LIST_TIMEOUT_MS = 10_000;
const VERSIONED_PATH = /\/v\d+(?:beta\d*)?$/u;
const rowName = (value: unknown, id: string): string | undefined =>
  typeof value === "string" && value !== id ? value : undefined;
const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
/** 上游模型行中的上下文窗口与单次输出上限（兼容常见字段命名） */
const rowLimits = (row: Record<string, unknown>): { contextWindow?: number; maxTokens?: number } => {
  const limit = row.limit && typeof row.limit === "object" ? (row.limit as Record<string, unknown>) : undefined;
  const contextWindow = positiveInt(limit?.context) ?? positiveInt(row.context_length) ?? positiveInt(row.inputTokenLimit);
  const maxTokens = positiveInt(limit?.output) ?? positiveInt(row.max_output_tokens) ?? positiveInt(row.outputTokenLimit);
  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
};

/** 供应商协议在“获取模型列表”上的差异（版本后缀、列表路径、认证头与响应形状）。 */
interface ModelListSpec {
  /** 基础地址未带版本号时补上的路径后缀 */
  versionSuffix?: string;
  /** 列表请求路径（追加在 base 之后） */
  listPath: string;
  /** 用 apiKey 写认证头 */
  setAuthHeaders(headers: Headers, apiKey: string): void;
  /** 从响应体取模型行 */
  rowsOf(body: unknown): unknown[];
  /** 解析一行：id、显示名与上下限（id 为空串表示无效行） */
  parseRow(row: Record<string, unknown>): { id: string; name?: string; contextWindow?: number; maxTokens?: number };
}

const OPENAI_MODEL_LIST: ModelListSpec = {
  listPath: "/models",
  setAuthHeaders: (headers, apiKey) => headers.set("authorization", `Bearer ${apiKey}`),
  rowsOf: (body) =>
    body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)
      ? (body as { data: unknown[] }).data
      : [],
  parseRow: (row) => {
    const id = typeof row.id === "string" ? row.id : "";
    return { id, ...rowLimits(row) };
  },
};

const MODEL_LIST_SPECS: Record<string, ModelListSpec> = {
  "anthropic-messages": {
    versionSuffix: "/v1",
    listPath: "/models",
    setAuthHeaders: (headers, apiKey) => {
      // Claude 账号登录的 token 走 Bearer，与 API Key 的 x-api-key 不同
      if (apiKey.includes("sk-ant-oat")) headers.set("authorization", `Bearer ${apiKey}`);
      else headers.set("x-api-key", apiKey);
      if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
    },
    rowsOf: OPENAI_MODEL_LIST.rowsOf,
    parseRow: (row) => {
      const id = typeof row.id === "string" ? row.id : "";
      return { id, ...(rowName(row.display_name, id) ? { name: rowName(row.display_name, id) } : {}), ...rowLimits(row) };
    },
  },
  "google-generative-ai": {
    versionSuffix: "/v1beta",
    listPath: "/models?pageSize=1000",
    setAuthHeaders: (headers, apiKey) => headers.set("x-goog-api-key", apiKey),
    rowsOf: (body) =>
      body && typeof body === "object" && Array.isArray((body as { models?: unknown }).models)
        ? (body as { models: unknown[] }).models
        : [],
    parseRow: (row) => {
      const rawId = typeof row.name === "string" ? row.name : "";
      const id = rawId.replace(/^models\//u, "");
      return { id, ...(rowName(row.displayName, id) ? { name: rowName(row.displayName, id) } : {}), ...rowLimits(row) };
    },
  },
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGIN_ERROR_MAX_CHARS = 240;

/** 登录失败原因给界面看：脱敏、去堆栈、压成一行并截断 */
function loginErrorText(error: unknown): string {
  const raw = redact(String((error as Error)?.message ?? error ?? "login failed"));
  const line = (raw.split(/\r?\n/u)[0] ?? "").replace(/\s*stack=.*$/u, "").trim();
  return line.length > LOGIN_ERROR_MAX_CHARS ? `${line.slice(0, LOGIN_ERROR_MAX_CHARS)}…` : line || "login failed";
}

/** 基于文件的 CredentialStore（`<botDir>/credentials.json`，0600）：只存账号登录凭据，写为临时文件 + rename。 */
export class FileCredentialStore implements CredentialStore {
  private chain: Promise<unknown> = Promise.resolve();
  private cache: Record<string, Credential> | null = null;

  constructor(private readonly filePath: string) {}

  private load(): Record<string, Credential> {
    if (this.cache) return this.cache;
    const data: Record<string, Credential> = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { credentials?: Record<string, Credential> };
      if (raw.credentials && typeof raw.credentials === "object") {
        for (const [providerId, credential] of Object.entries(raw.credentials)) {
          if (credential && typeof credential === "object" && (credential as { type?: string }).type === "oauth") {
            data[providerId] = credential;
          }
        }
      }
    } catch {
      // 缺文件或损坏：当作无已存凭据，登录后可重写
    }
    this.cache = data;
    return data;
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ credentials: this.cache ?? {} }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  /** 同步读取当前已存凭据（登录态视图用）；进行中的写完成后才会进入缓存 */
  peek(providerId: string): Credential | undefined {
    return this.load()[providerId];
  }

  async read(providerId: string): Promise<Credential | undefined> {
    await this.chain.catch(() => undefined);
    return this.load()[providerId];
  }

  async list(): Promise<readonly CredentialInfo[]> {
    await this.chain.catch(() => undefined);
    return Object.entries(this.load()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    const run = async () => {
      const data = this.load();
      const current = data[providerId];
      const next = await fn(current);
      if (next !== undefined && next !== current) {
        data[providerId] = next;
        this.flush();
      }
      return data[providerId];
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  async delete(providerId: string): Promise<void> {
    const run = async () => {
      const data = this.load();
      if (providerId in data) {
        delete data[providerId];
        this.flush();
      }
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    await result;
  }
}

/** Sbot 安装级设备 ID（`<dataDir>/device-id.json`）：OpenAI 账号登录作为 agent host ID 上报，首次需要时生成并持久。 */
export class DeviceIdStore {
  private cached: string | null = null;

  constructor(private readonly filePath: string) {}

  getOrCreate(): string {
    if (this.cached) return this.cached;
    const existing = this.read();
    if (existing) {
      this.cached = existing;
      return existing;
    }
    const created = randomUUID();
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, deviceId: created }, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // 写入失败仍用本次值；下次启动重新生成
    }
    this.cached = created;
    return created;
  }

  private read(): string | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { deviceId?: unknown };
      return typeof raw.deviceId === "string" && UUID_PATTERN.test(raw.deviceId) ? raw.deviceId : null;
    } catch {
      return null;
    }
  }
}

interface PendingPrompt {
  type: ProviderLoginPrompt["type"];
  options?: ProviderLoginPrompt["options"];
  settle: (result: { value: string } | { error: Error }) => void;
}

interface LoginFlow {
  abort: AbortController;
  authUrl?: string;
  device?: ProviderLoginDevice;
  prompt?: ProviderLoginPrompt;
  pending?: PendingPrompt;
}

export interface ProviderManagerHooks {
  botId: string;
  /** Bot 目录：凭据存 `<botDir>/credentials.json` */
  botDir: string;
  /** Sbot 数据目录：设备 ID 存 `<dataDir>/device-id.json` */
  dataDir: string;
  logger: Logger;
  /** 登录态、登录提示或失败原因变化（流程中每一步与最终结果）；providerId 为 Bot 内 id */
  onLoginChange?: (providerId: string) => void;
}

export class ProviderManager {
  private inputs: RuntimeProviderInput[] = [];
  private readonly credentials: FileCredentialStore;
  private readonly deviceId: DeviceIdStore;
  private readonly flows = new Map<string, LoginFlow>();
  private readonly loginErrors = new Map<string, string>();
  private readonly loginRevs = new Map<string, number>();
  private builtin: Map<string, Provider> | null = null;
  private baseModels: MutableModels | null = null;

  constructor(private readonly hooks: ProviderManagerHooks) {
    this.credentials = new FileCredentialStore(path.join(hooks.botDir, "credentials.json"));
    this.deviceId = new DeviceIdStore(path.join(hooks.dataDir, "device-id.json"));
  }

  init(providers: RuntimeProviderInput[]): void {
    this.inputs = providers ?? [];
    this.rebuild();
  }

  private builtinMap(): Map<string, Provider> {
    if (!this.builtin) {
      this.builtin = new Map();
      for (const provider of builtinProviders()) this.builtin.set(provider.id, provider);
    }
    return this.builtin;
  }

  /** Bot 前缀的 pi-ai provider id */
  prefixedId(providerId: string): string {
    return `${this.hooks.botId}:${providerId}`;
  }

  private stripPrefix(prefixed: string): string {
    const prefix = `${this.hooks.botId}:`;
    return prefixed.startsWith(prefix) ? prefixed.slice(prefix.length) : prefixed;
  }

  getInput(providerId: string): RuntimeProviderInput | undefined {
    return this.inputs.find((p) => p.id === providerId);
  }

  hasUsableCredential(providerId: string): boolean {
    const p = this.getInput(providerId);
    if (!p) return false;
    if (p.authMethod === "none") return true;
    if (p.authMethod === "oauth") return this.getLoginState(providerId) === "connected";
    return typeof p.apiKey === "string" && p.apiKey.trim().length > 0;
  }

  async fetchProviderModels(providerId: string): Promise<Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>> {
    const input = this.getInput(providerId);
    if (!input) throw new Error(`供应商不存在：${providerId}`);
    if (input.authMethod === "api_key" && !input.apiKey.trim()) {
      throw new Error("请先配置 API Key");
    }
    if (input.authMethod === "oauth" && this.getLoginState(providerId) !== "connected") {
      throw new Error("请先完成账号登录");
    }
    const baseUrl = input.baseUrl || this.builtinMap().get(input.preset)?.baseUrl || "";
    if (!baseUrl) throw new Error("请先配置 API 地址");
    const spec = MODEL_LIST_SPECS[input.api] ?? OPENAI_MODEL_LIST;
    let base = baseUrl.replace(/\/+$/u, "");
    if (spec.versionSuffix && !VERSIONED_PATH.test(base)) base += spec.versionSuffix;
    const provider = this.models.getProvider(this.prefixedId(providerId));
    if (!provider) throw new Error("供应商协议不受支持");
    const auth = await this.models.getAuth(this.prefixedId(providerId));
    const headers = new Headers();
    for (const header of input.headers ?? []) {
      if (header.name.trim() && header.value) headers.set(header.name.trim(), header.value);
    }
    for (const [name, value] of Object.entries(auth?.auth.headers ?? {})) {
      if (value !== null) headers.set(name, value);
    }
    if (auth?.auth.apiKey) spec.setAuthHeaders(headers, auth.auth.apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);
    try {
      const response = await fetch(`${base}${spec.listPath}`, { headers, signal: controller.signal });
      if (!response.ok) throw new Error(`模型列表接口返回 ${response.status}`);
      const body: unknown = await response.json();
      const models = new Map<string, { id: string; name?: string; contextWindow?: number; maxTokens?: number }>();
      for (const row of spec.rowsOf(body)) {
        if (!row || typeof row !== "object") continue;
        const parsed = spec.parseRow(row as Record<string, unknown>);
        if (parsed.id) models.set(parsed.id, parsed);
      }
      return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw new Error("获取模型列表超时");
      if (error instanceof Error && error.message.startsWith("模型列表接口返回 ")) throw error;
      throw new Error("无法获取模型列表，请检查 API 地址、认证方式与请求头");
    } finally {
      clearTimeout(timer);
    }
  }

  update(providers: RuntimeProviderInput[]): void {
    this.inputs = providers ?? [];
    const byId = new Map(this.inputs.map((p) => [p.id, p]));
    // 供应商已删除或不再走账号登录：中止其进行中的登录
    for (const [providerId, flow] of [...this.flows]) {
      const input = byId.get(providerId);
      if (input && input.authMethod === "oauth") continue;
      this.flows.delete(providerId);
      flow.pending = undefined;
      flow.prompt = undefined;
      flow.abort.abort();
    }
    for (const providerId of [...this.loginErrors.keys()]) if (!byId.has(providerId)) this.loginErrors.delete(providerId);
    this.rebuild();
  }

  /** 重建 pi-ai Models（未包用量）。 */
  rebuild(): void {
    const models = createModels({ credentials: this.credentials });
    let built = 0;
    for (const input of this.inputs) {
      const provider = this.buildProvider(input);
      if (!provider) continue;
      models.setProvider(provider);
      built += 1;
    }
    this.baseModels = models;
    this.hooks.logger.debug("providers rebuilt", { providers: this.inputs.length, built });
  }

  get models(): MutableModels {
    if (!this.baseModels) this.rebuild();
    return this.baseModels!;
  }

  private buildProvider(input: RuntimeProviderInput): Provider | null {
    const pid = this.prefixedId(input.id);
    // 旧数据兼容：Sign in with ChatGPT 的 token 只认 Responses API，openai 预设的账号登录一律按 openai-responses 接线
    const api = input.authMethod === "oauth" && input.preset === "openai" && input.api === "openai-completions" ? "openai-responses" : input.api;
    const factory = API_FACTORIES[api];
    if (!factory) {
      this.hooks.logger.warn("unsupported provider api", { providerId: input.id, api: input.api });
      return null;
    }
    const builtin = this.builtinMap().get(input.preset);
    const auth: ProviderAuth = {};
    if (input.authMethod === "oauth") {
      const oauth = builtin?.auth?.oauth;
      if (!oauth) {
        this.hooks.logger.warn("provider preset has no oauth support", { providerId: input.id, preset: input.preset });
        return null;
      }
      auth.oauth = oauth;
    } else if (input.authMethod === "none") {
      auth.apiKey = {
        name: "No auth",
        resolve: async () => ({ auth: { headers: {} }, source: "none" }),
      };
    } else {
      const apiKey = input.apiKey ?? "";
      auth.apiKey = {
        name: "API Key",
        resolve: async ({ credential }) => {
          const key = credential?.key ?? apiKey;
          if (!key || !key.trim()) return undefined;
          return { auth: { apiKey: key }, source: credential?.key ? "stored credential" : "provider config" };
        },
      };
    }

    const headers: Record<string, string> = {};
    for (const header of input.headers ?? []) {
      if (header && typeof header.name === "string" && header.name.trim() && typeof header.value === "string") {
        headers[header.name.trim()] = header.value;
      }
    }
    const baseUrl = input.baseUrl ?? builtin?.baseUrl ?? "";
    const models = (input.models ?? []).map((m) => {
      const contextWindow = Number(m.contextWindow) > 0 ? Number(m.contextWindow) : 128000;
      const requestedMaxTokens = Number(m.maxTokens) > 0 ? Number(m.maxTokens) : 32768;
      return {
        id: m.model,
        name: m.name || m.model,
        provider: pid,
        api: api as never,
        baseUrl,
        reasoning: m.reasoning ?? true,
        input: (m.inputModalities && m.inputModalities.length > 0 ? m.inputModalities : ["text"]) as never,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow,
        maxTokens: Math.min(requestedMaxTokens, contextWindow),
        ...(Object.keys(headers).length ? { headers } : {}),
      };
    });
    try {
      return createProvider({
        id: pid,
        name: input.name || input.id,
        baseUrl,
        headers: Object.keys(headers).length ? headers : undefined,
        auth,
        models,
        api: factory(),
      }) as unknown as Provider;
    } catch (err) {
      this.hooks.logger.warn("failed to build provider", { providerId: input.id, error: String((err as Error)?.message ?? err) });
      return null;
    }
  }

  /** 当前已配置模型及其上下文窗口，用于按模型换算压缩阈值。 */
  listModelWindows(): Array<{ provider: string; modelId: string; contextWindow: number }> {
    const out: Array<{ provider: string; modelId: string; contextWindow: number }> = [];
    for (const p of this.inputs) {
      for (const m of p.models) {
        const contextWindow = Number(m.contextWindow) > 0 ? Number(m.contextWindow) : 128000;
        out.push({ provider: this.prefixedId(p.id), modelId: m.model, contextWindow });
      }
    }
    return out;
  }

  /** 解析 Bot 定义的 modelRef（"model:<ProviderModel.id>" 或裸 id）到 pi-ai ModelRef。 */
  resolveModel(
    modelRef: string | undefined,
  ): { providerId: string; provider: string; modelId: string } | null {
    const raw = (modelRef ?? "").trim();
    const id = raw.startsWith("model:") ? raw.slice("model:".length) : raw;
    if (!id) return null;
    for (const p of this.inputs) {
      const match = p.models.find((m) => m.id === id) ?? p.models.find((m) => m.model === id);
      if (!match) continue;
      if (!this.hasUsableCredential(p.id)) continue;
      return { providerId: p.id, provider: this.prefixedId(p.id), modelId: match.model };
    }
    return null;
  }

  // ---- 账号登录（OAuth） ----

  /** 登录态：进行中的登录为 waiting；凭据库有该供应商的 OAuth 凭据为 connected */
  getLoginState(providerId: string): ProviderLoginState {
    const input = this.getInput(providerId);
    if (!input || input.authMethod !== "oauth") return "idle";
    if (this.flows.has(providerId)) return "waiting";
    return this.credentials.peek(this.prefixedId(providerId))?.type === "oauth" ? "connected" : "idle";
  }

  /** 进行中的登录提示（授权 URL、设备码、待输入 prompt 或上次失败原因）；非登录中且无错误时为 undefined */
  getLoginHint(providerId: string): ProviderLoginHint | undefined {
    const input = this.getInput(providerId);
    if (!input || input.authMethod !== "oauth") return undefined;
    const flow = this.flows.get(providerId);
    const error = this.loginErrors.get(providerId);
    const hint: ProviderLoginHint = {};
    if (flow?.authUrl) hint.authUrl = flow.authUrl;
    if (flow?.device) hint.device = { ...flow.device };
    if (flow?.prompt) {
      hint.prompt = {
        type: flow.prompt.type,
        ...(flow.prompt.placeholder ? { placeholder: flow.prompt.placeholder } : {}),
        ...(flow.prompt.options ? { options: flow.prompt.options.map((option) => ({ ...option })) } : {}),
      };
    }
    if (error) hint.error = error;
    return Object.keys(hint).length > 0 ? hint : undefined;
  }

  getLoginSnapshot(providerId: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number } {
    const loginHint = this.getLoginHint(providerId);
    return {
      loginState: this.getLoginState(providerId),
      ...(loginHint ? { loginHint } : {}),
      loginRevision: this.loginRevs.get(providerId) ?? 0,
    };
  }

  private notifyLogin(providerId: string): void {
    this.loginRevs.set(providerId, (this.loginRevs.get(providerId) ?? 0) + 1);
    try {
      this.hooks.onLoginChange?.(providerId);
    } catch (error) {
      this.hooks.logger.warn("provider login hook failed", { providerId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** 启动账号登录；进行中时重复 start 返回现有状态。登录异步推进，步骤变化经 onLoginChange 通知。 */
  startLogin(providerId: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number } {
    const input = this.getInput(providerId);
    if (!input) throw new Error(`供应商不存在：${providerId}`);
    if (input.authMethod !== "oauth") throw new Error("该供应商当前认证方式不是账号登录");
    if (!this.builtinMap().get(input.preset)?.auth?.oauth) throw new Error("该供应商预设不支持账号登录");
    if (this.flows.has(providerId)) return this.getLoginSnapshot(providerId);

    const abort = new AbortController();
    const flow: LoginFlow = { abort };
    this.flows.set(providerId, flow);
    this.loginErrors.delete(providerId);
    this.notifyLogin(providerId);

    const interaction: AuthInteraction = {
      signal: abort.signal,
      notify: (event: AuthEvent) => {
        if (this.flows.get(providerId) !== flow) return;
        if (event.type === "auth_url") {
          flow.authUrl = event.url;
        } else if (event.type === "device_code") {
          flow.device = { userCode: event.userCode, verificationUri: event.verificationUri };
        } else {
          return;
        }
        this.notifyLogin(providerId);
      },
      prompt: (prompt: AuthPrompt) => this.awaitPrompt(providerId, flow, prompt),
    };
    const options: LoginOptions = { getDeviceId: () => this.deviceId.getOrCreate(), agentName: "Sbot" };
    void this.models.login(this.prefixedId(providerId), "oauth", interaction, options).then(
      () => {
        if (this.flows.get(providerId) !== flow) return;
        this.flows.delete(providerId);
        flow.pending = undefined;
        flow.prompt = undefined;
        this.loginErrors.delete(providerId);
        this.hooks.logger.info("provider login connected", { providerId });
        this.notifyLogin(providerId);
      },
      (err: unknown) => {
        if (this.flows.get(providerId) !== flow) return;
        this.flows.delete(providerId);
        flow.pending = undefined;
        flow.prompt = undefined;
        const aborted = abort.signal.aborted;
        const message = redact(String((err as Error)?.message ?? err ?? "login failed"));
        if (!aborted) this.loginErrors.set(providerId, loginErrorText(err));
        this.hooks.logger.warn("provider login ended", { providerId, aborted, message });
        this.notifyLogin(providerId);
      },
    );
    return this.getLoginSnapshot(providerId);
  }

  /** 把 pi-ai 登录步骤（选择登录方式 / 粘贴授权码或回调链接等）投影给前端并等待用户输入 */
  private awaitPrompt(providerId: string, flow: LoginFlow, prompt: AuthPrompt): Promise<string> {
    if (flow.abort.signal.aborted) return Promise.reject(new Error("Login cancelled"));
    if (prompt.signal?.aborted) return Promise.reject(new Error("OAuth prompt cancelled"));
    const projected: ProviderLoginPrompt = {
      type: prompt.type,
      ...("placeholder" in prompt && prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
      ...(prompt.type === "select"
        ? {
            options: prompt.options.map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.description ? { description: option.description } : {}),
            })),
          }
        : {}),
    };
    return new Promise<string>((resolve, reject) => {
      let done = false;
      const settle = (result: { value: string } | { error: Error }) => {
        if (done) return;
        done = true;
        flow.abort.signal.removeEventListener("abort", onAbort);
        prompt.signal?.removeEventListener("abort", onPromptAbort);
        if (flow.pending?.settle === settle) {
          flow.pending = undefined;
          flow.prompt = undefined;
          if (this.flows.get(providerId) === flow) this.notifyLogin(providerId);
        }
        if ("error" in result) reject(result.error);
        else resolve(result.value);
      };
      const onAbort = () => settle({ error: new Error("Login cancelled") });
      const onPromptAbort = () => settle({ error: new Error("OAuth prompt cancelled") });
      flow.abort.signal.addEventListener("abort", onAbort, { once: true });
      prompt.signal?.addEventListener("abort", onPromptAbort, { once: true });
      flow.pending = { type: projected.type, ...(projected.options ? { options: projected.options } : {}), settle };
      flow.prompt = projected;
      this.notifyLogin(providerId);
    });
  }

  /** 提交用户输入或所选选项；无挂起 prompt 时为空操作（不打死进行中的流程） */
  finishLogin(providerId: string, value?: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number } {
    const flow = this.flows.get(providerId);
    const pending = flow?.pending;
    if (!flow || !pending) return this.getLoginSnapshot(providerId);
    const input = typeof value === "string" ? value.trim() : "";
    if (pending.type === "select") {
      if (!input) throw new Error("请选择登录方式");
      if (!pending.options?.some((option) => option.id === input)) throw new Error("登录方式无效");
    } else if (pending.type !== "text" && !input) {
      throw new Error("请输入授权码或回调链接");
    }
    pending.settle({ value: input });
    return this.getLoginSnapshot(providerId);
  }

  /** 中止进行中的登录；不记为失败 */
  cancelLogin(providerId: string): { loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number } {
    this.loginErrors.delete(providerId);
    const flow = this.flows.get(providerId);
    if (flow) {
      this.flows.delete(providerId);
      flow.pending = undefined;
      flow.prompt = undefined;
      flow.abort.abort();
      this.hooks.logger.info("provider login cancelled", { providerId });
      this.notifyLogin(providerId);
    }
    return this.getLoginSnapshot(providerId);
  }

  /** 退出登录：中止进行中的登录并删除该供应商的 OAuth 凭据 */
  async logout(providerId: string): Promise<{ loginState: ProviderLoginState; loginHint?: ProviderLoginHint; loginRevision: number }> {
    this.loginErrors.delete(providerId);
    const flow = this.flows.get(providerId);
    if (flow) {
      this.flows.delete(providerId);
      flow.pending = undefined;
      flow.prompt = undefined;
      flow.abort.abort();
    }
    await this.credentials.delete(this.prefixedId(providerId)).catch(() => undefined);
    this.notifyLogin(providerId);
    return this.getLoginSnapshot(providerId);
  }

  /** 停止所有进行中的登录（close 时调用） */
  dispose(): void {
    for (const flow of this.flows.values()) {
      flow.pending = undefined;
      flow.prompt = undefined;
      flow.abort.abort();
    }
    this.flows.clear();
    this.loginErrors.clear();
  }

  /** 把会话里存下的 ModelRef（provider 为带 Bot 前缀的供应商 id）转成展示文本「供应商名/模型名」；找不到返回 undefined。 */
  describeModelRef(ref: { provider?: string; modelId?: string } | undefined): string | undefined {
    const providerId = ref?.provider ? this.stripPrefix(ref.provider) : "";
    const input = providerId ? this.getInput(providerId) : undefined;
    const modelId = ref?.modelId ?? "";
    if (!input || modelId === "") return undefined;
    const model = input.models.find((m) => m.model === modelId) ?? input.models.find((m) => m.id === modelId);
    return `${input.name}/${model ? model.name || model.model : modelId}`;
  }
}

/** 类型别名：当前 Models 形态 */
export type RuntimeModelsFactory = () => Models;
