import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { createSbotService, type SbotService } from "@sbot/bot-core";
import { createApp, resolveOptions, VERSION, type BackendOptions, type ResolvedOptions } from "./app.ts";

export { createApp, resolveOptions, VERSION, DEFAULT_PORT, DEFAULT_HOST, DEFAULT_DATA_DIR } from "./app.ts";
export type { BackendOptions, ResolvedOptions } from "./app.ts";

export interface RunningBackend {
  app: FastifyInstance;
  service: SbotService;
  options: ResolvedOptions;
  port: number;
  close(): Promise<void>;
}

export interface StartBackendOptions extends BackendOptions {
  /** 测试可注入自定义 service */
  service?: SbotService;
}

/** 创建 service、启动应用并监听。生产入口使用。 */
export async function startBackend(options: StartBackendOptions = {}): Promise<RunningBackend> {
  const resolved = resolveOptions(options);
  const service = options.service ?? createSbotService({ dataDir: resolved.dataDir, version: VERSION });
  service.initIdentity?.();
  let app: FastifyInstance | null = null;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      if (app) await app.close();
    } finally {
      await service.stop().catch((err) => {
        console.error("[sbot-backend] service.stop failed", err);
      });
    }
  };

  try {
    // 先建应用并绑定端口，再启动 service：端口被占（EADDRINUSE）时必须在打开任何 Bot、
    // 向任何会话写入之前就失败退出，而不是写完一轮启动检查才退出。
    app = await createApp(service, resolved);
    await app.listen({ port: resolved.port, host: resolved.host });
    await service.start();
  } catch (err) {
    await close().catch(() => undefined);
    throw err;
  }

  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : resolved.port;
  const log = app.log;
  log.info(
    { host: resolved.host, port, dataDir: resolved.dataDir, staticDir: resolved.staticDir },
    "sbot backend started",
  );

  return { app, service, options: resolved, port, close };
}

async function main(): Promise<void> {
  let running: RunningBackend;
  try {
    running = await startBackend();
  } catch (err) {
    console.error("[sbot-backend] failed to start:", err);
    process.exit(1);
    return;
  }

  let shuttingDown = false;
  const SHUTDOWN_TIMEOUT_MS = 8000;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[sbot-backend] ${signal} received, shutting down`);
    try {
      const timeout = new Promise<"timeout">((resolve) => {
        setTimeout(() => resolve("timeout"), SHUTDOWN_TIMEOUT_MS).unref();
      });
      const result = await Promise.race([running.close().then(() => "closed" as const), timeout]);
      if (result === "timeout") {
        console.error(`[sbot-backend] shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`);
        process.exit(1);
      }
      process.exit(0);
    } catch (err) {
      console.error("[sbot-backend] shutdown error", err);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
