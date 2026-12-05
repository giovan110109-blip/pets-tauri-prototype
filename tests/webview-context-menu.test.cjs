const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const root = path.join(__dirname, '../tauri-prototype')
const policy = fs.readFileSync(path.join(root, 'webview-context-menu.js'), 'utf8')
const bridge = fs.readFileSync(path.join(root, 'pet-prototype-bridge.js'), 'utf8')

test('global WebView policy cancels the default without stopping the pet menu', () => {
  const calls = []
  const canvas = new EventTarget()
  const window = new EventTarget()
  window.__TAURI__ = {
    core: { invoke: async name => calls.push(name) },
    event: { listen: async () => {} },
  }
  const context = vm.createContext({ window, document: { querySelector: () => canvas }, console })
  vm.runInContext(policy, context)
  vm.runInContext(bridge, context)
  const ordinaryClick = new Event('contextmenu', { bubbles: true, cancelable: true })
  assert.equal(window.dispatchEvent(ordinaryClick), false)
  assert.deepEqual(calls, [])

  // Model the DOM path: global capture first, then target if propagation remains.
  const petClick = new Event('contextmenu', { bubbles: true, cancelable: true })
  window.dispatchEvent(petClick)
  assert.equal(petClick.defaultPrevented, true)
  assert.equal(petClick.cancelBubble, false)
  canvas.dispatchEvent(petClick)
  assert.deepEqual(calls, ['pet_context_menu'])
})
