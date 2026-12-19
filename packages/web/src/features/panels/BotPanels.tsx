import { useEffect, useState } from "react";
import type {
  ProviderAuthMethod,
  ProviderHeader,
  ProviderView,
  SelectOption,
} from "../../types";
import { Icon } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
import { allBots, ownerOf } from "../../lib/inherit";
import {
  allModels,
  modelLabel,
  modelLabelForRef,
  usableModels,
} from "../../lib/utils";
import {
  apiProtocols,
  customPreset,
  presetOf,
  providerPresets,
} from "../../data/providers";
import {
  formatContext,
  levels,
  levelLabel,
  modalityLabel,
  Row,
} from "./shared";

export function HomePanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const server = ownerOf(state, bot.id) || state.servers[0];
  const selectedLabel = bot.modelRef.startsWith("model:")
    ? modelLabelForRef(bot) || "未设置"
    : "未设置";
  const modelCount = bot.providersLoaded
    ? allModels(bot.providers).length
    : bot.counts.models;

  const removeBot = () => {
    const children = allBots(state).filter((item) => item.parentId === bot.id);
    state.confirmDelete(
      "删除 Bot？",
      `将删除「${bot.name}」${
        children.length
          ? `；其直接继承者「${children.map((item) => item.name).join("、")}」保留当前定义并解除继承`
          : ""
      }。`,
      () => state.deleteBot(bot.id),
    );
  };

  return (
    <>
      <div className="profile">
        <Avatar bot={bot} status={bot.status} />
        <strong>{bot.name}</strong>
        <small>{bot.role || server?.name}</small>
        <button
          type="button"
          className="secondary"
          onClick={() => state.openModal({ kind: "edit-profile" })}
        >
          编辑资料
        </button>
      </div>
      <div className="group">
        <button
          type="button"
          className="row"
          onClick={() => state.openModal({ kind: "choose-model" })}
        >
          <Icon name="cpu" />
          <span className="grow">使用模型</span>
          <span className="muted">{selectedLabel}</span>
          <Icon name="chevron-right" />
        </button>
        <button
          type="button"
          className="row"
          onClick={() => state.openModal({ kind: "choose-thinking" })}
        >
          <Icon name="brain" />
          <span className="grow">思考等级</span>
          <span className="muted">{levelLabel(bot.thinking || "low")}</span>
          <Icon name="chevron-right" />
        </button>
        <Row
          symbol="contact"
          title="身份"
          value="SOUL.md"
          onClick={() => state.goPanel("soul")}
        />
        <Row
          symbol="scroll-text"
          title="工作规则"
          value="AGENTS.md"
          onClick={() => state.goPanel("rules")}
        />
        <Row
          symbol="brain"
          title="记忆"
          value={bot.counts.memory}
          onClick={() => state.goPanel("memory")}
        />
        <Row
          symbol="puzzle"
          title="Skill"
          value={bot.counts.skills}
          onClick={() => state.goPanel("skills")}
        />
      </div>
      <div className="group">
        <Row
          symbol="cpu"
          title="模型列表"
          value={modelCount}
          onClick={() => state.goPanel("models")}
        />
        <Row
          symbol="chart-no-axes-combined"
          title="用量统计"
          value="Token"
          onClick={() => state.goPanel("usage")}
        />
      </div>
      <div className="group">
        <Row
          symbol="calendar-clock"
          title="Routine"
          value={bot.counts.routines}
          onClick={() => state.goPanel("routines")}
        />
        <Row
          symbol="activity"
          title="心跳"
          value={bot.heartbeat.enabled ? "已开启" : "已关闭"}
          onClick={() => state.goPanel("heartbeat")}
        />
      </div>
      <div className="group">
        <Row
          symbol="git-branch"
          title="继承关系"
          value={
            allBots(state).find((x) => x.id === bot.parentId)?.name || "独立"
          }
          onClick={() => state.goPanel("inherit")}
        />
        <Row
          symbol="arrow-left-right"
          title="导入与导出"
          onClick={() => state.goPanel("transfer")}
        />
      </div>
      <button type="button" className="quiet danger" onClick={removeBot}>
        删除 Bot
      </button>
    </>
  );
}

