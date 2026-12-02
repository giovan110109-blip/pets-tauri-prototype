import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app, BrowserWindow, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray,
  type MenuItemConstructorOptions, type Point, type Rectangle,
} from 'electron'
import { ACTIVITY_REMINDERS, formatTime, getDueReminders, REMINDERS, type Reminder } from './schedule'
import type { PetMotion } from './preload'
import { watchTyping } from './typing'
import { createWindowsUpdater } from './updates'

const root = join(__dirname, '..')
const { displayName } = JSON.parse(readFileSync(join(root, 'assets', 'pet.json'), 'utf8')) as {
  displayName: string
}

type Notice = { reminder: Reminder; key?: string }
type State = { position?: Point; shown: string[] }
type Drag = {
  start: Point
  position: Point
  lastX: number
  moved: boolean
  motion?: 'runLeft' | 'runRight'
  notice?: Notice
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
  const bubble = new BrowserWindow({ ...windowOptions, width: 290, height: 133 })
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

  const tray = new Tray(icon.resize({ height: process.platform === 'darwin' ? 18 : 24 }))
  tray.setToolTip(displayName)

  const queue: Notice[] = []
  let active: Notice | undefined
  let bubbleLoaded = false
  let quitting = false
  let typing = false
  let drag: Drag | undefined
  let dismissTimer: ReturnType<typeof setTimeout> | undefined
  const updates = createWindowsUpdater({
    refreshMenu: () => { if (!pet.isDestroyed()) syncPetVisibility(pet.isVisible()) },
    saveBeforeInstall: () => {
      const { x, y } = pet.getBounds()
      state.position = { x, y }
      return save()
    },
    allowWindowClose: () => { quitting = true },
  })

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
    if (!bubbleLoaded || active || queue.length === 0) return
    active = queue.shift()!
    placeBubble()
    bubble.webContents.send('pet:reminder', active.reminder)
    bubble.showInactive()
    if (drag?.moved) drag.notice = active
    else playMotion(active.reminder.id)

    if (active.key) {
      state.shown = [...state.shown, active.key].slice(-64)
      save()
    }
    dismissTimer = setTimeout(dismiss, 30_000)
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

  function contextMenu(visible = pet.isVisible()) {
    const template: MenuItemConstructorOptions[] = [
      {
        label: visible ? '隐藏小眼镜' : '显示小眼镜',
        click: () => {
          if (pet.isVisible()) pet.hide()
          else pet.showInactive()
        },
      },
      {
        label: '定时提醒 · 试提醒',
        submenu: [
          ...REMINDERS.map((reminder) => ({
            label: `${reminder.time}  ${reminder.title}`,
            click: () => preview(reminder),
          })),
          { type: 'separator' },
          ...ACTIVITY_REMINDERS.map((reminder) => ({
            label: reminder.title,
            click: () => {
              const now = new Date()
              preview({ ...reminder, time: formatTime(now.getHours(), now.getMinutes()) })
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

  function preview(reminder: Reminder) {
    if (active || queue.length > 0) return
    queue.push({ reminder })
    showNext()
  }

  function syncPetVisibility(visible: boolean) {
    tray.setContextMenu(contextMenu(visible))
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:visibility', visible)
  }

  const stopWatchingTyping = watchTyping(pet, (active) => {
    typing = active
    if (!pet.webContents.isDestroyed()) pet.webContents.send('pet:typing', typing)
  })
  syncPetVisibility(pet.isVisible())
  pet.on('show', () => syncPetVisibility(true))
  pet.on('hide', () => syncPetVisibility(false))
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
      if (notice && notice === active) playMotion(notice.reminder.id)
    }
  })
  const adjustPosition = () => {
    placePet(pet.getBounds())
    if (active) placeBubble()
  }
  screen.on('display-removed', adjustPosition)
  screen.on('display-metrics-changed', adjustPosition)

  let lastCheck = Date.now()
  function checkReminders() {
    const now = Date.now()
    const pendingKeys = [...state.shown, ...queue.flatMap((item) => item.key ? [item.key] : [])]
    queue.push(...getDueReminders(now, lastCheck, pendingKeys))
    lastCheck = now
    showNext()
  }

  const timer = setInterval(checkReminders, 5_000)
  powerMonitor.on('resume', checkReminders)
  // 系统手动改钟后立即检查。周期检查也覆盖时区变化及错过的事件。
  if (process.platform === 'win32') pet.hookWindowMessage(0x001e, checkReminders)
  checkReminders()
  app.on('before-quit', () => {
    quitting = true
    updates?.dispose()
    stopWatchingTyping()
    clearInterval(timer)
    clearTimeout(dismissTimer)
  })
}

function fit(bounds: Rectangle, area: Rectangle): Point {
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)),
  }
}
