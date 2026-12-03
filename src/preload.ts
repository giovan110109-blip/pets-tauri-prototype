import { contextBridge, ipcRenderer } from 'electron'
import type { Reminder } from './schedule'
import type { ReminderMotion } from './reminder-config'
import type { RoleVisual } from './roles'
import type { ChatMessage, ChatSend } from './pet-chat'

export type PetMotion = 'idle' | 'runLeft' | 'runRight' | 'gesture' | ReminderMotion

contextBridge.exposeInMainWorld('pet', {
  onRole(callback: (role: RoleVisual) => void) {
    ipcRenderer.on('pet:role', (_event, role: RoleVisual) => callback(role))
  },
  login(username: string, password: string) {
    return ipcRenderer.invoke('pet:login', username, password)
  },
  closeAccount() {
    ipcRenderer.send('pet:account-close')
  },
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
  resizeBubble(height: number) {
    ipcRenderer.send('pet:bubble-height', height)
  },
  dismiss() {
    ipcRenderer.send('pet:dismiss')
  },
  drag(phase: 'start' | 'move' | 'end' | 'cancel') {
    ipcRenderer.send('pet:drag', phase)
  },
  onChatUnread(callback: (unread: boolean) => void) {
    ipcRenderer.on('pet:chat-unread', (_event, unread: boolean) => callback(unread))
  },
  onChatMessages(callback: (messages: ChatMessage[]) => void) {
    ipcRenderer.on('pet:chat-messages', (_event, messages: ChatMessage[]) => callback(messages))
  },
  openChat() {
    ipcRenderer.send('pet:chat-open')
  },
  closeChat() {
    ipcRenderer.send('pet:chat-close')
  },
  chatHistory(before?: string) {
    return ipcRenderer.invoke('pet:chat-history', before)
  },
  chatAvatar(side: ChatMessage['sender']) {
    return ipcRenderer.invoke('pet:chat-avatar', side)
  },
  sendChat(draft: ChatSend) {
    return ipcRenderer.invoke('pet:chat-send', draft)
  },
  readChat(id: string) {
    return ipcRenderer.invoke('pet:chat-read', id)
  },
})
