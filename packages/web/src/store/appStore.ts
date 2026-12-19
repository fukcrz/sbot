import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type {
  AppState,
  ModalState,
  PanelKey,
  StoreSet,
} from "./types";
import { defaultPrefs } from "./types";
import { locateBot } from "./helpers";
import { createServerActions } from "./serverActions";
import { createBotActions } from "./botActions";
import { createChatActions } from "./chatActions";
import * as api from "../api/client";
import { prefsPayload, saveUi } from "../lib/persist";
import type { ThemeMode } from "../types";

export type { AppState, ModalState, PanelKey, NewBotMode, ProfileFields } from "./types";
export { defaultPrefs, panelTitles } from "./types";
export { currentBot, currentServer } from "./helpers";

const initialState = {
  servers: [],
  theme: "dark" as ThemeMode,
  collapsed: [] as string[],
  currentServerId: "",
  filter: "",
  settings: defaultPrefs,
  panelPath: [] as PanelKey[],
  inheritDrafts: {},
  exportDrafts: {},
  definitionItems: {},
  skillId: null as string | null,
  providerId: null as string | null,
  mobile: false,
  compact: false,
  settingsOpen: false,
  modal: null as ModalState | null,
  toast: null as string | null,
  contextMenu: null,
  viewer: null,
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useAppStore = create<AppState>()(
  immer<AppState>((rawSet, get) => {
    const set: StoreSet = rawSet as unknown as StoreSet;
    const showToast = (msg: string) => {
      set((s) => {
        s.toast = msg;
      });
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        set((s) => {
          s.toast = null;
        });
      }, 2000);
    };

    return {
      ...initialState,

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
      setTheme: (theme) => {
        set((s) => {
          s.theme = theme;
        });
        void api.savePrefs(prefsPayload(get().theme, get().settings)).catch(() => undefined);
      },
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
      showToast,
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
          const located = locateBot(s, id);
          if (located) {
            s.currentServerId = located.serverId;
            located.server.active = id;
            s.collapsed = s.collapsed.filter((x) => x !== located.serverId);
            located.bot.unread = false;
          }
        });
        const state = get();
        saveUi({
          currentServerId: state.currentServerId,
          active: Object.fromEntries(state.servers.map((server) => [server.id, server.active])),
          collapsed: state.collapsed,
        });
        const located = locateBot(get(), id);
        if (!located) return;
        void get().loadProviders(id);
        if (located.server.online === false) {
          void get().connectServer(located.serverId);
        } else {
          void get().loadMessages(id);
        }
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

      ...createServerActions(set, get),
      ...createBotActions(set, get),
      ...createChatActions(set, get),
    };
  }),
);
