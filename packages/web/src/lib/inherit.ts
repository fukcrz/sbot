import type { Bot, BotArchiveManifest, Server } from "../types";

export interface TransferItem {
  key: string;
  label: string;
}

/** 常规列表与选择器只取未归档 Bot。 */
export const allBots = (state: { servers: Server[] }): Bot[] =>
  state.servers.flatMap((s) => s.bots.filter((b) => !b.archivedAt));

/** 继承关系展示仍需看到归档父/子名称。 */
export const allBotsIncludingArchived = (state: { servers: Server[] }): Bot[] =>
  state.servers.flatMap((s) => s.bots);

export const ownerOf = (
  state: { servers: Server[] },
  botId: string,
): Server | undefined =>
  state.servers.find((s) => s.bots.some((b) => b.id === botId));

/** 由已加载的定义摘要生成可选继承/导出/复制项。providers 与 skills 需已加载。 */
export function transferItems(bot: Pick<Bot, "providers" | "skills">): TransferItem[] {
  return [
    { key: "rules", label: "工作规则 · AGENTS.md" },
    { key: "memory", label: "记忆 · memory/" },
    ...bot.providers.map((provider) => ({
      key: `providers:${provider.id}`,
      label: provider.name || "未命名供应商",
    })),
    ...bot.skills.map((skill) => ({
      key: `skills:${skill.id}`,
      label: skill.name || "未命名 Skill",
    })),
  ];
}

/** 由压缩包 manifest 展开可勾选的导入项（只列包内实际包含的项） */
export function exportItems(manifest: BotArchiveManifest): TransferItem[] {
  const keys = new Set(manifest.keys);
  const items: TransferItem[] = [];
  if (keys.has("rules")) items.push({ key: "rules", label: "工作规则 · AGENTS.md" });
  if (keys.has("memory")) items.push({ key: "memory", label: "记忆 · memory/" });
  for (const provider of manifest.providers || []) {
    const key = `providers:${provider.id}`;
    if (keys.has(key)) items.push({ key, label: provider.name || "未命名供应商" });
  }
  for (const skill of manifest.skills || []) {
    const key = `skills:${skill.id}`;
    if (keys.has(key)) items.push({ key, label: skill.name || "未命名 Skill" });
  }
  return items;
}

export function itemLabel(items: TransferItem[], key: string): string {
  return items.find((item) => item.key === key)?.label || "已删除项目";
}
