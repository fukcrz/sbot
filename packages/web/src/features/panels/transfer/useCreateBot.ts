import type { BotSummary, Shape } from "../../../types";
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
  pendingArchive: File | null;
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
  pendingArchive,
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
    if (!pendingArchive) {
      store.showToast("请先选择有效的 Bot 压缩包");
      return false;
    }
    if (importSelected.length === 0) {
      store.showToast("请选择要导入的内容");
      return false;
    }
    created = await store.createBotFromArchiveOnServer(target, {
      ...base,
      archive: pendingArchive,
      keys: importSelected,
    });
  }
  if (!created) return false;
  store.showToast("已创建 " + name);
  if (created.counts.models === 0) store.setPanel("models");
  return true;
}
