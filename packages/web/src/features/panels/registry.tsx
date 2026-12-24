import type { ReactNode } from "react";
import type { PanelKey } from "../../store/types";
import {
  HomePanel,
  DefinitionPanel,
  ModelsPanel,
  ProviderPanel,
} from "./BotPanels";
import {
  MemoryPanel,
  SkillsPanel,
  SkillFilesPanel,
  RoutinesPanel,
  CompactionPanel,
  QuestionTimeoutPanel,
} from "./KnowledgePanels";
import { InheritPanel, TransferPanel } from "./TransferPanels";
import { UsagePanel } from "./UsagePanel";
import { MattersPanel } from "./MattersPanel";

export interface PanelDef {
  title: string;
  render: () => ReactNode;
}

/**
 * 面板注册表：key 的完整性由 `Record<PanelKey, PanelDef>` 在编译期强制。
 * store 侧的 `ensurePanelData` 仍按 key 分派预加载，是剩余的一处同清单。
 */
export const PANEL_DEFS: Record<PanelKey, PanelDef> = {
  home: { title: "Bot 资料", render: () => <HomePanel /> },
  rules: { title: "工作规则", render: () => <DefinitionPanel field="rules" /> },
  models: { title: "模型列表", render: () => <ModelsPanel /> },
  provider: { title: "供应商", render: () => <ProviderPanel /> },
  memory: { title: "记忆", render: () => <MemoryPanel /> },
  skills: { title: "Skill", render: () => <SkillsPanel /> },
  skillFiles: { title: "Skill 详情", render: () => <SkillFilesPanel /> },
  routines: { title: "Routine", render: () => <RoutinesPanel /> },
  compaction: { title: "上下文压缩", render: () => <CompactionPanel /> },
  questionTimeout: { title: "提问超时", render: () => <QuestionTimeoutPanel /> },
  matters: { title: "事项", render: () => <MattersPanel /> },
  inherit: { title: "继承关系", render: () => <InheritPanel /> },
  transfer: { title: "导入与导出", render: () => <TransferPanel /> },
  usage: { title: "用量统计", render: () => <UsagePanel /> },
};
