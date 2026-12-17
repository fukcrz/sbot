import { useState } from "react";
import type { SelectOption, Server, Shape } from "../../types";
import { useAppStore, currentBot, currentServer } from "../../store/appStore";
import {
  allBots,
  copySelected,
  descendantIds,
  importedDefinition,
  keysFor,
  nameFor,
  ownerOf,
} from "../../lib/inherit";
import { makeBot } from "../../data/seed";
import { usableModels } from "../../lib/utils";
import { Icon } from "../../components/Icon";
import { Avatar, randomAppearance } from "../../components/Avatar";
import { CustomSelect } from "../../components/CustomSelect";
import { DialogShell } from "../../components/DialogShell";
import { ProfileEditor } from "../../components/ProfileEditor";
import { TransferChoices } from "./transfer/TransferChoices";

export { TransferChoices };

function keysOfBot(store: { servers: Server[] }, id: string): string[] {
  const bot = allBots(store).find((b) => b.id === id);
  return bot ? keysFor(bot) : [];
}

export function InheritPanel() {
  const store = useAppStore();
  const current = currentBot(store);
  if (!current) return null;
  const draft = store.inheritDrafts[current.id] || {
    parentId: current.parentId || "",
    links: [...(current.links || [])],
  };
  const blocked = descendantIds(store, current.id);
  const owner = ownerOf(store, current.id);
  const sources = (store.servers.find((s) => s.id === owner?.id)?.bots || [])
    .filter((item) => !blocked.has(item.id));
  const parent = sources.find((item) => item.id === draft.parentId);
  const overridden = new Set(current.overrides || []);
  const options: SelectOption[] = [
    ["", "独立 Bot"],
    ...sources.map((item) => [item.id, item.name] as SelectOption),
  ];

  return (
    <>
      <div className="transferParentCard">
        {parent ? (
          <>
            <Avatar bot={parent} />
            <span>
              <strong>{parent.name}</strong>
              <small>{ownerOf(store, parent.id)?.name || ""}</small>
            </span>
          </>
        ) : (
          <span className="transferIndependent">
            <Icon name="git-branch" />
            <span>
              <strong>独立 Bot</strong>
            </span>
          </span>
        )}
      </div>
      <div className="field">
        <span>继承来源</span>
        <CustomSelect
          label="继承来源"
          options={options}
          value={parent ? draft.parentId : ""}
          onChange={(id) => {
            if (id === draft.parentId) return;
            store.setInheritDraftParent(id);
          }}
        />
      </div>
      {parent && (
        <>
          <div className="transferLinked">
            <div className="transferLinkedTitle">
              <strong>同步内容</strong>
              <span>{draft.links.length} 项</span>
            </div>
            {draft.links.length ? (
              draft.links.map((key) => (
                <div className="transferLinkedItem" key={key}>
                  <span className="transferLinkedDot" />
                  <span className="grow">{nameFor(key, parent)}</span>
                  {overridden.has(key) ? (
                    <>
                      <span className="tag">本地覆盖</span>
                      <button
                        className="quiet"
                        type="button"
                        onClick={() => store.resetOverride(key)}
                      >
                        恢复
                      </button>
                    </>
                  ) : (
                    <span className="transferSyncState">同步中</span>
                  )}
                </div>
              ))
            ) : (
              <div className="transferNone">未选择同步内容</div>
            )}
          </div>
          <button
            className="secondary full"
            type="button"
            onClick={() => store.openModal({ kind: "inherit-links" })}
          >
            <Icon name="list-checks" />
            选择继承内容
          </button>
        </>
      )}
      <button
        className="primary full"
        type="button"
        onClick={() => store.saveInherit()}
      >
        保存继承关系
      </button>
    </>
  );
}

export function InheritLinksDialog() {
  const store = useAppStore();
  const current = currentBot(store);
  const draft = current
    ? store.inheritDrafts[current.id] || {
        parentId: current.parentId || "",
        links: [...(current.links || [])],
      }
    : null;
  const parent = draft
    ? allBots(store).find((b) => b.id === draft.parentId)
    : undefined;
  const [selected, setSelected] = useState<string[]>(draft?.links || []);
  if (!current || !parent) return null;
  return (
    <DialogShell
      title="选择继承内容"
      saveLabel="应用"
      onSave={() => {
        store.setInheritDraftLinks(selected);
        store.showToast("继承内容已更新");
      }}
    >
      <TransferChoices
        source={parent}
        selected={selected}
        onChange={setSelected}
      />
    </DialogShell>
  );
}

