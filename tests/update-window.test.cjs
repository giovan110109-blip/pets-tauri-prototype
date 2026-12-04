const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

test('update prompt is a visible, recoverable window and downloads only after its own confirmation', async () => {
  const ipcMain = new EventEmitter()
  const windows = []
  const revealed = []
  let automaticCheck
  let downloads = 0
  let token = 'session'
  const anchor = { x: 1900, y: 300, width: 136, height: 216 }
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.actions = []
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {},
        send: (channel, message) => { this.channel = channel; this.message = message },
      })
      windows.push(this)
    }
    loadFile(file) { this.file = file; return Promise.resolve() }
    isDestroyed() { return Boolean(this.destroyed) }
    destroy() { this.destroyed = true; this.emit('closed') }
    isMinimized() { return Boolean(this.minimized) }
    restore() { this.actions.push('restore'); this.minimized = false }
    showInactive() { this.actions.push('showInactive') }
    show() { this.actions.push('show') }
    focus() { this.actions.push('focus') }
    moveTop() { this.actions.push('moveTop') }
    event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
  }
  const deps = {
    electron: {
      app: { isPackaged: true, getVersion: () => '0.2.8', getPath: () => '/downloads' },
      BrowserWindow: Window, ipcMain, shell: { showItemInFolder: (file) => revealed.push(file) },
      screen: { getDisplayMatching: (rect) => { assert.equal(rect, anchor); return { workArea: { x: 1920, y: 0, width: 800, height: 600 } } } },
    },
    './manual-update': {
      fetchManualRelease: async () => ({ version: '0.2.9', notes: '修复窗口' }),
      isNewerRelease: () => true, UpdateHttpError: class extends Error {},
      downloadManualRelease: async () => { downloads++; return __filename },
    },
  }
  function load(name) {
    if (name in deps) return deps[name]
    if (!name.startsWith('.')) return require(name)
    const file = path.join(__dirname, '..', 'src', name + '.ts')
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const module = { exports: {} }
    vm.runInNewContext(code, {
      module, exports: module.exports, require: load, __dirname: path.dirname(file), AbortController, console,
      process: { platform: 'win32', arch: 'x64' },
      setTimeout: (fn) => { automaticCheck = fn; return { unref() {} } },
      setInterval: () => ({ unref() {} }), clearTimeout() {}, clearInterval() {},
    })
    return module.exports
  }
  const { createWindowsUpdater } = load('./updates')
  const updater = createWindowsUpdater({ refreshMenu() {}, getToken: () => token, login() {}, verify: async () => {}, anchor: () => anchor })
  const flush = () => new Promise((resolve) => setImmediate(resolve))

  automaticCheck()
  await flush()
  const first = windows[0]
  assert.deepEqual(first.actions, ['showInactive'], 'automatic prompt is visible without stealing focus')
  assert.equal(first.options.skipTaskbar, false)
  assert.equal(first.options.alwaysOnTop, true)
  assert.equal(first.options.x, 2129)
  assert.match(first.file, /update-prompt\.html$/)
  assert.match(first.message.message, /0\.2\.9/)
  assert.equal(first.channel, 'pet:update-prompt')
  assert.equal(updater.menu().label, '有可用更新…')
  first.minimized = true
  updater.menu().click()
  assert.deepEqual(first.actions, ['showInactive', 'restore', 'show', 'moveTop', 'focus'])
  assert.equal(windows.length, 1, 'reopen must not create a second prompt')

  ipcMain.emit('pet:update-prompt-choice', { sender: first.webContents, senderFrame: {} }, true)
  assert.equal(downloads, 0)
  ipcMain.emit('pet:update-prompt-choice', first.event(), false)
  await flush()
  assert.equal(downloads, 0)
  assert.equal(updater.menu().label, '检查更新…')

  updater.menu().click()
  await flush()
  const second = windows[1]
  assert.deepEqual(second.actions, ['show', 'moveTop', 'focus'])
  assert.equal(downloads, 0)
  ipcMain.emit('pet:update-prompt-choice', first.event(), true)
  ipcMain.emit('pet:update-prompt-choice', second.event(), true)
  ipcMain.emit('pet:update-prompt-choice', second.event(), true)
  await flush()
  assert.equal(downloads, 1)
  assert.deepEqual(revealed, [__filename])

  token = 'another-session'
  updater.accessChanged()
  await flush()
  assert.equal(windows.length, 3)
  token = undefined
  updater.accessChanged()
  await flush()
  assert.equal(windows[2].isDestroyed(), true)
  assert.equal(downloads, 1, 'logout never approves a pending download')
  updater.dispose()
  assert.equal(ipcMain.listenerCount('pet:update-prompt-choice'), 0)
})

test('Mac update requires download consent and shows a separate Finder confirmation', async () => {
  const prompts = []
  const revealed = []
  let downloadCount = 0
  const file = path.join(__dirname, 'update-window.test.cjs')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'updates.ts'), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const deps = {
    electron: { app: { isPackaged: true, getVersion: () => '0.3.0', getPath: () => '/downloads' },
      shell: { showItemInFolder: (path) => revealed.push(path) } },
    './manual-update': {
      fetchManualRelease: async (_token, _signal, platform) => {
        assert.equal(platform, 'macos'); return { version: '0.3.1' }
      },
      isNewerRelease: () => true, UpdateHttpError: class extends Error {},
      downloadManualRelease: async (_release, _token, _downloads, _signal, _progress, _marker, platform) => {
        assert.equal(platform, 'macos'); downloadCount++; return file
      },
    },
    './update-window': { createUpdateWindow: () => ({
      show: (options) => new Promise(resolve => prompts.push({ options, resolve })), dispose() {},
    }) },
  }
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => deps[id] ?? require(id),
    AbortController, console, process: { platform: 'darwin', arch: 'arm64' },
    setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), clearTimeout() {}, clearInterval() {},
  })
  const updater = module.exports.createWindowsUpdater({ refreshMenu() {}, getToken: () => 'session', anchor() {} })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  updater.menu().click()
  await flush()
  assert.equal(downloadCount, 0)
  prompts[0].resolve(true)
  await flush()
  assert.equal(downloadCount, 1)
  assert.equal(prompts[1].options.title, '安装包已下载')
  assert.equal(prompts[1].options.confirmLabel, '在 Finder 中查看')
  assert.deepEqual(revealed, [])
  prompts[1].resolve(true)
  await flush()
  assert.deepEqual(revealed, [file])
  updater.dispose()
})
