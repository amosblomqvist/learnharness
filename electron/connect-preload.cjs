"use strict";
/** The address form's only bridge (electron/server-connection.cjs). */
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("connection", {
	current: () => ipcRenderer.invoke("lh:connection:current"),
	save: (address) => ipcRenderer.invoke("lh:connection:save", address),
	cancel: () => ipcRenderer.send("lh:connection:cancel"),
});
