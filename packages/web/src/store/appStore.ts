import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { seedServers, makeBot } from "../data/seed";
import type {
  Bot,
  ContextMenuState,
  ExportDraft,
  InheritDraft,
  Message,
  PreviewItem,
  ProviderAuthMethod,
  ProviderConfig,
  ProviderHeader,
  ProviderModel,
  Server,
  SettingsPrefs,
  ThemeMode,
} from "../types";
import {
  allBots,
  keysFor,
  markOverrideOn,
  ownerOf,
  exportedDefinition,
  syncAllBots,
  reconcileLinks,
} from "../lib/inherit";
import { clock, uid, fileURL, fileKind } from "../lib/utils";

export type PanelKey =
  | "home"
  | "soul"
  | "rules"
  | "models"
  | "provider"
  | "tiers"
  | "memory"
  | "skills"
  | "skillFiles"
  | "mcp"
  | "routines"
  | "heartbeat"
  | "runs"
  | "inherit"
  | "transfer"
  | "usage";

export const panelTitles: Record<PanelKey, string> = {
  home: "Bot 资料",
  soul: "身份",
  rules: "工作规则",
  models: "模型列表",
  provider: "供应商",
  tiers: "模型挡位",
  memory: "记忆",
  skills: "Skill",
  skillFiles: "Skill 详情",
  mcp: "MCP",
  routines: "Routine",
  heartbeat: "心跳",
  runs: "运行记录",
  inherit: "继承关系",
  transfer: "导入与导出",
  usage: "用量统计",
};

export type NewBotMode = "blank" | "copy" | "inherit" | "import";

export type ModalState =
  | {
      kind: "new-bot";
      targetId: string;
      mode: NewBotMode;
      sourceId: string;
    }
  | { kind: "edit-profile" }
  | { kind: "add-provider" }
  | { kind: "edit-provider"; providerId: string }
  | { kind: "edit-model"; providerId: string; modelId?: string }
  | { kind: "edit-tier"; tierId?: string }
  | { kind: "choose-model" }
  | { kind: "edit-server"; serverId?: string }
  | { kind: "confirm"; title: string; text: string; action: () => void }
  | { kind: "edit-routine"; routineId?: string }
  | { kind: "memory-file"; path: string }
  | { kind: "skill-file"; path: string; skillId: string }
  | { kind: "edit-skill"; skillId?: string }
  | { kind: "inherit-links" }
  | { kind: "search-chat" }
  | { kind: "download-path" };

export const defaultPrefs: SettingsPrefs = {
  language: "zh",
  startup: "",
  launch: false,
  minimize: true,
  accent: "#66a9ff",
  zoom: "100",
  size: "15px",
  send: "enter",
  timestamps: true,
  images: "标准",
  wrap: true,
  desktop: true,
  path: "下载",
  ask: true,
  cache: "248 MB",
  updates: true,
};

export interface AppState {
  servers: Server[];
  theme: ThemeMode;
  collapsed: string[];
  currentServerId: string;
  filter: string;
  settings: SettingsPrefs;
  panelPath: PanelKey[];
  inheritDrafts: Record<string, InheritDraft>;
  exportDrafts: Record<string, ExportDraft>;
  skillId: string | null;
  providerId: string | null;
  mobile: boolean;
  compact: boolean;
  settingsOpen: boolean;
  modal: ModalState | null;
  toast: string | null;
  contextMenu: ContextMenuState | null;
  viewer: { items: PreviewItem[]; index: number } | null;

  // UI
  setFilter: (value: string) => void;
  toggleGroup: (id: string) => void;
  toggleSidebar: () => void;
  closeMobile: () => void;
  setTheme: (theme: ThemeMode) => void;
  openSettings: () => void;
  closeSettings: () => void;
  openModal: (modal: ModalState) => void;
  closeModal: () => void;
  confirmDelete: (title: string, text: string, action: () => void) => void;
  showToast: (msg: string) => void;
  hideToast: () => void;
  openContextMenu: (botId: string, x: number, y: number) => void;
  closeContextMenu: () => void;
  openViewer: (items: PreviewItem[], index: number) => void;
  closeViewer: () => void;
  stepViewer: (delta: number) => void;
  setViewerIndex: (index: number) => void;

