/** 归档历史冷读：只打开数据做投影，不 resume、不接工具、不执行任务。 */
import fs from "node:fs";
import path from "node:path";
import type { BotRuntime } from "@sbot/runtime";
import { conflict } from "../util.ts";

export async function withArchivedHistory<T>(botDir: string, fn: (runtime: BotRuntime) => Promise<T>): Promise<T> {
  if (!fs.existsSync(botDir)) throw conflict("Bot 历史存储不存在", "history_missing");
  const { openBotRuntime } = await import("@sbot/runtime");
  const { createRegistry } = await import("@earendil-works/pi-durable");
  const runtime = await openBotRuntime({
    botId: path.basename(botDir),
    botDir,
    dataDir: path.dirname(path.dirname(botDir)),
    providers: [],
    registry: createRegistry(),
    botExtensions: [],
    botTools: [],
    workerExtensions: [],
    workerTools: [],
    onEvent: () => {},
  });
  try {
    return await fn(runtime);
  } finally {
    await runtime.close();
  }
}
