import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type Point, type Rectangle,
} from 'electron'
import { ACTIVITY_REMINDERS, formatTime, getDueReminders, REMINDERS, type Notice, type Reminder } from './schedule'
import { fetchReminderConfig, readReminderConfig, type ReminderConfig } from './reminder-config'
import { chatPresets, createPetChat, isChatMessageId, type ChatMessage, type ChatSend } from './pet-chat'
import type { PetMotion } from './preload'
import { watchTyping } from './typing'
import { createWindowsUpdater } from './updates'

const root = join(__dirname, '..')
const BUBBLE_MIN_HEIGHT = 133
const { displayName } = JSON.parse(readFileSync(join(root, 'assets', 'pet.json'), 'utf8')) as {
  displayName: string
}

type State = { position?: Point; shown: string[]; reminderConfig?: ReminderConfig; chatActions?: string[] }
type DesktopNotice = Notice & { fromChat?: boolean }
type Drag = {
  start: Point
  position: Point
  lastX: number
  moved: boolean
  motion?: 'runLeft' | 'runRight'
  notice?: DesktopNotice
}

app.setName(`${displayName}桌宠`)
const startFromTerminal = !app.isPackaged && process.env.npm_lifecycle_event === 'start'
if (!app.requestSingleInstanceLock()) {
  if (startFromTerminal) {
    console.log(`${displayName}已在运行，正在显示现有窗口。要加载最新代码，请退出桌宠后重新执行 npm start。`)
  }
  app.quit()
} else {
  app.whenReady().then(start).catch((error: unknown) => {
    console.error(error)
    app.quit()
  })
}