export function DefinitionPanel({ field }: { field: "soul" | "rules" }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const loaded = bot?.defs[field];
  const [value, setValue] = useState(loaded ?? "");
  useEffect(() => {
    if (loaded !== undefined) setValue(loaded);
  }, [loaded, bot?.id]);
  if (!bot) return null;
  if (loaded === undefined) return <div className="empty">加载中</div>;
  const save = async () => {
    if (loaded !== value) await state.saveDefinition(field, value);
    else state.backPanel();
  };
  return (
    <>
      <label className="field">
        <span>{field === "soul" ? "SOUL" : "AGENTS"}.md</span>
        <textarea
          id="definition"
          className="editor"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <button type="button" className="primary" onClick={() => void save()}>
        保存
      </button>
    </>
  );
}

const presetOptions: SelectOption[] = [
  ...providerPresets.map((p) => [p.id, p.name] as SelectOption),
  [customPreset.id, customPreset.name],
];

const authName = (method: ProviderAuthMethod) =>
  method === "oauth" ? "账号登录" : method === "none" ? "无需认证" : "API Key";

const authOptions = (auth: ProviderAuthMethod[]): SelectOption[] =>
  auth.map((method) => [method, authName(method)]);

const authLabel = (provider: ProviderView) =>
  provider.authMethod === "none"
    ? "无需认证"
    : provider.authMethod === "oauth"
      ? provider.loginState === "connected"
        ? "已登录"
        : provider.loginState === "waiting"
          ? "等待授权"
          : "未登录"
      : provider.hasApiKey
        ? "API Key 已配置"
        : "API Key 未配置";

function HeadersEditor({
  headers,
  onChange,
}: {
  headers: ProviderHeader[];
  onChange: (headers: ProviderHeader[]) => void;
}) {
  return (
    <div className="field">
      <span>请求头</span>
      {headers.map((header, index) => (
        <div key={index} className="line headerRow">
          <input
            aria-label="请求头名称"
            type="text"
            placeholder="名称"
            value={header.name}
            onChange={(e) =>
              onChange(
                headers.map((h, i) =>
                  i === index ? { ...h, name: e.target.value } : h,
                ),
              )
            }
          />
          <input
            aria-label="请求头值"
            type="text"
            placeholder="值"
            value={header.value}
            onChange={(e) =>
              onChange(
                headers.map((h, i) =>
                  i === index ? { ...h, value: e.target.value } : h,
                ),
              )
            }
          />
          <button
            type="button"
            className="ib"
            title="移除"
            onClick={() => onChange(headers.filter((_, i) => i !== index))}
          >
            <Icon name="x" />
          </button>
        </div>
      ))}
      <button
        type="button"
        className="secondary full"
        onClick={() => onChange([...headers, { name: "", value: "" }])}
      >
        <Icon name="plus" />
        添加请求头
      </button>
    </div>
  );
}

export function ModelsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  if (!bot.providersLoaded)
    return (
      <>
        <div className="empty">加载中</div>
        <button
          type="button"
          className="secondary full"
          onClick={() => state.openModal({ kind: "add-provider" })}
        >
          <Icon name="plus" />
          添加供应商
        </button>
      </>
    );
  const providers = bot.providers;
  return (
    <>
      {providers.length ? (
        providers.map((provider) => (
          <div key={provider.id} className="group modelList providerGroup">
            <button
              type="button"
              className="row"
              onClick={() => state.openProvider(provider.id)}
            >
              <span className="modelGlyph">
                <Icon name="plug" />
              </span>
              <span className="grow">
                {provider.name}
                <small>
                  {authLabel(provider)} · {provider.models.length} 个模型
                </small>
              </span>
              <Icon name="chevron-right" />
            </button>
            {provider.models.map((model) => (
              <button
                key={model.id}
                type="button"
                className="row modelChild"
                onClick={() =>
                  state.openModal({
                    kind: "edit-model",
                    providerId: provider.id,
                    modelId: model.id,
                  })
                }
              >
                <span className="modelGlyph">
                  <Icon name="cpu" />
                </span>
                <span className="grow">
                  {modelLabel(model, provider.name)}
                  <small>{model.model || "未设置模型 ID"}</small>
                </span>
                <Icon name="chevron-right" />
              </button>
            ))}
          </div>
        ))
      ) : (
        <div className="empty">暂无供应商</div>
      )}
      <button
        type="button"
        className="secondary full"
        onClick={() => state.openModal({ kind: "add-provider" })}
      >
        <Icon name="plus" />
        添加供应商
      </button>
    </>
  );
}

