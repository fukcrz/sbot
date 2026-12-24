import { useEffect, useState } from "react";
import { DialogShell } from "../../components/DialogShell";
import { Icon } from "../../components/Icon";
import { currentBot, useAppStore } from "../../store/appStore";
import { modelLabel, providerLabel } from "../../lib/utils";
import { presetOf } from "../../data/providers";
import { formatContext, modalityLabel } from "./shared";

export function AddModelDialog({ providerId }: { providerId: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const provider = bot?.providers.find((p) => p.id === providerId);
  const [catalog, setCatalog] = useState<CatalogModel[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [addingId, setAddingId] = useState("");

  const loadCatalog = () => {
    setLoading(true);
    setError("");
    void useAppStore
      .getState()
      .fetchProviderModels(providerId)
      .then((models) => setCatalog(models))
      .catch((err: unknown) => {
        setCatalog(null);
        setError(err instanceof Error ? err.message : "获取失败");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadCatalog();
  }, [providerId]);

  if (!bot || !provider) return null;
  const q = query.trim().toLowerCase();
  const remaining = (catalog ?? []).filter(
    (m) =>
      !provider.models.some((x) => x.model === m.id) &&
      (!q ||
        m.id.toLowerCase().includes(q) ||
        (m.name ?? "").toLowerCase().includes(q)),
  );

  const addModel = (m: CatalogModel) => {
    setAddingId(m.id);
    void state
      .saveProviderModel(provider.id, undefined, {
        name: m.name || m.id,
        model: m.id,
        contextWindow: m.contextWindow ?? 128000,
        ...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
        inputModalities: ["text"],
      })
      .then((ok) => {
        setAddingId("");
        if (ok) state.showToast("已添加 " + (m.name || m.id));
      });
  };

  return (
    <DialogShell
      title="添加模型"
      footer={
        <>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              state.openModal({ kind: "edit-model", providerId })
            }
          >
            手动添加
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => state.closeModal()}
          >
            关闭
          </button>
        </>
      }
    >
      <input
        type="search"
        placeholder="搜索模型"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {loading ? (
        <div className="empty">加载中</div>
      ) : error ? (
        <>
          <div className="empty">{error}</div>
          <button
            type="button"
            className="secondary full"
            onClick={loadCatalog}
          >
            <Icon name="refresh-cw" />
            重试
          </button>
        </>
      ) : catalog && catalog.length === 0 ? (
        <div className="empty">接口未返回模型</div>
      ) : remaining.length === 0 && !q ? (
        <div className="empty">已全部添加</div>
      ) : remaining.length === 0 ? (
        <div className="empty">没有匹配的模型</div>
      ) : (
        <div className="group modelList">
          {remaining.map((m) => (
            <button
              key={m.id}
              type="button"
              className="row"
              disabled={addingId === m.id}
              onClick={() => addModel(m)}
            >
              <span className="modelGlyph">
                <Icon name="plus" />
              </span>
              <span className="grow">
                {m.name || m.id}
                {m.name && m.name !== m.id && <small>{m.id}</small>}
              </span>
              <Icon name="chevron-right" />
            </button>
          ))}
        </div>
      )}
    </DialogShell>
  );
}

type CatalogModel = { id: string; name?: string; contextWindow?: number; maxTokens?: number };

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
    maxTokens: item?.maxTokens ? String(item.maxTokens) : "",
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
        const maxTokensText = fields.maxTokens.trim();
        const maxTokens = maxTokensText === "" ? undefined : Number(maxTokensText);
        if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
          state.showToast("单次输出上限必须是正整数");
          return false;
        }
        const ok = await state.saveProviderModel(provider.id, modelId, {
          name: fields.name.trim(),
          model: fields.model.trim(),
          contextWindow: fixed
            ? item!.contextWindow
            : Math.round(contextWindow),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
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
        <strong className="modelLabel">{providerLabel(provider)}</strong>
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
      <label className="field">
        <span>单次输出上限</span>
        <input
          name="maxTokens"
          type="number"
          min="1"
          step="1"
          placeholder="32768"
          value={fields.maxTokens}
          onChange={(e) => set({ maxTokens: e.target.value })}
        />
      </label>
      {item && (
        <button
          type="button"
          className="quiet danger"
          id="removeConfig"
          onClick={() =>
            state.confirmDelete(
              "删除模型？",
              `将从「${providerLabel(provider)}」移除「${modelLabel(item, providerLabel(provider))}」。`,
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