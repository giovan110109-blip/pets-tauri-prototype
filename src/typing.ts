import type { BrowserWindow } from 'electron'

const pressesToStart = 3
const startWindow = 1_000
const stopDelay = 2_000

export function watchTyping(window: BrowserWindow, onChange: (typing: boolean) => void) {
  let typing = false
  let recentPresses: number[] = []
  let stopTimer: ReturnType<typeof setTimeout> | undefined

  function recordPresses(count = 1) {
    if (!typing) {
      const now = performance.now()
      recentPresses = recentPresses.filter((time) => now - time <= startWindow)
      for (let i = 0; i < Math.min(count, pressesToStart); i++) recentPresses.push(now)
      if (recentPresses.length < pressesToStart) return
      recentPresses = []
      typing = true
      onChange(true)
    }

    clearTimeout(stopTimer)
    stopTimer = setTimeout(() => {
      typing = false
      onChange(false)
    }, stopDelay)
  }

  let stopWatching: (() => void) | undefined
  try {
    if (process.platform === 'darwin') stopWatching = watchMacKeyboard(recordPresses)
    if (process.platform === 'win32') stopWatching = watchWindowsKeyboard(window, recordPresses)
  } catch (error) {
    console.error('无法检测键盘活动', error)
  }

  return () => {
    stopWatching?.()
    clearTimeout(stopTimer)
  }
}

function watchMacKeyboard(recordPresses: (count: number) => void) {
  const koffi: typeof import('koffi') = require('koffi')
  const quartz = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
  const counter = quartz.func('uint32_t CGEventSourceCounterForEventType(int32_t state, uint32_t event)')
  const hidSystemState = 1
  const keyDown = 10
  let previous = counter(hidSystemState, keyDown)
  const timer = setInterval(() => {
    // 系统直接提供按键次数，不需要读取按键事件。
    const current = counter(hidSystemState, keyDown)
    const count = current - previous
    previous = current
    if (count > 0) recordPresses(count)
  }, 150)
  return () => clearInterval(timer)
}

function watchWindowsKeyboard(window: BrowserWindow, recordPress: () => void) {
  const koffi: typeof import('koffi') = require('koffi')
  const user32 = koffi.load('user32.dll')
  const device = koffi.struct({ usagePage: 'uint16_t', usage: 'uint16_t', flags: 'uint32_t', window: 'uintptr_t' })
  const register = user32.func('__stdcall', 'RegisterRawInputDevices', 'int', [koffi.pointer(device), 'uint32_t', 'uint32_t'])
  const getData = user32.func('uint32_t __stdcall GetRawInputData(uintptr_t input, uint32_t command, void *data, uint32_t *size, uint32_t headerSize)')

  const wmInput = 0x00ff
  const ridevInputSink = 0x0100
  const ridevRemove = 0x0001
  const ridInput = 0x10000003
  const rimTypeKeyboard = 1
  const riKeyBreak = 1
  const keyboard = { usagePage: 1, usage: 6 }
  const windowHandle = window.getNativeWindowHandle()
  const readHandle = (buffer: Buffer) => windowHandle.length === 8 ? buffer.readBigUInt64LE() : buffer.readUInt32LE()
  const headerSize = 8 + windowHandle.length * 2  // RAWINPUTHEADER
  const packet = Buffer.alloc(headerSize + 16)  // RAWINPUTHEADER + RAWKEYBOARD
  const size = Buffer.alloc(4)

  if (!register({ ...keyboard, flags: ridevInputSink, window: readHandle(windowHandle) }, 1, koffi.sizeof(device))) {
    throw new Error('RegisterRawInputDevices 失败')
  }

  window.hookWindowMessage(wmInput, (_wParam, lParam) => {
    size.writeUInt32LE(packet.length)
    const length = getData(readHandle(lParam), ridInput, packet, size, headerSize)
    const pressed = length === packet.length && packet.readUInt32LE() === rimTypeKeyboard
      && (packet.readUInt16LE(headerSize + 2) & riKeyBreak) === 0
    packet.fill(0)
    if (pressed) recordPress()
  })

  return () => {
    window.unhookWindowMessage(wmInput)
    register({ ...keyboard, flags: ridevRemove, window: 0 }, 1, koffi.sizeof(device))
  }
}
