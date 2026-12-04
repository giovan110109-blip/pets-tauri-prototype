import { join } from 'node:path'
import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type Rectangle } from 'electron'

export type UpdatePrompt = {
  title: string
  message: string
  detail?: string
  notes?: string
  confirmLabel?: string
  type: 'question' | 'info' | 'warning'
}

export function createUpdateWindow(anchor: () => Rectangle | undefined) {
  let active: {
    window: BrowserWindow
    wantsFocus: boolean
    loaded: boolean
    question: boolean
    finish: (approved: boolean) => void
  } | undefined

  const choose = (event: IpcMainEvent, approved: unknown) => {
    if (!active || !active.loaded || typeof approved !== 'boolean' ||
        active.window.webContents !== event.sender || active.window.webContents.mainFrame !== event.senderFrame) return
    active.finish(approved && active.question)
  }
  ipcMain.on('pet:update-prompt-choice', choose)

  function focus() {
    if (!active || active.window.isDestroyed()) return
    active.wantsFocus = true
    if (!active.loaded) return
    const window = active.window
    if (window.isMinimized()) window.restore()
    window.show()
    window.moveTop()
    window.focus()
  }

  return {
    show(prompt: UpdatePrompt, focusNow: boolean) {
      active?.finish(false)
      const bounds = anchor()
      const area = (bounds ? screen.getDisplayMatching(bounds) : screen.getPrimaryDisplay()).workArea
      const width = Math.min(382, area.width)
      const height = Math.min(prompt.notes ? 326 : 258, area.height)
      const window = new BrowserWindow({
        x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2),
        width, height, show: false, frame: false, transparent: false, resizable: false, maximizable: false,
        fullscreenable: false, skipTaskbar: false, alwaysOnTop: true, backgroundColor: '#fffcf8',
        title: '醒酒器桌宠更新', icon: join(__dirname, '..', 'assets', 'icon.png'),
        webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
      })
      window.webContents.on('will-navigate', (event) => event.preventDefault())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      return new Promise<boolean>((resolve) => {
        const entry = {
          window, wantsFocus: focusNow, loaded: false, question: prompt.type === 'question',
          finish(approved: boolean) {
            if (active !== entry) return
            active = undefined
            if (!window.isDestroyed()) window.destroy()
            resolve(approved)
          },
        }
        active = entry
        window.once('closed', () => entry.finish(false))
        window.webContents.once('render-process-gone', () => entry.finish(false))
        void window.loadFile(join(__dirname, '..', 'ui', 'update-prompt.html')).then(() => {
          if (active !== entry || window.isDestroyed()) return
          window.webContents.send('pet:update-prompt', prompt)
          entry.loaded = true
          if (entry.wantsFocus) focus()
          else window.showInactive()
        }).catch(() => entry.finish(false))
      })
    },
    focus,
    close() { active?.finish(false) },
    dispose() {
      ipcMain.removeListener('pet:update-prompt-choice', choose)
      active?.finish(false)
    },
  }
}
