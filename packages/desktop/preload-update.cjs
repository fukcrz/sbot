const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sbotUpdate", {
  getState: () => ipcRenderer.invoke("update:get-state"),
  action: () => ipcRenderer.invoke("update:action"),
  openLatest: () => ipcRenderer.invoke("update:open-latest"),
  openExternal: (url) => ipcRenderer.invoke("update:open-external", url),
  close: () => ipcRenderer.send("update:close-window"),
  onStatus: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("update:status", listener);
    return () => ipcRenderer.removeListener("update:status", listener);
  },
});
