/** 从扩展定义读工具名：工具只在 execute 时访问 host，构建期不触发宿主调用 */
import type { Extension } from "@earendil-works/pi-durable";
import type { CoreHost } from "./host.ts";

/** 仅用于列举工具名的占位宿主：任何能力访问都会抛错，避免被误用于执行 */
export const TOOL_NAME_PROBE = new Proxy<CoreHost>({} as CoreHost, {
  get() {
    throw new Error("工具名探针不支持访问宿主能力");
  },
});

export function extensionToolNames(extension: Extension): string[] {
  return (extension.tools ?? []).map((tool) => tool.name);
}
