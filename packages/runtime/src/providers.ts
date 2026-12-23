/** Bot 级 provider 接线、凭据存储（OAuth/文件）与账号登录流程。 */
import fs from "node:fs";
import path from "node:path";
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
  Provider,
  ProviderAuth,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import type { ProviderLoginState } from "@sbot/protocol";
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
      headers.set("x-api-key", apiKey);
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

/** 基于文件的 CredentialStore（botDir/credentials.json），只存 OAuth 凭据。 */
export class FileCredentialStore implements CredentialStore {
  private chain: Promise<unknown> = Promise.resolve();
  private cache: Record<string, Credential> | null = null;

  constructor(private readonly filePath: string) {}

  private load(): Record<string, Credential> {
    if (this.cache) return this.cache;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { credentials?: Record<string, Credential> };
      this.cache = raw.credentials && typeof raw.credentials === "object" ? raw.credentials : {};
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ credentials: this.cache ?? {} }, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  async read(providerId: string): Promise<Credential | undefined> {
    await this.chain.catch(() => undefined);
    return this.load()[providerId];
  }

  async list(): Promise<readonly CredentialInfo[]> {
    await this.chain.catch(() => undefined);
    const data = this.load();
    return Object.keys(data).map((providerId) => ({ providerId, type: data[providerId].type }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    const run = async () => {
      const data = this.load();
      const next = await fn(data[providerId]);
      if (next !== undefined) {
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
    return result;
  }
}

interface LoginFlow {
  abort: AbortController;
  authUrl?: string;
  instructions?: string;
  pendingPrompt?: { resolve: (value: string) => void; message: string };
}

export interface ProviderManagerHooks {
  botId: string;
  botDir: string;
  logger: Logger;
  onLoginState?: (
    providerId: string,
    state: ProviderLoginState,
    extra?: { authUrl?: string; instructions?: string },
  ) => void;
}

export class ProviderManager {
  private inputs: RuntimeProviderInput[] = [];
  private readonly credentials: FileCredentialStore;
  private readonly loginStates = new Map<string, ProviderLoginState>();
  private readonly flows = new Map<string, LoginFlow>();
  private builtin: Map<string, Provider> | null = null;
  private baseModels: MutableModels | null = null;

  constructor(private readonly hooks: ProviderManagerHooks) {
    this.credentials = new FileCredentialStore(path.join(hooks.botDir, "credentials.json"));
  }

  async init(providers: RuntimeProviderInput[]): Promise<void> {
    this.inputs = providers ?? [];
    await this.refreshLoginStates();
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

  private async refreshLoginStates(): Promise<void> {
    const list = await this.credentials.list().catch(() => [] as readonly CredentialInfo[]);
    const connectedIds = new Set(list.filter((c) => c.type === "oauth").map((c) => this.stripPrefix(c.providerId)));
    for (const p of this.inputs) {
      if (p.authMethod !== "oauth") {
        this.loginStates.set(p.id, "idle");
        continue;
      }
      if (this.flows.has(p.id)) continue;
      this.loginStates.set(p.id, connectedIds.has(p.id) ? "connected" : "idle");
    }
  }

  getInput(providerId: string): RuntimeProviderInput | undefined {
    return this.inputs.find((p) => p.id === providerId);
  }

  hasUsableCredential(providerId: string): boolean {
    const p = this.getInput(providerId);
    if (!p) return false;
    if (p.authMethod === "none") return true;
    if (p.authMethod === "oauth") return this.loginStates.get(providerId) === "connected";
    return typeof p.apiKey === "string" && p.apiKey.trim().length > 0;
  }

  getLoginState(providerId: string): ProviderLoginState {
    const p = this.getInput(providerId);
    if (!p || p.authMethod !== "oauth") return "idle";
    return this.loginStates.get(providerId) ?? "idle";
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

  private setLoginState(
    providerId: string,
    state: ProviderLoginState,
    extra?: { authUrl?: string; instructions?: string },
  ): void {
    const prev = this.loginStates.get(providerId);
    this.loginStates.set(providerId, state);
    if (prev !== state || extra) this.hooks.onLoginState?.(providerId, state, extra);
  }

  update(providers: RuntimeProviderInput[]): void {
    this.inputs = providers ?? [];
    // 清除已删除 provider 的运行态
    const ids = new Set(this.inputs.map((p) => p.id));
    for (const key of [...this.loginStates.keys()]) if (!ids.has(key)) this.loginStates.delete(key);
    for (const [key, flow] of [...this.flows.entries()]) {
      if (!ids.has(key)) {
        flow.abort.abort();
        this.flows.delete(key);
      }
    }
    this.rebuild();
    void this.refreshLoginStates();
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
    const factory = API_FACTORIES[input.api];
    if (!factory) {
      this.hooks.logger.warn("unsupported provider api", { providerId: input.id, api: input.api });
      return null;
    }
    const builtin = this.builtinMap().get(input.preset);
    const auth: ProviderAuth = {};
    if (input.authMethod === "oauth") {
      if (!builtin?.auth?.oauth) {
        this.hooks.logger.warn("provider preset has no oauth support", { providerId: input.id, preset: input.preset });
        return null;
      }
      auth.oauth = builtin.auth.oauth;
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
        api: input.api as never,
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

  /** 把会话里存下的 ModelRef（provider 为带 Bot 前缀的供应商 id）转成展示文本「供应商名/模型名」；找不到返回 undefined。 */
  describeModelRef(ref: { provider?: string; modelId?: string } | undefined): string | undefined {
    const providerId = ref?.provider ? this.stripPrefix(ref.provider) : "";
    const input = providerId ? this.getInput(providerId) : undefined;
    const modelId = ref?.modelId ?? "";
    if (!input || modelId === "") return undefined;
    const model = input.models.find((m) => m.model === modelId) ?? input.models.find((m) => m.id === modelId);
    return `${input.name}/${model ? model.name || model.model : modelId}`;
  }

  startLogin(providerId: string): { loginState: ProviderLoginState; authUrl?: string; instructions?: string } {
    const input = this.getInput(providerId);
    if (!input) throw new Error(`供应商不存在：${providerId}`);
    if (input.authMethod !== "oauth") throw new Error("该供应商当前认证方式不是账号登录");
    if (!this.builtinMap().get(input.preset)?.auth?.oauth) {
      throw new Error("该供应商预设不支持账号登录");
    }
    const existing = this.flows.get(providerId);
    if (existing) {
      return { loginState: "waiting", authUrl: existing.authUrl, instructions: existing.instructions };
    }
    const abort = new AbortController();
    const flow: LoginFlow = { abort };
    this.flows.set(providerId, flow);
    this.setLoginState(providerId, "waiting");

    const emitExtra = () =>
      this.hooks.onLoginState?.(providerId, "waiting", {
        authUrl: flow.authUrl,
        instructions: flow.instructions,
      });

    const interaction: AuthInteraction = {
      signal: abort.signal,
      notify: (event: AuthEvent) => {
        if (event.type === "auth_url") {
          flow.authUrl = event.url;
          if (event.instructions) flow.instructions = event.instructions;
        } else if (event.type === "device_code") {
          flow.authUrl = event.verificationUri;
          flow.instructions = `在 ${event.verificationUri} 输入代码 ${event.userCode}`;
        } else if (event.type === "info" || event.type === "progress") {
          flow.instructions = event.message;
        }
        emitExtra();
      },
      prompt: (prompt: AuthPrompt) =>
        new Promise<string>((resolve, reject) => {
          if (prompt.type === "select" && prompt.options.length > 0) {
            resolve(prompt.options[0].id);
            return;
          }
          if (abort.signal.aborted) {
            reject(new Error("aborted"));
            return;
          }
          flow.pendingPrompt = { resolve, message: prompt.message };
          flow.instructions = prompt.message;
          abort.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          emitExtra();
        }),
    };

    const models = this.models;
    void models.login(this.prefixedId(providerId), "oauth", interaction).then(
      () => {
        if (this.flows.get(providerId) !== flow) return;
        this.flows.delete(providerId);
        this.setLoginState(providerId, "connected");
        this.hooks.logger.info("provider login connected", { providerId });
      },
      (err: unknown) => {
        if (this.flows.get(providerId) !== flow) return;
        this.flows.delete(providerId);
        const aborted = abort.signal.aborted;
        const message = redact(String((err as Error)?.message ?? err ?? "login failed"));
        this.setLoginState(providerId, "idle", aborted ? undefined : { instructions: `登录失败：${message}` });
        this.hooks.logger.warn("provider login ended", { providerId, aborted, message });
      },
    );
    return { loginState: "waiting", authUrl: flow.authUrl, instructions: flow.instructions };
  }

  finishLogin(providerId: string, code?: string): { loginState: ProviderLoginState } {
    const flow = this.flows.get(providerId);
    const pending = flow?.pendingPrompt;
    if (pending) {
      flow!.pendingPrompt = undefined;
      pending.resolve(code ?? "");
    }
    return { loginState: this.getLoginState(providerId) };
  }

  cancelLogin(providerId: string): { loginState: ProviderLoginState } {
    const flow = this.flows.get(providerId);
    if (flow) {
      this.flows.delete(providerId);
      flow.abort.abort();
      this.setLoginState(providerId, "idle");
    }
    return { loginState: this.getLoginState(providerId) };
  }

  async logout(providerId: string): Promise<{ loginState: ProviderLoginState }> {
    const flow = this.flows.get(providerId);
    if (flow) {
      this.flows.delete(providerId);
      flow.abort.abort();
    }
    await this.credentials.delete(this.prefixedId(providerId)).catch(() => undefined);
    this.setLoginState(providerId, "idle");
    return { loginState: "idle" };
  }

  /** 停止所有进行中的登录（close 时调用）。 */
  dispose(): void {
    for (const [, flow] of this.flows) flow.abort.abort();
    this.flows.clear();
  }
}

/** 类型别名：当前 Models 形态 */
export type RuntimeModelsFactory = () => Models;
