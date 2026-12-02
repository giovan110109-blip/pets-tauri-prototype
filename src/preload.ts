import { contextBridge, ipcRenderer } from 'electron'
import type { Reminder } from './schedule'

export type PetMotion = 'idle' | 'runLeft' | 'runRight' | 'gesture' | Reminder['id']

contextBridge.exposeInMainWorld('pet', {
  onMotion(callback: (motion: PetMotion) => void) {
    ipcRenderer.on('pet:motion', (_event, motion: PetMotion) => callback(motion))
  },
  onVisibility(callback: (visible: boolean) => void) {
    ipcRenderer.on('pet:visibility', (_event, visible: boolean) => callback(visible))
  },
  onTyping(callback: (typing: boolean) => void) {
    ipcRenderer.on('pet:typing', (_event, typing: boolean) => callback(typing))
  },
  onReminder(callback: (reminder: Reminder) => void) {
    ipcRenderer.on('pet:reminder', (_event, reminder: Reminder) => callback(reminder))
  },
  dismiss() {
    ipcRenderer.send('pet:dismiss')
  },
  drag(phase: 'start' | 'move' | 'end' | 'cancel') {
    ipcRenderer.send('pet:drag', phase)
  },
})
