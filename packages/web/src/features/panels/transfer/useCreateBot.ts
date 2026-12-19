import type {
  BotDefinitionExport,
  BotSummary,
  Shape,
} from "../../../types";
import type { AppState } from "../../../store/types";

export interface NewBotDraft {
  name: string;
  role: string;
  color: string;
  shape: Shape;
}

export interface CreateBotParams {
  store: AppState;
  draft: NewBotDraft;
  target: string;
  targetServer: AppState["servers"][number] | undefined;
  mode: "blank" | "copy" | "inherit" | "import";
  currentSource: { id: string } | null;
  selected: string[];
  pendingImport: BotDefinitionExport | null;
  importSelected: string[];
}

/** 把新建 Bot 弹窗的三种来源拼成创建请求并提交，返回是否创建成功 */
export async function createBotFromDraft({
  store,
  draft,
  target,
  targetServer,
  mode,
  currentSource,
  selected,
  pendingImport,
  importSelected,
}: CreateBotParams): Promise<boolean> {
  const name = draft.name.trim();
  if (!name) {
    store.showToast("请输入 Bot 名称");
    return false;
  }
  if (!targetServer) {
    store.showToast("请选择目标服务器");
    return false;
  }
  const base = {
    name,
    role: draft.role.trim(),
    color: draft.color,
    shape: draft.shape as Shape,
  };
  let created: BotSummary | undefined;
  if (mode === "blank") {
    created = await store.createBotOnServer(target, { ...base, mode: "blank" });
  } else if (mode === "copy" || mode === "inherit") {
    if (!currentSource) {
      store.showToast("请选择来源 Bot");
      return false;
    }
    created = await store.createBotOnServer(target, {
      ...base,
      mode,
      sourceBotId: currentSource.id,
      selectedKeys: selected,
    });
  } else {
    if (!pendingImport) {
      store.showToast("请先选择有效的 Bot 文件");
      return false;
    }
    const chosen = new Set(importSelected);
    const definition: BotDefinitionExport = {
      format: "sbot-bot-definition",
      version: 1,
      name: pendingImport.name || name,
      role: pendingImport.role || "",
      color: pendingImport.color || draft.color,
      shape: pendingImport.shape || draft.shape,
      soul: chosen.has("soul") ? pendingImport.soul || "" : "",
      rules: chosen.has("rules") ? pendingImport.rules || "" : "",
      providers: (pendingImport.providers || []).filter((provider) =>
        chosen.has(`providers:${provider.id}`),
      ),
      skills: (pendingImport.skills || []).filter((skill) =>
        chosen.has(`skills:${skill.id}`),
      ),
      memory: [],
    };
    created = await store.createBotOnServer(target, {
      ...base,
      mode: "import",
      definition,
    });
  }
  if (!created) return false;
  store.showToast("已创建 " + name);
  if (created.counts.models === 0) store.setPanel("models");
  return true;
}