  // navigation
  selectBot: (id: string) => void;
  openPanel: (key?: PanelKey) => void;
  goPanel: (key: PanelKey) => void;
  backPanel: () => void;
  closePanel: () => void;
  setPanel: (key: PanelKey, keepHistory?: boolean) => void;
  openProvider: (providerId: string) => void;

  // bots
  addBot: (serverId: string, bot: Bot) => void;
  updateProfile: (
    botId: string,
    fields: { name: string; role: string; color: string; shape: Bot["shape"] },
  ) => void;
  deleteBot: (botId: string) => void;
  markOverride: (key: string) => void;

  // definitions
  saveDefinition: (key: "soul" | "rules", value: string) => void;
  saveProvider: (
    fields: {
      preset: string;
      name: string;
      api: string;
      baseUrl: string;
      headers: ProviderHeader[];
      authMethod: ProviderAuthMethod;
    },
  ) => string | undefined;
  updateProvider: (
    providerId: string,
    fields: {
      name: string;
      api: string;
      baseUrl: string;
      headers: ProviderHeader[];
    },
  ) => void;
  deleteProvider: (providerId: string) => void;
  setProviderAuth: (providerId: string, method: ProviderAuthMethod) => void;
  setProviderApiKey: (providerId: string, apiKey: string) => void;
  startProviderLogin: (providerId: string) => void;
  finishProviderLogin: (providerId: string) => void;
  cancelProviderLogin: (providerId: string) => void;
  logoutProvider: (providerId: string) => void;
  saveProviderModel: (
    providerId: string,
    modelId: string | undefined,
    fields: Omit<ProviderModel, "id">,
  ) => void;
  deleteProviderModel: (providerId: string, modelId: string) => void;
  saveTier: (
    tierId: string | undefined,
    fields: { name: string; routes: import("../types").TierRoute[] },
  ) => void;
  deleteTier: (tierId: string) => void;
  setBotModelRef: (ref: string) => void;

  // memory & skills
  setSkillId: (id: string | null) => void;
  saveMemoryFile: (originalPath: string, nextPath: string, content: string) => void;
  deleteMemoryFile: (path: string) => void;
  saveSkill: (
    skillId: string | undefined,
    fields: { name: string; description: string },
    initialContent?: string,
  ) => void;
  deleteSkill: (skillId: string) => void;
  saveSkillFile: (
    skillId: string,
    originalPath: string,
    nextPath: string,
    content: string,
  ) => void;
  deleteSkillFile: (skillId: string, path: string) => void;

  // automation
  saveRoutine: (
    routineId: string | undefined,
    fields: { name: string; schedule: string; prompt: string; enabled: boolean },
  ) => void;
  deleteRoutine: (routineId: string) => void;
  runRoutine: (routineId: string) => void;
  saveHeartbeat: (enabled: boolean, minutes: number) => void;

  // inherit & transfer
  setInheritDraftParent: (parentId: string) => void;
  setInheritDraftLinks: (links: string[]) => void;
  saveInherit: () => void;
  resetOverride: (key: string) => void;
  setExportDeselected: (botId: string, deselected: string[]) => void;
  setExportIncludeKey: (botId: string, includeKey: boolean) => void;
  exportBot: (botId: string) => void;

  // servers & settings
  saveServer: (
    serverId: string | undefined,
    fields: { name: string; url: string; secret?: string },
  ) => void;
  deleteServer: (serverId: string) => void;
  moveServer: (serverId: string, direction: -1 | 1) => void;
  connectServer: (serverId: string) => void;
  updatePrefs: (patch: Partial<SettingsPrefs>) => void;
  updateBotUsageRange: (range: string) => void;

  // chat
  setBotDraft: (botId: string, draft: string) => void;
  addBotFiles: (botId: string, files: File[]) => void;
  removeBotFile: (botId: string, index: number) => void;
  sendMessage: (choice?: string) => void;
  sendWithFiles: () => void;
  chooseAnswer: (botId: string, messageIndex: number, choice: string) => void;
  toggleLike: (botId: string, messageIndex: number) => void;
}

