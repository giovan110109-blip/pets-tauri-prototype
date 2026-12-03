import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Point, type Rectangle,
} from 'electron'
import { formatTime, getDueReminders, type Notice } from './schedule'
import { fetchReminderConfig, readReminderConfig, ReminderAccessError, type ReminderConfig } from './reminder-config'
import { chatPresets, createPetChat, isChatMessageId, isGroupChatId, chatActionsForPoll, createTextMessageNudge, createReceivedHeartQueue, chatActionTimeLeft, type ChatMessage, type ChatSend } from './pet-chat'
import type { PetMotion } from './preload'
import { AuthError, createAccountSession } from './account-session'
import type { RoleVisual } from './roles'
import { RoleLibrary, readWebpDimensions } from './role-library'
import { createOfficialActions } from './official-actions'
import { LocalActionLibrary, type LocalActionSummary, type LocalActionVisual } from './local-actions'
import { watchTyping } from './typing'
import { createWindowsUpdater } from './updates'
import { resolveBackendConfig } from './backend-config'
import { createChatAvatarCache } from './chat-avatar-cache'
import { createChatDataCache } from './chat-data-cache'
import { readProfileAvatar } from './profile-avatar'
import { createPublicAssets, publicActionLocalId } from './public-assets'

const root = join(__dirname, '..')
const BUBBLE_MIN_HEIGHT = 133
const APP_BRAND = '醒酒器桌宠'
const { displayName } = JSON.parse(readFileSync(join(root, 'assets', 'pet.json'), 'utf8')) as {
  displayName: string
}

type AccountState = { shown: string[]; reminderConfig?: ReminderConfig; chatActions?: string[] }
type State = AccountState & { position?: Point }
const safeStrings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(-12_000) : []
type DesktopNotice = Notice & { fromChat?: boolean; official?: boolean; action?: ChatMessage['reminderAction'] }
type ChatMode = 'contacts' | 'heart'
const isConversationId = (value: unknown): value is string => typeof value === 'string' &&
  (/^(?:[a-f0-9]{24}:jingjing|pet-friends:[a-f0-9]{24}:[a-f0-9]{24})$/.test(value) || isGroupChatId(value))
const isFriendshipId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{24}:[a-f0-9]{24}$/.test(value)
const isQuickReminderId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
const isFriendCode = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/i.test(value)
type Drag = {
  start: Point
  position: Point
  lastX: number
  moved: boolean
  motion?: 'runLeft' | 'runRight'
  notice?: DesktopNotice
}

// Keep the legacy Electron userData name so existing installs retain their local data.
app.setName('小眼镜桌宠')
const startFromTerminal = !app.isPackaged && process.env.npm_lifecycle_event === 'start'
let backend: ReturnType<typeof resolveBackendConfig> | undefined
try {
  backend = resolveBackendConfig({ packaged: app.isPackaged, root, override: process.env.PETS_API_ORIGIN })
  if (backend.profile) {
    const dir = join(app.getPath('userData') + '-dev', backend.profile)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    app.setPath('userData', dir)
  }
} catch (error) {
  backend = undefined
  console.error('无法加载桌宠后端配置：', error instanceof Error ? error.message : '未知错误')
  process.exitCode = 1
}
if (!backend) {
  app.exit(1)
} else if (!app.requestSingleInstanceLock()) {
  if (startFromTerminal) {
    console.log(`${displayName}已在运行，正在显示现有窗口。要加载最新代码，请退出桌宠后重新执行 npm start。`)
  }
  app.quit()
} else {
  const { origin } = backend
  app.whenReady().then(() => start(origin)).catch((error: unknown) => {
    console.error(error)
    app.quit()
  })
}

