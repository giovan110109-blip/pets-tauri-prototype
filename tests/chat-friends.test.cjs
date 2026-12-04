const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

function load(fetch) {
  const text = fs.readFileSync(path.join(__dirname, '..', 'src', 'pet-chat.ts'), 'utf8')
  const code = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: id => id === './quick-reminder-defaults' ? require('../build/quick-reminder-defaults') : ({ PRODUCTION_ORIGIN: 'https://fixture.test' }),
    fetch, AbortController, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout })
  return module.exports
}
const msg = 'a'.repeat(24)
const other = 'b'.repeat(24)
const reply = (data, status = 200) => Response.json({ success: status === 200, data }, { status })

test('poll delivers both conversations, reading one retains unread for the other, all writes are scoped', async () => {
  const calls = []
  const indicators = []
  let delivered = new Set()
  let finish
  const ready = new Promise(resolve => { finish = resolve })
  const { createPetChat } = load(async (url, request) => {
    const pathname = new URL(url).pathname
    const data = request.body ? JSON.parse(request.body) : undefined
    calls.push({ pathname, url, data })
    if (pathname.endsWith('/friends')) return reply({ code: '', friendships: [], requests: [] })
    if (pathname.endsWith('/poll')) return reply({
      messages: [{ id: msg, conversationId: 'A' }, { id: other, conversationId: 'B' }],
      more: false, unread: true, serverTime: Date.now(),
      conversations: [{ conversationId: 'A', unread: true }, { conversationId: 'B', unread: true }],
    })
    if (pathname.endsWith('/ack')) return reply({ unread: !data.readThrough })
    return reply({ id: msg })
  })
  const chat = createPetChat({ getToken: () => 'test', verifyAccess: async () => {}, isOpen: () => true,
    onPoll: () => {}, onUnread: (unread) => indicators.push(unread),
    onDelivered: (ids) => { delivered = new Set([...delivered, ...ids]); if (delivered.size === 2) finish() } })
  chat.refresh()
  try {
    await ready
    await chat.read(msg, 'A')
    assert.equal(indicators.at(-1), true)
    await chat.read(other, 'B')
    assert.equal(indicators.at(-1), false)
    await chat.history(msg, 'B')
    await chat.send({ kind: 'heart', clientId: 'test', conversationId: 'B' })
    assert.ok(calls.some(call => call.url.endsWith('/poll?all=1')))
    assert.ok(calls.some(call => call.url.includes('before=' + msg + '&conversationId=B')))
    assert.ok(calls.some(call => call.data?.kind === 'heart' && call.data.conversationId === 'B'))
    assert.deepEqual(calls.filter(call => call.data?.received).map(({ data }) => [data.conversationId, data.received[0]]), [['A', msg], ['B', other]])
  } finally { chat.pause() }
})

test('only a missing friends endpoint enables the legacy path', async () => {
  for (const status of [404, 503]) {
    const { createPetChat } = load(async () => reply(null, status))
    const chat = createPetChat({ getToken: () => 'test', verifyAccess: async () => {}, isOpen: () => false, onPoll: () => {}, onUnread: () => {} })
    const result = await chat.friends()
    assert.equal(result.ok, status === 404)
    if (result.ok) assert.equal(result.data.legacy, true)
  }
})


test('built-in and personal reminders send only the selected message with no catalog request', async () => {
  const calls = []
  const { createPetChat } = load(async (url, request) => {
    calls.push({ url, request })
    return reply({ id: msg, kind: 'reminder' })
  })
  const chat = createPetChat({ getToken: () => 'test', verifyAccess: async () => {}, isOpen: () => true, onPoll: () => {}, onUnread: () => {} })
  const selected = 'pet-friends:A:B'
  assert.equal(chat.quickReminders, undefined)
  await chat.send({ kind: 'reminder', preset: 'water', clientId: 'w', conversationId: selected })
  await chat.send({ kind: 'reminder', text: '给猫添水', clientId: 'c', conversationId: selected })
  assert.equal(calls.length, 2)
  assert.ok(calls.every((call) => new URL(call.url).pathname === '/api/pets/chat/messages'))
  assert.deepEqual(JSON.parse(calls[0].request.body), { kind: 'reminder', preset: 'water', clientId: 'w', conversationId: selected })
  assert.deepEqual(JSON.parse(calls[1].request.body), { kind: 'reminder', text: '给猫添水', clientId: 'c', conversationId: selected })
})

