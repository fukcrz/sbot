/** 给模型看的 Worker 与其他 Bot 摘要文本（Bot 与 Worker 工具共用）。 */
import type { WorkerInfo } from "@sbot/runtime";
import { localTimeText } from "@sbot/runtime";

/** 把 ISO 时间戳转成统一的本地时间文本；无效或缺失返回「未知」。 */
export function timeText(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? localTimeText(new Date(ms)) : "未知";
}

const WORKER_STATUS_LABEL: Record<string, string> = {
  running: "运行中",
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
