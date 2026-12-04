const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { lockLocalNavigation } = require('../build/window-navigation')

test('local windows deny renderer navigation and new windows without changing other events', () => {
  const contents = new EventEmitter()
  let open
  contents.setWindowOpenHandler = handler => { open = handler }
  let ready = 0, stopped = 0
  contents.on('did-finish-load', () => ready++)
  lockLocalNavigation(contents)
  contents.emit('will-navigate', { preventDefault: () => stopped++ }, 'https://example.invalid/')
  contents.emit('did-finish-load')
  assert.deepEqual(open({url:'https://example.invalid/'}), { action:'deny' })
  assert.equal(stopped, 1)
  assert.equal(ready, 1)
})
