import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Point, type Rectangle,
} from 'electron'
import { formatTime, getDueReminders, type Notice } from './schedule'
import { fetchReminderConfig, readReminderConfig, ReminderAccessError, type ReminderConfig } from './reminder-config'
import { chatPresets, createPetChat, isChatMessageId, chatActionsForPoll, createReceivedHeartQueue, CHAT_REMINDER_WINDOW_MS, type ChatMessage, type ChatSend } from './pet-chat'
import type { PetMotion } from './preload'
import { AuthError, createAccountSession } from './account-session'
import { resolveAccountRole } from './roles'
import { watchTyping } from './typing'
import { createWindowsUpdater } from './updates'
import { resolveBackendConfig } from './backend-config'
import { createChatAvatarCache } from './chat-avatar-cache'

const root = join(__dirname, '..')
const BUBBLE_MIN_HEIGHT = 133
const APP_BRAND = '醒酒器桌宠'
const { displayName } = JSON.parse(readFileSync(join(root, 'assets', 'pet.json'), 'utf8')) as {
  displayName: string
}

type AccountState = { shown: string[]; reminderConfig?: ReminderConfig; chatActions?: string[] }
type State = AccountState & { position?: Point }
const safeStrings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(-12_000) : []
type DesktopNotice = Notice & { fromChat?: boolean }
type Drag = {
  start: Point
  position: Point
  lastX: number
  moved: boolean
  motion?: 'runLeft' | 'runRight'
  notice?: DesktopNotice
}

