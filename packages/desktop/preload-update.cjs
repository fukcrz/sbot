const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sbotUpdate", {
  getState: () => ipcRenderer.invoke("update:get-state"),
  action: () => ipcRenderer.invoke("update:action"),
  openLatest: () => ipcRenderer.invoke("update:open-latest"),
  onStatus: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("update:status", listener);
    return () => ipcRenderer.removeListener("update:status", listener);
  },
});
