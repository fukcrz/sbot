import { useAppStore, panelTitles } from "../../store/appStore";
import {
  HomePanel,
  DefinitionPanel,
  ModelsPanel,
  ProviderPanel,
  TiersPanel,
  MemoryPanel,
  SkillsPanel,
  SkillFilesPanel,
  McpPanel,
  RoutinesPanel,
  HeartbeatPanel,
  RunsPanel,
} from "./CorePanels";
import { InheritPanel, TransferPanel } from "./TransferPanels";
import { UsagePanel } from "./UsagePanel";
import { Icon } from "../../components/Icon";

function PanelContent({ panelKey }: { panelKey: string }) {
  switch (panelKey) {
    case "home":
      return <HomePanel />;
    case "soul":
      return <DefinitionPanel field="soul" />;
    case "rules":
      return <DefinitionPanel field="rules" />;
    case "models":
      return <ModelsPanel />;
    case "provider":
      return <ProviderPanel />;
    case "tiers":
      return <TiersPanel />;
    case "memory":
      return <MemoryPanel />;
    case "skills":
      return <SkillsPanel />;
    case "skillFiles":
      return <SkillFilesPanel />;
    case "mcp":
      return <McpPanel />;
    case "routines":
      return <RoutinesPanel />;
    case "heartbeat":
      return <HeartbeatPanel />;
    case "runs":
      return <RunsPanel />;
    case "inherit":
      return <InheritPanel />;
    case "transfer":
      return <TransferPanel />;
    case "usage":
      return <UsagePanel />;
    default:
      return null;
  }
}

export function Panel() {
  const path = useAppStore((s) => s.panelPath);
  const backPanel = useAppStore((s) => s.backPanel);
  const closePanel = useAppStore((s) => s.closePanel);
  const key = path.at(-1);
  if (!key) return <aside id="panel" hidden />;
  return (
    <aside id="panel">
      <header>
        <button
          className="ib"
          title="返回"
          hidden={path.length === 1}
          onClick={backPanel}
        >
          <Icon name="chevron-left" />
        </button>
        <strong className="grow" id="panelTitle">
          {panelTitles[key]}
        </strong>
        <button className="ib" title="关闭详情" onClick={closePanel}>
          <Icon name="x" />
        </button>
      </header>
      <div id="panelBody">
        <PanelContent panelKey={key} />
      </div>
    </aside>
  );
}
