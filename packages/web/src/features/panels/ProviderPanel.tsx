import { useState } from "react";
import type { ProviderAuthMethod, ProviderLoginPromptOption, ProviderView } from "../../types";
import { Icon } from "../../components/Icon";
import { CustomSelect } from "../../components/CustomSelect";
import { currentBot, useAppStore } from "../../store/appStore";
import { modelLabel } from "../../lib/utils";
import { customPreset, presetOf } from "../../data/providers";
import { authOptions } from "./providerAuth";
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
  if (preset.auth.length <= 1) return null;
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
      <span>API Key · {provider.hasApiKey ? "已配置" : "未配置"}</span>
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

const LOGIN_METHOD_LABEL: Record<string, string> = {
  browser: "浏览器登录",
  copy_code: "授权码登录",
  device_code: "设备码登录",
};

const loginMethodLabel = (option: ProviderLoginPromptOption) =>
  LOGIN_METHOD_LABEL[option.id] ?? option.label;

function OAuthField({ provider }: { provider: ProviderView }) {
  const state = useAppStore();
  const [code, setCode] = useState("");
  const hint = provider.loginHint;
  if (provider.loginState === "connected") {
    return (
      <div className="field">
        <span>账号 · 已登录</span>
        <button
          type="button"
          className="secondary full"
          onClick={() => void state.providerLogin(provider.id, "logout")}
        >
          退出登录
        </button>
      </div>
    );
  }
  if (provider.loginState !== "waiting") {
    return (
      <div className="field">
        <span>账号 · 未登录</span>
        {hint?.error && <small className="loginHint">{hint.error}</small>}
        <button
          type="button"
          className="secondary full"
          onClick={() => void state.providerLogin(provider.id, "start")}
        >
          <Icon name="user-round" />
          账号登录
        </button>
      </div>
    );
  }
  const prompt = hint?.prompt;
  const submitCode = () => {
    const value = code.trim();
    if (!value) return;
    void state.providerLogin(provider.id, "finish", value).then((ok) => {
      if (ok) setCode("");
    });
  };
  return (
    <div className="field">
      <span>账号 · 等待授权</span>
      {prompt?.type === "select" && prompt.options?.length ? (
        <>
          <small className="loginHint">登录方式</small>
          <div className="loginOptions">
            {prompt.options.map((option) => (
              <button
                key={option.id}
                type="button"
                className="secondary full"
                onClick={() => void state.providerLogin(provider.id, "finish", option.id)}
              >
                {loginMethodLabel(option)}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {hint?.authUrl && (
        <a
          className="secondary full loginLink"
          href={hint.authUrl}
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="external-link" />
          打开授权页
        </a>
      )}
      {hint?.device && (
        <>
          <small className="loginHint">验证码 {hint.device.userCode}</small>
          <a
            className="secondary full loginLink"
            href={hint.device.verificationUri}
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="external-link" />
            打开验证页
          </a>
        </>
      )}
      {prompt && prompt.type !== "select" && (
        <div className="line headerRow">
          <input
            type="text"
            aria-label="授权码"
            placeholder="授权码或回调链接"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={!code.trim()}
            onClick={submitCode}
          >
            提交
          </button>
        </div>
      )}
      <div className="line headerRow">
        <button
          type="button"
          className="quiet grow"
          onClick={() => void state.providerLogin(provider.id, "cancel")}
        >
          取消
        </button>
      </div>
    </div>
  );
}

function ProviderAuthFields({ provider }: { provider: ProviderView }) {
  return (
    <>
      <AuthMethodSelect provider={provider} />
      {provider.authMethod === "api_key" && <ApiKeyField provider={provider} />}
      {provider.authMethod === "oauth" && <OAuthField provider={provider} />}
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

export function ProviderPanel() {
  const state = useAppStore();
  const bot = currentBot(state);
  const provider = bot?.providers.find((p) => p.id === state.providerId);
  if (!bot) return null;
  if (!bot.providersLoaded) return <div className="empty">加载中</div>;
  if (!provider) return <div className="empty">内容已移除，请返回列表。</div>;
  const authEditable = presetOf(provider.preset).auth.length > 1;
  const showAuth = authEditable || provider.authMethod === "api_key";

  return (
    <>
      <ProviderTitle provider={provider} />
      {showAuth && (
        <>
          <div className="section">认证</div>
          <div className="group providerAuth">
            <ProviderAuthFields provider={provider} />
          </div>
        </>
      )}
      <div className="section">模型</div>
      <ProviderModelList provider={provider} />
      <button
        type="button"
        className="secondary full"
        onClick={() =>
          state.openModal({ kind: "add-model", providerId: provider.id })
        }
      >
        <Icon name="plus" />
        添加模型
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
