import { contextBridge, ipcRenderer } from 'electron'
import type { TokenStatsApi } from '../shared/contracts'
const api: TokenStatsApi = {
  getDashboard: (query) => ipcRenderer.invoke('tokenstats:getDashboard', query),
  getVersion: () => ipcRenderer.invoke('tokenstats:getVersion'),
  scanAll: () => ipcRenderer.invoke('tokenstats:scanAll'),
  notifyRendererReady: () => ipcRenderer.invoke('tokenstats:rendererReady'),
  getScanState: () => ipcRenderer.invoke('tokenstats:getScanState'),
  getRefreshSettings: () => ipcRenderer.invoke('tokenstats:getRefreshSettings'),
  setRefreshSettings: (settings) => ipcRenderer.invoke('tokenstats:setRefreshSettings', settings),
  getSourceSettings: () => ipcRenderer.invoke('tokenstats:getSourceSettings'),
  setSourceSettings: (settings) => ipcRenderer.invoke('tokenstats:setSourceSettings', settings),
  resetDatabase: () => ipcRenderer.invoke('tokenstats:resetDatabase'),
  getUpdateState: () => ipcRenderer.invoke('tokenstats:getUpdateState'),
  setUpdateSettings: (settings) => ipcRenderer.invoke('tokenstats:setUpdateSettings', settings),
  checkForUpdates: () => ipcRenderer.invoke('tokenstats:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('tokenstats:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('tokenstats:installUpdate'),
  getDiagnostics: () => ipcRenderer.invoke('tokenstats:getDiagnostics'),
  saveProblemReport: (text) => ipcRenderer.invoke('tokenstats:saveProblemReport', text),
  copyToClipboard: (text) => ipcRenderer.invoke('tokenstats:copyToClipboard', text),
  captureWindow: () => ipcRenderer.invoke('tokenstats:captureWindow'),
  copyScreenshot: () => ipcRenderer.invoke('tokenstats:copyScreenshot'),
  saveScreenshot: () => ipcRenderer.invoke('tokenstats:saveScreenshot'),
  discardScreenshot: () => ipcRenderer.invoke('tokenstats:discardScreenshot'),
  onScanState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state)
    ipcRenderer.on('tokenstats:scanState', handler)
    return () => ipcRenderer.removeListener('tokenstats:scanState', handler)
  },
  onScanComplete: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, result: Parameters<typeof listener>[0]) => listener(result)
    ipcRenderer.on('tokenstats:scanComplete', handler)
    return () => ipcRenderer.removeListener('tokenstats:scanComplete', handler)
  },
  onDataChanged: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('tokenstats:dataChanged', handler)
    return () => ipcRenderer.removeListener('tokenstats:dataChanged', handler)
  },
  onUpdateState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state)
    ipcRenderer.on('tokenstats:updateState', handler)
    return () => ipcRenderer.removeListener('tokenstats:updateState', handler)
  }
}
contextBridge.exposeInMainWorld('tokenStats', api)
