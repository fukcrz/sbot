import type {
  ProviderAuthMethod,
  ProviderHeader,
  ProviderView,
  SelectOption,
} from "../../types";
import { Icon } from "../../components/Icon";
import { customPreset, providerPresets } from "../../data/providers";

export const presetOptions: SelectOption[] = [
  ...providerPresets.map((p) => [p.id, p.name] as SelectOption),
  [customPreset.id, customPreset.name],
];

export const authName = (method: ProviderAuthMethod) =>
  method === "oauth" ? "账号登录" : method === "none" ? "无需认证" : "API Key";

export const authOptions = (auth: ProviderAuthMethod[]): SelectOption[] =>
  auth.map((method) => [method, authName(method)]);

export const authLabel = (provider: ProviderView) =>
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

export function HeadersEditor({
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