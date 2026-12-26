import { useEffect, useState } from "react";
import type { SelectOption, Shape } from "../../types";
import type { TransferItem } from "../../lib/inherit";
import { exportItems } from "../../lib/inherit";
import { readArchiveManifest } from "../../lib/archive";
import { useAppStore, currentBot } from "../../store/appStore";
import { errorText, serverRef } from "../../store/helpers";
import * as api from "../../api/client";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { ProfileEditor } from "../../components/ProfileEditor";
import { TransferChoices } from "./transfer/TransferChoices";

export { NewBotDialog } from "./transfer/NewBotDialog";

export function ImportFromBotDialog() {
  const store = useAppStore();
  const current = currentBot(store);
  const candidates = store.servers.flatMap((server) =>
    server.bots
      .filter((bot) => !bot.archivedAt && !(server.id === store.currentServerId && bot.id === current?.id))
      .map((bot) => ({ server, bot })),
  );
  const [sourceKey, setSourceKey] = useState(candidates[0]?.bot.id || "");
  const [items, setItems] = useState<TransferItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const source = candidates.find((item) => item.bot.id === sourceKey);

  useEffect(() => {
    if (!source) {
      setItems([]);
      setSelected([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api
      .exportBotArchive(serverRef(source.server), source.bot.id, { includeKey: true })
      .then((archive) => {
        if (cancelled) return;
        const next = exportItems(readArchiveManifest(archive));
        setItems(next);
        setSelected(next.map((item) => item.key));
      })
      .catch((error) => {
        if (cancelled) return;
        store.showToast(errorText(error));
        setItems([]);
        setSelected([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceKey, source?.bot.id, source?.server.id]);

  if (!current) return null;

  const sourceOptions: SelectOption[] = candidates.length
    ? candidates.map(({ server, bot }) => [
        bot.id,
        `${bot.name} · ${server.name}`,
      ] as SelectOption)
    : [["", "暂无可导入的 Bot"]];

  return (
    <DialogShell
      title="从其他 Bot 导入"
      saveLabel="导入"
      onSave={async () => {
        if (!source) {
          store.showToast("请选择来源 Bot");
          return false;
        }
        if (selected.length === 0) {
          store.showToast("请选择要导入的内容");
          return false;
        }
        return store.importIntoBot(source.server.id, source.bot.id, selected);
      }}
    >
      <div className="field">
        <span>来源 Bot</span>
        <CustomSelect
          label="来源 Bot"
          options={sourceOptions}
          value={sourceKey}
          onChange={setSourceKey}
        />
      </div>
      {loading ? (
        <div className="empty">加载中</div>
      ) : source ? (
        <TransferChoices
          items={items}
          selected={selected}
          onChange={setSelected}
        />
      ) : (
        <div className="empty">暂无可导入的 Bot</div>
      )}
    </DialogShell>
  );
}

export function EditProfileDialog() {
  const store = useAppStore();
  const bot = currentBot(store);
  const [draft, setDraft] = useState(() => ({
    name: bot?.name || "",
    role: bot?.role || "",
    color: bot?.color || "#50b9a8",
    shape: (bot?.shape || "circle") as Shape,
  }));
  if (!bot) return null;
  return (
    <DialogShell
      title="编辑资料"
      onSave={async () => {
        await store.updateProfile(bot.id, {
          name: draft.name,
          role: draft.role,
          color: draft.color,
          shape: draft.shape,
        });
      }}
    >
      <ProfileEditor
        value={draft}
        onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
      />
    </DialogShell>
  );
}

export function EditServerDialog({ serverId }: { serverId?: string }) {
  const store = useAppStore();
  const server = serverId
    ? store.servers.find((s) => s.id === serverId)
    : undefined;
  // 远程凭据由后端持有且不下发，编辑时留空表示不改变
  const [fields, setFields] = useState({
    name: server?.name || "",
    url: server?.url || "",
    secret: "",
  });
  const isLocal = server?.local === true;
  return (
    <DialogShell
      title={server ? "编辑服务器" : "添加服务器"}
      onSave={() => {
        store.saveServer(serverId, {
          name: fields.name,
          url: fields.url,
          secret: fields.secret || undefined,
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
      <label className="field">
        <span>地址</span>
        <input
          name="url"
          type="text"
          required
          value={fields.url}
          onChange={(e) => setFields((f) => ({ ...f, url: e.target.value }))}
        />
      </label>
      {!isLocal && (
        <label className="field">
          <span>密码或密钥</span>
          <input
            name="secret"
            type="password"
            autoComplete="new-password"
            placeholder={server ? "留空则不修改" : ""}
            value={fields.secret}
            onChange={(e) => setFields((f) => ({ ...f, secret: e.target.value }))}
          />
        </label>
      )}
      {server && !isLocal && (
        <button
          className="quiet danger"
          type="button"
          onClick={() =>
            store.confirmDelete(
              "删除服务器？",
              `将移除「${server.name}」的连接配置，Bot 不会转移。`,
              () => store.deleteServer(server.id),
            )
          }
        >
          删除服务器
        </button>
      )}
    </DialogShell>
  );
}