/** 给模型看的 Worker 与其他 Bot 摘要文本（Bot 与 Worker 工具共用）。 */
import type { WorkerInfo } from "@sbot/runtime";
import { localTimeText } from "@sbot/runtime";
import { compactionOf, questionTimeoutOf, type StoredBot } from "./botData.ts";
import type { SchedulableModelView } from "./host.ts";

/** 把 ISO 时间戳转成统一的本地时间文本；无效或缺失返回「未知」。 */
export function timeText(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? localTimeText(new Date(ms)) : "未知";
}

const WORKER_STATUS_LABEL: Record<string, string> = {
  running: "运行中",
  waiting_reply: "等 Bot 回复",
  sleeping: "等待中",
  idle: "空闲",
  completed: "已完成",
  failed: "失败",
  aborted: "已停止",
};

export function formatWorkerInfo(info: WorkerInfo): string {
  const line = `${info.conversationId}  ${info.title || "（无标题）"}  ${WORKER_STATUS_LABEL[info.status] ?? info.status}`;
  const extra: string[] = [];
  if (info.model) extra.push(`  模型：${info.model}`);
  if (info.cwd) extra.push(`  目录：${info.cwd}`);
  if (info.progress) extra.push(`  进度：${info.progress}`);
  const note = info.note;
  if (note?.focus) extra.push(`  重点：${note.focus}`);
  if (note?.paths?.length) extra.push(`  改动范围：${note.paths.join("、")}`);
  if (note?.blockers) extra.push(`  卡点：${note.blockers}`);
  return extra.length > 0 ? `${line}\n${extra.join("\n")}` : line;
}

export interface OtherBotInfo {
  id: string;
  name: string;
  role: string;
  status: "running" | "idle";
  workers: number;
}

export function formatOtherBot(bot: OtherBotInfo): string {
  const status = bot.status === "running" ? "运行中" : "空闲";
  return `- ${bot.id}  ${bot.name}${bot.role ? `  标签：${bot.role}` : "  标签：（无）"}  ${status}  活跃 Worker：${bot.workers}`;
}

/** 其他 Bot 的稳定身份行（id、名称、标签）：进 system，不含会变化的运行状态。 */
export function formatOtherBotIdentity(bot: Pick<OtherBotInfo, "id" | "name" | "role">): string {
  return `- ${bot.id}  ${bot.name}${bot.role ? `  标签：${bot.role}` : "  标签：（无）"}`;
}

/**
 * 主会话 sbot-env 的配置短摘要：每轮稳定、不含凭据值与地址/协议细节。
 * 完整供应商与模型配置由 Worker 的 bot_config_read 按需查询；可调度模型见 sbot-model-catalog。
 */
export function formatEnvConfig(bot: StoredBot, models: SchedulableModelView[]): string {
  const usableProviders = new Set(models.map((model) => model.providerId));
  const lines: string[] = [`标签：${bot.role || "（无）"}`];
  let main: string | undefined;
  for (const provider of bot.providers) {
    for (const model of provider.models) {
      if (`model:${model.id}` === bot.modelRef) main = `${provider.name}/${model.name}（${model.model}）`;
    }
  }
  lines.push(`主模型：${main ?? "未设置"}`);
  lines.push(`思考等级：${bot.thinking}`);
  const compaction = compactionOf(bot);
  lines.push(`压缩阈值：Bot ${compaction.botTokens}，Worker ${compaction.workerTokens}；提问超时：${questionTimeoutOf(bot).minutes} 分钟`);
  const providers = bot.providers.map((provider) => `${provider.name}（${usableProviders.has(provider.id) ? "凭据已就绪" : "凭据未就绪"}）`);
  lines.push(`供应商：${providers.length > 0 ? providers.join("、") : "（无）"}；完整配置让 Worker 用 bot_config_read 查。`);
  return lines.join("\n");
}
