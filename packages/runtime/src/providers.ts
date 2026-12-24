/** Bot 级 provider 接线与凭据解析 */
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
  Provider,
  ProviderAuth,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import type { RuntimeProviderInput } from "./types.ts";
import { type Logger } from "./log.ts";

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

export interface ProviderManagerHooks {
  botId: string;
  logger: Logger;
}

export class ProviderManager {
  private inputs: RuntimeProviderInput[] = [];
  private builtin: Map<string, Provider> | null = null;
  private baseModels: MutableModels | null = null;

  constructor(private readonly hooks: ProviderManagerHooks) {}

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
    return typeof p.apiKey === "string" && p.apiKey.trim().length > 0;
  }

  async fetchProviderModels(providerId: string): Promise<Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>> {
    const input = this.getInput(providerId);
    if (!input) throw new Error(`供应商不存在：${providerId}`);
    if (input.authMethod === "api_key" && !input.apiKey.trim()) {
      throw new Error("请先配置 API Key");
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
    this.rebuild();
  }

  /** 重建 pi-ai Models（未包用量）。 */
  rebuild(): void {
    const models = createModels();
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
    if (input.authMethod === "none") {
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
}

/** 类型别名：当前 Models 形态 */
export type RuntimeModelsFactory = () => Models;
