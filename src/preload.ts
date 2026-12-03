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
  checkRole(callback: (requestId: string, role: RoleVisual) => void) {
    ipcRenderer.on('pet:check-role', (_event, requestId: string, role: RoleVisual) => callback(requestId, role))
  },
  reportRoleCheck(requestId: string, ok: boolean) {
    ipcRenderer.send('pet:role-checked', requestId, ok)
  },
  listRoles() { return ipcRenderer.invoke('pet:roles-list') },
  previewRole(id: string) { return ipcRenderer.invoke('pet:roles-preview', id) },
  selectRole(id: string) { return ipcRenderer.invoke('pet:roles-select', id) },
  importRole() { return ipcRenderer.invoke('pet:roles-import') },
  listPublicRoles(before?: string) { return ipcRenderer.invoke('pet:roles-cloud-list', before) },
  installPublicRole(id: string) { return ipcRenderer.invoke('pet:roles-cloud-install', id) },
  closeRolePicker() { ipcRenderer.send('pet:roles-close') },
  openActions(id: string) { ipcRenderer.send('pet:actions-open', id) },
  idleActionIds(roleId: string) { return ipcRenderer.invoke('pet:idle-action-ids', roleId) },
  idleAction(roleId: string, id: string) { return ipcRenderer.invoke('pet:idle-action', roleId, id) },
  onLocalAction(callback: (action: unknown) => void) {
    ipcRenderer.on('pet:local-action', (_event, action) => callback(action))
  },
  login(username: string, password: string) {
    return ipcRenderer.invoke('pet:login', username, password)
  },
  setAccountMode(mode: 'login' | 'register') { ipcRenderer.send('pet:account-mode', mode) },
  pickRegistrationAvatar() { return ipcRenderer.invoke('pet:register-avatar') },
  clearRegistrationAvatar() { ipcRenderer.send('pet:register-avatar-clear') },
  register(username: string, nickname: string, password: string) {
    return ipcRenderer.invoke('pet:register', username, nickname, password)
  },
  closeAccount() {
    ipcRenderer.send('pet:account-close')
  },
  onIncomingText(callback: (attempt: number) => void) {
    ipcRenderer.on('pet:incoming-text', (_event, attempt: number) => callback(attempt))
  },
  onIncomingHeart(callback: (attempt: number, id: string) => void) {
    ipcRenderer.on('pet:incoming-heart', (_event, attempt: number, id: string) => callback(attempt, id))
  },
  incomingActionResult(attempt: number, started: boolean) { ipcRenderer.send('pet:incoming-action-result', attempt, started) },
  incomingActionReady() { ipcRenderer.send('pet:incoming-action-ready') },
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
  onProfileChanged(callback: () => void) { ipcRenderer.on('pet:profile-changed', () => callback()) },
  onChatMode(callback: (view: string) => void) {
    ipcRenderer.on('pet:chat-mode', (_event, mode) => callback(mode))
  },
  rememberChatView(view: string) { ipcRenderer.send('pet:chat-remember-view', view) },
  onChatConversations(callback: (conversations: unknown[], incomingRequests: string[]) => void) {
    ipcRenderer.on('pet:chat-conversations', (_event, conversations, incomingRequests) => callback(conversations, incomingRequests))
  },
  onChatDirectoryChanged(callback: () => void) { ipcRenderer.on('pet:chat-directory-changed', () => callback()) },
  chatQuickReminders(conversationId?: string) { return ipcRenderer.invoke('pet:chat-quick-reminders', conversationId) },
  chatFriends(fresh = false) { return ipcRenderer.invoke('pet:chat-friends', fresh) },
  createChatGroup(name: string, memberIds: string[]) { return ipcRenderer.invoke('pet:chat-group-create', name, memberIds) },
  addChatGroupMembers(conversationId: string, memberIds: string[]) { return ipcRenderer.invoke('pet:chat-group-add', conversationId, memberIds) },
  leaveChatGroup(conversationId: string) { return ipcRenderer.invoke('pet:chat-group-leave', conversationId) },
  chatFriendLookup(code: string) { return ipcRenderer.invoke('pet:chat-friend-lookup', code) },
  chatFriendRequest(code: string) { return ipcRenderer.invoke('pet:chat-friend-request', code) },
  chatFriendRespond(id: string, action: 'accept' | 'reject') { return ipcRenderer.invoke('pet:chat-friend-respond', id, action) },
  chatFriendChange(id: string, action: 'remove' | 'block' | 'unblock') { return ipcRenderer.invoke('pet:chat-friend-change', id, action) },
  chatHistory(before?: string, conversationId?: string, fresh = false) {
    return ipcRenderer.invoke('pet:chat-history', before, conversationId, fresh)
  },
  chatAvatar(url: string) {
    return ipcRenderer.invoke('pet:chat-avatar', url)
  },
  sendChat(draft: ChatSend) {
    return ipcRenderer.invoke('pet:chat-send', draft)
  },
  readChat(id: string, conversationId?: string) {
    return ipcRenderer.invoke('pet:chat-read', id, conversationId)
  },
})

contextBridge.exposeInMainWorld('petActions', {
  close() { ipcRenderer.send('pet:actions-close') },
  listRoles() { return ipcRenderer.invoke('pet:actions-role-list') },
  role(roleId: string) { return ipcRenderer.invoke('pet:actions-role', roleId) },
  motionAsset(roleId: string, motion: string) { return ipcRenderer.invoke('pet:actions-motion-asset', roleId, motion) },
  list(roleId: string) { return ipcRenderer.invoke('pet:actions-list', roleId) },
  pick(roleId: string) { return ipcRenderer.invoke('pet:actions-pick', roleId) },
  save(roleId: string, draftId: string, name: string, frameMs: number) {
    return ipcRenderer.invoke('pet:actions-save', roleId, draftId, name, frameMs)
  },
  listPublic(before?: string) { return ipcRenderer.invoke('pet:actions-cloud-list', before) },
  installPublic(id: string) { return ipcRenderer.invoke('pet:actions-cloud-install', id) },
  load(roleId: string, id: string) { return ipcRenderer.invoke('pet:actions-load', roleId, id) },
})

contextBridge.exposeInMainWorld('petProfile', {
  close: () => ipcRenderer.send('pet:profile-close'),
  get: () => ipcRenderer.invoke('pet:profile-get'),
  nickname: (value: string) => ipcRenderer.invoke('pet:profile-nickname', value),
  avatar: () => ipcRenderer.invoke('pet:profile-avatar'),
  password: (oldPassword: string, newPassword: string) => ipcRenderer.invoke('pet:profile-password', oldPassword, newPassword),
})