// Keep the legacy Electron userData name so existing installs retain their local data.
app.setName(`${displayName}桌宠`)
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
  let accountWindow: BrowserWindow | undefined
  let loginRequest: AbortController | undefined
  let chatUnread = false
  let trayHasUnread = false
  const session = createAccountSession(join(dataDir, 'account-session.bin'), accountChanged, origin)
  selectAccount(session.getAccount()?.id)
  let role = resolveAccountRole(root, session.getAccount())
  const updates = createWindowsUpdater({
    refreshMenu: () => { if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible()) },
    getToken: session.getToken,
    login: openAccount,
    verify: session.verify,
  })
  const receivedHearts = createReceivedHeartQueue((id) => {
    recordChatAction(id)
    playMotion('loveYou')
  }, showNext)
  const chat = createPetChat({
    origin,
    getToken: session.getToken,
    verifyAccess: session.verify,
    isOpen: () => Boolean(chatWindow?.isVisible()),
    onUnread: (unread) => {
      if (chatUnread === unread) return
      chatUnread = unread
      syncChatBadge()
    },
    onPoll: (data) => {
      if (chatWindow?.isVisible() && data.messages.length) {
        chatWindow.webContents.send('pet:chat-messages', data.messages)
      }
      for (const message of chatActionsForPoll(data)) {
        playChatAction(message, data.serverTime)
      }
      showNext()
    },
  })

  function accountChanged() {
    save()
    selectAccount(session.getAccount()?.id)
    role = resolveAccountRole(root, session.getAccount())
    reminderRequest?.abort()
    reminderRequest = undefined
    lastCheck = lastExtraCheck = Date.now()
    extraEffectiveAt = lastCheck
    waitForReminders = false
    queue.length = 0
    receivedHearts.clear()
    active = undefined
    drag = undefined
    clearTimeout(dismissTimer)
    if (!bubble.isDestroyed()) bubble.hide()
    chatWindow?.destroy()
    chat.accessChanged()
    updates.accessChanged()
    if (!pet.isDestroyed()) {
      pet.webContents.send('pet:role', role)
      syncPetVisibility(pet.isVisible())
    }
    void syncReminders(true)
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
    const expiresAt = Date.now() + CHAT_REMINDER_WINDOW_MS - (serverTime - Date.parse(message.createdAt))
    if (message.kind === 'heart') {
      receivedHearts.enqueue(message.id, expiresAt)
    } else if (message.preset && Object.hasOwn(chatPresets, message.preset)) {
      const now = new Date()
      queue.push({
        fromChat: true,
        expiresAt,
        reminder: {
          id: message.id,
          motion: message.preset,
          time: formatTime(now.getHours(), now.getMinutes()),
          title: message.senderName || '对方',
          body: `${message.senderName || '对方'} 提醒你${chatPresets[message.preset]}`,
        },
      })
    }
  }

  function playMotion(motion: PetMotion) {
    pet.webContents.send('pet:motion', motion)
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

  function showNext() {
    if (quitting || !bubbleLoaded || active || receivedHearts.isPlaying()) return
    const now = Date.now()
    for (let i = queue.length - 1; i >= 0; i--) {
      if ((queue[i].expiresAt ?? Infinity) <= now) queue.splice(i, 1)
    }
    // 隐藏时保留未过期的快捷提醒，同时不挡住本地定时提醒。
    const next = queue.findIndex((item) => !item.fromChat || pet.isVisible())
    if (next < 0) {
      if (pet.isVisible() && !drag) receivedHearts.playNext()
      return
    }
    active = queue.splice(next, 1)[0]
    placeBubble()
    bubble.webContents.send('pet:reminder', active.reminder)
    bubble.showInactive()
    bubble.moveTop() // 保持弹窗在桌宠和聊天窗口上方，不抢键盘焦点。
    if (active.fromChat) recordChatAction(active.reminder.id)
    if (drag?.moved) drag.notice = active
    else playMotion(active.reminder.motion)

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

  function openChat() {
    if (quitting) return
    if (!session.getAccount()) { openAccount(); return }
    if (chatWindow) {
      if (chatWindow.isVisible()) chatWindow.focus()
      return
    }
    const window = new BrowserWindow({
      ...windowOptions,
      width: 350,
      height: 406,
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
      chat.refresh()
    })
    window.on('closed', () => { if (chatWindow === window) chatWindow = undefined })
    void window.loadFile(join(root, 'ui', 'chat.html')).catch(() => window.destroy())
  }

  function fromWindow(event: IpcMainEvent | IpcMainInvokeEvent, window?: BrowserWindow) {
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame)
  }

  ipcMain.on('pet:account-close', (event) => {
    if (fromWindow(event, accountWindow)) accountWindow?.close()
  })
  ipcMain.handle('pet:login', async (event, username: unknown, password: unknown) => {
    if (!fromWindow(event, accountWindow) || loginRequest || typeof username !== 'string' ||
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

  const invalidChatRequest = { ok: false, message: '无效的桌宠消息请求' } as const
  ipcMain.on('pet:chat-open', (event) => {
    if (fromWindow(event, pet)) openChat()
  })
  ipcMain.on('pet:chat-close', (event) => {
    if (fromWindow(event, chatWindow)) chatWindow?.close()
  })
  ipcMain.handle('pet:chat-history', (event, before: unknown) =>
    fromWindow(event, chatWindow) && (before === undefined || isChatMessageId(before))
      ? chat.history(before) : invalidChatRequest)
  ipcMain.handle('pet:chat-avatar', async (event, side: unknown) => {
    if (!fromWindow(event, chatWindow) || (side !== 'admin' && side !== 'pet')) return
    const account = session.getAccount()
    if (!account) return
    const url = chat.avatar(side)
    const image = await avatars.get(account.id, side, url)
    if (fromWindow(event, chatWindow) && session.getAccount()?.id === account.id && chat.avatar(side) === url) {
      return image
    }
  })
  ipcMain.handle('pet:chat-read', (event, id: unknown) =>
    fromWindow(event, chatWindow) && chatWindow?.isFocused() && isChatMessageId(id) ? chat.read(id) : invalidChatRequest)
  ipcMain.handle('pet:chat-send', async (event, value: Partial<ChatSend> | null) => {
    const fromPet = fromWindow(event, pet)
    if ((!fromPet && !fromWindow(event, chatWindow)) || !value || typeof value.clientId !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(value.clientId) ||
      !(value.kind === 'heart' || (!fromPet && ((value.kind === 'text' && typeof value.text === 'string' &&
        value.text.trim().length > 0 && value.text.length <= 500) ||
        (value.kind === 'reminder' && typeof value.preset === 'string' && Object.hasOwn(chatPresets, value.preset)))))) return invalidChatRequest
    if (!session.getToken()) {
      openAccount()
      return { ok: false, message: '请先登录桌宠账号。' }
    }
    const token = session.getToken()
    const result = await chat.send({ clientId: value.clientId, kind: value.kind, text: value.text, preset: value.preset })
    if (fromPet && !result.ok && token === session.getToken() && !quitting && !pet.isDestroyed()) {
      void dialog.showMessageBox(pet, { type: 'warning', title: '发送爱心', message: result.message }).catch(() => {})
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
        click: openChat,
      },
      { type: 'separator' },
      account ? { label: '账号 · ' + (account.nickname || account.username), submenu: [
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
  pet.webContents.on('did-finish-load', () => {
    pet.webContents.send('pet:role', role)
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
      if (notice && notice === active) playMotion(notice.reminder.motion)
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
    receivedHearts.clear()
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