export function TransferPanel() {
  const store = useAppStore();
  const current = currentBot(store);
  if (!current) return null;
  const allKeys = keysFor(current);
  const draft = store.exportDrafts[current.id] || {
    deselected: [],
    includeKey: false,
  };
  const deselected = new Set(draft.deselected);
  const selected = allKeys.filter((key) => !deselected.has(key));
  const server = currentServer(store);
  return (
    <>
      <div className="transferExportHero">
        <span className="transferExportIcon">
          <Icon name="archive" />
        </span>
        <span>
          <strong>Bot 定义与能力</strong>
          <small>导出为可复用的 Sbot JSON 文件</small>
        </span>
      </div>
      <div className="transferExportNote">
        对话、记忆和 Routine 不会包含在导出中。
      </div>
      <div className="transferChoices" id="transferExportChoices">
        <TransferChoices
          source={current}
          selected={selected}
          onChange={(nextSelected) => {
            const next = new Set(nextSelected);
            store.setExportDeselected(
              current.id,
              allKeys.filter((key) => !next.has(key)),
            );
          }}
        />
        <label className="transferChoiceKey">
          <input
            type="checkbox"
            data-export-key
            checked={draft.includeKey}
            onChange={(e) =>
              store.setExportIncludeKey(current.id, e.target.checked)
            }
          />
          <span>包含供应商 API Key</span>
        </label>
      </div>
      <button
        className="secondary full"
        type="button"
        onClick={() => store.exportBot(current.id)}
      >
        <Icon name="download" />
        导出 {current.name}
      </button>
      <button
        className="row transferImportRow"
        type="button"
        onClick={() =>
          store.openModal({
            kind: "new-bot",
            targetId: server.id,
            mode: "import",
            sourceId: server.active,
          })
        }
      >
        <Icon name="upload" />
        <span className="grow">
          导入 Bot
          <small>选择 JSON 文件并按类别导入</small>
        </span>
        <Icon name="chevron-right" />
      </button>
    </>
  );
}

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