export function AddProviderDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  const [presetId, setPresetId] = useState(providerPresets[0].id);
  const preset = presetOf(presetId);
  const custom = presetId === customPreset.id;
  const [fields, setFields] = useState({
    name: preset.name,
    api: preset.api,
    baseUrl: preset.baseUrl,
    authMethod: preset.auth[0] as ProviderAuthMethod,
  });
  const [headers, setHeaders] = useState<ProviderHeader[]>([]);
  if (!bot) return null;

  const set = (patch: Partial<typeof fields>) =>
    setFields((prev) => ({ ...prev, ...patch }));

  const choosePreset = (id: string) => {
    const next = presetOf(id);
    setPresetId(id);
    setFields({
      name: id === customPreset.id ? "" : next.name,
      api: next.api,
      baseUrl: next.baseUrl,
      authMethod: next.auth[0],
    });
    setHeaders([]);
  };

  return (
    <DialogShell
      title="添加供应商"
      saveLabel="添加"
      onSave={async () => {
        const created = await state.saveProvider({
          preset: presetId,
          name: fields.name.trim(),
          api: fields.api,
          baseUrl: fields.baseUrl.trim(),
          headers: custom ? headers.filter((h) => h.name.trim()) : [],
          authMethod: fields.authMethod,
        });
        if (!created) return false;
        state.openProvider(created.id);
      }}
    >
      <div className="field">
        <span>供应商</span>
        <CustomSelect
          label="供应商"
          options={presetOptions}
          value={presetId}
          onChange={choosePreset}
          searchable={false}
        />
      </div>
      <label className="field">
        <span>名称</span>
        <input
          name="name"
          type="text"
          required
          value={fields.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </label>
      {custom && (
        <div className="field">
          <span>协议</span>
          <CustomSelect
            label="协议"
            options={apiProtocols}
            value={fields.api}
            onChange={(api) => set({ api })}
            searchable={false}
          />
        </div>
      )}
      <label className="field">
        <span>API 地址</span>
        <input
          name="baseUrl"
          type="text"
          value={fields.baseUrl}
          onChange={(e) => set({ baseUrl: e.target.value })}
        />
      </label>
      {custom && <HeadersEditor headers={headers} onChange={setHeaders} />}
      <div className="field">
        <span>认证方式</span>
        <CustomSelect
          label="认证方式"
          options={authOptions(preset.auth)}
          value={fields.authMethod}
          onChange={(value) => set({ authMethod: value as ProviderAuthMethod })}
          searchable={false}
        />
      </div>
    </DialogShell>
  );
}