function start(origin: string) {
  app.dock?.hide()
  app.setAppUserModelId('com.giovan.glasses-pet')

  const dataDir = app.getPath('userData')
  const stateFile = join(dataDir, 'state.json')
  const avatars = createChatAvatarCache(join(dataDir, 'chat-avatars'), origin)
  const roles = new RoleLibrary(dataDir, root)
  const actions = new LocalActionLibrary(dataDir)
  const publicAssets = createPublicAssets(origin)
  let actionCloudBusy = false
  const official = createOfficialActions(origin, readWebpDimensions)
  let officialScope = new AbortController()
  const state: State = { shown: [] }
  const accountCache: Record<string, AccountState> = Object.create(null)
  let local: AccountState = { shown: [] }
  let accountId: string | undefined
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as (Partial<State> & { local?: Partial<AccountState>; accounts?: Record<string, Partial<AccountState>> }) | null
    if (saved?.position && Number.isInteger(saved.position.x) && Number.isInteger(saved.position.y)) {
      state.position = saved.position
    }
    local = { shown: safeStrings(saved?.local?.shown ?? saved?.shown) }
    for (const [id, record] of Object.entries(saved?.accounts ?? {}).slice(0, 50)) {
      if (/^[a-f0-9]{24}$/.test(id) && record && typeof record === 'object') accountCache[id] = {
        shown: safeStrings(record.shown), reminderConfig: readReminderConfig(record.reminderConfig),
        chatActions: safeStrings(record.chatActions).filter(isChatMessageId),
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(error)
  }

  function selectAccount(id?: string) {
    accountId = id
    const value = id ? accountCache[id] : local
    state.shown = value?.shown ?? []
    state.reminderConfig = value?.reminderConfig
    state.chatActions = value?.chatActions
  }

  function save() {
    const selected = { shown: state.shown, reminderConfig: state.reminderConfig, chatActions: state.chatActions }
    if (accountId) accountCache[accountId] = selected
    else local = { shown: state.shown }
    try {
      mkdirSync(dataDir, { recursive: true })
      const temporary = `${stateFile}.tmp`
      writeFileSync(temporary, JSON.stringify({ position: state.position, local, accounts: accountCache }), { mode: 0o600 })
      renameSync(temporary, stateFile)
      return true
    } catch (error) {
      console.error('桌宠配置保存失败', error)
      return false
    }
  }

  const icon = nativeImage.createFromPath(join(root, 'assets', 'icon.png'))
  const windowOptions = {
    icon,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  }

  const pet = new BrowserWindow({
    ...windowOptions,
    width: 136,
    height: 216,
    acceptFirstMouse: true,
    webPreferences: { ...windowOptions.webPreferences, backgroundThrottling: false },
  })
  const bubble = new BrowserWindow({
    ...windowOptions,
    width: 290,
    height: BUBBLE_MIN_HEIGHT,
    webPreferences: { ...windowOptions.webPreferences, backgroundThrottling: false },
  })
  function configureMacOverlay(window: BrowserWindow, relativeLevel = 0) {
    if (process.platform !== 'darwin') return
    // 置顶不等于跨 Space；所有浮层都要在第一次显示前允许加入全屏空间。
    window.setAlwaysOnTop(true, 'floating', relativeLevel)
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }

  configureMacOverlay(pet)
  configureMacOverlay(bubble, 1)
  for (const window of [pet, bubble]) {
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  }

  const workArea = screen.getPrimaryDisplay().workArea
  placePet(state.position ?? {
    x: workArea.x + workArea.width - pet.getBounds().width - 24,
    y: workArea.y + workArea.height - pet.getBounds().height - 20,
  })
  function revealPet() {
    pet.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
  }

  pet.once('ready-to-show', () => {
    if (startFromTerminal) {
      revealPet()
      console.log(`${displayName}已启动。可右键桌宠，选择「退出」结束运行。`)
    } else {
      pet.showInactive()
    }
  })
  void pet.loadFile(join(root, 'ui', 'pet.html'))

  const traySize = process.platform === 'darwin' ? 18 : 24
  const trayIcon = icon.resize({ height: traySize })
  const trayUnreadIcon = nativeImage.createFromPath(join(root, 'assets', 'icon-unread.png')).resize({ height: traySize })
  const tray = new Tray(trayIcon)
  tray.setToolTip(APP_BRAND)

  const queue: DesktopNotice[] = []
  let active: DesktopNotice | undefined
  let bubbleLoaded = false
  let quitting = false
  let typing = false
  let drag: Drag | undefined
  let dismissTimer: ReturnType<typeof setTimeout> | undefined
  let chatWindow: BrowserWindow | undefined
  let chatMode: ChatMode | undefined
  // null means the legacy single conversation is visible; undefined means directory/contacts.
  let accountWindow: BrowserWindow | undefined
  let profileWindow: BrowserWindow | undefined
  let profileBusy = false
  let rolePicker: BrowserWindow | undefined
  let actionsWindow: BrowserWindow | undefined
  let actionsTarget: RoleVisual | undefined
  let menuActions: LocalActionSummary[] = []
  let queuedLocalAction: LocalActionVisual | undefined
  let roleOperation = false
  let roleCheck: { id: string; finish: (ok: boolean) => void } | undefined
  let loginRequest: AbortController | undefined
  let registerRequest: AbortController | undefined
  let registerAvatar: Awaited<ReturnType<typeof readProfileAvatar>> | undefined
  let registerMode = false
  let selectingRegisterAvatar = false
  let registerPickGeneration = 0
  let chatUnread = false
  let trayHasUnread = false
  const session = createAccountSession(join(dataDir, 'account-session.bin'), accountChanged, origin, profileChanged)
  const chatCache = createChatDataCache(join(dataDir, 'chat-data'), () => session.getAccount()?.id)
  selectAccount(session.getAccount()?.id)
  let role = roles.current(session.getAccount())
  const updates = createWindowsUpdater({
    refreshMenu: () => { if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible()) },
    getToken: session.getToken,
    login: openAccount,
    verify: session.verify,
  })
  let petCanShowIncomingActions = false
  const textNudge = createTextMessageNudge()
  const receivedHearts = createReceivedHeartQueue()
  let incomingAttempt = 0
  let incomingAction: { attempt: number; heartId?: string; timer: ReturnType<typeof setTimeout>; started: boolean } | undefined
  const chat = createPetChat({
    origin,
    cache: chatCache,
    getToken: session.getToken,
    verifyAccess: session.verify,
    isOpen: () => Boolean(chatWindow?.isVisible()),
    onUnread: (unread) => {
      if (chatUnread === unread) return
      chatUnread = unread
      syncChatBadge()
    },
    onHistoryActions: queueChatActions,
    onDirectoryChanged: () => {
      if (chatWindow?.isVisible()) chatWindow.webContents.send('pet:chat-directory-changed')
    },
    onPoll: (data) => {
      textNudge.receive(data)
      if (chatWindow?.isVisible()) {
        if (data.messages.length) chatWindow.webContents.send('pet:chat-messages', data.messages)
        if (data.conversations || data.incomingRequests) {
          chatWindow.webContents.send('pet:chat-conversations', data.conversations ?? [], data.incomingRequests ?? [])
        }
      }
      queueChatActions(chatActionsForPoll(data), data.serverTime)
    },
  })

  function queueChatActions(messages: ChatMessage[], serverTime: number) {
    for (const message of messages) playChatAction(message, serverTime)
    showNext()
  }

  function profileChanged() {
    if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
    if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('pet:profile-changed')
  }

  function accountChanged() {
    profileWindow?.close()
    save()
    officialScope.abort()
    officialScope = new AbortController()
    official.clear()
    selectAccount(session.getAccount()?.id)
    role = roles.current(session.getAccount())
    queuedLocalAction = undefined
    menuActions = []
    void refreshActions()
    reminderRequest?.abort()
    reminderRequest = undefined
    lastCheck = lastExtraCheck = Date.now()
    extraEffectiveAt = lastCheck
    waitForReminders = false
    queue.length = 0
    clearTimeout(incomingAction?.timer)
    incomingAction = undefined
    receivedHearts.clear()
    textNudge.clear()
    active = undefined
    drag = undefined
    clearTimeout(dismissTimer)
    if (!bubble.isDestroyed()) bubble.hide()
    chatWindow?.destroy()
    rolePicker?.close()
    actionsWindow?.close()
    roleCheck?.finish(false)
    chat.accessChanged()
    updates.accessChanged()
    const candidate = role
    void verifyRoleVisual(candidate).then((ok) => {
      if (role === candidate && !pet.isDestroyed()) applyRole(ok ? candidate : roles.fallback(session.getAccount()))
    })
    void syncReminders(true)
  }

  function openRolePicker() {
    if (quitting) return
    if (rolePicker) { rolePicker.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 414, height: 500, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    rolePicker = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { if (rolePicker === window) rolePicker = undefined })
    void window.loadFile(join(root, 'ui', 'role-picker.html')).catch(() => window.destroy())
  }

  function verifyRoleVisual(visual: RoleVisual): Promise<boolean> {
    if (pet.isDestroyed() || pet.webContents.isLoadingMainFrame()) return Promise.resolve(false)
    roleCheck?.finish(false)
    return new Promise((resolve) => {
      const id = crypto.randomUUID()
      const timer = setTimeout(() => finish(false), 7000)
      function finish(ok: boolean) {
        clearTimeout(timer)
        if (roleCheck?.id === id) roleCheck = undefined
        resolve(ok)
      }
      roleCheck = { id, finish }
      pet.webContents.send('pet:check-role', id, visual)
    })
  }

  function applyRole(visual: RoleVisual) {
    role = visual
    const token = session.getToken()
    if (token) void official.reportRole(token, visual.id, officialScope.signal)
    queuedLocalAction = undefined
    menuActions = []
    void refreshActions()
    if (pet.isDestroyed()) return
    pet.webContents.send('pet:role', role)
    if (active) playNoticeMotion(active)
    syncPetVisibility(pet.isVisible())
  }

  async function refreshActions() {
    const id = role.id
    const entries = await actions.list(id).catch(() => [])
    if (role.id !== id || quitting) return
    menuActions = entries
    if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
  }

  function openActionLibrary(id = role.id) {
    if (quitting) return
    if (actionsWindow && actionsTarget?.id === id) { actionsWindow.focus(); return }
    let target
    try { target = roles.candidate(id) } catch { return }
    actionsWindow?.close()
    const window = new BrowserWindow({
      ...windowOptions, width: 430, height: 554, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    actionsWindow = window
    actionsTarget = target
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { if (actionsWindow === window) { actionsWindow = undefined; actionsTarget = undefined } })
    void window.loadFile(join(root, 'ui', 'local-actions.html'), {
      query: { roleId: target.id, roleName: target.displayName },
    }).catch(() => window.destroy())
  }

  async function requestLocalAction(id: string) {
    const idOfRole = role.id
    try {
      const visual = await actions.load(idOfRole, id)
      if (role.id !== idOfRole || quitting || !visual) return
      queuedLocalAction = visual
      showNext()
    } catch {
      if (!pet.isDestroyed()) void dialog.showMessageBox(pet, { type: 'warning', title: '动作无法播放',
        message: '动作素材不存在或已损坏，请在动作库检查。' }).catch(() => {})
    }
  }

  function openProfile() {
    if (quitting) return
    if (!session.getAccount()) { openAccount(); return }
    if (profileWindow) { profileWindow.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 398, height: 500, transparent: true, hasShadow: false, backgroundColor: '#00000000',
    })
    profileWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => { if (profileWindow === window) profileWindow = undefined })
    void window.loadFile(join(root, 'ui', 'profile.html')).catch(() => window.destroy())
  }

  async function profileView(expectedToken = session.getToken()) {
    const account = session.getAccount()
    if (!account || !expectedToken || expectedToken !== session.getToken()) return { ok: false, message: '请先登录桌宠账号。' } as const
    let avatarSrc: string | undefined
    if (account.avatar) {
      const url = URL.parse(account.avatar, origin)
      if (url) avatarSrc = await avatars.get(account.id, 'pet', url.href, '__profile__')
    }
    if (expectedToken !== session.getToken()) return { ok: false, message: '账号已切换，请重新打开个人资料。' } as const
    return { ok: true, username: account.username, nickname: account.nickname ?? '', avatarSrc } as const
  }

  function openAccount() {
    if (quitting) return
    if (accountWindow) { accountWindow.focus(); return }
    const window = new BrowserWindow({
      ...windowOptions, width: 382, height: 326, transparent: false, hasShadow: true, backgroundColor: '#fffcf7',
    })
    accountWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      if (accountWindow === window) {
        accountWindow = undefined
        registerMode = false
        registerAvatar = undefined
        registerPickGeneration++
        registerRequest?.abort()
        registerRequest = undefined
        loginRequest?.abort()
        loginRequest = undefined
      }
    })
    void window.loadFile(join(root, 'ui', 'account.html')).catch(() => window.destroy())
  }

  function syncChatBadge() {
    if (quitting || pet.isDestroyed()) return
    const visible = pet.isVisible()
    const trayUnread = !visible && chatUnread
    if (trayUnread !== trayHasUnread) {
      trayHasUnread = trayUnread
      tray.setImage(trayUnread ? trayUnreadIcon : trayIcon)
      tray.setToolTip(trayUnread ? APP_BRAND + ' · 有未读消息' : APP_BRAND)
    }
    pet.webContents.send('pet:chat-unread', visible && chatUnread)
  }

  function recordChatAction(id: string) {
    state.chatActions = [...(state.chatActions ?? []).slice(-255), id]
    save()
  }

  function playChatAction(message: ChatMessage, serverTime: number) {
    if (state.chatActions?.includes(message.id) || (active?.fromChat && active.reminder.id === message.id) ||
        queue.some((item) => item.fromChat && item.reminder.id === message.id)) return
    const expiresAt = Date.now() + chatActionTimeLeft(message.createdAt, serverTime)
    if (message.kind === 'heart') {
      receivedHearts.enqueue(message.id, expiresAt)
    } else {
      const preset = message.preset && Object.hasOwn(chatPresets, message.preset) ? message.preset : undefined
      const text = message.reminderId && typeof message.text === 'string' ? message.text.trim().slice(0, 150) : ''
      if (!preset && !text) return
      const now = new Date()
      const title = message.senderName || '对方'
      queue.push({
        fromChat: true, expiresAt, official: !preset, action: message.reminderAction,
        reminder: {
          id: message.id,
          motion: preset ?? 'wave',
          time: formatTime(now.getHours(), now.getMinutes()),
          title,
          body: `${title} 提醒你${preset ? chatPresets[preset] : '：' + text}`,
        },
      })
    }
  }

  function playMotion(motion: PetMotion) {
    pet.webContents.send('pet:motion', motion)
  }

  function playNoticeMotion(notice: DesktopNotice) {
    if (!notice.official) { playMotion(notice.reminder.motion); return }
    const ref = notice.action
    const selected = role
    const token = session.getToken()
    if (!ref || !token || ref.roleKey !== selected.id) return
    void official.load(ref, selected.id, token, officialScope.signal).then((visual) => {
      if (!visual || active !== notice || role !== selected || session.getToken() !== token ||
          pet.isDestroyed() || !pet.isVisible() || drag) return
      pet.webContents.send('pet:local-action', visual)
    })
  }

  function placePet(position: Point) {
    const bounds = { ...pet.getBounds(), ...position }
    const area = screen.getDisplayMatching(bounds).workArea
    const point = fit(bounds, area)
    pet.setPosition(point.x, point.y)
  }

  function placeBubble() {
    const bounds = pet.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const toast = bubble.getBounds()
    const above = bounds.y - toast.height - 4
    const point = fit({
      ...toast,
      x: Math.round(bounds.x + (bounds.width - toast.width) / 2),
      y: above >= area.y ? above : bounds.y + bounds.height + 4,
    }, area)
    bubble.setPosition(point.x, point.y)
  }

  function showIncomingAction() {
    if (!petCanShowIncomingActions || pet.isDestroyed() || !pet.isVisible() || drag || pet.webContents.isLoadingMainFrame()) return
    const heartId = receivedHearts.next()
    if (!heartId && (typing || !textNudge.ready())) return
    const attempt = ++incomingAttempt
    const timer = setTimeout(() => {
      if (incomingAction?.attempt !== attempt) return
      const { started } = incomingAction
      incomingAction = undefined
      if (started) showNext()
    }, 1_600)
    incomingAction = { attempt, heartId, timer, started: false }
    if (heartId) pet.webContents.send('pet:incoming-heart', attempt, heartId)
    else pet.webContents.send('pet:incoming-text', attempt)
  }

  function showNext() {
    if (quitting || incomingAction) return
    // 气泡可以继续停留。角色空出后由渲染层确认并播放下一条消息动作。
    if (!bubbleLoaded || active) { showIncomingAction(); return }
    const now = Date.now()
    for (let i = queue.length - 1; i >= 0; i--) {
      if ((queue[i].expiresAt ?? Infinity) <= now) queue.splice(i, 1)
    }
    // 隐藏时保留未过期的快捷提醒，同时不挡住本地定时提醒。
    const next = queue.findIndex((item) => !item.fromChat || pet.isVisible())
    if (next < 0) {
      if (pet.isVisible() && !drag) {
        if (queuedLocalAction) {
          const action = queuedLocalAction
          queuedLocalAction = undefined
          pet.webContents.send('pet:local-action', action)
        } else showIncomingAction()
      }
      return
    }
    active = queue.splice(next, 1)[0]
    placeBubble()
    bubble.webContents.send('pet:reminder', active.reminder)
    bubble.showInactive()
    bubble.moveTop() // 保持弹窗在桌宠和聊天窗口上方，不抢键盘焦点。
    if (active.fromChat) recordChatAction(active.reminder.id)
    if (drag?.moved) drag.notice = active
    else playNoticeMotion(active)

    if (active.key) {
      const earliestDay = Date.now() - 7 * 24 * 60 * 60 * 1000
      // 按日期清理，避免高频提醒把仍处于补弹窗口内的已展示记录挤掉。
      state.shown = state.shown.filter((key) => {
        if (key.startsWith('once/')) return Date.parse(key.slice(-24)) >= earliestDay
        const [year, month, day] = key.split('/')[0].split('-').map(Number)
        return new Date(year, month - 1, day).getTime() >= earliestDay
      })
      state.shown.push(active.key)
      save()
    }
    dismissTimer = setTimeout(dismiss, active.fromChat ? 10_000 : 30_000)
  }

  function dismiss() {
    clearTimeout(dismissTimer)
    if (!active) return
    active = undefined
    bubble.hide()
    showNext()
  }

  bubble.webContents.once('did-finish-load', () => {
    bubbleLoaded = true
    showNext()
  })
  void bubble.loadFile(join(root, 'ui', 'bubble.html'))
  ipcMain.on('pet:dismiss', (event) => {
    if (event.sender === bubble.webContents && event.senderFrame === bubble.webContents.mainFrame) dismiss()
  })
  ipcMain.on('pet:bubble-height', (event, height: unknown) => {
    if (event.sender !== bubble.webContents || event.senderFrame !== bubble.webContents.mainFrame ||
      typeof height !== 'number' || !Number.isInteger(height)) return
    const bounds = bubble.getBounds()
    const nextHeight = Math.max(BUBBLE_MIN_HEIGHT, Math.min(260, height))
    if (nextHeight === bounds.height) return
    bubble.setSize(bounds.width, nextHeight)
    placeBubble()
  })

  function placeChat(window: BrowserWindow) {
    const bounds = pet.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const chatBounds = window.getBounds()
    const left = bounds.x - chatBounds.width - 8
    const x = left >= area.x ? left : bounds.x + bounds.width + 8
    const point = fit({ ...chatBounds, x, y: bounds.y + bounds.height - chatBounds.height }, area)
    window.setPosition(point.x, point.y)
  }

  function openChat(mode?: ChatMode) {
    if (quitting) return
    if (!session.getAccount()) { openAccount(); return }
    if (mode) chatMode = mode
    if (chatWindow) {
      if (chatWindow.isVisible()) chatWindow.focus()
      if (mode && !chatWindow.webContents.isLoadingMainFrame()) {
        chatWindow.webContents.send('pet:chat-mode', mode)
        chatMode = undefined
      }
      return
    }
    const area = screen.getDisplayMatching(pet.getBounds()).workArea
    const window = new BrowserWindow({
      ...windowOptions,
      width: Math.min(424, area.width),
      height: Math.min(536, area.height),
      // 让 CSS 圆角外露出桌面，避免 Windows 仍显示矩形窗口底色。
      transparent: true,
      hasShadow: false,
      backgroundColor: '#00000000',
    })
    chatWindow = window
    configureMacOverlay(window)
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => {
      window.show()
      chat.refresh(10_000)
    })
    window.webContents.once('did-finish-load', () => {
      if (chatWindow !== window) return
      window.webContents.send('pet:chat-mode', chatMode ?? chatCache.get()?.view ?? 'directory')
      chatMode = undefined
    })
    window.on('closed', () => {
      if (chatWindow === window) { chatWindow = undefined; chatMode = undefined }
    })
    void window.loadFile(join(root, 'ui', 'chat.html')).catch(() => window.destroy())
  }

  function fromWindow(event: IpcMainEvent | IpcMainInvokeEvent, window?: BrowserWindow) {
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame)
  }

  function canPlayIdleAction() {
    return !quitting && !active && !drag && !typing && !queuedLocalAction &&
      !incomingAction && !pet.isDestroyed() && pet.isVisible()
  }

  ipcMain.on('pet:incoming-action-result', (event, attempt: unknown, started: unknown) => {
    const action = incomingAction
    if (!fromWindow(event, pet) || !action || action.attempt !== attempt || action.started || typeof started !== 'boolean') return
    if (!started) {
      clearTimeout(action.timer)
      incomingAction = undefined
      return
    }
    action.started = true
    if (action.heartId) {
      receivedHearts.remove(action.heartId)
      recordChatAction(action.heartId)
    } else textNudge.started()
  })
  ipcMain.on('pet:incoming-action-ready', (event) => {
    if (fromWindow(event, pet)) showNext()
  })

  ipcMain.handle('pet:idle-action-ids', (event, roleId: unknown) => {
    if (!fromWindow(event, pet) || roleId !== role.id || !canPlayIdleAction()) return
    return menuActions.filter((item) => item.roleId === roleId).map((item) => item.id)
  })

  ipcMain.handle('pet:idle-action', async (event, roleId: unknown, id: unknown) => {
    if (!fromWindow(event, pet) || roleId !== role.id || typeof id !== 'string' || !canPlayIdleAction() ||
        !menuActions.some((item) => item.roleId === roleId && item.id === id)) return
    const selected = role
    const visual = await actions.load(selected.id, id).catch(() => undefined)
    if (role === selected && canPlayIdleAction()) return visual
  })

  ipcMain.on('pet:role-checked', (event, requestId: unknown, ok: unknown) => {
    if (fromWindow(event, pet) && roleCheck && roleCheck.id === requestId) roleCheck.finish(ok === true)
  })
  ipcMain.on('pet:roles-close', (event) => { if (fromWindow(event, rolePicker)) rolePicker?.close() })
  ipcMain.handle('pet:roles-list', (event) =>
    fromWindow(event, rolePicker) ? roles.list(session.getAccount()) : [])
  ipcMain.handle('pet:roles-preview', (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string') throw new Error('无效的角色预览请求')
    return roles.candidate(id)
  })
  ipcMain.handle('pet:roles-select', async (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string' || roleOperation) throw new Error('暂时不能切换角色')
    const account = session.getAccount()
    roleOperation = true
    try {
      const visual = roles.candidate(id)
      if (!await verifyRoleVisual(visual)) throw new Error('角色图集无法加载，已保留当前角色')
      if (session.getAccount()?.id !== account?.id || !fromWindow(event, rolePicker)) return
      applyRole(roles.select(id, account))
    } finally { roleOperation = false }
  })
  async function cachePublicRole(entry: Awaited<ReturnType<typeof publicAssets.manifest>>) {
    if (!entry.manifest || (entry.manifest as Partial<RoleVisual>).id !== entry.roleId) throw new Error('角色配置不匹配')
    return roles.installPublic(entry.manifest, await publicAssets.download(entry), verifyRoleVisual)
  }
  ipcMain.handle('pet:roles-cloud-list', (event, before: unknown) => {
    if (!fromWindow(event, rolePicker) || (before !== undefined && typeof before !== 'string')) throw new Error('无效的公开角色请求')
    return publicAssets.list('role', before)
  })
  ipcMain.handle('pet:roles-cloud-install', async (event, id: unknown) => {
    if (!fromWindow(event, rolePicker) || typeof id !== 'string' || roleOperation) throw new Error('暂时不能下载角色')
    roleOperation = true
    try {
      const entry = await publicAssets.manifest(id, 'role')
      try { roles.candidate(entry.roleId); return entry.roleId } catch { /* not cached */ }
      return await cachePublicRole(entry)
    } finally { roleOperation = false }
  })
  ipcMain.handle('pet:roles-import', async (event) => {
    if (!fromWindow(event, rolePicker) || !rolePicker || roleOperation) throw new Error('暂时不能导入角色')
    const token = session.getToken()
    if (!token) throw new Error('请先登录桌宠。导入后素材会向所有用户公开。')
    roleOperation = true
    try {
      const choice = await dialog.showOpenDialog(rolePicker, { title: '选择要上传并公开的角色文件夹', properties: ['openDirectory'] })
      if (choice.canceled || !choice.filePaths[0]) return
      const pkg = await roles.readForPublish(choice.filePaths[0], verifyRoleVisual)
      if (!fromWindow(event, rolePicker) || session.getToken() !== token) return
      const metadata = { kind: 'role' as const, manifest: pkg.manifest }
      const entry = await publicAssets.publish(token, metadata, pkg.parts)
      try { return await cachePublicRole(entry) }
      catch { throw new Error('角色已公开，但本地缓存未完成；可从公开角色库重新下载。') }
    } finally { roleOperation = false }
  })

  ipcMain.on('pet:actions-open', (event, id: unknown) => {
    if (fromWindow(event, rolePicker) && typeof id === 'string') openActionLibrary(id)
  })
  ipcMain.on('pet:actions-close', (event) => {
    if (fromWindow(event, actionsWindow)) actionsWindow?.close()
  })
  ipcMain.handle('pet:actions-role-list', (event) =>
    fromWindow(event, actionsWindow) ? roles.list(session.getAccount()) : [])
  ipcMain.handle('pet:actions-role', (event, id: unknown) => {
    if (!fromWindow(event, actionsWindow) || typeof id !== 'string') throw new Error('无效的角色请求')
    if (actionsTarget?.id !== id && actionCloudBusy) throw new Error('请等待当前操作完成')
    const target = actionsTarget?.id === id ? actionsTarget : roles.candidate(id)
    actionsTarget = target
    return { id: target.id, displayName: target.displayName, cellWidth: target.cellWidth, cellHeight: target.cellHeight,
      motions: target.motions, effects: target.effects }
  })
  ipcMain.handle('pet:actions-motion-asset', (event, roleId: unknown, motion: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target || roleId !== target.id || typeof motion !== 'string' ||
        !target.motions || !Object.hasOwn(target.motions, motion)) return
    return target.assetUrls?.[target.motions[motion].sheet]
  })
  ipcMain.handle('pet:actions-list', (event, id: unknown) =>
    fromWindow(event, actionsWindow) && actionsTarget && id === actionsTarget.id ? actions.list(actionsTarget.id) : [])
  ipcMain.handle('pet:actions-pick', async (event, id: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !actionsWindow || !target || id !== target.id) return
    const choice = await dialog.showOpenDialog(actionsWindow, {
      title: '选择横向 WebP 动作图集', properties: ['openFile'], filters: [{ name: 'WebP', extensions: ['webp'] }],
    })
    if (!choice.canceled && choice.filePaths[0] && fromWindow(event, actionsWindow)) {
      return actions.stage({ id: target.id, frameWidth: target.cellWidth ?? 192, frameHeight: target.cellHeight ?? 208 }, choice.filePaths[0])
    }
  })
  async function cachePublicAction(target: RoleVisual, entry: Awaited<ReturnType<typeof publicAssets.manifest>>) {
    if (entry.frameWidth !== (target.cellWidth ?? 192) || entry.frameHeight !== (target.cellHeight ?? 208) ||
        !entry.frameCount || !entry.frameMs) throw new Error('该动作帧尺寸与当前角色不兼容')
    const id = publicActionLocalId(entry.id)
    const found = (await actions.list(target.id)).find((action) => action.id === id)
    if (found) {
      await actions.load(target.id, id)
      return found
    }
    const data = await publicAssets.download(entry)
    return actions.installPublic({
      id, roleId: target.id, name: entry.name, frameWidth: entry.frameWidth, frameHeight: entry.frameHeight,
      frameCount: entry.frameCount, frameMs: entry.frameMs,
    }, data.get('sheet.webp')!)
  }
  ipcMain.handle('pet:actions-cloud-list', async (event, before: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target ||
        (before !== undefined && typeof before !== 'string')) throw new Error('无效的公开动作请求')
    const [page, local] = await Promise.all([publicAssets.list('action', before), actions.list(target.id)])
    const cache = new Set(local.map((item) => item.id))
    return { ...page, items: page.items.map((item) => {
      const localId = publicActionLocalId(item.id)
      return { ...item, cachedId: cache.has(localId) ? localId : undefined,
        compatible: item.frameWidth === (target.cellWidth ?? 192) && item.frameHeight === (target.cellHeight ?? 208) }
    }) }
  })
  ipcMain.handle('pet:actions-cloud-install', async (event, id: unknown) => {
    const target = actionsTarget
    if (!fromWindow(event, actionsWindow) || !target || typeof id !== 'string' || actionCloudBusy) throw new Error('暂时不能下载动作')
    actionCloudBusy = true
    try {
      const entry = await cachePublicAction(target, await publicAssets.manifest(id, 'action'))
      await refreshActions()
      return entry
    } finally { actionCloudBusy = false }
  })
  ipcMain.handle('pet:actions-save', async (event, roleId: unknown, draftId: unknown, name: unknown, frameMs: unknown) => {
    const target = actionsTarget
    const token = session.getToken()
    if (!fromWindow(event, actionsWindow) || !target || roleId !== target.id || actionCloudBusy ||
        typeof draftId !== 'string' || typeof name !== 'string' || typeof frameMs !== 'number') throw new Error('无效的动作保存请求')
    if (!token) throw new Error('请先登录桌宠。上传后动作会向所有用户公开。')
    const { bytes, ...draft } = actions.publicDraft(target.id, draftId, name, frameMs)
    const publishedRole = /^(chibi-glasses|jingjing|xingjiuqi|public-[a-f0-9]{32})$/.test(target.id) ? target.id : 'unbound'
    actionCloudBusy = true
    try {
      const metadata = { ...draft, roleId: publishedRole, kind: 'action' as const }
      const result = await publicAssets.publish(token, metadata, new Map([['sheet.webp', bytes]]))
      try {
        const entry = await cachePublicAction(target, result)
        await refreshActions()
        return entry
      } catch { throw new Error('动作已公开，但本地缓存未完成；可从公开动作库重新下载。') }
    } finally { actionCloudBusy = false }
  })
  ipcMain.handle('pet:actions-load', (event, roleId: unknown, id: unknown) => {
    if (!fromWindow(event, actionsWindow) || !actionsTarget || roleId !== actionsTarget.id || typeof id !== 'string') return
    return actions.load(actionsTarget.id, id)
  })

  ipcMain.on('pet:account-close', (event) => {
    if (fromWindow(event, accountWindow)) accountWindow?.close()
  })
  ipcMain.handle('pet:login', async (event, username: unknown, password: unknown) => {
    if (!fromWindow(event, accountWindow) || registerMode || loginRequest || registerRequest || typeof username !== 'string' ||
      !username.trim() || username.length > 128 || typeof password !== 'string' || !password || password.length > 256) {
      return { ok: false, message: '请输入有效的账号和密码。' }
    }
    const request = new AbortController()
    loginRequest = request
    try {
      return { ok: await session.login(username.trim(), password, request.signal), message: '登录请求已取消。' }
    } catch (error) {
      return { ok: false, message: error instanceof AuthError ? error.message : '无法连接桌宠服务，请稍后重试。' }
    } finally {
      if (loginRequest === request) loginRequest = undefined
    }
  })

  const badRegistration = { ok: false, message: '请在注册页面重新选择头像并填写资料。' } as const
  ipcMain.on('pet:account-mode', (event, mode: unknown) => {
    const page = accountWindow
    if (!page || !fromWindow(event, page) || (mode !== 'login' && mode !== 'register')) return
    registerMode = mode === 'register'
    if (!registerMode) {
      registerAvatar = undefined
      registerPickGeneration++
      registerRequest?.abort()
    }
    const bounds = page.getBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const height = Math.min(registerMode ? 458 : 326, workArea.height)
    const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height))
    page.setBounds({ ...bounds, y, height })
  })
  ipcMain.on('pet:register-avatar-clear', (event) => {
    if (!fromWindow(event, accountWindow)) return
    registerPickGeneration++
    registerAvatar = undefined
  })
  ipcMain.handle('pet:register-avatar', async (event) => {
    const page = accountWindow
    if (!page || !fromWindow(event, page) || !registerMode || selectingRegisterAvatar || registerRequest) return badRegistration
    selectingRegisterAvatar = true
    const generation = ++registerPickGeneration
    try {
      const selected = await dialog.showOpenDialog(page, { title: '选择注册头像', properties: ['openFile'],
        filters: [{ name: 'PNG、JPG 或 WebP 图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      const filename = selected.filePaths[0]
      if (selected.canceled || !filename) return { ok: false, canceled: true }
      if (generation !== registerPickGeneration || !registerMode || !fromWindow(event, accountWindow)) return badRegistration
      const image = await readProfileAvatar(filename, 1024 * 1024)
      if (generation !== registerPickGeneration || !registerMode || !fromWindow(event, accountWindow)) return badRegistration
      registerAvatar = image
      return { ok: true, name: basename(filename), preview: 'data:' + image.mime + ';base64,' + Buffer.from(image.bytes).toString('base64') }
    } catch {
      return { ok: false, message: '请选择不超过 1 MB 的 PNG、JPG 或 WebP 图片。' }
    } finally { selectingRegisterAvatar = false }
  })
  ipcMain.handle('pet:register', async (event, username: unknown, nickname: unknown, password: unknown) => {
    if (!fromWindow(event, accountWindow) || !registerMode || !registerAvatar || registerRequest || loginRequest || selectingRegisterAvatar ||
        typeof username !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(username.trim()) ||
        typeof nickname !== 'string' || !nickname.trim() || [...nickname.trim()].length > 30 ||
        typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password) > 72) return badRegistration
    const request = new AbortController()
    registerRequest = request
    try {
      await session.register(username.trim().toLowerCase(), nickname.trim(), password, registerAvatar, request.signal)
      registerAvatar = undefined
      return { ok: true }
    } catch (error) {
      return { ok: false, message: error instanceof AuthError
        ? error.status === 404 || error.status === 405 ? '后端尚未开放桌宠注册。' : error.message
        : '注册未确认，请检查网络。若账号已存在，可以直接尝试登录。' }
    } finally {
      if (registerRequest === request) registerRequest = undefined
    }
  })

  const badProfile = { ok: false, message: '请在个人资料窗口登录后重试。' } as const
  const profileError = (error: unknown) => ({ ok: false, message: error instanceof AuthError
    ? error.status === 404 || error.status === 405 ? '后端尚未开通桌宠个人资料。' : error.message
    : '暂时无法保存，请检查网络后重试。' } as const)
  ipcMain.on('pet:profile-close', (event) => {
    if (fromWindow(event, profileWindow)) profileWindow?.close()
  })
  ipcMain.handle('pet:profile-get', (event) => fromWindow(event, profileWindow) ? profileView() : badProfile)
  ipcMain.handle('pet:profile-nickname', async (event, nickname: unknown) => {
    const token = session.getToken()
    if (!fromWindow(event, profileWindow) || !token || profileBusy) return badProfile
    if (typeof nickname !== 'string' || !nickname.trim() || nickname.length > 60) return { ok: false, message: '昵称须为 1 到 30 个字符。' }
    profileBusy = true
    try { await session.saveNickname(nickname); return await profileView(token) }
    catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })
  ipcMain.handle('pet:profile-avatar', async (event) => {
    const token = session.getToken()
    const window = profileWindow
    if (!window || !fromWindow(event, window) || !token || profileBusy) return badProfile
    profileBusy = true
    try {
      const selected = await dialog.showOpenDialog(window, { title: '选择头像', properties: ['openFile'],
        filters: [{ name: 'PNG、JPG 或 WebP 图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      if (selected.canceled || !selected.filePaths[0]) return { ok: false, canceled: true }
      if (token !== session.getToken() || !fromWindow(event, profileWindow)) return badProfile
      const image = await readProfileAvatar(selected.filePaths[0]).catch(() => undefined)
      if (!image) return { ok: false, message: '请选择不超过 3 MB 的 PNG、JPG 或 WebP 图片。' }
      if (token !== session.getToken() || !fromWindow(event, profileWindow)) return badProfile
      await session.saveAvatar(image)
      return await profileView(token)
    } catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })
  ipcMain.handle('pet:profile-password', async (event, oldPassword: unknown, newPassword: unknown) => {
    if (!fromWindow(event, profileWindow) || !session.getToken() || profileBusy) return badProfile
    if (typeof oldPassword !== 'string' || !oldPassword || Buffer.byteLength(oldPassword) > 256 ||
        typeof newPassword !== 'string' || [...newPassword].length < 8 || Buffer.byteLength(newPassword) > 72 ||
        oldPassword === newPassword) return { ok: false, message: '新密码至少 8 个字符，且不能与原密码相同。' }
    profileBusy = true
    try {
      await session.changePassword(oldPassword, newPassword)
      if (!quitting) {
        await dialog.showMessageBox({ type: 'info', title: '密码已修改', message: '请用新密码重新登录桌宠。' })
        if (!session.getAccount()) openAccount()
      }
      return { ok: true }
    } catch (error) { return profileError(error) }
    finally { profileBusy = false }
  })

  const invalidChatRequest = { ok: false, message: '无效的桌宠消息请求' } as const
  ipcMain.on('pet:chat-open', (event) => {
    if (fromWindow(event, pet)) openChat()
  })
  ipcMain.on('pet:chat-close', (event) => {
    if (fromWindow(event, chatWindow)) chatWindow?.close()
  })
  ipcMain.on('pet:chat-remember-view', (event, view: unknown) => {
    if (!fromWindow(event, chatWindow) ||
        !(view === 'directory' || view === 'groups' || view === 'contacts' || view === 'heart' ||
          view === 'legacy' || isConversationId(view))) return
    const cached = chatCache.get()
    if (cached && cached.view !== view) {
      cached.view = view
      chatCache.save()
    }
  })
  ipcMain.handle('pet:chat-quick-reminders', (event, conversationId: unknown) =>
    fromWindow(event, chatWindow) && (conversationId === undefined || (isConversationId(conversationId) && !isGroupChatId(conversationId)))
      ? chat.quickReminders(conversationId) : invalidChatRequest)
  ipcMain.handle('pet:chat-friends', (event, fresh: unknown) =>
    fromWindow(event, chatWindow) ? chat.friends(fresh === true) : invalidChatRequest)
  const validGroupMembers = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length >= 1 &&
    ids.length <= 19 && ids.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) && new Set(ids).size === ids.length
  ipcMain.handle('pet:chat-group-create', (event, name: unknown, ids: unknown) =>
    fromWindow(event, chatWindow) && typeof name === 'string' && [...name.trim()].length >= 1 && [...name.trim()].length <= 40 && validGroupMembers(ids)
      ? chat.createGroup(name.trim(), ids) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-add', (event, id: unknown, ids: unknown) =>
    fromWindow(event, chatWindow) && isGroupChatId(id) && validGroupMembers(ids)
      ? chat.addGroupMembers(id, ids) : invalidChatRequest)
  ipcMain.handle('pet:chat-group-leave', (event, id: unknown) =>
    fromWindow(event, chatWindow) && isGroupChatId(id) ? chat.leaveGroup(id) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-lookup', (event, code: unknown) =>
    fromWindow(event, chatWindow) && isFriendCode(code) ? chat.friendLookup(code) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-request', (event, code: unknown) =>
    fromWindow(event, chatWindow) && isFriendCode(code) ? chat.friendRequest(code) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-respond', (event, id: unknown, action: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(id) && (action === 'accept' || action === 'reject')
      ? chat.friendRespond(id, action) : invalidChatRequest)
  ipcMain.handle('pet:chat-friend-change', (event, id: unknown, action: unknown) =>
    fromWindow(event, chatWindow) && isFriendshipId(id) && (action === 'remove' || action === 'block' || action === 'unblock')
      ? chat.friendChange(id, action) : invalidChatRequest)
  ipcMain.handle('pet:chat-history', (event, before: unknown, conversationId: unknown, fresh: unknown) =>
    fromWindow(event, chatWindow) && (before === undefined || isChatMessageId(before)) &&
      (conversationId === undefined || isConversationId(conversationId))
      ? chat.history(before, conversationId, fresh === true) : invalidChatRequest)
  ipcMain.handle('pet:chat-avatar', async (event, url: unknown) => {
    if (!fromWindow(event, chatWindow) || typeof url !== 'string' || url.length > 2048) return
    const account = session.getAccount()
    if (!account) return
    const image = await avatars.get(account.id, 'admin', url, url)
    if (fromWindow(event, chatWindow) && session.getAccount()?.id === account.id) {
      return image
    }
  })
  ipcMain.handle('pet:chat-read', (event, id: unknown, conversationId: unknown) =>
    fromWindow(event, chatWindow) && chatWindow?.isFocused() && isChatMessageId(id) &&
      (conversationId === undefined || isConversationId(conversationId))
      ? chat.read(id, conversationId) : invalidChatRequest)
  ipcMain.handle('pet:chat-send', async (event, value: Partial<ChatSend> | null) => {
    const fromPet = fromWindow(event, pet)
    if ((!fromPet && !fromWindow(event, chatWindow)) || !value || typeof value.clientId !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(value.clientId) ||
      !(value.kind === 'heart' || (!fromPet && ((value.kind === 'text' && typeof value.text === 'string' &&
        value.text.trim().length > 0 && value.text.length <= 500) ||
        (value.kind === 'reminder' && (isQuickReminderId(value.reminderId) || (typeof value.preset === 'string' && Object.hasOwn(chatPresets, value.preset)))))))) return invalidChatRequest
    if (!session.getToken()) {
      openAccount()
      return { ok: false, message: '请先登录桌宠账号。' }
    }
    const token = session.getToken()
    let conversationId = value.conversationId
    let recipient = ''
    if (conversationId !== undefined && (!isConversationId(conversationId) || fromPet)) return invalidChatRequest
    if (fromPet) {
      const contacts = await chat.friends(true)
      if (token !== session.getToken() || quitting) return invalidChatRequest
      if (!contacts.ok) {
        void dialog.showMessageBox(pet, { type: 'warning', title: '发送爱心', message: contacts.message }).catch(() => {})
        return contacts
      }
      if (!contacts.data.legacy) {
        const available = contacts.data.friendships.filter((friend) => friend.canSend && friend.status === 'active')
        if (available.length !== 1) {
          openChat(available.length ? 'heart' : 'contacts')
          return { ok: false, message: available.length ? '请选择收件人' : '请先添加好友' }
        }
        conversationId = available[0].conversationId
        recipient = available[0].peer.nickname || available[0].peer.username || '好友'
      }
    }
    if (isGroupChatId(conversationId) && value.kind !== 'text') return invalidChatRequest
    const result = await chat.send({ clientId: value.clientId, kind: value.kind, text: value.text, preset: value.preset,
      conversationId, reminderId: value.kind === 'reminder' ? value.reminderId : undefined })
    if (fromPet && token === session.getToken() && !quitting && !pet.isDestroyed()) {
      if (!result.ok && !result.retryAfterSeconds) void dialog.showMessageBox(pet, { type: 'warning', title: '发送爱心', message: result.message }).catch(() => {})
      else if (result.ok && recipient) return { ...result, message: '已发给 ' + recipient }
    }
    return result
  })

  function contextMenu(visible = pet.isVisible()) {
    const account = session.getAccount()
    const updateMenu = updates.menu()
    const template: MenuItemConstructorOptions[] = [
      {
        label: (visible ? '隐藏' : '显示') + role.displayName,
        click: () => {
          if (pet.isVisible()) pet.hide()
          else pet.showInactive()
        },
      },
      {
        label: '桌宠聊天',
        click: () => openChat(),
      },
      { label: '角色选择…', click: openRolePicker },
      { label: '动作', submenu: [
        ...menuActions.map((item): MenuItemConstructorOptions => ({ label: item.name, click: () => void requestLocalAction(item.id) })),
        { label: '打开动作库…', click: () => openActionLibrary() },
      ] },
      { type: 'separator' },
      account ? { label: '账号 · ' + (account.nickname || account.username), submenu: [
        { label: '个人资料…', click: openProfile },
        { label: '切换账号…', click: openAccount },
        { label: '退出登录', click: () => { accountWindow?.close(); session.logout() } },
      ] } : { label: '登录桌宠账号…', click: openAccount },
      ...(updateMenu ? [updateMenu] : []),
      { label: '退出', click: () => app.quit() },
    ]
    return Menu.buildFromTemplate(template)
  }

  function syncPetVisibility(visible: boolean) {
    tray.setContextMenu(contextMenu(visible))
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:visibility', visible)
    syncChatBadge()
  }

  const stopWatchingTyping = watchTyping(pet, (active) => {
    typing = active
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:typing', typing)
    if (!typing) showNext()
  })
  syncPetVisibility(pet.isVisible())
  pet.on('show', () => {
    syncPetVisibility(true)
    showNext()
  })
  pet.on('hide', () => {
    chatWindow?.close()
    if (active?.fromChat) dismiss()
    syncPetVisibility(false)
  })
  // Chromium 的页面可见性可能受遮挡和后台节流影响，动画以桌宠窗口自身为准。
  pet.webContents.on('did-start-loading', () => { petCanShowIncomingActions = false })
  pet.webContents.on('did-finish-load', () => {
    const initial = role
    void verifyRoleVisual(initial).then((ok) => {
      if (pet.isDestroyed() || pet.webContents.isLoadingMainFrame()) return
      if (role === initial) applyRole(ok ? initial : roles.fallback(session.getAccount()))
      petCanShowIncomingActions = true
      showNext()
    })
    pet.webContents.send('pet:typing', typing)
    syncPetVisibility(pet.isVisible())
  })
  pet.webContents.on('context-menu', () => contextMenu().popup({ window: pet }))
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu())
  pet.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    pet.hide()
  })
  bubble.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    dismiss()
  })
  app.on('activate', () => pet.showInactive())
  app.on('second-instance', revealPet)
  app.on('window-all-closed', () => app.quit())

  pet.on('move', () => {
    if (active) placeBubble()
    if (chatWindow?.isVisible()) placeChat(chatWindow)
  })
  ipcMain.on('pet:drag', (event, phase: unknown) => {
    if (event.sender !== pet.webContents || event.senderFrame !== pet.webContents.mainFrame) return
    const cursor = screen.getCursorScreenPoint()
    if (phase === 'start') {
      const bounds = pet.getBounds()
      drag = { start: cursor, position: { x: bounds.x, y: bounds.y }, lastX: cursor.x, moved: false }
      return
    }
    if (!drag) return

    if (phase === 'move') {
      const dx = cursor.x - drag.start.x
      const dy = cursor.y - drag.start.y
      // 允许点击时有少量抖动，并用屏幕坐标判断方向，避免窗口移动影响位移。
      if (!drag.moved && Math.max(Math.abs(dx), Math.abs(dy)) < 5) return
      drag.moved = true
      pet.setPosition(drag.position.x + dx, drag.position.y + dy)
      if (Math.abs(cursor.x - drag.lastX) >= 2) {
        const motion = cursor.x < drag.lastX ? 'runLeft' : 'runRight'
        drag.lastX = cursor.x
        if (drag.motion !== motion) {
          drag.motion = motion
          playMotion(motion)
        }
      }
      return
    }

    if (phase === 'end' || phase === 'cancel') {
      const { moved, notice } = drag
      drag = undefined
      if (moved) {
        placePet(pet.getBounds())
        const { x, y } = pet.getBounds()
        state.position = { x, y }
        save()
      }
      playMotion(phase === 'end' && !moved ? 'gesture' : 'idle')
      if (notice && notice === active) playNoticeMotion(notice)
      showNext()
    }
  })
  const adjustPosition = () => {
    placePet(pet.getBounds())
    if (active) placeBubble()
    if (chatWindow?.isVisible()) placeChat(chatWindow)
  }
  screen.on('display-removed', adjustPosition)
  screen.on('display-metrics-changed', adjustPosition)

  let lastCheck = Date.now()
  let lastExtraCheck = lastCheck
  let extraEffectiveAt = 0
  let reminderRequest: AbortController | undefined
  let waitForReminders = false

  function applyReminderConfig(config: ReminderConfig | undefined) {
    const previousRules = state.reminderConfig?.revision ? state.reminderConfig.rules : null
    const nextRules = config?.revision ? config.rules : null
    if (JSON.stringify(state.reminderConfig) === JSON.stringify(config)) return
    state.reminderConfig = config
    save()
    if (JSON.stringify(previousRules) !== JSON.stringify(nextRules)) {
      // 规则切换后丢弃旧的待弹事项，周期任务从同步时间起生效。
      for (let index = queue.length - 1; index >= 0; index--) {
        if (queue[index].extra) queue.splice(index, 1)
      }
      extraEffectiveAt = Date.now()
    }
  }

  async function syncReminders(wait = false) {
    const token = session.getToken()
    if (!token || quitting) {
      waitForReminders = false
      checkReminders()
      return
    }
    waitForReminders ||= wait
    if (reminderRequest) {
      checkReminders()
      return
    }
    const request = new AbortController()
    reminderRequest = request
    checkReminders()
    try {
      const config = await fetchReminderConfig(token, request.signal, origin)
      if (!quitting && reminderRequest === request) applyReminderConfig(config)
    } catch (error) {
      // 临时断网或异常响应时继续使用当前账号上次成功同步的配置。
      if (error instanceof ReminderAccessError && reminderRequest === request) void session.verify()
    } finally {
      if (!quitting && reminderRequest === request) {
        reminderRequest = undefined
        waitForReminders = false
        checkReminders()
      }
    }
  }

  function checkReminders() {
    const now = Date.now()
    const pendingKeys = [...state.shown, ...queue.flatMap((item) => item.key ? [item.key] : [])]
    if (now < extraEffectiveAt) extraEffectiveAt = 0
    const extras = waitForReminders ? null : {
      rules: accountId && state.reminderConfig?.revision ? state.reminderConfig.rules : null,
      lastCheck: lastExtraCheck,
      effectiveAt: extraEffectiveAt,
    }
    queue.push(...getDueReminders(now, lastCheck, pendingKeys, extras))
    lastCheck = now
    if (extras) lastExtraCheck = now
    showNext()
  }

  const timer = setInterval(checkReminders, 5_000)
  const reminderSyncTimer = setInterval(() => { void session.verify(); void syncReminders() }, 60_000)
  powerMonitor.on('suspend', chat.pause)
  powerMonitor.on('resume', () => {
    void session.verify()
    void syncReminders(true)
    chat.resume()
  })
  // 系统手动改钟后立即检查。周期检查也覆盖时区变化及错过的事件。
  if (process.platform === 'win32') pet.hookWindowMessage(0x001e, checkReminders)
  void session.verify()
  void syncReminders(true)
  chat.resume()
  app.on('before-quit', () => {
    quitting = true
    clearTimeout(incomingAction?.timer)
    incomingAction = undefined
    receivedHearts.clear()
    officialScope.abort()
    roleCheck?.finish(false)
    if (!pet.isDestroyed()) {
      const { x, y } = pet.getBounds()
      state.position = { x, y }
      save()
    }
    updates.dispose()
    loginRequest?.abort()
    session.dispose()
    chat.pause()
    reminderRequest?.abort()
    stopWatchingTyping()
    clearInterval(timer)
    clearInterval(reminderSyncTimer)
    clearTimeout(dismissTimer)
  })
}

function fit(bounds: Rectangle, area: Rectangle): Point {
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)),
  }
}
