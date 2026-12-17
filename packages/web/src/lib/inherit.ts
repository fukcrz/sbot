import type { AppState } from "../store/appStore";
import type { Bot, BotDefs, Server } from "../types";
import { allModels } from "./utils";

const cloneValue = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const providerSnapshot = (provider: any) => ({
  ...cloneValue(provider),
  loginState: "idle",
});

export const definitionKeys = ["soul", "rules"];
export const kinds = ["providers", "tiers", "skills", "mcp"] as const;

export const allBots = (state: { servers: Server[] }) =>
  state.servers.flatMap((s) => s.bots);

export const ownerOf = (state: { servers: Server[] }, id: string) =>
  state.servers.find((s) => s.bots.some((b) => b.id === id));

export function keysFor(source: { defs?: Partial<BotDefs> }): string[] {
  return [
    ...definitionKeys,
    ...kinds.flatMap((kind) =>
      (source.defs?.[kind] || []).map((item) => `${kind}:${item.id}`),
    ),
  ];
}

export function nameFor(
  key: string,
  source: { defs?: Partial<BotDefs> },
): string {
  if (key === "soul") return "身份 · SOUL.md";
  if (key === "rules") return "工作规则 · AGENTS.md";
  if (key.startsWith("providers:")) {
    const provider = source.defs?.providers?.find(
      (item) => "providers:" + item.id === key,
    );
    return provider?.name || "已删除项目";
  }
  if (key.startsWith("tiers:"))
    return (
      source.defs?.tiers?.find((item) => item.id === key.split(":")[1])?.name ||
      "已删除项目"
    );
  const [kind, id] = key.split(":");
  const list = (source.defs as any)?.[kind] as
    | { id: string; name: string }[]
    | undefined;
  return list?.find((item) => item.id === id)?.name || "已删除项目";
}

export function descendantIds(state: { servers: Server[] }, sourceId: string) {
  const result = new Set([sourceId]);
  const queue = [sourceId];
  const bots = allBots(state);
  while (queue.length) {
    const parentId = queue.shift()!;
    for (const child of bots) {
      if (child.parentId === parentId && !result.has(child.id)) {
        result.add(child.id);
        queue.push(child.id);
      }
    }
  }
  return result;
}

export function markOverrideOn(bot: Bot, key: string) {
  bot.overrides ||= [];
  if (bot.parentId && !bot.overrides.includes(key)) bot.overrides.push(key);
}

export function reconcileLinks(
  current: Bot,
  parent: Bot,
  nextLinks: string[],
) {
  const prior = new Set(current.links || []);
  const next = new Set(nextLinks);
  const overridden = new Set(current.overrides || []);
  for (const key of definitionKeys as ("soul" | "rules")[]) {
    if (next.has(key) && !overridden.has(key))
      current.defs[key] = parent.defs[key];
  }
  for (const kind of kinds) {
    const old = current.defs[kind] || [];
    const parentItems = parent.defs[kind] || [];
    const byId = new Map(parentItems.map((item) => [item.id, item]));
    const result: any[] = [];
    const seen = new Set<string>();
    for (const item of old) {
      const key = `${kind}:${item.id}`;
      if (prior.has(key) && next.has(key) && !overridden.has(key)) continue;
      result.push(item);
      seen.add(item.id);
    }
    for (const item of parentItems) {
      const key = `${kind}:${item.id}`;
      if (!next.has(key) || overridden.has(key) || seen.has(item.id))
        continue;
      if (prior.has(key) && !byId.has(item.id)) continue;
      result.push(kind === "providers" ? providerSnapshot(item) : cloneValue(item));
      seen.add(item.id);
    }
    current.defs[kind] = result;
  }
  current.links = [...next];
  current.overrides = current.overrides.filter((key) => next.has(key));
}

function syncBot(state: AppState, current: Bot) {
  const parent = allBots(state).find((b) => b.id === current.parentId);
  if (!parent) return;
  const links = new Set(current.links || []);
  const overrides = new Set(current.overrides || []);
  for (const key of definitionKeys as ("soul" | "rules")[]) {
    if (links.has(key) && !overrides.has(key))
      current.defs[key] = parent.defs[key];
  }
  for (const kind of kinds) {
    const old = current.defs[kind] || [];
    const parentItems = parent.defs[kind] || [];
    const parentById = new Map(parentItems.map((item) => [item.id, item]));
    const result: any[] = [];
    const seen = new Set<string>();
    for (const item of old) {
      const key = `${kind}:${item.id}`;
      const wasLinked = links.has(key);
      const isOverridden = overrides.has(key);
      if (!wasLinked || isOverridden) {
        result.push(item);
        seen.add(item.id);
        continue;
      }
      const upstream = parentById.get(item.id);
      if (upstream) {
        result.push(
          kind === "providers" ? providerSnapshot(upstream) : cloneValue(upstream),
        );
        seen.add(item.id);
      }
    }
    for (const item of parentItems) {
      const key = `${kind}:${item.id}`;
      if (links.has(key) && !seen.has(item.id) && !overrides.has(key)) {
        result.push(
          kind === "providers" ? providerSnapshot(item) : cloneValue(item),
        );
        seen.add(item.id);
      }
    }
    current.defs[kind] = result;
  }
}

