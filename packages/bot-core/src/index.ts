import type { SbotService, SbotServiceOptions } from "./service.ts";
import { BotCoreService } from "./serviceImpl.ts";

export type {
  SbotService,
  SbotServiceOptions,
  UploadFileInput,
  RegisterFileRequest,
  RegisterDirectoryRequest,
} from "./service.ts";

/** 创建 Sbot 后端核心服务（一个后端进程持有一份服务实例）。 */
export function createSbotService(options: SbotServiceOptions): SbotService {
  return new BotCoreService(options);
}

export { BotCoreService } from "./serviceImpl.ts";
