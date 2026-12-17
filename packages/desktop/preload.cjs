const { contextBridge, webUtils } = require("electron");

contextBridge.exposeInMainWorld("sbotDesktop", {
  platform: process.platform,
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});
