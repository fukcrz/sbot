/** Bot / Worker 工具的共用返回形状：成功输出文本，失败带 `isError` 与中文前缀。 */

import { errMessage } from "./util.ts";

export type ToolResult = { output: Array<{ type: "text"; text: string }>; isError?: boolean };

export function ok(text: string): ToolResult {
  return { output: [{ type: "text", text }] };
}

export function fail(error: unknown): ToolResult {
  const message = errMessage(error);
  return { output: [{ type: "text", text: `错误：${message}` }], isError: true };
}
