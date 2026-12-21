import type { SettingsPrefs } from "../types";
import type { StoreGet, StoreSet } from "./types";
import { toastError } from "./helpers";
import { createServerConnection } from "./serverConnection";
import { createWatchEventHandler } from "./watchHandler";
import { prefsPayload } from "../lib/persist";
import { syncDownloadPrefs } from "../lib/downloadPrefs";
import * as api from "../api/client";

/**
 * 服务器域 action：连接/watch 由 serverConnection 与 watchHandler 承担，
 * 这里只保留服务器条目的增删改与偏好持久化。
 */
export function createServerActions(set: StoreSet, get: StoreGet) {
  const fail = (error: unknown) =>
    toastError((message) => get().showToast(message), error);

  const handleWatchEvent = createWatchEventHandler(set, get);
  const connection = createServerConnection(set, get, handleWatchEvent);

  return {
    bootstrap: connection.bootstrap,
    connectServer: async (serverId?: string) => {
      if (serverId) await connection.loadBots(serverId);
      else await connection.refreshAll();
    },
    resyncServer: connection.resyncServer,

    saveServer: async (
      serverId: string | undefined,
      fields: { name: string; url: string; secret?: string },
    ) => {
      try {
        if (serverId) await api.updateServer(serverId, fields);
        else
          await api.addServer({
            name: fields.name,
            url: fields.url,
            secret: fields.secret,
          });
        get().closeModal();
        connection.applyServers(await api.listServers());
      } catch (error) {
        fail(error);
      }
    },

    deleteServer: async (serverId: string) => {
      try {
        await api.deleteServer(serverId);
        connection.applyServers(await api.listServers());
      } catch (error) {
        fail(error);
      }
      get().closeModal();
    },

    moveServer: async (serverId: string, direction: -1 | 1) => {
      try {
        connection.applyServers(await api.moveServer(serverId, direction));
      } catch (error) {
        fail(error);
      }
    },

    updatePrefs: (patch: Partial<SettingsPrefs>) => {
      set((s) => {
        Object.assign(s.settings, patch);
      });
      syncDownloadPrefs(get().settings);
      void api
        .savePrefs(prefsPayload(get().theme, get().settings))
        .catch((error: unknown) => console.warn("保存偏好失败", error));
    },
  };
}

export type ServerActions = ReturnType<typeof createServerActions>;
