import { useState } from "react";
import type { ProviderAuthMethod, ProviderView } from "../../types";
import { Icon } from "../../components/Icon";
import { CustomSelect } from "../../components/CustomSelect";
import { currentBot, useAppStore } from "../../store/appStore";
import { modelLabel } from "../../lib/utils";
import { customPreset, presetOf } from "../../data/providers";
import { authLabel, authOptions } from "./providerAuth";
import { formatContext } from "./shared";

function ProviderTitle({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const preset = presetOf(provider.preset);
  const custom = provider.preset === customPreset.id;
  return (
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
  );
}

function AuthMethodSelect({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const preset = presetOf(provider.preset);
  return (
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
  );
}

function ApiKeyField({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const [apiKey, setApiKey] = useState("");
  return (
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
  );
}

function OAuthConnected({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  return (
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
  );
}

function OAuthWaiting({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const bot = currentBot(state);
  const hint = bot?.loginHints?.[provider.id];
  const [code, setCode] = useState("");
  return (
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
  );
}

function OAuthIdle({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  return (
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
  );
}

function ProviderAuthFields({ provider }: { provider: ProviderView }) {
  return (
    <>
      <AuthMethodSelect provider={provider} />
      {provider.authMethod === "api_key" && <ApiKeyField provider={provider} />}
      {provider.authMethod === "oauth" &&
        (provider.loginState === "connected" ? (
          <OAuthConnected provider={provider} />
        ) : provider.loginState === "waiting" ? (
          <OAuthWaiting provider={provider} />
        ) : (
          <OAuthIdle provider={provider} />
        ))}
    </>
  );
}

function ProviderModelList({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  if (!provider.models.length) return <div className="empty">暂无模型</div>;
  return (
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
  );
}

type CatalogModel = { id: string; name?: string };

function ProviderCatalog({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const [catalog, setCatalog] = useState<CatalogModel[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const remaining = catalog
    ? catalog.filter((m) => !provider.models.some((x) => x.model === m.id))
    : [];
  const fetchCatalog = () => {
    setCatalogLoading(true);
    setCatalogError("");
    void state
      .fetchProviderModels(provider.id)
      .then((models) => {
        setCatalog(models);
        if (!models.length) setCatalogError("接口未返回模型，请手动添加");
      })
      .catch((error: unknown) => {
        setCatalog(null);
        setCatalogError(error instanceof Error ? error.message : "获取失败");
      })
      .finally(() => setCatalogLoading(false));
  };
  return (
    <>
      <button
        type="button"
        className="secondary full"
        disabled={catalogLoading}
        onClick={fetchCatalog}
      >
        <Icon name="refresh-cw" />
        {catalogLoading
          ? "获取中"
          : catalog === null
            ? "获取可用模型列表"
            : "重新获取模型列表"}
      </button>
      {catalogError && <div className="empty">{catalogError}</div>}
      {catalog !== null && remaining.length > 0 && (
        <CatalogChoices provider={provider} remaining={remaining} />
      )}
      {catalog !== null && catalog.length > 0 && remaining.length === 0 && (
        <div className="empty">获取到的模型都已添加</div>
      )}
      {catalog !== null && catalog.length === 0 && !catalogError && (
        <div className="empty">接口未返回模型，请手动添加</div>
      )}
    </>
  );
}

function CatalogChoices({
  provider,
  remaining,
}: {
  provider: ProviderView;
  remaining: CatalogModel[];
}) {
  const state = useAppStore();
  const addModel = (m: CatalogModel) => {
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
  };
  return (
    <>
      <div className="section">可用模型</div>
      <div className="group modelList">
        {remaining.map((m) => (
          <button
            key={m.id}
            type="button"
            className="row"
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
    </>
  );
}

export function ProviderPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const provider = bot?.providers.find((p) => p.id === state.providerId);
  if (!bot) return null;
  if (!bot.providersLoaded) return <div className="empty">加载中</div>;
  if (!provider) return <div className="empty">内容已移除，请返回列表。</div>;

  return (
    <>
      <ProviderTitle provider={provider} />
      <div className="section">认证</div>
      <div className="group providerAuth">
        <ProviderAuthFields provider={provider} />
      </div>
      <div className="section">模型</div>
      <ProviderModelList provider={provider} />
      <ProviderCatalog provider={provider} />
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