export function NewBotDialog({ targetId, mode: initialMode, sourceId }: NewBotDialogProps) {
  const store = useAppStore();
  const [draft, setDraft] = useState<{
    name: string;
    role: string;
    color: string;
    shape: Shape;
  }>(() => ({
    name: "",
    role: "",
    ...randomAppearance(allBots(store)),
  }));
  const [target, setTarget] = useState(targetId);
  const [mode, setMode] = useState<NewBotMode>(initialMode);
  const [source, setSource] = useState(sourceId);
  const [selected, setSelected] = useState<string[]>(() =>
    initialMode === "copy" || initialMode === "inherit"
      ? keysOfBot(store, sourceId)
      : [],
  );
  const [pendingImport, setPendingImport] = useState<any>(null);
  const [importFile, setImportFile] = useState<ImportFileState>({
    name: "未选择文件",
    meta: "Sbot JSON",
    invalid: false,
  });
  const [importSelected, setImportSelected] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const sourceOptionsFor = (
    m: NewBotMode,
    targetServerId: string,
  ): SelectOption[] => {
    if (m === "inherit") {
      const same =
        store.servers.find((s) => s.id === targetServerId)?.bots || [];
      return same.map((item) => [item.id, item.name] as SelectOption);
    }
    return allBots(store).map((item) => {
      const owner = ownerOf(store, item.id);
      return [
        item.id,
        `${owner?.name || "服务器"} · ${item.name}`,
      ] as SelectOption;
    });
  };

  const resolveSource = (
    m: NewBotMode,
    targetServerId: string,
    previous: string,
  ) => {
    const options = sourceOptionsFor(m, targetServerId);
    const list: SelectOption[] = options.length
      ? options
      : [["", "当前服务器暂无 Bot"]];
    return list.some(([v]) => v === (previous || sourceId))
      ? previous || sourceId
      : list[0][0];
  };

  const changeMode = (next: string) => {
    const m = next as NewBotMode;
    setMode(m);
    if (m === "copy" || m === "inherit") {
      const nextSource = resolveSource(m, target, source);
      setSource(nextSource);
      setSelected(keysOfBot(store, nextSource));
    }
    if (m === "import" && pendingImport) {
      const defs = importedDefinition(pendingImport);
      setImportSelected(keysFor({ defs }));
    }
  };

  const changeTarget = (next: string) => {
    setTarget(next);
    if (mode === "copy" || mode === "inherit") {
      const nextSource = resolveSource(mode, next, source);
      setSource(nextSource);
      setSelected(keysOfBot(store, nextSource));
    }
  };

  const changeSource = (next: string) => {
    setSource(next);
    setSelected(keysOfBot(store, next));
  };

  const readImportFile = async (file?: File) => {
    if (!file) return;
    const meta = `${Math.max(file.size / 1024, 0.1).toFixed(1)} KB`;
    try {
      const data = JSON.parse(await file.text());
      if (
        !data ||
        typeof data !== "object" ||
        !data.defs ||
        typeof data.defs !== "object"
      )
        throw Error("invalid");
      setPendingImport(data);
      setImportFile({ name: file.name, meta, invalid: false });
      const defs = importedDefinition(data);
      setImportSelected(keysFor({ defs }));
    } catch {
      setPendingImport(null);
      setImportFile({
        name: file.name,
        meta: "不是有效的 Sbot JSON 文件",
        invalid: true,
      });
      setImportSelected([]);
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
  const sourceOptions = sourceVisible
    ? sourceOptionsFor(mode, target)
    : [];
  const sourceList: SelectOption[] = sourceOptions.length
    ? sourceOptions
    : [["", "当前服务器暂无 Bot"]];
  const currentSource = allBots(store).find((b) => b.id === source);

  const onSave = () => {
    const name = draft.name.trim();
    const targetServer = store.servers.find((s) => s.id === target);
    const sourceBot = allBots(store).find((b) => b.id === source);
    if (!name) {
      store.showToast("请输入 Bot 名称");
      return false;
    }
    if (!targetServer) {
      store.showToast("请选择目标服务器");
      return false;
    }
    if (mode === "import" && !pendingImport) {
      store.showToast("请先选择有效的 Bot 文件");
      return false;
    }
    const fresh = makeBot(name);
    fresh.role = draft.role.trim();
    fresh.color = draft.color;
    fresh.shape = draft.shape;
    if (mode === "copy" && sourceBot) {
      copySelected(fresh, sourceBot, selected);
    }
    if (mode === "inherit" && sourceBot) {
      copySelected(fresh, sourceBot, selected);
      fresh.parentId = sourceBot.id;
      fresh.links = [...selected];
    }
    if (mode === "import" && pendingImport) {
      const imported = pendingImport;
      const definitions = importedDefinition(imported);
      copySelected(fresh, { defs: definitions }, importSelected);
      if (!fresh.role && typeof imported.role === "string")
        fresh.role = imported.role;
      if (imported.color) fresh.color = imported.color;
      if (imported.shape) fresh.shape = imported.shape;
    }
    if (mode !== "blank") {
      const source = mode === "import" ? pendingImport : sourceBot;
      fresh.modelRef = source?.modelRef || "";
      fresh.thinking = source?.thinking || "low";
    }
    store.addBot(target, fresh);
    store.showToast("已创建 " + name);
    if (!usableModels(fresh).length) store.setPanel("models");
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
              options={sourceList}
              value={source}
              onChange={changeSource}
            />
          </div>
        </div>
        <div id="transferChoices">
          {currentSource && (
            <TransferChoices
              source={currentSource}
              selected={selected}
              onChange={setSelected}
            />
          )}
        </div>
      </section>
      <section id="transferImport" className="transferImport" hidden={!importVisible}>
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
              readImportFile(e.dataTransfer?.files?.[0]);
            }}
          >
            <input
              id="transferFile"
              type="file"
              accept=".json,.sbot.json,application/json"
              onChange={(e) => readImportFile(e.target.files?.[0])}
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
              source={{ defs: importedDefinition(pendingImport) }}
              selected={importSelected}
              onChange={setImportSelected}
            />
          )}
        </div>
      </section>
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
      onSave={() => {
        store.updateProfile(bot.id, {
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
  const [fields, setFields] = useState({
    name: server?.name || "",
    url: server?.url || "",
    secret: server?.secret || "",
  });
  const isLocal = store.servers[0]?.id === server?.id;
  return (
    <DialogShell
      title={server ? "编辑服务器" : "添加服务器"}
      onSave={() => {
        store.saveServer(serverId, {
          name: fields.name,
          url: fields.url,
          secret: fields.secret,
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
      <label className="field">
        <span>密码或密钥</span>
        <input
          name="secret"
          type="password"
          autoComplete="new-password"
          value={fields.secret}
          onChange={(e) =>
            setFields((f) => ({ ...f, secret: e.target.value }))
          }
        />
      </label>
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
