const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

test('a cursor-only private heart wakes the desktop after another device already acknowledged delivery', { timeout: 4000 }, async (t) => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'pet-chat.ts'), 'utf8')
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  const active = 'pet-friends:allowed'
  const blocked = 'pet-friends:blocked'
  const group = 'pet-group:' + 'f'.repeat(24)
  const now = Date.now()
  const make = (digit, extras) => ({
    id: digit.repeat(24), sender: 'admin', kind: 'heart', conversationId: active,
    createdAt: new Date(now).toISOString(), ...extras,
  })
  const recentOnly = make('b')
  const writable = make('c')
  const notWritable = make('d', { conversationId: blocked })
  const ownOutgoing = make('e', { sender: 'pet' })
  const expired = make('f', { createdAt: new Date(now - 130_000).toISOString() })
  const inGroup = make('a', { conversationId: group })
  const after = []
  const polls = []
  let signal
  let tick = 0
  let finish
  const finished = new Promise((resolve) => { finish = resolve })
  const json = (data) => Response.json({ success: true, data })
  const fetch = async (url) => {
    const request = new URL(url)
    if (request.pathname === '/api/pets/friends') return json({
      code: '', requests: [], groups: [], pushVersion: 1,
      friendships: [active, blocked, group].map((conversationId) => ({
        conversationId, canSend: conversationId !== blocked, peer: { avatar: '' },
      })),
    })
    assert.equal(request.pathname, '/api/pets/chat/poll')
    assert.equal(request.searchParams.get('sync'), '1')
    after.push(request.searchParams.get('after'))
    const first = ++tick === 1
    return json({
      messages: [], unread: false, serverTime: now, more: false,
      // The old recent-actions lane still works on the cursor-reset response.
      recentHearts: first ? [recentOnly] : [],
      sync: { cursor: first ? 8 : 9, reset: first, more: false,
        messages: [writable, notWritable, ownOutgoing, expired, inGroup] },
    })
  }
  vm.runInNewContext(code, {
    module, exports: module.exports, fetch, WebSocket: class {}, URL, URLSearchParams,
    AbortController, AbortSignal, setTimeout, clearTimeout,
    require: (id) => id === './quick-reminder-defaults' ? require('../build/quick-reminder-defaults')
      : id === './backend-config' ? { PRODUCTION_ORIGIN: 'https://fixture.invalid' }
      : { createPetChatPush: (options) => {
        signal = options
        return { ready: true, start() {}, stop() {} }
      } },
  })
  const { createPetChat, chatActionsForPoll } = module.exports
  const chat = createPetChat({
    getToken: () => 'fixture', verifyAccess: async () => {}, isOpen: () => false, onUnread() {},
    onPoll(data) {
      polls.push(Array.from(chatActionsForPoll(data), (item) => item.id))
      if (polls.length === 1) signal.onChange(9)
      else finish()
    },
  })
  t.after(() => chat.pause())
  chat.resume()
  await finished
  assert.deepEqual(after, [null, '8'])
  assert.deepEqual(polls, [[recentOnly.id], [writable.id]])
})
