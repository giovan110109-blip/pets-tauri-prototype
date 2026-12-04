const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

test('sleep and established WebSocket disconnect recover cursor/unread without replaying old actions', { timeout: 4000 }, async (t) => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/pet-chat.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const now = Date.now()
  const conversationId = 'pet-friends:recovery'
  const item = (digit, kind, ms) => ({ id: digit.repeat(24), sender: 'admin', kind, conversationId, createdAt: new Date(now + ms).toISOString() })
  const initial = item('a', 'heart', -100)
  const slept = item('b', 'heart', 50)
  const text = { ...item('c', 'text', 90), text: '增量新文本' }
  const live = item('d', 'heart', 220)
  const liveText = item('e', 'text', 220)
  const disconnected = item('f', 'reminder', 320)
  const pages = [
    { cursor: 10, time: 0, rows: [initial], unread: false },
    { cursor: 11, time: 100, rows: [slept, text], unread: true, more: true },
    { cursor: 12, time: 200, rows: [slept], unread: true },
    { cursor: 13, time: 250, rows: [live, liveText], unread: true },
    { cursor: 14, time: 400, rows: [disconnected], unread: true },
  ]
  const after = [], reports = [], unread = [], displayed = []
  const saved = { previews: {}, histories: {} }
  let push, tick = 0, chat, deliver
  const module = { exports: {} }
  const fetch = async (url) => {
    const u = new URL(url)
    if (u.pathname.endsWith('/friends')) return Response.json({ success: true, data: { code: '', requests: [],
      friendships: [{ conversationId, canSend: true, peer: { avatar: '' } }], pushVersion: 1 } })
    if (u.pathname.endsWith('/ack')) return Response.json({ success: true, data: { unread: true } })
    assert.ok(u.pathname.endsWith('/poll'))
    after.push(u.searchParams.get('after'))
    const page = pages[tick++]
    return Response.json({ success: true, data: { unread: page.unread, more: false, serverTime: now + page.time, messages: page.cursor === 11 ? [{ ...text, text: '旧文本' }] : [],
      conversations: [{ conversationId, unread: page.unread }],
      sync: { cursor: page.cursor, reset: false, more: Boolean(page.more), messages: page.rows } } })
  }
  vm.runInNewContext(code, { module, exports: module.exports, fetch, WebSocket: class {}, URL, URLSearchParams,
    AbortController, AbortSignal, setTimeout, clearTimeout, require: (id) =>
      id === './quick-reminder-defaults' ? require('../build/quick-reminder-defaults')
      : id === './backend-config' ? { PRODUCTION_ORIGIN: 'https://fixture.invalid' }
        : { createPetChatPush(options) { push = options; return { ready: true, start(){}, stop(){} } } } })
  const lib = module.exports
  const nudge = lib.createTextMessageNudge()
  const next = () => new Promise(resolve => { deliver = resolve })
  chat = lib.createPetChat({ getToken: () => 'fixture', verifyAccess: async () => {},
    cache: { get: () => saved, save() {} }, isOpen: () => false, onUnread: value => unread.push(value),
    onPoll(data, displayMessages) {
      displayed.push(Array.from(displayMessages, ({ id, text }) => ({ id, text })))
      nudge.receive(data, data.serverTime)
      const text = nudge.ready(data.serverTime)
      if (text) nudge.started(data.serverTime)
      reports.push([Array.from(lib.chatActionsForPoll(data), item => item.id), text])
      deliver?.()
    },
  })
  t.after(() => chat.pause())
  let done = next(); chat.resume(); await done
  assert.equal(saved.pushCursor, 10)
  chat.pause()
  done = next(); chat.resume(); await done
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(saved.pushCursor, 11)
  assert.equal(unread.at(-1), true)
  assert.equal(saved.previews[':' + conversationId].id, text.id)
  assert.deepEqual(displayed.at(-1).map(row => row.id).sort(), [slept.id, text.id].sort())
  assert.equal(displayed.at(-1).find(row => row.id === text.id).text, text.text)
  done = next(); push.onChange(12); await done
  done = next(); push.onDisconnect(false); push.onChange(13); await done
  done = next(); push.onDisconnect(true); await done
  assert.equal(saved.pushCursor, 14)
  assert.deepEqual(after, [null, '10', '11', '12', '13'])
  assert.deepEqual(reports, [[[initial.id], false], [[], false], [[], false], [[live.id], true], [[], false]])
})