function start() {
  app.dock?.hide()
  app.setAppUserModelId('com.giovan.glasses-pet')

  const dataDir = app.getPath('userData')
  const stateFile = join(dataDir, 'state.json')
  const state: State = { shown: [] }
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<State> | null
    if (saved?.position && Number.isInteger(saved.position.x) && Number.isInteger(saved.position.y)) {
      state.position = saved.position
    }
    if (Array.isArray(saved?.shown)) state.shown = saved.shown.filter((key) => typeof key === 'string')
    if (Array.isArray(saved?.chatActions)) state.chatActions = saved.chatActions.filter(isChatMessageId)
    state.reminderConfig = readReminderConfig(saved?.reminderConfig)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(error)
  }

  function save() {
    try {
      mkdirSync(dataDir, { recursive: true })
      const temporary = `${stateFile}.tmp`
      writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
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
  const bubble = new BrowserWindow({ ...windowOptions, width: 290, height: BUBBLE_MIN_HEIGHT })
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
  tray.setToolTip(displayName)

  const queue: DesktopNotice[] = []
  let active: DesktopNotice | undefined
  let bubbleLoaded = false
  let quitting = false
  let typing = false
  let drag: Drag | undefined
  let dismissTimer: ReturnType<typeof setTimeout> | undefined
  let chatWindow: BrowserWindow | undefined
  let chatUnread = false
  let trayHasUnread = false
  const updates = createWindowsUpdater({
    refreshMenu: () => { if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible()) },
    accessChanged: () => {
      reminderRequest?.abort()
      reminderRequest = undefined
      applyReminderConfig(undefined)
      void syncReminders(true)
      chatWindow?.close()
      chat.accessChanged()
    },
  })
  if (!updates.getAccessToken()) state.reminderConfig = undefined
  const chat = createPetChat({
    getToken: updates.getAccessToken,
    isOpen: () => Boolean(chatWindow?.isVisible()),
    onUnread: (unread) => {
      if (chatUnread === unread) return
      chatUnread = unread
      syncChatBadge()
    },
    onPoll: (data, live) => {
      if (chatWindow?.isVisible() && data.messages.length) {
        chatWindow.webContents.send('pet:chat-messages', data.messages)
      }
      if (!live || !pet.isVisible()) return
      for (const message of data.messages) {
        const sentAt = Date.parse(message.createdAt)
        if (message.kind === 'text' || message.sender !== 'admin' ||
          !Number.isFinite(sentAt) || data.serverTime - sentAt > 120_000) continue
        playChatAction(message)
      }
    },
    onDelivered: (ids) => {
      const seen = state.chatActions ?? []
      const pending = seen.filter((id) => !ids.includes(id))
      if (pending.length !== seen.length) {
        state.chatActions = pending
        save()
      }
    },
  })

  function syncChatBadge() {
    if (quitting || pet.isDestroyed()) return
    const visible = pet.isVisible()
    const trayUnread = !visible && chatUnread
    if (trayUnread !== trayHasUnread) {
      trayHasUnread = trayUnread
      tray.setImage(trayUnread ? trayUnreadIcon : trayIcon)
      tray.setToolTip(trayUnread ? displayName + ' · 有未读消息' : displayName)
    }
    pet.webContents.send('pet:chat-unread', visible && chatUnread)
  }

  function playChatAction(message: ChatMessage) {
    if (message.kind === 'heart' && (active || drag)) return
    if (message.kind === 'reminder' && (!message.preset || !Object.hasOwn(chatPresets, message.preset))) return
    const seen = state.chatActions ?? []
    if (seen.includes(message.id)) return
    // 在播放前记录，避免确认请求断开或进程重启时重复播放。
    state.chatActions = [...seen, message.id]
    if (!save()) {
      state.chatActions = seen
      return
    }
    if (message.kind === 'heart') {
      playMotion('loveYou')
    } else if (message.preset) {
      const now = new Date()
      queue.push({
        fromChat: true,
        expiresAt: Date.now() + 120_000,
        reminder: {
          id: message.id,
          motion: message.preset,
          time: formatTime(now.getHours(), now.getMinutes()),
          title: message.senderName || '对方',
          body: `${message.senderName || '对方'} 提醒你${chatPresets[message.preset]}`,
        },
      })
      showNext()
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
    if (!bubbleLoaded || active) return
    while (queue[0] && ((queue[0].expiresAt ?? Infinity) <= Date.now() || (queue[0].fromChat && !pet.isVisible()))) queue.shift()
    active = queue.shift()
    if (!active) return
    placeBubble()
    bubble.webContents.send('pet:reminder', active.reminder)
    bubble.showInactive()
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
    dismissTimer = setTimeout(dismiss, active.fromChat ? 6_000 : 30_000)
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
    if (chatWindow) {
      if (chatWindow.isVisible()) chatWindow.focus()
      return
    }
    const window = new BrowserWindow({
      ...windowOptions,
      width: 350,
      height: 406,
      transparent: false,
      hasShadow: true,
      backgroundColor: '#fffcf7',
    })
    chatWindow = window
    placeChat(window)
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => {
      window.show()
      chat.refresh()
    })
    window.on('closed', () => { chatWindow = undefined })
    void window.loadFile(join(root, 'ui', 'chat.html')).catch(() => window.destroy())
  }

  function fromWindow(event: IpcMainEvent | IpcMainInvokeEvent, window?: BrowserWindow) {
    return Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame)
  }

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
  ipcMain.handle('pet:chat-read', (event, id: unknown) =>
    fromWindow(event, chatWindow) && isChatMessageId(id) ? chat.read(id) : invalidChatRequest)
  ipcMain.handle('pet:chat-send', async (event, value: Partial<ChatSend> | null) => {
    const fromPet = fromWindow(event, pet)
    if ((!fromPet && !fromWindow(event, chatWindow)) || !value || typeof value.clientId !== 'string' ||
      !(value.kind === 'heart' || (!fromPet && value.kind === 'text' && typeof value.text === 'string' &&
        value.text.trim().length > 0 && value.text.length <= 500))) return invalidChatRequest
    const result = await chat.send({ clientId: value.clientId, kind: value.kind, text: value.text })
    if (fromPet && !result.ok && !quitting && !pet.isDestroyed()) {
      void dialog.showMessageBox(pet, { type: 'warning', title: '发送爱心', message: result.message }).catch(() => {})
    }
    return result
  })

  function contextMenu(visible = pet.isVisible()) {
    const rules = state.reminderConfig?.revision ? state.reminderConfig.rules : ACTIVITY_REMINDERS
    const extraReminders = rules.filter((rule) => !('enabled' in rule) || rule.enabled)
    const template: MenuItemConstructorOptions[] = [
      {
        label: visible ? '隐藏小眼镜' : '显示小眼镜',
        click: () => {
          if (pet.isVisible()) pet.hide()
          else pet.showInactive()
        },
      },
      {
        label: '桌宠聊天',
        click: openChat,
      },
      {
        label: '定时提醒 · 试提醒',
        submenu: [
          ...REMINDERS.map((reminder) => ({
            label: `${reminder.time}  ${reminder.title}`,
            click: () => preview(reminder),
          })),
          ...(extraReminders.length ? [{ type: 'separator' as const }] : []),
          ...extraReminders.map((reminder) => ({
            label: reminder.title,
            click: () => {
              const now = new Date()
              preview({ ...reminder, time: formatTime(now.getHours(), now.getMinutes()) }, true)
            },
          })),
        ],
      },
      { type: 'separator' },
      ...(updates ? [updates.menu()] : []),
      { label: '退出', click: () => app.quit() },
    ]
    return Menu.buildFromTemplate(template)
  }

  function preview(reminder: Reminder, extra = false) {
    if (active || queue.length > 0) return
    queue.push({ reminder, extra })
    showNext()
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
  pet.on('show', () => syncPetVisibility(true))
  pet.on('hide', () => {
    chatWindow?.close()
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].fromChat) queue.splice(index, 1)
    }
    if (active?.fromChat) dismiss()
    syncPetVisibility(false)
  })
  // Chromium 的页面可见性可能受遮挡和后台节流影响，动画以桌宠窗口自身为准。
  pet.webContents.on('did-finish-load', () => {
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
      if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible())
    }
  }

  async function syncReminders(wait = false) {
    const token = updates?.getAccessToken()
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
      const config = await fetchReminderConfig(token, request.signal)
      if (!quitting && reminderRequest === request) applyReminderConfig(config)
    } catch {
      // 临时断网或异常响应时继续使用上次成功同步的配置。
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
      rules: state.reminderConfig?.revision ? state.reminderConfig.rules : null,
      lastCheck: lastExtraCheck,
      effectiveAt: extraEffectiveAt,
    }
    queue.push(...getDueReminders(now, lastCheck, pendingKeys, extras))
    lastCheck = now
    if (extras) lastExtraCheck = now
    showNext()
  }

  const timer = setInterval(checkReminders, 5_000)
  const reminderSyncTimer = setInterval(() => void syncReminders(), 60_000)
  powerMonitor.on('suspend', chat.pause)
  powerMonitor.on('resume', () => {
    void syncReminders(true)
    chat.resume()
  })
  // 系统手动改钟后立即检查。周期检查也覆盖时区变化及错过的事件。
  if (process.platform === 'win32') pet.hookWindowMessage(0x001e, checkReminders)
  void syncReminders(true)
  chat.resume()
  app.on('before-quit', () => {
    quitting = true
    if (!pet.isDestroyed()) {
      const { x, y } = pet.getBounds()
      state.position = { x, y }
      save()
    }
    updates?.dispose()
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