export const currentBot = (state: {
  servers: Server[];
  currentServerId: string;
}): Bot | undefined => {
  const server = state.servers.find((s) => s.id === state.currentServerId);
  return server?.bots.find((b) => b.id === server.active);
};

export const currentServer = (state: {
  servers: Server[];
  currentServerId: string;
}) => state.servers.find((s) => s.id === state.currentServerId)!;

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useAppStore = create<AppState>()(
  immer((set, get) => ({
    servers: seedServers(),
    theme: "dark",
    collapsed: [],
    currentServerId: "",
    filter: "",
    settings: defaultPrefs,
    panelPath: [],
    inheritDrafts: {},
    exportDrafts: {},
    skillId: null,
    providerId: null,
    mobile: false,
    compact: false,
    settingsOpen: false,
    modal: null,
    toast: null,
    contextMenu: null,
    viewer: null,

    setFilter: (value) =>
      set((s) => {
        s.filter = value;
      }),
    toggleGroup: (id) =>
      set((s) => {
        s.collapsed = s.collapsed.includes(id)
          ? s.collapsed.filter((x) => x !== id)
          : [...s.collapsed, id];
      }),
    toggleSidebar: () =>
      set((s) => {
        if (innerWidth <= 720) s.mobile = !s.mobile;
        else s.compact = !s.compact;
      }),
    closeMobile: () =>
      set((s) => {
        s.mobile = false;
      }),
    setTheme: (theme) =>
      set((s) => {
        s.theme = theme;
      }),
    openSettings: () =>
      set((s) => {
        s.mobile = false;
        s.settingsOpen = true;
      }),
    closeSettings: () =>
      set((s) => {
        s.settingsOpen = false;
      }),
    openModal: (modal) =>
      set((s) => {
        s.modal = modal;
      }),
    closeModal: () =>
      set((s) => {
        s.modal = null;
      }),
    confirmDelete: (title, text, action) =>
      set((s) => {
        s.modal = { kind: "confirm", title, text, action };
      }),
    showToast: (msg) => {
      set((s) => {
        s.toast = msg;
      });
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        set((s) => {
          s.toast = null;
        });
      }, 2000);
    },
    hideToast: () =>
      set((s) => {
        s.toast = null;
      }),
    openContextMenu: (botId, x, y) =>
      set((s) => {
        s.contextMenu = { botId, x, y };
      }),
    closeContextMenu: () =>
      set((s) => {
        s.contextMenu = null;
      }),
    openViewer: (items, index) =>
      set((s) => {
        s.viewer = { items, index };
      }),
    closeViewer: () =>
      set((s) => {
        s.viewer = null;
      }),
    stepViewer: (delta) =>
      set((s) => {
        if (!s.viewer) return;
        const len = s.viewer.items.length;
        s.viewer.index = (s.viewer.index + delta + len) % len;
      }),
    setViewerIndex: (index) =>
      set((s) => {
        if (s.viewer) s.viewer.index = index;
      }),

    selectBot: (id) => {
      set((s) => {
        s.modal = null;
        s.panelPath = [];
        s.mobile = false;
        s.filter = "";
        const owner = ownerOf(s, id);
        if (owner) {
          s.currentServerId = owner.id;
          owner.active = id;
          s.collapsed = s.collapsed.filter((x) => x !== owner.id);
        }
        const bot = currentBot(s);
        if (bot) bot.unread = false;
        syncAllBots(s as unknown as AppState);
      });
    },
    openPanel: (key = "home") =>
      set((s) => {
        s.mobile = false;
        s.panelPath = [key];
      }),
    goPanel: (key) =>
      set((s) => {
        s.panelPath.push(key);
      }),
    backPanel: () =>
      set((s) => {
        s.panelPath.pop();
      }),
    closePanel: () =>
      set((s) => {
        s.panelPath = [];
      }),
    setPanel: (key, keepHistory = false) =>
      set((s) => {
        if (keepHistory) s.panelPath.push(key);
        else s.panelPath = [key];
      }),
    openProvider: (providerId) =>
      set((s) => {
        s.providerId = providerId;
        s.panelPath = ["models", "provider"];
      }),

    addBot: (serverId, bot) => {
      set((s) => {
        const server = s.servers.find((x) => x.id === serverId);
        if (server) server.bots.push(bot);
      });
      get().selectBot(bot.id);
    },
    updateProfile: (botId, fields) =>
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        if (!bot) return;
        bot.name = fields.name;
        bot.role = fields.role;
        bot.color = fields.color;
        bot.shape = fields.shape;
      }),
    deleteBot: (botId) =>
      set((s) => {
        syncAllBots(s as unknown as AppState);
        const owner = ownerOf(s, botId);
        const bot = owner?.bots.find((b) => b.id === botId);
        if (!owner || !bot) return;
        const children = allBots(s).filter((item) => item.parentId === bot.id);
        for (const child of children) {
          child.parentId = "";
          child.links = [];
          child.overrides = [];
        }
        const index = owner.bots.indexOf(bot);
        owner.bots.splice(index, 1);
        if (owner.active === bot.id)
          owner.active =
            owner.bots[Math.min(index, owner.bots.length - 1)]?.id || "";
        delete s.inheritDrafts[bot.id];
        delete s.exportDrafts[bot.id];
        s.modal = null;
        s.panelPath = [];
        const nextId = owner.active;
        if (nextId) get().selectBot(nextId);
      }),
    markOverride: (key) =>
      set((s) => {
        const bot = currentBot(s);
        if (bot) markOverrideOn(bot, key);
      }),

    saveDefinition: (key, value) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot || bot.defs[key] === value) return;
        markOverrideOn(bot, key);
        bot.defs[key] = value;
        s.panelPath.pop();
      }),
    saveProvider: (fields) => {
      let id: string | undefined;
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        id = uid();
        bot.defs.providers.push({
          id,
          ...fields,
          apiKey: "",
          loginState: "idle",
          models: [],
        });
        s.providerId = id;
        s.modal = null;
      });
      return id;
    },
    updateProvider: (providerId, fields) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        const changed = (
          Object.keys(fields) as (keyof typeof fields)[]
        ).some((k) => JSON.stringify(fields[k]) !== JSON.stringify(item[k]));
        if (changed) {
          markOverrideOn(bot, "providers:" + item.id);
          Object.assign(item, fields);
        }
      }),
    deleteProvider: (providerId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const d = bot.defs;
        const item = d.providers.find((p) => p.id === providerId);
        if (!item) return;
        markOverrideOn(bot, "providers:" + item.id);
        d.providers.splice(d.providers.indexOf(item), 1);
        const ids = new Set(item.models.map((m) => m.id));
        for (const tier of d.tiers) {
          if (!tier.routes.some((r) => ids.has(r.modelId))) continue;
          markOverrideOn(bot, "tiers:" + tier.id);
          tier.routes = tier.routes.filter((r) => !ids.has(r.modelId));
        }
        if (
          bot.modelRef.startsWith("model:") &&
          ids.has(bot.modelRef.slice(6))
        )
          bot.modelRef = "";
        if (s.providerId === providerId) s.providerId = null;
        s.modal = null;
        s.panelPath = s.panelPath.filter((key) => key !== "provider");
      }),
    setProviderAuth: (providerId, method) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item || item.authMethod === method) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.authMethod = method;
        if (method !== "api_key") item.apiKey = "";
        if (method !== "oauth") item.loginState = "idle";
      }),
    setProviderApiKey: (providerId, apiKey) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.apiKey = apiKey;
      }),
    startProviderLogin: (providerId) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.loginState = "waiting";
      }),
    finishProviderLogin: (providerId) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.loginState = "connected";
      }),
    cancelProviderLogin: (providerId) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.loginState = "idle";
      }),
    logoutProvider: (providerId) =>
      set((s) => {
        const bot = currentBot(s);
        const item = bot?.defs.providers.find((p) => p.id === providerId);
        if (!bot || !item) return;
        markOverrideOn(bot, "providers:" + item.id);
        item.loginState = "idle";
      }),
    saveProviderModel: (providerId, modelId, fields) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const provider = bot.defs.providers.find((p) => p.id === providerId);
        if (!provider) return;
        markOverrideOn(bot, "providers:" + provider.id);
        if (!modelId) {
          provider.models.push({ id: uid(), ...fields });
        } else {
          const item = provider.models.find((m) => m.id === modelId);
          if (!item) return;
          Object.assign(item, fields);
        }
        s.modal = null;
      }),
    deleteProviderModel: (providerId, modelId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const d = bot.defs;
        const provider = d.providers.find((p) => p.id === providerId);
        if (!provider) return;
        const item = provider.models.find((m) => m.id === modelId);
        if (!item) return;
        markOverrideOn(bot, "providers:" + provider.id);
        provider.models.splice(provider.models.indexOf(item), 1);
        for (const tier of d.tiers)
          if (tier.routes.some((r) => r.modelId === item.id)) {
            markOverrideOn(bot, "tiers:" + tier.id);
            tier.routes = tier.routes.filter((r) => r.modelId !== item.id);
          }
        if (bot.modelRef === "model:" + item.id) bot.modelRef = "";
        s.modal = null;
      }),
    saveTier: (tierId, fields) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const d = bot.defs;
        if (!tierId) {
          d.tiers.push({ id: uid(), ...fields });
          return;
        }
        const item = d.tiers.find((t) => t.id === tierId);
        if (!item) return;
        if (
          item.name !== fields.name ||
          JSON.stringify(item.routes) !== JSON.stringify(fields.routes)
        ) {
          markOverrideOn(bot, "tiers:" + item.id);
          Object.assign(item, fields);
        }
      }),
    deleteTier: (tierId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const d = bot.defs;
        const item = d.tiers.find((t) => t.id === tierId);
        if (!item) return;
        markOverrideOn(bot, "tiers:" + item.id);
        d.tiers.splice(d.tiers.indexOf(item), 1);
        s.modal = null;
      }),
    setBotModelRef: (ref) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        bot.modelRef = ref;
        s.modal = null;
      }),

    setSkillId: (id) =>
      set((s) => {
        s.skillId = id;
      }),
    saveMemoryFile: (originalPath, nextPath, content) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const record = bot.memory.find((f) => f.name === originalPath);
        if (record) {
          record.name = nextPath;
          record.content = content;
        } else {
          bot.memory.push({ id: uid(), name: nextPath, content });
        }
        s.modal = null;
      }),
    deleteMemoryFile: (path) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const index = bot.memory.findIndex((f) => f.name === path);
        if (index >= 0) bot.memory.splice(index, 1);
        s.modal = null;
      }),
    saveSkill: (skillId, fields, initialContent) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const list = bot.defs.skills;
        if (!skillId) {
          list.push({
            id: uid(),
            name: fields.name,
            description: fields.description,
            files: { "SKILL.md": initialContent || "" },
          });
          return;
        }
        const skill = list.find((x) => x.id === skillId);
        if (!skill) return;
        if (
          skill.name !== fields.name ||
          skill.description !== fields.description
        ) {
          markOverrideOn(bot, `skills:${skill.id}`);
          Object.assign(skill, fields);
        }
      }),
    deleteSkill: (skillId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const list = bot.defs.skills;
        const skill = list.find((x) => x.id === skillId);
        if (!skill) return;
        markOverrideOn(bot, `skills:${skill.id}`);
        list.splice(list.indexOf(skill), 1);
        s.modal = null;
        s.panelPath.pop();
      }),
    saveSkillFile: (skillId, originalPath, nextPath, content) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const skill = bot.defs.skills.find((x) => x.id === skillId);
        if (!skill) return;
        markOverrideOn(bot, `skills:${skillId}`);
        if (originalPath !== nextPath) delete skill.files[originalPath];
        skill.files = { ...skill.files, [nextPath]: content };
        s.modal = null;
      }),
    deleteSkillFile: (skillId, path) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const skill = bot.defs.skills.find((x) => x.id === skillId);
        if (!skill) return;
        markOverrideOn(bot, `skills:${skillId}`);
        delete skill.files[path];
        s.modal = null;
      }),

    saveRoutine: (routineId, fields) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        if (!routineId) {
          bot.routines.push({ id: uid(), ...fields });
        } else {
          const r = bot.routines.find((x) => x.id === routineId);
          if (r) bot.routines.splice(bot.routines.indexOf(r), 1, {
            id: r.id,
            ...fields,
          });
        }
        s.modal = null;
      }),
    deleteRoutine: (routineId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const index = bot.routines.findIndex((x) => x.id === routineId);
        if (index >= 0) bot.routines.splice(index, 1);
        s.modal = null;
      }),
    runRoutine: (routineId) => {
      let title = "";
      set((s) => {
        const bot = currentBot(s);
        const r = bot?.routines.find((x) => x.id === routineId);
        if (!bot || !r) return;
        title = r.name;
        bot.history.unshift({
          id: uid(),
          time: "今天 " + clock(),
          title: r.name,
          status: "运行中",
        });
        s.modal = null;
      });
      if (title) get().showToast("已开始运行 " + title);
    },
    saveHeartbeat: (enabled, minutes) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        bot.heartbeat = { enabled, minutes };
      }),

    setInheritDraftParent: (parentId) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const parent = allBots(s).find((b) => b.id === parentId);
        s.inheritDrafts[bot.id] = {
          parentId,
          links: parent ? keysFor(parent) : [],
        };
      }),
    setInheritDraftLinks: (links) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const draft = s.inheritDrafts[bot.id] || {
          parentId: bot.parentId || "",
          links: [...(bot.links || [])],
        };
        draft.links = links;
        s.inheritDrafts[bot.id] = draft;
        s.modal = null;
      }),
    saveInherit: () => {
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        const draft = s.inheritDrafts[bot.id] || {
          parentId: bot.parentId || "",
          links: [...(bot.links || [])],
        };
        const oldParent = allBots(s).find((b) => b.id === bot.parentId);
        const nextParent = allBots(s).find((b) => b.id === draft.parentId);
        if (draft.parentId && !nextParent) return;
        if (nextParent) reconcileLinks(bot, nextParent, draft.links);
        else if (oldParent) {
          bot.links = [];
          bot.overrides = [];
        }
        bot.parentId = draft.parentId;
        delete s.inheritDrafts[bot.id];
      });
      get().showToast("继承关系已保存");
    },
    resetOverride: (key) => {
      let botId = "";
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        botId = bot.id;
        bot.overrides = bot.overrides.filter((item) => item !== key);
        syncAllBots(s as unknown as AppState);
      });
      if (botId) get().showToast("已恢复继承内容");
    },
    setExportDeselected: (botId, deselected) =>
      set((s) => {
        const draft = s.exportDrafts[botId] || {
          deselected: [],
          includeKey: false,
        };
        draft.deselected = deselected;
        s.exportDrafts[botId] = draft;
      }),
    setExportIncludeKey: (botId, includeKey) =>
      set((s) => {
        const draft = s.exportDrafts[botId] || {
          deselected: [],
          includeKey: false,
        };
        draft.includeKey = includeKey;
        s.exportDrafts[botId] = draft;
      }),
    exportBot: (botId) => {
      const state = get();
      const current = allBots(state).find((b) => b.id === botId);
      if (!current) return;
      const draft = state.exportDrafts[botId] || {
        deselected: [],
        includeKey: false,
      };
      const deselected = new Set(draft.deselected);
      const selected = keysFor(current).filter((key) => !deselected.has(key));
      const payload = exportedDefinition(current, selected, draft.includeKey);
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(
        new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json",
        }),
      );
      anchor.download = `${current.name}.sbot.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
      get().showToast("已导出 Bot 定义");
    },

    saveServer: (serverId, fields) => {
      set((s) => {
        if (serverId) {
          const server = s.servers.find((x) => x.id === serverId);
          if (server) Object.assign(server, fields);
        } else {
          s.servers.push({
            id: uid(),
            ...fields,
            bots: [],
            active: "",
            online: true,
          });
        }
        s.modal = null;
      });
    },
    deleteServer: (serverId) =>
      set((s) => {
        const index = s.servers.findIndex((x) => x.id === serverId);
        if (index < 0) return;
        s.servers.splice(index, 1);
        if (s.currentServerId === serverId) {
          s.currentServerId = s.servers[0]?.id || "";
          s.panelPath = [];
        }
        s.modal = null;
      }),
    moveServer: (serverId, direction) =>
      set((s) => {
        const index = s.servers.findIndex((x) => x.id === serverId);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= s.servers.length) return;
        const [item] = s.servers.splice(index, 1);
        s.servers.splice(target, 0, item);
      }),
    connectServer: (serverId) => {
      set((s) => {
        const server = s.servers.find((x) => x.id === serverId);
        if (server) server.online = true;
      });
      get().showToast("已连接");
    },
    updatePrefs: (patch) =>
      set((s) => {
        Object.assign(s.settings, patch);
      }),
    updateBotUsageRange: (range) =>
      set((s) => {
        const bot = currentBot(s);
        if (!bot) return;
        bot.usageRange = range;
        s.panelPath = ["usage"];
      }),

    setBotDraft: (botId, draft) =>
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        if (bot) bot.draft = draft;
      }),
    addBotFiles: (botId, files) =>
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        if (!bot) return;
        bot.draftFiles ||= [];
        bot.draftFiles.push(...files);
      }),
    removeBotFile: (botId, index) =>
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        if (bot?.draftFiles) bot.draftFiles.splice(index, 1);
      }),
    sendMessage: (choice) => {
      const state = get();
      const bot = currentBot(state);
      if (!bot) return;
      const text = choice || (bot.draft || "").trim();
      if (!text) return;
      const botId = bot.id;
      const replyId = uid();
      set((s) => {
        const target = allBots(s).find((b) => b.id === botId);
        if (!target) return;
        if (!choice) target.draft = "";
        target.messages.push({ out: true, text, time: clock() });
      });
      const reply = choice
        ? `好，按「${choice}」来。我会把交通和休息时间也算进去。`
        : "收到，我会按你刚才说的继续。";
      setTimeout(() => {
        set((s) => {
          const target = allBots(s).find((b) => b.id === botId);
          if (target)
            target.messages.push({ id: replyId, text: "", time: clock() });
        });
        const timer = setInterval(() => {
          let done = false;
          set((s) => {
            const target = allBots(s).find((b) => b.id === botId);
            if (!target) {
              done = true;
              return;
            }
            const m = target.messages.find((item) => item.id === replyId);
            if (!m) {
              done = true;
              return;
            }
            m.text = reply.slice(0, (m.text?.length || 0) + 2);
            if (m.text === reply) {
              done = true;
              const isCurrent = currentBot(s)?.id === botId;
              if (!isCurrent) target.unread = true;
            }
          });
          if (done) clearInterval(timer);
        }, 55);
      }, 350);
    },
    sendWithFiles: () => {
      const state = get();
      const bot = currentBot(state);
      if (!bot) return;
      const files = bot.draftFiles || [];
      if (!files.length) {
        get().sendMessage();
        return;
      }
      const botId = bot.id;
      set((s) => {
        const target = allBots(s).find((b) => b.id === botId);
        if (!target) return;
        const m: Message = { out: true, time: clock(), files: [] };
        const text = (target.draft || "").trim();
        if (text) m.text = text;
        for (const f of target.draftFiles || []) {
          const url = fileURL(f);
          const kind = fileKind(f);
          if (kind === "image") (m.images ??= []).push(url);
          else m.files!.push({ name: f.name, url, kind: kind || undefined });
        }
        target.messages.push(m);
        target.draftFiles = [];
        target.draft = "";
      });
    },
    chooseAnswer: (botId, messageIndex, choice) => {
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        const m = bot?.messages[messageIndex];
        if (m) m.answered = true;
      });
      get().sendMessage(choice);
    },
    toggleLike: (botId, messageIndex) =>
      set((s) => {
        const bot = allBots(s).find((b) => b.id === botId);
        const m = bot?.messages[messageIndex];
        if (m) m.liked = !m.liked;
      }),
  })),
);

// Initialize the first server as current (mirrors prototype's initial selectBot).
{
  const state = useAppStore.getState();
  const local = state.servers[0];
  useAppStore.setState({ currentServerId: local.id });
  state.selectBot(local.active);
}
