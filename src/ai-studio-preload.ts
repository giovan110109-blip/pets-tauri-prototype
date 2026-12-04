import { contextBridge, ipcRenderer } from 'electron'

// Narrow bridge for AI Studio. Saved secrets never come back to the renderer.
contextBridge.exposeInMainWorld('petAiStudio', {
  roles: () => ipcRenderer.invoke('pet:ai-studio-roles'),
  reference: (roleId: string) => ipcRenderer.invoke('pet:ai-studio-reference', roleId),
  settings: () => ipcRenderer.invoke('pet:ai-studio-settings'),
  saveSettings: (value: unknown) => ipcRenderer.invoke('pet:ai-studio-settings-save', value),
  clearSettings: () => ipcRenderer.invoke('pet:ai-studio-settings-clear'),
  models: (value: unknown) => ipcRenderer.invoke('pet:ai-studio-models', value),
  test: () => ipcRenderer.invoke('pet:ai-studio-test'),
  generate: (roleId: string, value: unknown) => ipcRenderer.invoke('pet:ai-studio-generate', roleId, value),
  onConfirmation: (show: (details: unknown) => void, dismiss: (id: unknown) => void) => {
    ipcRenderer.on('pet:ai-studio-confirmation', (_event, details) => show(details))
    ipcRenderer.on('pet:ai-studio-confirmation-dismiss', (_event, id) => dismiss(id))
  },
  answerConfirmation: (id: string, accepted: boolean) => ipcRenderer.send('pet:ai-studio-confirmation-reply', id, accepted),
  pickCharacterReference: () => ipcRenderer.invoke('pet:ai-character-pick'),
  generateCharacter: (value: unknown, referenceId?: string) => ipcRenderer.invoke('pet:ai-character-generate', value, referenceId),
  exportCharacter: (id: string) => ipcRenderer.invoke('pet:ai-character-export', id),
  cancel: () => ipcRenderer.invoke('pet:ai-studio-cancel'),
  export: (id: string) => ipcRenderer.invoke('pet:ai-studio-export', id),
  import: (id: string) => ipcRenderer.invoke('pet:ai-studio-import', id),
})
