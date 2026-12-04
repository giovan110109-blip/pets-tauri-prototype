const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { EventEmitter } = require('node:events')
const { join } = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

test('ordinary chat open always sends directory, retaining explicitly requested modes', () => {
  const source = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true)
  let fn
  const find = node => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'openChat') fn = node
    else ts.forEachChild(node, find)
  }
  find(ast)
  const views = []
  class BrowserWindow extends EventEmitter {
    constructor() {
      super()
      this.loading = true
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, value) => { if (channel === 'pet:chat-mode') views.push(value) },
        isLoadingMainFrame: () => this.loading,
        setWindowOpenHandler() {},
      })
    }
    loadFile() { return Promise.resolve() }
    isVisible() { return true }
    focus() {}
    finish() { this.loading = false; this.webContents.emit('did-finish-load') }
  }
  const context = vm.createContext({
    BrowserWindow, join, root: '/fixture', quitting: false, windowOptions: {},
    lockLocalNavigation: require('../build/window-navigation').lockLocalNavigation,
    session: { getAccount: () => ({ id: 'test' }) },
    screen: { getDisplayMatching: () => ({ workArea: { width: 1000, height: 1000 } }) },
    pet: { getBounds() {} }, configureMacOverlay() {}, placeChat() {},
    chatCache: { get: () => ({ view: 'pet-friends:cached' }) },
    chatWindow: undefined, chatMode: undefined,
  })
  vm.runInContext(ts.transpileModule(fn.getText(ast), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText, context)
  context.openChat()
  context.chatWindow.finish()
  context.openChat('contacts')
  context.openChat()
  context.chatWindow.emit('closed')
  context.openChat('heart')
  context.openChat()
  context.chatWindow.finish()
  assert.deepEqual(views, ['directory', 'contacts', 'directory', 'directory'])
})
