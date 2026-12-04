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
  loadFinalCharacter: (name: string) => ipcRenderer.invoke('pet:ai-character-load-final', name),
  generateRoleBatch: (id: string, jobId?: string, key?: string) => ipcRenderer.invoke('pet:ai-role-batch-run', id, jobId, key),
  roleBatchPreview: (jobId: string, key: string) => ipcRenderer.invoke('pet:ai-role-batch-preview', jobId, key),
  importRoleBatch: (jobId: string) => ipcRenderer.invoke('pet:ai-role-batch-import', jobId),
  onRoleBatchProgress: (listener: (progress: unknown) => void) => {
    ipcRenderer.on('pet:ai-role-batch-progress', (_event, progress) => listener(progress))
  },
  cancel: () => ipcRenderer.invoke('pet:ai-studio-cancel'),
  export: (id: string) => ipcRenderer.invoke('pet:ai-studio-export', id),
  import: (id: string) => ipcRenderer.invoke('pet:ai-studio-import', id),
})
