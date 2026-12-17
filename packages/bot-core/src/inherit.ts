import type { ProviderView, SkillView } from "@sbot/protocol";
import type { StoredBot } from "./botData.ts";

export const SOUL_KEY = "soul";
export const RULES_KEY = "rules";

export function providerKey(providerId: string): string {
  return `providers:${providerId}`;
}

export function skillKey(skillId: string): string {
  return `skills:${skillId}`;
}

export interface InheritItem {
  key: string;
  label: string;
}

/** Bot 当前自身定义的可继承项（以当前定义的 id 为准） */
export function inheritItemsOf(providers: Array<{ id: string; name: string }>, skills: Array<{ id: string; name: string }>): InheritItem[] {
  const items: InheritItem[] = [
    { key: SOUL_KEY, label: "身份 · SOUL.md" },
    { key: RULES_KEY, label: "工作规则 · AGENTS.md" },
  ];
  for (const provider of providers) {
    items.push({ key: providerKey(provider.id), label: `供应商 · ${provider.name}` });
  }
  for (const skill of skills) {
    items.push({ key: skillKey(skill.id), label: `Skill · ${skill.name}` });
  }
  return items;
}

export function labelForKey(key: string, providers: ProviderView[], skills: SkillView[]): string {
  if (key === SOUL_KEY) return "身份 · SOUL.md";
  if (key === RULES_KEY) return "工作规则 · AGENTS.md";
  if (key.startsWith("providers:")) {
    const id = key.slice("providers:".length);
    const provider = providers.find((item) => item.id === id);
    return `供应商 · ${provider ? provider.name : id}`;
  }
  if (key.startsWith("skills:")) {
    const id = key.slice("skills:".length);
    const skill = skills.find((item) => item.id === id);
    return `Skill · ${skill ? skill.name : id}`;
  }
  return key;
}

export function providerKeysOf(bot: StoredBot): string[] {
  return bot.providers.map((provider) => providerKey(provider.id));
}

export function isValidKeyShape(key: string): boolean {
  return key === SOUL_KEY || key === RULES_KEY || key.startsWith("providers:") || key.startsWith("skills:");
}
