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
