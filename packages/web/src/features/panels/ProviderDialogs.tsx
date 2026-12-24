import { useState } from "react";
import type { ProviderAuthMethod, ProviderHeader } from "../../types";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { currentBot, useAppStore } from "../../store/appStore";
import {
  apiProtocols,
  customPreset,
  presetOf,
  providerPresets,
} from "../../data/providers";
import { authOptions, HeadersEditor, presetOptions } from "./providerAuth";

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
      {preset.auth.length > 1 && (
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
      )}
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