export function EditProviderDialog({ providerId }: { providerId: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const item = bot?.providers.find((p) => p.id === providerId);
  const custom = item?.preset === customPreset.id;
  const [fields, setFields] = useState({
    name: item?.name || "",
    api: item?.api || "",
    baseUrl: item?.baseUrl || "",
  });
  const [headers, setHeaders] = useState<ProviderHeader[]>(item?.headers || []);
  if (!bot || !item) return null;

  return (
    <DialogShell
      title="编辑供应商"
      onSave={async () => {
        await state.updateProvider(item.id, {
          name: fields.name.trim(),
          api: fields.api,
          baseUrl: fields.baseUrl.trim(),
          headers: custom ? headers.filter((h) => h.name.trim()) : [],
        });
      }}
    >
      <label className="field">
        <span>名称</span>
        <input
          name="name"
          type="text"
          required
          value={fields.name}
          onChange={(e) => setFields((f) => ({ ...f, name: e.target.value }))}
        />
      </label>
      {custom && (
        <div className="field">
          <span>协议</span>
          <CustomSelect
            label="协议"
            options={apiProtocols}
            value={fields.api}
            onChange={(api) => setFields((f) => ({ ...f, api }))}
            searchable={false}
          />
        </div>
      )}
      <label className="field">
        <span>API 地址</span>
        <input
          name="baseUrl"
          type="text"
          value={fields.baseUrl}
          onChange={(e) => setFields((f) => ({ ...f, baseUrl: e.target.value }))}
        />
      </label>
      {custom && <HeadersEditor headers={headers} onChange={setHeaders} />}
    </DialogShell>
  );
}

export function ProviderPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const provider = bot?.providers.find((p) => p.id === state.providerId);
  const [apiKey, setApiKey] = useState("");
  const [code, setCode] = useState("");
  const [catalog, setCatalog] = useState<Array<{ id: string; name?: string }> | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  if (!bot) return null;
  if (!bot.providersLoaded) return <div className="empty">加载中</div>;
  if (!provider)
    return <div className="empty">内容已移除，请返回列表。</div>;
  const preset = presetOf(provider.preset);
  const custom = provider.preset === customPreset.id;
  const hint = bot.loginHints?.[provider.id];
  const remaining = catalog
    ? catalog.filter((m) => !provider.models.some((x) => x.model === m.id))
    : [];

  return (
    <>
      <div className="line">
        <div className="grow" style={{ overflowWrap: "anywhere" }}>
          <strong>{provider.name}</strong>
          <small>{custom ? customPreset.name : preset.name}</small>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            state.openModal({ kind: "edit-provider", providerId: provider.id })
          }
        >
          编辑
        </button>
      </div>

      <div className="section">认证</div>
      <div className="group providerAuth">
        <div className="field">
          <span>认证方式</span>
          <CustomSelect
            label="认证方式"
            options={authOptions(preset.auth)}
            value={provider.authMethod}
            onChange={(value) =>
              void state.setProviderAuth(
                provider.id,
                value as ProviderAuthMethod,
              )
            }
            searchable={false}
          />
        </div>
        {provider.authMethod === "api_key" && (
          <div className="field">
            <span>API Key · {authLabel(provider)}</span>
            <div className="line headerRow">
              <input
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  void state
                    .setProviderApiKey(provider.id, apiKey.trim())
                    .then((ok) => {
                      if (!ok) return;
                      setApiKey("");
                      state.showToast("API Key 已保存");
                    });
                }}
              >
                保存
              </button>
            </div>
          </div>
        )}
        {provider.authMethod === "oauth" &&
          (provider.loginState === "connected" ? (
            <div className="field">
              <span>账号 · 已登录</span>
              <button
                type="button"
                className="secondary full"
                onClick={() => void state.logoutProvider(provider.id)}
              >
                退出登录
              </button>
            </div>
          ) : provider.loginState === "waiting" ? (
            <div className="field">
              <span>账号 · 等待授权</span>
              {hint?.instructions && (
                <small className="loginHint">{hint.instructions}</small>
              )}
              {hint?.authUrl && (
                <a
                  className="secondary full loginLink"
                  href={hint.authUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="chevron-right" />
                  打开授权页
                </a>
              )}
              <div className="line headerRow">
                <input
                  type="text"
                  aria-label="授权码"
                  placeholder="授权码"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    void state
                      .finishProviderLogin(provider.id, code.trim() || undefined)
                      .then(() => setCode(""));
                  }}
                >
                  完成授权
                </button>
              </div>
              <div className="line headerRow">
                <button
                  type="button"
                  className="quiet grow"
                  onClick={() => void state.cancelProviderLogin(provider.id)}
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="field">
              <span>账号 · 未登录</span>
              <button
                type="button"
                className="secondary full"
                onClick={() => void state.startProviderLogin(provider.id)}
              >
                <Icon name="user-round" />
                账号登录
              </button>
            </div>
          ))}
      </div>

      <div className="section">模型</div>
      {provider.models.length ? (
        <div className="group modelList">
          {provider.models.map((model) => (
            <button
              key={model.id}
              type="button"
              className="row"
              onClick={() =>
                state.openModal({
                  kind: "edit-model",
                  providerId: provider.id,
                  modelId: model.id,
                })
              }
            >
              <span className="modelGlyph">
                <Icon name="cpu" />
              </span>
              <span className="grow">
                {modelLabel(model, provider.name)}
                <small>
                  {model.model || "未设置模型 ID"}
                  {model.contextWindow
                    ? ` · ${formatContext(model.contextWindow)}`
                    : ""}
                </small>
              </span>
              <Icon name="chevron-right" />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">暂无模型</div>
      )}
      <button
        type="button"
        className="secondary full"
        disabled={catalogLoading}
        onClick={() => {
          setCatalogLoading(true);
          setCatalogError("");
          void state.fetchProviderModels(provider.id).then((models) => {
            setCatalog(models);
            if (!models.length) setCatalogError("接口未返回模型，请手动添加");
          }).catch((error: unknown) => {
            setCatalog(null);
            setCatalogError(error instanceof Error ? error.message : "获取失败");
          }).finally(() => setCatalogLoading(false));
        }}
      >
        <Icon name="refresh-cw" />
        {catalogLoading ? "获取中" : catalog === null ? "获取可用模型列表" : "重新获取模型列表"}
      </button>
      {catalogError && <div className="empty">{catalogError}</div>}
      {catalog !== null && remaining.length > 0 && (
        <>
          <div className="section">可用模型</div>
          <div className="group modelList">
            {remaining.map((m) => (
              <button
                key={m.id}
                type="button"
                className="row"
                onClick={() => {
                  void state
                    .saveProviderModel(provider.id, undefined, {
                      name: m.name || m.id,
                      model: m.id,
                      contextWindow: 128000,
                      inputModalities: ["text"],
                    })
                    .then((ok) => {
                      if (ok) state.showToast("已添加 " + (m.name || m.id));
                    });
                }}
              >
                <span className="modelGlyph"><Icon name="plus" /></span>
                <span className="grow">
                  {m.name || m.id}
                  {m.name && m.name !== m.id && <small>{m.id}</small>}
                </span>
                <Icon name="chevron-right" />
              </button>
            ))}
          </div>
        </>
      )}
      {catalog !== null && catalog.length > 0 && remaining.length === 0 && (
        <div className="empty">获取到的模型都已添加</div>
      )}
      {catalog !== null && catalog.length === 0 && !catalogError && (
        <div className="empty">接口未返回模型，请手动添加</div>
      )}
      <button
        type="button"
        className="secondary full"
        onClick={() =>
          state.openModal({ kind: "edit-model", providerId: provider.id })
        }
      >
        <Icon name="plus" />
        手动添加模型
      </button>
      <button
        type="button"
        className="quiet danger"
        onClick={() =>
          state.confirmDelete(
            "删除供应商？",
            `将删除「${provider.name}」及其 ${provider.models.length} 个模型。`,
            () => state.deleteProvider(provider.id),
          )
        }
      >
        删除供应商
      </button>
    </>
  );
}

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

export function ChooseModelDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const selected = bot.modelRef;
  const models = usableModels(bot.providers).map(
    ({ provider, model }) =>
      ["model:" + model.id, modelLabel(model, provider.name)] as [
        string,
        string,
      ],
  );
  return (
    <DialogShell title="使用模型" hideFooter>
      {!bot.providersLoaded ? (
        <div className="empty">加载中</div>
      ) : models.length ? (
        <div className="modelChoiceList">
          {models.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className={`modelChoice${selected === id ? " selected" : ""}`}
              data-model-ref={id}
              onClick={() => void state.setBotModelRef(id)}
            >
              <strong>{name}</strong>
              {selected === id && <Icon name="check" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">请先添加模型</div>
      )}
    </DialogShell>
  );
}

export function ChooseThinkingDialog() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const selected = bot.thinking || "low";
  return (
    <DialogShell title="思考等级" hideFooter>
      <div className="modelChoiceList">
        {levels.map(([id, name]) => (
          <button
            key={id}
            type="button"
            className={`modelChoice${selected === id ? " selected" : ""}`}
            onClick={() => void state.setBotThinking(id)}
          >
            <strong>{name}</strong>
            {selected === id && <Icon name="check" />}
          </button>
        ))}
      </div>
    </DialogShell>
  );
}
