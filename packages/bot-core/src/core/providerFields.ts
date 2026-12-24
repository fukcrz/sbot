/** StoredProvider 字段清单单点：视图、运行时输入、导出定义、合并与克隆都从这里派生 */
import type { ProviderDefinition, ProviderHeader, ProviderModel, ProviderView } from "@sbot/protocol";
import type { StoredProvider } from "../botData.ts";
import { badRequest, newId } from "../util.ts";
import { AUTH_METHODS, PROTOCOLS } from "./shared.ts";

/** 对外可见、可导出、可复制的供应商基础字段（不含凭据与模型清单） */
export type ProviderBase = Pick<ProviderView, "id" | "name" | "preset" | "api" | "baseUrl" | "headers" | "authMethod">;

export function providerBaseFields(provider: StoredProvider): ProviderBase {
  return {
    id: provider.id,
    name: provider.name,
    preset: provider.preset,
    api: provider.api,
    baseUrl: provider.baseUrl,
    headers: cloneHeaders(provider.headers ?? []),
    authMethod: provider.authMethod,
  };
}

function cloneHeaders(headers: ProviderHeader[]): ProviderHeader[] {
  return headers.map((header) => ({ name: header.name, value: header.value }));
}

/** 读旧 `bot.json` 的模型时兜底的输入模态：字段缺失或非数组按纯文本（`bot.json` 读取不做字段归一） */
export function inputModalitiesOf(model: Partial<Pick<ProviderModel, "inputModalities">> | undefined): ProviderModel["inputModalities"] {
  return Array.isArray(model?.inputModalities) ? [...model.inputModalities] : ["text"];
}

function cloneModel(model: ProviderModel): ProviderModel {
  return { ...model, inputModalities: inputModalitiesOf(model) };
}

const DEFAULT_CONTEXT_WINDOW = 128000;

/** 深拷贝供应商（合并、继承同步时避免共享数组引用） */
export function cloneProvider(source: StoredProvider): StoredProvider {
  return structuredClone(source);
}

/** 导出用：includeKey=false 时清空 API Key */
export function providerToDefinition(provider: StoredProvider, includeKey: boolean): ProviderDefinition {
  return {
    ...providerBaseFields(provider),
    apiKey: includeKey ? provider.apiKey : "",
    models: provider.models.map(cloneModel),
  };
}

/** 导入的供应商定义 → 存储形状（未提供的字段用既有默认值） */
export function providerFromDefinition(raw: ProviderDefinition): StoredProvider {
  if (!raw || typeof raw.name !== "string" || typeof raw.api !== "string" || !PROTOCOLS.includes(raw.api)) {
    throw badRequest("导入的供应商配置不合法", "invalid_definition");
  }
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : newId("prov_"),
    name: raw.name,
    preset: typeof raw.preset === "string" && raw.preset ? raw.preset : "custom",
    api: raw.api,
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
    headers: Array.isArray(raw.headers)
      ? raw.headers.map((header) => ({ name: String(header.name ?? ""), value: String(header.value ?? "") }))
      : [],
    authMethod: AUTH_METHODS.includes(raw.authMethod) ? raw.authMethod : "api_key",
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    models: Array.isArray(raw.models) ? raw.models.map(normalizeModel) : [],
  };
}

function normalizeModel(model: ProviderModel): ProviderModel {
  return {
    id: typeof model.id === "string" && model.id ? model.id : newId("m_"),
    name: String(model.name ?? model.model ?? ""),
    model: String(model.model ?? ""),
    contextWindow: Number.isInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : DEFAULT_CONTEXT_WINDOW,
    ...(Number.isInteger(model.maxTokens) && Number(model.maxTokens) > 0 ? { maxTokens: Number(model.maxTokens) } : {}),
    inputModalities: Array.isArray(model.inputModalities)
      ? model.inputModalities.filter((item): item is "text" | "image" => item === "text" || item === "image")
      : ["text"],
  };
}

/** 同名供应商被替换时保留目标 id，避免已有引用失效 */
export function mergeProviderInto(target: StoredProvider, source: StoredProvider): void {
  Object.assign(target, cloneProvider(source));
}
