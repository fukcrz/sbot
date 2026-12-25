import type { FastifyRequest } from "fastify";
import type { LoginAction, ProviderAuthMethod, ThinkingLevel, UsageRange, UsageSourceFilter } from "@sbot/protocol";
import { badRequest, httpError } from "../errors.ts";

/** 与 @sbot/bot-core 的 UploadFileInput 结构一致（backend 只依赖 SbotService 契约） */
export interface UploadFileInput {
  name: string;
  data: Buffer;
  mime?: string;
}

export const USAGE_RANGES: readonly UsageRange[] = ["today", "yesterday", "week", "lastWeek", "month", "lastMonth", "all"];
export const USAGE_SOURCE_FILTERS: readonly UsageSourceFilter[] = ["all", "bot", "worker"];
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "xhigh", "max"];
export const LOGIN_ACTIONS: readonly LoginAction[] = ["start", "finish", "cancel", "logout"];
export const AUTH_METHODS: readonly ProviderAuthMethod[] = ["api_key", "oauth", "none"];

export interface BotParams {
  botId: string;
}
export type ProviderParams = BotParams & { providerId: string };
export type ProviderModelParams = ProviderParams & { modelId: string };
export type MessageParams = BotParams & { messageId: string };
export type DefinitionParams = BotParams & { key: string };
export type FileParams = BotParams & { fileId: string };
export type LoginParams = ProviderParams & { action: string };

/** 请求体 JSON Schema 的公共形状：对象且允许额外字段（校验从宽，不吞掉未声明字段） */
export function objectBody(properties: Record<string, unknown>): Record<string, unknown> {
  return { type: "object", properties, additionalProperties: true };
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw badRequest(`${field} 必须是非空字符串`);
  return value;
}

export function parseLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw badRequest("limit 必须是数字");
  return Math.min(200, Math.max(1, Math.floor(n)));
}

export function parseQueryFlag(value: unknown): boolean {
  return value === true || value === "1" || value === "true";
}

/** 本机路径只对声明与后端同机的客户端有效（Electron 壳提供本机路径桥）；
 *  浏览器与经代理转发的远程请求拿到的路径不属于这台后端所在的机器。 */
export function requireLocalClient(req: FastifyRequest): void {
  if (String(req.headers["x-sbot-client"] || "").toLowerCase() !== "local") {
    throw badRequest("本机路径只对同机客户端有效，请改为上传文件内容", "UPLOAD_REQUIRED");
  }
}

export function parseKeys(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) return value.map((v) => String(v)).filter((v) => v.length > 0);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
  }
  return undefined;
}

export async function readMultipartForm(
  req: FastifyRequest,
): Promise<{ files: UploadFileInput[]; fields: Record<string, string> }> {
  if (!req.isMultipart()) throw badRequest("需要 multipart/form-data 上传", "UNSUPPORTED_MEDIA_TYPE");
  const files: UploadFileInput[] = [];
  const fields: Record<string, string> = {};
  try {
    for await (const part of req.parts()) {
      if (part.type === "file") {
        const data = await part.toBuffer();
        if (data.length === 0) continue;
        const name = part.filename && part.filename.trim().length > 0 ? part.filename.trim() : `upload-${files.length + 1}`;
        files.push({ name, data, mime: part.mimetype });
      } else {
        fields[part.fieldname] = String(part.value ?? "");
      }
    }
  } catch (err) {
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode === 413 || e.code === "FST_REQ_FILE_TOO_LARGE") {
      throw httpError(413, "上传文件超过大小限制", "TOO_LARGE");
    }
    throw err;
  }
  return { files, fields };
}

export async function readMultipart(req: FastifyRequest): Promise<UploadFileInput[]> {
  const { files } = await readMultipartForm(req);
  if (files.length === 0) throw badRequest("没有收到文件（字段名应为 file）", "BAD_REQUEST");
  return files;
}
