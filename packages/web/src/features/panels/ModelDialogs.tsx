import { useState } from "react";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
import { modelLabel } from "../../lib/utils";
import { presetOf } from "../../data/providers";
import { formatContext, modalityLabel } from "./shared";

export function EditModelDialog({
  providerId,
  modelId,
}: {
  providerId: string;
  modelId?: string;
}) {
  const state = useAppStore();
  const bot = currentBot(state);
  const provider = bot?.providers.find((p) => p.id === providerId);
  const item = provider?.models.find((m) => m.id === modelId);
  const [fields, setFields] = useState({
    name: item?.name || "",
    model: item?.model || "",
    contextWindow: item?.contextWindow ? String(item.contextWindow) : "",
    image: !!item?.inputModalities?.includes("image"),
  });
  if (!bot || !provider) return null;
  const set = (patch: Partial<typeof fields>) =>
    setFields((prev) => ({ ...prev, ...patch }));
  const presetEntry = item
    ? presetOf(provider.preset).models.find((m) => m.model === item.model)
    : undefined;
  const fixed = !!(item && presetEntry && item.contextWindow > 0);

  return (
    <DialogShell
      title={item ? "编辑模型" : "手动添加模型"}
      onSave={async () => {
        if (!fields.name.trim() || !fields.model.trim()) {
          state.showToast("请填写模型名和模型 ID");
          return false;
        }
        const contextWindow = Number(fields.contextWindow);
        if (!fixed && (!Number.isFinite(contextWindow) || contextWindow <= 0)) {
          state.showToast("请填写上下文窗口");
          return false;
        }
        const ok = await state.saveProviderModel(provider.id, modelId, {
          name: fields.name.trim(),
          model: fields.model.trim(),
          contextWindow: fixed
            ? item!.contextWindow
            : Math.round(contextWindow),
          inputModalities: fixed
            ? item!.inputModalities
            : fields.image
              ? ["text", "image"]
              : ["text"],
        });
        if (!ok) return false;
      }}
    >
      <div className="field">
        <span>供应商</span>
        <strong>{provider.name}</strong>
      </div>
      <label className="field">
        <span>模型名</span>
        <input
          name="name"
          type="text"
          required
          value={fields.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </label>
      <label className="field">
        <span>模型 ID</span>
        <input
          name="model"
          type="text"
          required
          value={fields.model}
          onChange={(e) => set({ model: e.target.value })}
        />
      </label>
      {fixed ? (
        <>
          <div className="field">
            <span>上下文窗口</span>
            <strong>{formatContext(item!.contextWindow)}</strong>
          </div>
          <div className="field">
            <span>输入模态</span>
            <strong>{modalityLabel(item!.inputModalities)}</strong>
          </div>
        </>
      ) : (
        <>
          <label className="field">
            <span>上下文窗口</span>
            <input
              name="contextWindow"
              type="number"
              min="1"
              step="1"
              required
              value={fields.contextWindow}
              onChange={(e) => set({ contextWindow: e.target.value })}
            />
          </label>
          <label className="field checkField">
            <input
              type="checkbox"
              checked={fields.image}
              onChange={(e) => set({ image: e.target.checked })}
            />
            <span>支持图片输入</span>
          </label>
        </>
      )}
      {item && (
        <button
          type="button"
          className="quiet danger"
          id="removeConfig"
          onClick={() =>
            state.confirmDelete(
              "删除模型？",
              `将从「${provider.name}」移除「${modelLabel(item, provider.name)}」。`,
              () => state.deleteProviderModel(provider.id, item.id),
            )
          }
        >
          删除模型
        </button>
      )}
    </DialogShell>
  );
}