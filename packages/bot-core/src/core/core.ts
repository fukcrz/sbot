/** core 装配：共享状态 + 各域方法（域内跨模块调用统一经由 core） */
import path from "node:path";
import type { BotSummary } from "@sbot/protocol";
import { EventBus } from "../eventBus.ts";
import type { DataDirLock } from "../lock.ts";
import type { SbotServiceOptions } from "../service.ts";
import { createBots } from "./bots.ts";
import { createCompaction } from "./compaction.ts";
import { createConfig } from "./config.ts";
import { createDefinitions } from "./definitions.ts";
import { createInheritance } from "./inheritance.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createArchiveLifecycle } from "./lifecycleArchive.ts";
import { createMessages } from "./messages.ts";
import { createModels } from "./models.ts";
import { createMatters } from "./matters.ts";
import { createProviders } from "./providers.ts";
import { createRoutines } from "./routines.ts";
import { createStore } from "./store.ts";
import { createViews } from "./views.ts";
import { createWatch } from "./watch.ts";
import type { BotHandle, Core } from "./types.ts";

interface CoreState {
  dataDir: string;
  version: string;
  bus: EventBus;
  handles: Map<string, BotHandle>;
  lastMessages: Map<string, BotSummary["lastMessage"]>;
  lock: Promise<void>;
  routineLock: Promise<void>;
  lifecycleLock: Promise<void>;
  admissionLock: Promise<void>;
  serverId: string;
  started: boolean;
  dataDirLock: DataDirLock | null;
}

export function createCore(options: SbotServiceOptions): Core {
  const state: CoreState = {
    dataDir: path.resolve(options.dataDir),
    version: options.version,
    bus: new EventBus(),
    handles: new Map(),
    lastMessages: new Map(),
    lock: Promise.resolve(),
    routineLock: Promise.resolve(),
    lifecycleLock: Promise.resolve(),
    admissionLock: Promise.resolve(),
    serverId: "",
    started: false,
    dataDirLock: null,
  };
  // 各域方法只持有 core 引用、在调用时才访问属性；装配完成前不会调用任何方法
  const core = state as unknown as Core;
  // 定义/配置写入串行化；函数结束后必须推进队列（成功或失败），保证下一个持锁者继续执行
  core.withDefsLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = core.lock.then(fn, fn);
    core.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  // Routine 串行化：定义写入与任务调度共用；调度需等待运行时任务终结，不能与定义锁共用
  core.withRoutineLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = core.routineLock.then(fn, fn);
    core.routineLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  core.withLifecycleLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = core.lifecycleLock.then(fn, fn);
    core.lifecycleLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  core.withAdmissionLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = core.admissionLock.then(fn, fn);
    core.admissionLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  Object.assign(
    core,
    createLifecycle(core),
    createArchiveLifecycle(core),
    createStore(core),
    createViews(core),
    createModels(core),
    createMatters(core),
    createCompaction(core),
    createInheritance(core),
    createDefinitions(core),
    createProviders(core),
    createRoutines(core),
    createConfig(core),
    createBots(core),
    createMessages(core),
    createWatch(core),
  );
  return core;
}
