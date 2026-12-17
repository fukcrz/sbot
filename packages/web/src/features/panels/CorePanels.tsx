import { useState } from "react";
import type { IconName } from "../../components/Icon";
import type {
  InputModality,
  ProviderAuthMethod,
  ProviderConfig,
  ProviderHeader,
  Routine,
  TierRoute,
} from "../../types";
import { Icon } from "../../components/Icon";
import { Avatar } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore, type AppState } from "../../store/appStore";
import { allBots, ownerOf } from "../../lib/inherit";
import { allModels, findModel, modelLabel, usableModels } from "../../lib/utils";
import {
  apiProtocols,
  customPreset,
  presetOf,
  providerPresets,
} from "../../data/providers";

const coreMemory: Record<string, string> = {
  "USER.md": "用户画像",
  "MEMORY.md": "长期记忆",
};
const SKILL_ENTRY = "SKILL.md";

const levels: [string, string][] = [
  ["off", "关闭"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
  ["max", "最高"],
];
const levelLabel = (value: string) =>
  levels.find(([v]) => v === value)?.[1] || value;

const formatContext = (value: number) =>
  value >= 1000000 && value % 1000000 === 0
    ? `${value / 1000000}M`
    : value >= 1000 && value % 1000 === 0
      ? `${value / 1000}K`
      : String(value);

const modalityLabel = (modalities: InputModality[]) =>
  modalities.includes("image") ? "文本、图片" : "文本";

function Row({
  symbol,
  title,
  value,
  onClick,
}: {
  symbol: IconName;
  title: string;
  value?: string | number;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" onClick={onClick}>
      <Icon name={symbol} />
      <span className="grow">{title}</span>
      <span className="muted">{value}</span>
      <Icon name="chevron-right" />
    </button>
  );
}

function FileRow({
  path,
  title,
  subtitle,
  glyph = "file-text",
  onClick,
}: {
  path: string;
  title: string;
  subtitle?: string;
  glyph?: IconName;
  onClick: () => void;
}) {
  return (
    <button type="button" className="row" data-path={path} onClick={onClick}>
      <Icon name={glyph} />
      <span className="grow" style={{ overflowWrap: "anywhere" }}>
        {title}
        {subtitle ? <small>{subtitle}</small> : null}
      </span>
      <Icon name="chevron-right" />
    </button>
  );
}

function addButton(label: string, onClick: () => void) {
  return (
    <button type="button" className="secondary full" onClick={onClick}>
      <Icon name="plus" /> {label}
    </button>
  );
}

/** Directories are derived from relative paths; there are no empty directory records. */
function FileTree({
  paths,
  onOpen,
}: {
  paths: string[];
  onOpen: (path: string) => void;
}) {
  const root = new Map<string, any>();
  for (const path of paths) {
    const parts = path.split("/");
    const filename = parts.pop()!;
    let folder = root;
    for (const part of parts) {
      const key = part + "/";
      if (!folder.has(key)) folder.set(key, new Map());
      folder = folder.get(key);
    }
    folder.set(filename, path);
  }
  const renderRows = (folder: Map<string, any>, depth: number): React.ReactNode =>
    [...folder].map(([name, child]) => {
      if (typeof child === "string")
        return (
          <FileRow
            key={child}
            path={child}
            title={name}
            onClick={() => onOpen(child)}
          />
        );
      return (
        <details key={name} open>
          <summary
            style={{
              cursor: "pointer",
              padding: "10px 14px",
              overflowWrap: "anywhere",
            }}
          >
            {name.slice(0, -1)}
          </summary>
          <div style={{ paddingLeft: `${depth < 4 ? 14 : 0}px` }}>
            {renderRows(child, depth + 1)}
          </div>
        </details>
      );
    });
  return <div className="group">{renderRows(root, 0)}</div>;
}

const serversOf = (state: AppState) => state.servers;

export function HomePanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const d = bot.defs;
  const server = ownerOf(state, bot.id) || serversOf(state)[0];
  const selectedModel = bot.modelRef?.startsWith("model:")
    ? findModel(bot, bot.modelRef.slice(6))
    : undefined;
  const selectedTier = bot.modelRef?.startsWith("tier:")
    ? d.tiers.find((t) => t.id === bot.modelRef.slice(5))
    : null;
  const selectedLabel = selectedModel
    ? modelLabel(selectedModel.model, selectedModel.provider.name)
    : selectedTier?.name;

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
        <Avatar bot={bot} />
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
          <span className="muted">{selectedLabel || "未设置"}</span>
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
          value={bot.memory.length}
          onClick={() => state.goPanel("memory")}
        />
        <Row
          symbol="puzzle"
          title="Skill"
          value={d.skills.length}
          onClick={() => state.goPanel("skills")}
        />
        <Row
          symbol="plug"
          title="MCP"
          value={d.mcp.length}
          onClick={() => state.goPanel("mcp")}
        />
      </div>
      <div className="group">
        <Row
          symbol="cpu"
          title="模型列表"
          value={allModels(bot).length}
          onClick={() => state.goPanel("models")}
        />
        <Row
          symbol="layers"
          title="模型挡位"
          value={d.tiers.length}
          onClick={() => state.goPanel("tiers")}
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
          value={bot.routines.length}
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
  const [value, setValue] = useState(bot?.defs[field] || "");
  if (!bot) return null;
  const save = () => {
    if (bot.defs[field] !== value) state.saveDefinition(field, value);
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
      <button type="button" className="primary" onClick={save}>
        保存
      </button>
    </>
  );
}

