import type { Bot, BotDefinitionExport, Server } from "../types";

export interface TransferItem {
  key: string;
  label: string;
}

export const allBots = (state: { servers: Server[] }): Bot[] =>
  state.servers.flatMap((s) => s.bots);

export const ownerOf = (
  state: { servers: Server[] },
  botId: string,
): Server | undefined =>
  state.servers.find((s) => s.bots.some((b) => b.id === botId));

/** 由已加载的定义摘要生成可选继承/导出/复制项。providers 与 skills 需已加载。 */
export function transferItems(bot: Pick<Bot, "providers" | "skills">): TransferItem[] {
  return [
    { key: "soul", label: "身份 · SOUL.md" },
    { key: "rules", label: "工作规则 · AGENTS.md" },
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

export function exportItems(def: BotDefinitionExport): TransferItem[] {
  return [
    { key: "soul", label: "身份 · SOUL.md" },
    { key: "rules", label: "工作规则 · AGENTS.md" },
    ...(def.providers || []).map((provider) => ({
      key: `providers:${provider.id}`,
      label: provider.name || "未命名供应商",
    })),
    ...(def.skills || []).map((skill) => ({
      key: `skills:${skill.id}`,
      label: skill.name || "未命名 Skill",
    })),
  ];
}

export function itemLabel(items: TransferItem[], key: string): string {
  return items.find((item) => item.key === key)?.label || "已删除项目";
}
