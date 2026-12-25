const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("sbotDesktop", {
  platform: process.platform,
  customTitlebar: process.platform === "win32",
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  minimize: () => ipcRenderer.send("window:minimize"),
  toggleMaximize: () => ipcRenderer.send("window:toggle-maximize"),
  close: () => ipcRenderer.send("window:close"),
  isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
  onMaximizedChange: (callback) => {
    ipcRenderer.on("window:maximized-change", (_event, maximized) =>
      callback(!!maximized),
    );
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  inspectPath: (path) => ipcRenderer.invoke("file:inspect-path", path),
  setDownloadPrefs: (prefs) => ipcRenderer.send("download:set-prefs", prefs),
  setWindowPrefs: (prefs) => ipcRenderer.send("window:set-prefs", prefs),
  getWindowCapabilities: () => ipcRenderer.invoke("window:capabilities"),
  chooseDownloadDir: () => ipcRenderer.invoke("download:choose-dir"),
  showItemInFolder: (path) => ipcRenderer.invoke("file:show-in-folder", path),
  writeImage: (bytes) => ipcRenderer.invoke("clipboard:write-image", bytes),
  onDownloadFailed: (callback) => {
    ipcRenderer.on("download:failed", (_event, payload) => callback(payload));
  },
  onOpenExternalFailed: (callback) => {
    ipcRenderer.on("shell:open-failed", (_event, payload) => callback(payload));
  },
  notify: (payload) => ipcRenderer.send("notification:show", payload),
  onNotificationClick: (callback) => {
    ipcRenderer.on("notification:click", (_event, botId) => callback(botId));
  },
  updateGetState: () => ipcRenderer.invoke("update:get-state"),
  updateShow: () => ipcRenderer.invoke("update:show-window"),
  onUpdateStatus: (callback) => {
    ipcRenderer.on("update:status", (_event, state) => callback(state));
  },
});
