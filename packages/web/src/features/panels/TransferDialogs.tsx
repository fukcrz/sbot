import { useEffect, useState } from "react";
import type {
  BotDefinitionExport,
  BotSummary,
  SelectOption,
  Shape,
} from "../../types";
import type { TransferItem } from "../../lib/inherit";
import { allBots, exportItems } from "../../lib/inherit";
import { useAppStore, currentBot } from "../../store/appStore";
import { errorText, serverRef } from "../../store/helpers";
import * as api from "../../api/client";
import { Icon } from "../../components/Icon";
import { randomAppearance } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { ProfileEditor } from "../../components/ProfileEditor";
import { TransferChoices } from "./transfer/TransferChoices";

type NewBotMode = "blank" | "copy" | "inherit" | "import";

interface NewBotDialogProps {
  targetId: string;
  mode: NewBotMode;
  sourceId: string;
}

interface ImportFileState {
  name: string;
  meta: string;
  invalid: boolean;
}

export function NewBotDialog({
  targetId,
  mode: initialMode,
  sourceId,
}: NewBotDialogProps) {
  const store = useAppStore();
  const [draft, setDraft] = useState(() => ({
    name: "",
    role: "",
    ...randomAppearance(allBots(store)),
  }));
  const [target, setTarget] = useState(targetId);
  const [mode, setMode] = useState<NewBotMode>(initialMode);
  const [source, setSource] = useState(sourceId);
  const [sourceItems, setSourceItems] = useState<TransferItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [pendingImport, setPendingImport] = useState<BotDefinitionExport | null>(
    null,
  );
  const [exportItemsState, setExportItemsState] = useState<TransferItem[]>([]);
  const [importFile, setImportFile] = useState<ImportFileState>({
    name: "未选择文件",
    meta: "Sbot JSON",
    invalid: false,
  });
  const [importSelected, setImportSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const targetServer = store.servers.find((s) => s.id === target);
  const targetBots = targetServer?.bots || [];
  const currentSource = targetBots.find((b) => b.id === source);

  useEffect(() => {
    if (mode !== "copy" && mode !== "inherit") return;
    if (!source) {
      setSourceItems([]);
      setSelected([]);
      return;
    }
    let cancelled = false;
    void store.getTransferItems(target, source).then((items) => {
      if (cancelled) return;
      setSourceItems(items);
      setSelected(items.map((item) => item.key));
    });
    return () => {
      cancelled = true;
    };
  }, [mode, target, source]);

  const sourceOptions: SelectOption[] = targetBots.length
    ? targetBots.map((item) => [item.id, item.name] as SelectOption)
    : [["", "当前服务器暂无 Bot"]];

  const changeTarget = (next: string) => {
    setTarget(next);
    if (mode === "copy" || mode === "inherit") {
      const server = store.servers.find((s) => s.id === next);
      const bots = server?.bots || [];
      setSource(
        bots.some((b) => b.id === source)
          ? source
          : server?.active || bots[0]?.id || "",
      );
    }
  };

  const changeMode = (next: string) => {
    const m = next as NewBotMode;
    setMode(m);
    if (m === "copy" || m === "inherit") {
      setSource(
        targetBots.some((b) => b.id === source)
          ? source
          : targetServer?.active || targetBots[0]?.id || "",
      );
    }
  };

  const readImportFile = async (file?: File) => {
    if (!file) return;
    const meta = `${Math.max(file.size / 1024, 0.1).toFixed(1)} KB`;
    try {
      const data = JSON.parse(await file.text()) as Partial<BotDefinitionExport>;
      if (
        !data ||
        typeof data !== "object" ||
        data.format !== "sbot-bot-definition" ||
        !Array.isArray(data.providers) ||
        !Array.isArray(data.skills)
      )
        throw Error("invalid");
      const definition = data as BotDefinitionExport;
      const items = exportItems(definition);
      setPendingImport(definition);
      setExportItemsState(items);
      setImportSelected(items.map((item) => item.key));
      setImportFile({ name: file.name, meta, invalid: false });
    } catch {
      setPendingImport(null);
      setExportItemsState([]);
      setImportSelected([]);
      setImportFile({
        name: file.name,
        meta: "不是有效的 Sbot JSON 文件",
        invalid: true,
      });
    }
  };

  const serverOptions: SelectOption[] = store.servers.map((item) => [
    item.id,
    item.name,
  ]);
  const modeOptions: SelectOption[] = [
    ["blank", "空白 Bot"],
    ["copy", "复制现有 Bot"],
    ["inherit", "选择性继承"],
    ["import", "从文件导入"],
  ];
  const sourceVisible = mode === "copy" || mode === "inherit";
  const importVisible = mode === "import";

  const onSave = async (): Promise<boolean> => {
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
      if (!pendingImport) {
        store.showToast("请先选择有效的 Bot 文件");
        return false;
      }
      const chosen = new Set(importSelected);
      const definition: BotDefinitionExport = {
        format: "sbot-bot-definition",
        version: 1,
        name: pendingImport.name || name,
        role: pendingImport.role || "",
        color: pendingImport.color || draft.color,
        shape: pendingImport.shape || draft.shape,
        soul: chosen.has("soul") ? pendingImport.soul || "" : "",
        rules: chosen.has("rules") ? pendingImport.rules || "" : "",
        providers: (pendingImport.providers || []).filter((provider) =>
          chosen.has(`providers:${provider.id}`),
        ),
        skills: (pendingImport.skills || []).filter((skill) =>
          chosen.has(`skills:${skill.id}`),
        ),
        memory: [],
      };
      created = await store.createBotOnServer(target, {
        ...base,
        mode: "import",
        definition,
      });
    }
    if (!created) return false;
    store.showToast("已创建 " + name);
    if (created.counts.models === 0) store.setPanel("models");
    return true;
  };

  return (
    <DialogShell title="新建 Bot" saveLabel="创建" onSave={onSave}>
      <ProfileEditor
        value={draft}
        onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
      />
      <div className="field">
        <span>服务器</span>
        <CustomSelect
          label="服务器"
          options={serverOptions}
          value={target}
          onChange={changeTarget}
        />
      </div>
      <div className="field">
        <span>创建方式</span>
        <CustomSelect
          label="创建方式"
          options={modeOptions}
          value={mode}
          onChange={changeMode}
        />
      </div>
      <section id="transferSource" hidden={!sourceVisible}>
        <div id="transferSourceField">
          <div className="field">
            <span>{mode === "copy" ? "复制自" : "继承自"}</span>
            <CustomSelect
              label={mode === "copy" ? "复制自" : "继承自"}
              options={sourceOptions}
              value={source}
              onChange={setSource}
            />
          </div>
        </div>
        <div id="transferChoices">
          {currentSource && (
            <TransferChoices
              items={sourceItems}
              selected={selected}
              onChange={setSelected}
            />
          )}
        </div>
      </section>
      <section
        id="transferImport"
        className="transferImport"
        hidden={!importVisible}
      >
        <div className="field">
          <span>Bot 文件</span>
          <label
            className={`transferFileField${dragging ? " dragging" : ""}${
              importFile.invalid ? " invalid" : ""
            }`}
            id="transferFileField"
            onDragEnter={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void readImportFile(e.dataTransfer?.files?.[0]);
            }}
          >
            <input
              id="transferFile"
              type="file"
              accept=".json,.sbot.json,application/json"
              onChange={(e) => void readImportFile(e.target.files?.[0])}
            />
            <span className="transferFileIcon">
              <Icon name="file-json" />
            </span>
            <span className="transferFileText">
              <strong>{importFile.name}</strong>
              <small>{importFile.meta}</small>
            </span>
            <span className="transferFileAction">
              {importFile.name === "未选择文件" ? "选择文件" : "更换"}
            </span>
          </label>
        </div>
        <div id="transferImportChoices">
          {pendingImport && (
            <TransferChoices
              items={exportItemsState}
              selected={importSelected}
              onChange={setImportSelected}
            />
          )}
        </div>
      </section>
    </DialogShell>
  );
}

export function ImportFromBotDialog() {
  const store = useAppStore();
  const current = currentBot(store);
  const candidates = store.servers.flatMap((server) =>
    server.bots
      .filter((bot) => !(server.id === store.currentServerId && bot.id === current?.id))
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
      .exportBot(serverRef(source.server), source.bot.id, { includeKey: true })
      .then((definition) => {
        if (cancelled) return;
        const next = exportItems(definition);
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
