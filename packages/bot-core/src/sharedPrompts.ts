import fs from "node:fs";
import path from "node:path";
import { section, type PromptSection } from "@earendil-works/pi-durable";
import type { CoreHost } from "./host.ts";

function readRules(host: CoreHost, botId: string): string | undefined {
  try {
    const text = fs.readFileSync(path.join(host.botDirOf(botId), "AGENTS.md"), "utf8").trim();
    return text || undefined;

  } catch {
    // AGENTS.md 不存在或不可读：视为无规则
    return undefined;
  }
}

export function sharedBotPromptSections(host: CoreHost, botId: string): PromptSection[] {
  return [
    section("sbot-rules", () => readRules(host, botId)),
    section("sbot-skills", async () => {
      const skills = await host.skillViews(botId);
      if (skills.length === 0) return undefined;
      return [
        "可用 Skill（按需加载，不要预先读取全部内容）：",
        ...skills.map((skill) => `- ${skill.name}: ${skill.description || "无描述"}（skills/${skill.id}/SKILL.md）`),
        "Worker 根据索引判断当前任务相关的 Skill，并使用 read 读取其 SKILL.md。Bot 派发相关任务时，将 Skill 路径交给 Worker。",
      ].join("\n");
    }),
  ];
}