test('opt-in group traffic reuses messages and ack, and cannot fan out private heart/reminder actions', async () => {
  const room = 'pet-group:' + 'a'.repeat(24)
  const member = 'f'.repeat(24)
  const calls = []
  let finish
  const complete = new Promise((resolve, reject) => {
    finish = resolve
    const timer = setTimeout(() => reject(new Error('No group poll')), 1500)
    timer.unref()
  })
  const group = { conversationId: room, name: '聊天测试', memberCount: 2, ownerId: member }
  const { createPetChat } = load(async (url, request) => {
    const parsed = new URL(url)
    const data = request.body ? JSON.parse(request.body) : undefined
    calls.push({ parsed, data })
    if (parsed.pathname.endsWith('/friends')) {
      assert.equal(parsed.searchParams.get('groups'), '1')
      return reply({ code: '', friendships: [], requests: [], groups: [group] })
    }
    if (parsed.pathname.endsWith('/poll')) {
      assert.equal(parsed.searchParams.get('groups'), '1')
      return reply({ unread: true, more: false, serverTime: Date.now(), messages: [{ id: msg, conversationId: room }],
        conversations: [{ conversationId: room, unread: true, unreadCount: 1 }] })
    }
    if (parsed.pathname.endsWith('/ack')) {
      assert.equal(data.conversationId, room)
      return reply({ unread: !data.readThrough, unreadCount: data.readThrough ? 0 : 1 })
    }
    if (parsed.pathname.endsWith('/leave')) return reply({ conversationId: room, left: true })
    if (parsed.pathname.endsWith('/groups') || parsed.pathname.endsWith('/members')) return reply(group)
    if (parsed.pathname.endsWith('/messages')) {
      if (data) assert.equal(data.conversationId, room)
      return reply(data ? { id: msg, conversationId: room } : { messages: [], more: false })
    }
    throw Error('Unexpected URL ' + url)
  })
  const chat = createPetChat({ getToken: () => 'test', verifyAccess: async () => {}, isOpen: () => true,
    onPoll: () => {}, onUnread: () => {}, onDelivered: () => finish() })
  chat.refresh()
  try {
    await complete
    assert.equal((await chat.history(undefined, room)).ok, true)
    assert.equal((await chat.read(msg, room)).ok, true)
    assert.equal((await chat.send({ kind: 'text', text: '你好', clientId: 'fixture', conversationId: room })).ok, true)
    assert.equal((await chat.send({ kind: 'heart', clientId: 'fixture', conversationId: room })).ok, false)
    assert.equal((await chat.send({ kind: 'reminder', clientId: 'fixture', conversationId: room })).ok, false)
    assert.equal((await chat.createGroup('聊天测试', [member])).ok, true)
    assert.equal((await chat.addGroupMembers(room, [member])).ok, true)
    assert.equal((await chat.leaveGroup(room)).ok, true)
    assert.equal(calls.filter((item) => ['heart', 'reminder'].includes(item.data?.kind)).length, 0)
    assert.ok(calls.some((item) => item.parsed.pathname.endsWith('/groups/' + 'a'.repeat(24) + '/leave')))
  } finally { chat.pause() }
})

test('group history detects a gap in live messages and reloads the missing sequence', { timeout: 5000 }, async (t) => {
  const room = 'pet-group:' + msg
  const state = { histories: {}, previews: {} }
  const row = (seq) => ({ id: String(seq).repeat(24), conversationId: room, seq, createdAt: new Date(seq * 1000).toISOString() })
  let history = [row(1)]
  let done
  const delivered = new Promise((resolve) => { done = resolve })
  const { createPetChat } = load(async (url) => {
    const pathname = new URL(url).pathname
    if (pathname.endsWith('/friends')) return reply({ friendships: [], requests: [], groups: [{ conversationId: room, name: '测试群' }] })
    if (pathname.endsWith('/poll')) return reply({
      messages: [row(3)], conversations: [{ conversationId: room, latestSeq: 3, unread: true }],
      more: false, unread: true, serverTime: Date.now(),
    })
    if (pathname.endsWith('/ack')) return reply({ unread: true })
    return reply({ messages: history, more: false })
  })
  const chat = createPetChat({
    cache: { get: () => state, save() {} },
    getToken: () => 'fixture', verifyAccess: async () => {}, isOpen: () => false,
    onUnread() {}, onPoll() {}, onDelivered: done,
  })
  t.after(() => chat.pause())
  await chat.friends()
  await chat.history(undefined, room)
  chat.refresh()
  await delivered
  chat.pause()
  const cached = await chat.history(undefined, room)
  assert.equal(cached.data.stale, true)
  assert.deepEqual(Array.from(cached.data.messages, (item) => item.seq), [1])
  history = [row(1), row(2), row(3)]
  const refreshed = await chat.history(undefined, room, true)
  assert.deepEqual(Array.from(refreshed.data.messages, (item) => item.seq), [1, 2, 3])
  assert.equal((await chat.history(undefined, room)).data.stale, false)
})
