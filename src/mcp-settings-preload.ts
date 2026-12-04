import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('petMcp', {
  get: () => ipcRenderer.invoke('pet:mcp-get'),
  set: (enabled: boolean) => ipcRenderer.invoke('pet:mcp-set', enabled),
  copy: () => ipcRenderer.invoke('pet:mcp-copy'),
  close: () => ipcRenderer.send('pet:mcp-close'),
  onState: (listener: (state: unknown) => void) => {
    ipcRenderer.on('pet:mcp-state', (_event, state: unknown) => listener(state))
  },
})