const authLabel = (provider: ProviderConfig) =>
  provider.authMethod === "none"
    ? "无需认证"
    : provider.authMethod === "oauth"
      ? provider.loginState === "connected"
        ? "已登录"
        : provider.loginState === "waiting"
          ? "等待授权"
          : "未登录"
      : provider.apiKey
        ? "API Key 已配置"
        : "API Key 未配置";

export function ModelsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const providers = bot.defs.providers;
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

const presetOptions = [
  ...providerPresets.map((p) => [p.id, p.name] as [string, string]),
  [customPreset.id, customPreset.name] as [string, string],
];

const authName = (method: ProviderAuthMethod) =>
  method === "oauth" ? "账号登录" : method === "none" ? "无需认证" : "API Key";

const authOptions = (auth: ProviderAuthMethod[]): [string, string][] =>
  auth.map((method) => [method, authName(method)]);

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
            onClick={() =>
              onChange(headers.filter((_, i) => i !== index))
            }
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
      onSave={() => {
        const id = state.saveProvider({
          preset: presetId,
          name: fields.name.trim(),
          api: fields.api,
          baseUrl: fields.baseUrl.trim(),
          headers: custom ? headers.filter((h) => h.name.trim()) : [],
          authMethod: fields.authMethod,
        });
        if (!id) return false;
        state.openProvider(id);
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
  const item = bot?.defs.providers.find((p) => p.id === providerId);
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
      onSave={() => {
        state.updateProvider(item.id, {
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
  const provider = bot?.defs.providers.find((p) => p.id === state.providerId);
  const [apiKey, setApiKey] = useState("");
  const [catalog, setCatalog] = useState<
    {
      name: string;
      model: string;
      contextWindow: number;
      inputModalities: InputModality[];
    }[] | null
  >(null);
  if (!bot || !provider)
    return <div className="empty">内容已移除，请返回列表。</div>;
  const preset = presetOf(provider.preset);
  const custom = provider.preset === customPreset.id;
  const remaining = catalog
    ? catalog.filter(
        (m) => !provider.models.some((x) => x.model === m.model),
      )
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
              state.setProviderAuth(provider.id, value as ProviderAuthMethod)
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
                  state.setProviderApiKey(provider.id, apiKey.trim());
                  setApiKey("");
                  state.showToast("API Key 已保存");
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
                onClick={() => state.logoutProvider(provider.id)}
              >
                退出登录
              </button>
            </div>
          ) : provider.loginState === "waiting" ? (
            <div className="field">
              <span>账号 · 等待授权</span>
              <div className="line headerRow">
                <button
                  type="button"
                  className="quiet grow"
                  onClick={() => state.cancelProviderLogin(provider.id)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="secondary grow"
                  onClick={() => state.finishProviderLogin(provider.id)}
                >
                  完成授权
                </button>
              </div>
            </div>
          ) : (
            <div className="field">
              <span>账号 · 未登录</span>
              <button
                type="button"
                className="secondary full"
                onClick={() => state.startProviderLogin(provider.id)}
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
                  {model.model || "未设置模型 ID"} · {
                    levelLabel(model.thinking)
                  }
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
        onClick={() => setCatalog(preset.models)}
      >
        <Icon name="refresh-cw" />
        获取可用模型列表
      </button>
      {catalog !== null && (
        <>
          <div className="section">可用模型</div>
          {remaining.length ? (
            <div className="group modelList">
              {remaining.map((m) => (
                <button
                  key={m.model}
                  type="button"
                  className="row"
                  onClick={() => {
                    state.saveProviderModel(provider.id, undefined, {
                      name: m.name,
                      model: m.model,
                      thinking: "medium",
                      contextWindow: m.contextWindow,
                      inputModalities: m.inputModalities,
                    });
                    state.showToast("已添加 " + m.name);
                  }}
                >
                  <span className="modelGlyph">
                    <Icon name="plus" />
                  </span>
                  <span className="grow">
                    {m.name}
                    <small>{m.model}</small>
                  </span>
                  <Icon name="chevron-right" />
                </button>
              ))}
            </div>
          ) : (
            <div className="empty">
              {catalog.length ? "没有更多模型" : "没有获取到模型"}
            </div>
          )}
        </>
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
            `将删除「${provider.name}」及其 ${provider.models.length} 个模型，并从关联挡位移除。`,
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
  const provider = bot?.defs.providers.find((p) => p.id === providerId);
  const item = provider?.models.find((m) => m.id === modelId);
  const [fields, setFields] = useState({
    name: item?.name || "",
    model: item?.model || "",
    thinking: item?.thinking || "medium",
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
      onSave={() => {
        if (!fields.name.trim() || !fields.model.trim()) {
          state.showToast("请填写模型名和模型 ID");
          return false;
        }
        const contextWindow = Number(fields.contextWindow);
        if (
          !fixed &&
          (!Number.isFinite(contextWindow) || contextWindow <= 0)
        ) {
          state.showToast("请填写上下文窗口");
          return false;
        }
        state.saveProviderModel(provider.id, modelId, {
          name: fields.name.trim(),
          model: fields.model.trim(),
          thinking: fields.thinking,
          contextWindow: fixed
            ? item!.contextWindow
            : Math.round(contextWindow),
          inputModalities: fixed
            ? item!.inputModalities
            : fields.image
              ? ["text", "image"]
              : ["text"],
        });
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
      <div className="field">
        <span>思考等级</span>
        <CustomSelect
          label="思考等级"
          options={levels}
          value={fields.thinking}
          onChange={(thinking) => set({ thinking })}
          searchable={false}
        />
      </div>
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
              `将从「${provider.name}」移除「${modelLabel(item, provider.name)}」并从关联挡位移除。`,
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

export function TiersPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const list = bot.defs.tiers;
  const modelOf = (id: string) => findModel(bot, id);
  return (
    <>
      {list.length ? (
        <div className="group modelList">
          {list.map((t) => (
            <button
              key={t.id}
              type="button"
              className="row"
              onClick={() => state.openModal({ kind: "edit-tier", tierId: t.id })}
            >
              <span className="modelGlyph">
                <Icon name="layers" />
              </span>
              <span className="grow">
                {t.name}
                <small>
                  {t.routes
                    .map((r) => {
                      const m = modelOf(r.modelId);
                      return m
                        ? `${modelLabel(m.model, m.provider.name)} · ${levelLabel(r.thinking)}`
                        : "未关联模型";
                    })
                    .join(" → ") || "未关联模型"}
                </small>
              </span>
              <span className="tag">{t.routes.length} 个模型</span>
              <Icon name="chevron-right" />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">暂无模型挡位</div>
      )}
      <button
        type="button"
        className="secondary"
        onClick={() => state.openModal({ kind: "edit-tier" })}
      >
        <Icon name="plus" />
        添加模型挡位
      </button>
    </>
  );
}

export function EditTierDialog({ tierId }: { tierId?: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const item = bot?.defs.tiers.find((t) => t.id === tierId);
  const [name, setName] = useState(item?.name || "");
  const [routes, setRoutes] = useState<TierRoute[]>(
    (item?.routes || []).map((r) => ({ ...r })),
  );
  if (!bot) return null;
  const modelOf = (id: string) => findModel(bot, id);
  const available = usableModels(bot).filter(
    ({ model }) => !routes.some((r) => r.modelId === model.id),
  );

  const move = (i: number, kind: "up" | "down" | "remove") => {
    const next = [...routes];
    const [route] = next.splice(i, 1);
    if (kind !== "remove")
      next.splice(i + (kind === "up" ? -1 : 1), 0, route);
    setRoutes(next);
  };
  const setThinking = (modelId: string, thinking: string) =>
    setRoutes((prev) =>
      prev.map((r) => (r.modelId === modelId ? { ...r, thinking } : r)),
    );

  return (
    <DialogShell
      title={item ? "编辑模型挡位" : "添加模型挡位"}
      onSave={() => {
        state.saveTier(tierId, { name, routes });
      }}
    >
      <label className="field">
        <span>挡位名称</span>
        <input
          name="name"
          type="text"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div id="routes">
        <div className="routeTitle">候选模型顺序</div>
        {routes.map((route, i) => {
          const found = modelOf(route.modelId);
          const label = found
            ? modelLabel(found.model, found.provider.name)
            : "未关联模型";
          return (
            <div key={route.modelId} className="routeRow">
              <div className="line">
                <small>{i + 1}</small>
                <span className="grow cut">{label}</span>
                <button
                  type="button"
                  className="ib"
                  title="上移"
                  disabled={!i}
                  onClick={() => move(i, "up")}
                >
                  <Icon name="arrow-up" />
                </button>
                <button
                  type="button"
                  className="ib"
                  title="下移"
                  disabled={i === routes.length - 1}
                  onClick={() => move(i, "down")}
                >
                  <Icon name="arrow-down" />
                </button>
                <button
                  type="button"
                  className="ib"
                  title="移除"
                  onClick={() => move(i, "remove")}
                >
                  <Icon name="x" />
                </button>
              </div>
              <CustomSelect
                label={`${label} 思考等级`}
                options={levels}
                value={route.thinking}
                onChange={(thinking) => setThinking(route.modelId, thinking)}
                searchable={false}
              />
            </div>
          );
        })}
        {available.length ? (
          <CustomSelect
            label="添加模型"
            options={[
              ["", "添加模型"],
              ...available.map(
                ({ provider, model }) =>
                  [model.id, modelLabel(model, provider.name)] as [
                    string,
                    string,
                  ],
              ),
            ]}
            value=""
            onChange={(value) => {
              if (value)
                setRoutes([...routes, { modelId: value, thinking: "medium" }]);
            }}
          />
        ) : !routes.length ? (
          <div className="empty">暂无可用模型</div>
        ) : null}
      </div>
      {item && (
        <button
          type="button"
          className="quiet danger"
          id="removeConfig"
          onClick={() =>
            state.confirmDelete("删除挡位？", `将删除「${item.name}」。`, () =>
              state.deleteTier(item.id),
            )
          }
        >
          删除挡位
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
  const tiers = bot.defs.tiers.map(
    (t) => ["tier:" + t.id, t.name] as [string, string],
  );
  const models = usableModels(bot).map(
    ({ provider, model }) =>
      ["model:" + model.id, modelLabel(model, provider.name)] as [
        string,
        string,
      ],
  );
  return (
    <DialogShell title="使用模型" hideFooter>
      {tiers.length || models.length ? (
        <div className="modelChoiceList">
          {tiers.length > 0 && <small>模型挡位</small>}
          {tiers.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className={`modelChoice${selected === id ? " selected" : ""}`}
              data-model-ref={id}
              onClick={() => state.setBotModelRef(id)}
            >
              <strong>{name}</strong>
              {selected === id && <Icon name="check" />}
            </button>
          ))}
          {models.length > 0 && <small>模型列表</small>}
          {models.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className={`modelChoice${selected === id ? " selected" : ""}`}
              data-model-ref={id}
              onClick={() => state.setBotModelRef(id)}
            >
              <strong>{name}</strong>
              {selected === id && <Icon name="check" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">请先添加模型或模型挡位</div>
      )}
    </DialogShell>
  );
}

export function MemoryPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const files = bot.memory;
  const topics = files
    .map((f) => f.name)
    .filter((name) => !Object.hasOwn(coreMemory, name));
  return (
    <>
      <div className="group">
        {Object.entries(coreMemory).map(([path, title]) => {
          const present = files.some((f) => f.name === path);
          return (
            <FileRow
              key={path}
              path={path}
              title={title}
              subtitle={present ? path : `${path} · 未创建`}
              glyph={path === "USER.md" ? "user-round" : "brain"}
              onClick={() =>
                state.openModal({ kind: "memory-file", path })
              }
            />
          );
        })}
      </div>
      <div className="section">主题文件</div>
      {topics.length ? (
        <FileTree
          paths={topics}
          onOpen={(path) => state.openModal({ kind: "memory-file", path })}
        />
      ) : (
        <div className="empty">还没有主题文件</div>
      )}
      {addButton("添加主题文件", () =>
        state.openModal({ kind: "memory-file", path: "" }),
      )}
    </>
  );
}

interface FileEditorProps {
  mode: "memory" | "skill";
  skillId?: string;
  path: string;
}

function FileEditorDialog({ mode, skillId, path }: FileEditorProps) {
  const state = useAppStore();
  const bot = currentBot(state);
  const skill =
    mode === "skill"
      ? bot?.defs.skills.find((s) => s.id === skillId)
      : undefined;
  const memory = bot?.memory || [];
  const record =
    mode === "memory" ? memory.find((f) => f.name === path) : undefined;
  const exists =
    mode === "skill"
      ? !!skill && Object.hasOwn(skill.files, path)
      : !!record;
  const fixed =
    mode === "skill" ? path === SKILL_ENTRY : Object.hasOwn(coreMemory, path);
  const initialContent =
    mode === "skill"
      ? skill?.files[path] || ""
      : record?.content || "";
  const title =
    mode === "skill"
      ? fixed
        ? SKILL_ENTRY
        : exists
          ? "编辑文件"
          : "添加文件"
      : fixed
        ? coreMemory[path]
        : exists
          ? "编辑文件"
          : "添加主题文件";

  const [filePath, setFilePath] = useState(path);
  const [content, setContent] = useState(initialContent);
  if (!bot) return null;

  const canDelete =
    exists && !(mode === "skill" && fixed);

  const remove = () => {
    state.confirmDelete(
      "删除文件？",
      mode === "skill"
        ? "该文件将从 Skill 中移除。"
        : "该文件将从当前 Bot 的记忆中移除。",
      () => {
        if (mode === "skill" && skillId) state.deleteSkillFile(skillId, path);
        else state.deleteMemoryFile(path);
      },
    );
  };

  return (
    <DialogShell
      title={title}
      onSave={() => {
        let next = fixed ? path : filePath.trim().replaceAll("\\", "/");
        if (
          next.split("/").some((p) => !p.trim() || p === "." || p === "..") ||
          next.includes(":")
        ) {
          state.showToast("请填写相对路径和文件名");
          return false;
        }
        if (mode === "memory" && !/\.md$/i.test(next)) next += ".md";
        if (!fixed) {
          const names =
            mode === "skill" && skill
              ? Object.keys(skill.files)
              : memory.map((f) => f.name);
          const key = next.toLowerCase();
          const reserved =
            mode === "skill" ? [SKILL_ENTRY] : Object.keys(coreMemory);
          if (
            [...names.filter((n) => n !== path), ...reserved].some((n) => {
              const other = n.toLowerCase();
              return (
                key === other ||
                key.startsWith(other + "/") ||
                other.startsWith(key + "/")
              );
            })
          ) {
            state.showToast("文件路径冲突，请换个名称");
            return false;
          }
        }
        if (exists && path === next && content === initialContent) return;
        if (mode === "skill" && skillId)
          state.saveSkillFile(skillId, path, next, content);
        else state.saveMemoryFile(path, next, content);
      }}
    >
      {fixed ? (
        mode === "skill" ? null : (
          <span className="muted">{path}</span>
        )
      ) : (
        <label className="field">
          <span>文件路径</span>
          <input
            name="path"
            type="text"
            required
            value={filePath}
            placeholder={mode === "skill" ? "scripts/main.js" : "项目/运行记录.md"}
            onChange={(e) => setFilePath(e.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span>内容</span>
        <textarea
          className="editor"
          name="content"
          spellCheck={false}
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
      </label>
      {canDelete && (
        <button
          type="button"
          className="quiet danger"
          id="deleteBotFile"
          onClick={remove}
        >
          删除文件
        </button>
      )}
    </DialogShell>
  );
}

export function MemoryFileDialog({ path }: { path: string }) {
  return <FileEditorDialog mode="memory" path={path} />;
}

export function SkillsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const rows = bot.defs.skills.map((skill) => {
    const key = `skills:${skill.id}`;
    const status = bot.overrides.includes(key)
      ? "本地覆盖"
      : bot.links.includes(key)
        ? "继承"
        : "";
    return (
      <button
        key={skill.id}
        type="button"
        className="row"
        onClick={() => {
          state.setSkillId(skill.id);
          state.goPanel("skillFiles");
        }}
      >
        <Icon name="puzzle" />
        <span className="grow" style={{ overflowWrap: "anywhere" }}>
          {skill.name}
          <small>
            {skill.description || `${Object.keys(skill.files).length} 个文件`}
          </small>
        </span>
        {status ? <span className="tag">{status}</span> : null}
        <Icon name="chevron-right" />
      </button>
    );
  });
  return (
    <>
      {rows.length ? (
        <div className="group">{rows}</div>
      ) : (
        <div className="empty">这个 Bot 还没有 Skill</div>
      )}
      {addButton("添加 Skill", () =>
        state.openModal({ kind: "edit-skill" }),
      )}
    </>
  );
}

export function SkillFilesPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const skill = bot?.defs.skills.find((s) => s.id === state.skillId);
  if (!bot || !skill)
    return <div className="empty">内容已移除，请返回列表。</div>;
  const paths = Object.keys(skill.files).filter((p) => p !== SKILL_ENTRY);
  return (
    <>
      <div className="line">
        <div className="grow" style={{ overflowWrap: "anywhere" }}>
          <strong>{skill.name}</strong>
          <small>{skill.description}</small>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            state.openModal({ kind: "edit-skill", skillId: skill.id })
          }
        >
          编辑
        </button>
      </div>
      <div className="group">
        <FileRow
          path={SKILL_ENTRY}
          title={SKILL_ENTRY}
          subtitle="使用说明"
          onClick={() =>
            state.openModal({
              kind: "skill-file",
              skillId: skill.id,
              path: SKILL_ENTRY,
            })
          }
        />
      </div>
      <div className="section">脚本与配套文件</div>
      {paths.length ? (
        <FileTree
          paths={paths}
          onOpen={(path) =>
            state.openModal({ kind: "skill-file", skillId: skill.id, path })
          }
        />
      ) : (
        <div className="empty">还没有配套文件</div>
      )}
      {addButton("添加文件", () =>
        state.openModal({ kind: "skill-file", skillId: skill.id, path: "" }),
      )}
      <button
        type="button"
        className="quiet danger"
        onClick={() =>
          state.confirmDelete(
            "删除 Skill？",
            "将同时删除说明、脚本和配套文件。",
            () => state.deleteSkill(skill.id),
          )
        }
      >
        删除 Skill
      </button>
    </>
  );
}

export function EditSkillDialog({ skillId }: { skillId?: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const skill = bot?.defs.skills.find((s) => s.id === skillId);
  const [name, setName] = useState(skill?.name || "");
  const [description, setDescription] = useState(skill?.description || "");
  const [content, setContent] = useState("");
  if (!bot) return null;
  const list = bot.defs.skills;

  return (
    <DialogShell
      title={skill ? "编辑 Skill" : "添加 Skill"}
      saveLabel={skill ? "保存" : "添加"}
      onSave={() => {
        const trimmedName = name.trim();
        const trimmedDescription = description.trim();
        if (!trimmedName) {
          state.showToast("请输入名称");
          return false;
        }
        if (
          list.some(
            (s) =>
              s !== skill && s.name.toLowerCase() === trimmedName.toLowerCase(),
          )
        ) {
          state.showToast("已有同名 Skill");
          return false;
        }
        state.saveSkill(
          skillId,
          { name: trimmedName, description: trimmedDescription },
          content,
        );
      }}
    >
      <label className="field">
        <span>名称</span>
        <input
          required
          name="skillName"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        <span>描述</span>
        <textarea
          name="description"
          style={{ height: 72 }}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {!skill && (
        <label className="field">
          <span>SKILL.md</span>
          <textarea
            required
            name="content"
            placeholder="何时使用、如何执行"
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        </label>
      )}
    </DialogShell>
  );
}

export function SkillFileDialog({
  skillId,
  path,
}: {
  skillId: string;
  path: string;
}) {
  return <FileEditorDialog mode="skill" skillId={skillId} path={path} />;
}

export function McpPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const mcpCommand = (server: (typeof bot.defs.mcp)[number]) =>
    [server.command, ...(server.args || [])].join(" ");
  const rows = bot.defs.mcp.map((server) => {
    const key = `mcp:${server.id}`;
    const status = bot.overrides.includes(key)
      ? "本地覆盖"
      : bot.links.includes(key)
        ? "继承"
        : "";
    return (
      <div key={server.id} className="row">
        <Icon name="plug" />
        <span className="grow" style={{ overflowWrap: "anywhere" }}>
          {server.name}
          <small>{mcpCommand(server)}</small>
        </span>
        {server.enabled === false ? <span className="tag">已停用</span> : null}
        {status ? <span className="tag">{status}</span> : null}
      </div>
    );
  });
  return rows.length ? (
    <div className="group">{rows}</div>
  ) : (
    <div className="empty">这个 Bot 还没有 MCP</div>
  );
}

export function RoutinesPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const b = bot;
  return (
    <>
      {b.routines.length ? (
        <div className="group">
          {b.routines.map((r) => (
            <button
              key={r.id}
              type="button"
              className="row"
              onClick={() =>
                state.openModal({ kind: "edit-routine", routineId: r.id })
              }
            >
              <Icon name="calendar-clock" />
              <span className="grow">
                {r.name}
                <small>{r.schedule}</small>
              </span>
              {!r.enabled && <span className="tag">已暂停</span>}
              <Icon name="chevron-right" />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty">暂无 Routine</div>
      )}
      <button
        type="button"
        className="secondary"
        onClick={() => state.openModal({ kind: "edit-routine" })}
      >
        <Icon name="plus" />
        添加 Routine
      </button>
      <div className="group">
        <Row
          symbol="history"
          title="运行记录"
          value={b.history.length}
          onClick={() => state.goPanel("runs")}
        />
      </div>
    </>
  );
}

export function EditRoutineDialog({ routineId }: { routineId?: string }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const r = bot?.routines.find((x) => x.id === routineId);
  const v: Partial<Routine> = r || { enabled: true };
  const [name, setName] = useState(v.name || "");
  const [schedule, setSchedule] = useState(v.schedule || "每天 09:00");
  const [prompt, setPrompt] = useState(v.prompt || "");
  const [enabled, setEnabled] = useState(!!v.enabled);
  if (!bot) return null;

  return (
    <DialogShell
      title={r ? "编辑 Routine" : "添加 Routine"}
      onSave={() => {
        state.saveRoutine(routineId, { name, schedule, prompt, enabled });
      }}
    >
      <label className="field">
        <span>名称</span>
        <input
          name="name"
          type="text"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        <span>时间</span>
        <input
          name="schedule"
          type="text"
          required
          value={schedule}
          onChange={(e) => setSchedule(e.target.value)}
        />
      </label>
      <label className="field">
        <span>内容</span>
        <textarea
          name="prompt"
          className="editor"
          required
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          name="enabled"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        启用
      </label>
      {r && (
        <>
          <button
            type="button"
            className="secondary"
            id="runRoutine"
            onClick={() => state.runRoutine(r.id)}
          >
            <Icon name="play" />
            立即运行
          </button>
          <button
            type="button"
            className="quiet danger"
            id="removeRoutine"
            onClick={() =>
              state.confirmDelete("删除 Routine？", `将删除「${r.name}」。`, () =>
                state.deleteRoutine(r.id),
              )
            }
          >
            删除 Routine
          </button>
        </>
      )}
    </DialogShell>
  );
}

export function HeartbeatPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const h = bot.heartbeat;
  const [enabled, setEnabled] = useState(h.enabled);
  const [minutes, setMinutes] = useState(String(h.minutes));
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          id="hbOn"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        定期唤醒检查待办
      </label>
      <div className="field">
        <span>间隔</span>
        <CustomSelect
          label="间隔"
          options={[
            ["15", "15 分钟"],
            ["30", "30 分钟"],
            ["60", "1 小时"],
            ["120", "2 小时"],
            ["240", "4 小时"],
          ]}
          value={minutes}
          onChange={setMinutes}
        />
      </div>
      <button
        type="button"
        className="primary"
        onClick={() => {
          state.saveHeartbeat(enabled, +minutes);
          state.showToast("已保存");
        }}
      >
        保存
      </button>
    </>
  );
}

export function RunsPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  if (!bot) return null;
  const list = bot.history;
  return list.length ? (
    <div className="group">
      {list.map((h) => (
        <div key={h.id} className="row">
          <Icon
            name={
              h.status === "失败"
                ? "circle-x"
                : h.status === "运行中"
                  ? "loader"
                  : "circle-check"
            }
          />
          <span className="grow">
            {h.title}
            <small>{h.time}</small>
          </span>
          <span className="tag">{h.status}</span>
        </div>
      ))}
    </div>
  ) : (
    <div className="empty">暂无运行记录</div>
  );
}