export function syncAllBots(state: AppState) {
  const bots = allBots(state);
  for (const current of bots) {
    if (current.parentId && !bots.some((b) => b.id === current.parentId)) {
      current.parentId = "";
      current.links = [];
      current.overrides = [];
    }
  }
  const done = new Set<string>();
  const active = new Set<string>();
  const visit = (current: Bot) => {
    if (done.has(current.id) || active.has(current.id)) return;
    active.add(current.id);
    const parent = bots.find((b) => b.id === current.parentId);
    if (parent && active.has(parent.id)) {
      current.parentId = "";
      current.links = [];
      current.overrides = [];
    } else if (parent) visit(parent);
    active.delete(current.id);
    syncBot(state, current);
    const { providers, tiers } = current.defs;
    const ids = new Set(
      providers.flatMap((provider) => provider.models.map((m) => m.id)),
    );
    for (const tier of tiers)
      tier.routes = tier.routes.filter((r) => ids.has(r.modelId));
    if (
      !current.defs.providers.some((provider) =>
        provider.models.some((m) => "model:" + m.id === current.modelRef),
      ) &&
      !tiers.some((t) => "tier:" + t.id === current.modelRef)
    )
      current.modelRef = "";
    done.add(current.id);
  };
  for (const current of bots) visit(current);
}

export function importedDefinition(data: any): BotDefs {
  return {
    soul: typeof data?.defs?.soul === "string" ? data.defs.soul : "",
    rules: typeof data?.defs?.rules === "string" ? data.defs.rules : "",
    providers: Array.isArray(data?.defs?.providers)
      ? data.defs.providers.map((provider: any) => ({
          headers: [],
          ...provider,
          loginState: "idle",
        }))
      : [],
    tiers: Array.isArray(data?.defs?.tiers)
      ? data.defs.tiers.map((tier: any) => ({
          ...tier,
          routes: Array.isArray(tier.routes) ? tier.routes : [],
        }))
      : [],
    skills: Array.isArray(data?.defs?.skills) ? data.defs.skills : [],
    mcp: Array.isArray(data?.defs?.mcp) ? data.defs.mcp : [],
  };
}

export function exportedDefinition(
  source: Bot,
  selected: string[],
  includeKey = false,
) {
  const set = new Set(selected);
  const defs: Partial<BotDefs> = {};
  for (const key of definitionKeys as ("soul" | "rules")[])
    if (set.has(key)) defs[key] = source.defs[key];
  for (const kind of kinds) {
    (defs as any)[kind] = (source.defs[kind] || [])
      .filter((item) => set.has(`${kind}:${item.id}`))
      .map((item) => cloneValue(item));
  }
  const providers = (defs.providers || []) as any[];
  if (!includeKey)
    for (const provider of providers) {
      if ("apiKey" in provider) provider.apiKey = "";
      if ("key" in provider) provider.key = "";
      if ("credential" in provider) provider.credential = "";
    }
  for (const provider of providers) {
    if (provider.loginState) provider.loginState = "idle";
  }
  const modelIds = new Set(
    providers.flatMap((provider) =>
      (provider.models || []).map((model: any) => model.id),
    ),
  );
  for (const tier of defs.tiers || [])
    tier.routes = (tier.routes || []).filter((r) => modelIds.has(r.modelId));
  const tierIds = new Set((defs.tiers || []).map((tier) => tier.id));
  const modelRef = source.modelRef || "";
  const refValid =
    [...modelIds].some((id) => `model:${id}` === modelRef) ||
    [...tierIds].some((id) => `tier:${id}` === modelRef);
  return {
    name: source.name,
    role: source.role || "",
    color: source.color,
    shape: source.shape,
    defs,
    modelRef: refValid ? modelRef : "",
  };
}

export function copySelected(
  target: { defs: BotDefs },
  source: { defs?: Partial<BotDefs> },
  selected: string[],
) {
  const set = new Set(selected);
  for (const key of definitionKeys as ("soul" | "rules")[]) {
    if (set.has(key) && source.defs?.[key] !== undefined)
      target.defs[key] = source.defs[key]!;
  }
  for (const kind of kinds) {
    const items = (source.defs?.[kind] || []) as any[];
    (target.defs as any)[kind] = items
      .filter((item) => set.has(`${kind}:${item.id}`))
      .map((item) => {
        const copy = cloneValue(item);
        if (kind === "providers") {
          copy.loginState = "idle";
          copy.apiKey = "";
        }
        return copy;
      });
  }
}
