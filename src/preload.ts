import { contextBridge, ipcRenderer } from 'electron'
import type { Reminder } from './schedule'
import type { ReminderMotion, ReminderRule } from './reminder-config'
import type { RoleVisual } from './roles'
import type { UpdatePrompt } from './update-window'
import type { ChatMessage, ChatSend } from './pet-chat'

export type PetMotion = 'idle' | 'runLeft' | 'runRight' | 'typing' | 'gesture' | ReminderMotion

contextBridge.exposeInMainWorld('pet', {
  onUpdatePrompt(callback: (prompt: UpdatePrompt) => void) {
    ipcRenderer.on('pet:update-prompt', (_event, prompt: UpdatePrompt) => callback(prompt))
  },
  resolveUpdatePrompt(approved: boolean) { ipcRenderer.send('pet:update-prompt-choice', approved) },
  onDesktopToast(callback: (message: string, variant: 'success' | 'warning' | 'danger') => void) {
    ipcRenderer.on('pet:desktop-toast', (_event, message: string, variant: 'success' | 'warning' | 'danger') => callback(message, variant))
  },
  checkRole(callback: (requestId: string, role: RoleVisual, activate: boolean) => void) {
    ipcRenderer.on('pet:check-role', (_event, requestId: string, role: RoleVisual, activate: boolean) =>
      callback(requestId, role, activate))
  },
  cancelRoleCheck(callback: (requestId: string) => void) {
    ipcRenderer.on('pet:cancel-role-check', (_event, requestId: string) => callback(requestId))
  },
  reportRoleCheck(requestId: string, ok: boolean) {
    ipcRenderer.send('pet:role-checked', requestId, ok)
  },
  listRoles() { return ipcRenderer.invoke('pet:roles-list') },
  onCurrentRoleChanged(callback: () => void) { ipcRenderer.on('pet:role-current-changed', () => callback()) },
  previewRole(id: string) { return ipcRenderer.invoke('pet:roles-preview', id) },
  selectRole(id: string) { return ipcRenderer.invoke('pet:roles-select', id) },
  removeLocalRole(id: string) { return ipcRenderer.invoke('pet:roles-remove-local', id) },
  importRole() { return ipcRenderer.invoke('pet:roles-import') },
  onRolePublicConfirmation(show: (prompt: { id: string; title: string; message: string; detail?: string; confirmLabel: string }) => void,
    dismiss: (id: string) => void) {
    ipcRenderer.on('pet:roles-public-confirmation', (_event, prompt) => show(prompt))
    ipcRenderer.on('pet:roles-public-confirmation-dismiss', (_event, id) => dismiss(id))
  },
  answerRolePublicConfirmation(id: string, approved: boolean) { ipcRenderer.send('pet:roles-public-confirmation-reply', id, approved) },
  onRoleImportProgress(callback: (stage: 'validating' | 'publishing' | 'caching') => void) {
    ipcRenderer.on('pet:roles-import-progress', (_event, stage) => callback(stage))
  },
  listPublicRoles(before?: string) { return ipcRenderer.invoke('pet:roles-cloud-list', before) },
  publicRoleThumbnail(id: string) { return ipcRenderer.invoke('pet:roles-cloud-thumbnail', id) },
  installPublicRole(id: string) { return ipcRenderer.invoke('pet:roles-cloud-install', id) },
  downloadRoleReference(source: 'local' | 'public', id: string) { return ipcRenderer.invoke('pet:roles-reference-download', source, id) },
  downloadRoleSkill() { return ipcRenderer.invoke('pet:roles-skill-download') },
  closeRolePicker() { ipcRenderer.send('pet:roles-close') },
  openActions(id: string) { ipcRenderer.send('pet:actions-open', id) },
  idleActionIds(roleId: string) { return ipcRenderer.invoke('pet:idle-action-ids', roleId) },
  idleAction(roleId: string, id: string) { return ipcRenderer.invoke('pet:idle-action', roleId, id) },
  onLocalAction(callback: (action: unknown) => void) {
    ipcRenderer.on('pet:local-action', (_event, action) => callback(action))
  },
  listPersonalReminders() { return ipcRenderer.invoke('pet:personal-reminders-list') },
  savePersonalReminders(rules: ReminderRule[]) { return ipcRenderer.invoke('pet:personal-reminders-save', rules) },
  closePersonalReminders() { ipcRenderer.send('pet:personal-reminders-close') },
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
  onIncomingConfirmation(callback: (attempt: number, id: string) => void) {
    ipcRenderer.on('pet:incoming-confirmation', (_event, attempt: number, id: string) => callback(attempt, id))
  },
  onIncomingText(callback: (attempt: number) => void) {
    ipcRenderer.on('pet:incoming-text', (_event, attempt: number) => callback(attempt))
  },
  onIncomingHeart(callback: (attempt: number, id: string) => void) {
    ipcRenderer.on('pet:incoming-heart', (_event, attempt: number, id: string) => callback(attempt, id))
  },
  incomingActionResult(attempt: number, started: boolean) { ipcRenderer.send('pet:incoming-action-result', attempt, started) },
  incomingActionReady() { ipcRenderer.send('pet:incoming-action-ready') },
  onMotion(callback: (motion: PetMotion, reminder?: boolean) => void) {
    ipcRenderer.on('pet:motion', (_event, motion: PetMotion, reminder?: boolean) => callback(motion, reminder))
  },
  onVisibility(callback: (visible: boolean) => void) {
    ipcRenderer.on('pet:visibility', (_event, visible: boolean) => callback(visible))
  },
  onTyping(callback: (typing: boolean) => void) {
    ipcRenderer.on('pet:typing', (_event, typing: boolean) => callback(typing))
  },
  onReminder(callback: (reminder: Reminder, confirmId?: string) => void) {
    ipcRenderer.on('pet:reminder', (_event, reminder: Reminder, confirmId?: string) => callback(reminder, confirmId))
  },
  confirmBubble(id: string) { return ipcRenderer.invoke('pet:bubble-confirm', id) },
  onChatConfirmations(callback: (messages: ChatMessage[]) => void) {
    ipcRenderer.on('pet:chat-confirmations', (_event, messages: ChatMessage[]) => callback(messages))
  },
  confirmChatReminder(id: string, conversationId: string) {
    return ipcRenderer.invoke('pet:chat-confirm-reminder', id, conversationId)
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
  onChatSyncReset(callback: () => void) { ipcRenderer.on('pet:chat-sync-reset', () => callback()) },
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
  openMyActions() { ipcRenderer.send('pet:chat-open-actions') },
  chatQuickReminders() { return ipcRenderer.invoke('pet:chat-quick-reminders') },
  chatRoleReminders(conversationId: string) { return ipcRenderer.invoke('pet:chat-role-reminders', conversationId) },
  saveChatQuickReminders(value: unknown) { return ipcRenderer.invoke('pet:chat-quick-reminders-save', value) },
  chatFriends(fresh = false) { return ipcRenderer.invoke('pet:chat-friends', fresh) },
  chatPresence(userIds: string[], conversationId?: string) { return ipcRenderer.invoke('pet:chat-presence', userIds, conversationId) },
  createChatGroup(name: string, memberIds: string[]) { return ipcRenderer.invoke('pet:chat-group-create', name, memberIds) },
  addChatGroupMembers(conversationId: string, memberIds: string[]) { return ipcRenderer.invoke('pet:chat-group-add', conversationId, memberIds) },
  leaveChatGroup(conversationId: string) { return ipcRenderer.invoke('pet:chat-group-leave', conversationId) },
  chatFriendLookup(code: string) { return ipcRenderer.invoke('pet:chat-friend-lookup', code) },
  socialCapabilities() { return ipcRenderer.invoke('pet:social-capabilities') },
  socialList(conversationId: string, before?: string) { return ipcRenderer.invoke('pet:social-list', conversationId, before) },
  socialRecord(conversationId: string, id: string) { return ipcRenderer.invoke('pet:social-record', conversationId, id) },
  socialVisitInfo() { return ipcRenderer.invoke('pet:social-visit-info') },
  socialVisit(conversationId: string, clientId: string) { return ipcRenderer.invoke('pet:social-send-visit', conversationId, clientId) },
  socialPhotoPreview(pose: string) { return ipcRenderer.invoke('pet:social-photo-preview', pose) },
  socialPhotoInvite(conversationId: string, clientId: string, pose: string, previewId: string, frame?: string) {
    return ipcRenderer.invoke('pet:social-invite-photo', conversationId, clientId, pose, previewId, frame)
  },
  socialPhotoRespond(conversationId: string, id: string, action: string, pose?: string, previewId?: string, frame?: string) {
    return ipcRenderer.invoke('pet:social-photo-respond', conversationId, id, action, pose, previewId, frame)
  },
  socialSavePhoto(conversationId: string, id: string, dataUrl: string) {
    return ipcRenderer.invoke('pet:social-save-photo', conversationId, id, dataUrl)
  },
  socialPlayVisit(item: { id: string; conversationId: string }) {
    return ipcRenderer.invoke('pet:social-play-visit', item?.conversationId, item?.id)
  },
  onSocialChanged(callback: () => void) { ipcRenderer.on('pet:social-changed', () => callback()) },
  onSocialVisit(callback: (item: unknown) => void) { ipcRenderer.on('pet:social-visit', (_event, item) => callback(item)) },
  finishSocialVisit() { ipcRenderer.send('pet:social-visit-done') },
  chatContactProfile(userId: string, groupId?: string) {
    return ipcRenderer.invoke('pet:chat-contact-profile', userId, groupId)
  },
  chatGroupFriendRequest(peerId: string, groupId: string) {
    return ipcRenderer.invoke('pet:chat-group-friend-request', peerId, groupId)
  },
  respondChatGroupInvitation(id: string, action: 'accept' | 'reject') {
    return ipcRenderer.invoke('pet:chat-group-invitation-respond', id, action)
  },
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
  openAiPreview() { ipcRenderer.send('pet:actions-ai-preview') },
  listRoles() { return ipcRenderer.invoke('pet:actions-role-list') },
  role(roleId: string) { return ipcRenderer.invoke('pet:actions-role', roleId) },
  downloadReference(roleId: string) { return ipcRenderer.invoke('pet:actions-reference-download', roleId) },
  downloadSkill(roleId: string) { return ipcRenderer.invoke('pet:actions-skill-download', roleId) },
  motionAsset(roleId: string, motion: string) { return ipcRenderer.invoke('pet:actions-motion-asset', roleId, motion) },
  list(roleId: string) { return ipcRenderer.invoke('pet:actions-list', roleId) },
  onLocalChanged(callback: (roleId: string) => void) {
    ipcRenderer.on('pet:actions-local-changed', (_event, roleId: string) => callback(roleId))
  },
  pick(roleId: string) { return ipcRenderer.invoke('pet:actions-pick', roleId) },
  save(roleId: string, draftId: string, name: string, frameMs: number) {
    return ipcRenderer.invoke('pet:actions-save', roleId, draftId, name, frameMs)
  },
  assembly(roleId: string) { return ipcRenderer.invoke('pet:actions-assembly', roleId) },
  reminderActionNames(roleId: string, ids: string[]) {
    return ipcRenderer.invoke('pet:actions-reminder-names', roleId, ids)
  },
  saveLocalAssembly(roleId: string, actionId: string, forTimer: boolean | null) {
    return ipcRenderer.invoke('pet:actions-assembly-local', roleId, actionId, forTimer)
  },
  publishLocalAction(roleId: string, actionId: string) {
    return ipcRenderer.invoke('pet:actions-publish-local', roleId, actionId)
  },
  saveFriendSettings(roleId: string, items: unknown, revision: number) {
    return ipcRenderer.invoke('pet:actions-assembly-friends', roleId, items, revision)
  },
  tryOut(roleId: string, actionId: string) { return ipcRenderer.invoke('pet:actions-try-out', roleId, actionId) },
  listPublic(before?: string) { return ipcRenderer.invoke('pet:actions-cloud-list', before) },
  installPublic(id: string) { return ipcRenderer.invoke('pet:actions-cloud-install', id) },
  clearPublicCache(id: string, bytes: number) { return ipcRenderer.invoke('pet:actions-cloud-clear-cache', id, bytes) },
  load(roleId: string, id: string) { return ipcRenderer.invoke('pet:actions-load', roleId, id) },
})

contextBridge.exposeInMainWorld('petProfile', {
  close: () => ipcRenderer.send('pet:profile-close'),
  get: () => ipcRenderer.invoke('pet:profile-get'),
  nickname: (value: string) => ipcRenderer.invoke('pet:profile-nickname', value),
  bio: (value: string) => ipcRenderer.invoke('pet:profile-bio', value),
  avatar: () => ipcRenderer.invoke('pet:profile-avatar'),
  password: (oldPassword: string, newPassword: string) => ipcRenderer.invoke('pet:profile-password', oldPassword, newPassword),
})
