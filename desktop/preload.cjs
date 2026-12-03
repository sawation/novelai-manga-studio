const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('mangaNative', {
  tokenStatus: () => ipcRenderer.invoke('studio:tokenStatus'),
  setToken: options => ipcRenderer.invoke('studio:setToken', options),
  clearToken: () => ipcRenderer.invoke('studio:clearToken'),
  novelRequest: options => ipcRenderer.invoke('studio:novelRequest', options),
  saveFile: options => ipcRenderer.invoke('studio:saveFile', options),
})
