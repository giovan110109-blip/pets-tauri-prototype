const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = readFileSync(new URL('../ui/chat.js', 'file://' + __filename), 'utf8')
const excerpt = (start, end) => source.slice(source.indexOf(start), source.indexOf(end))
const handlers = excerpt('async function sendSelectedHeart(', 'let heartGlowTimer') +
  excerpt('async function sendCurrent(', 'function defaultQuickPrefs()')

function fixture(reply) {
  const sent = [], rows = [], toasts = [], errors = []
  const selected = { peer: { name: '好友' }, conversationId: 'friend', canSend: true }
  let hearts = 0, switches = 0
  const ctx = vm.createContext({
    selected, contactBusy: false, contactGeneration: 1, contactStatus: {},
    peerName: peer => peer.name, setMode: async () => {}, switchConversation: () => switches++,
    conversationLabel: target => target.peer.name, selection: 1, mode: undefined, sending: false,
    friends: { interactions: true }, canSend: () => true, isGroup: () => false,
    savedDraft: (conversationId, channel, value) => ({ key: channel, item: { conversationId, ...value } }),
    retryDrafts: new Map(), enableSend() {}, showError: message => { if (message) errors.push(message) },
    showStatus() {}, toggleReminders() {}, refreshFriends: async () => {},
    lightSentHeart: () => hearts++, addMessages: messages => rows.push(...messages),
    petFeedback: { toast: message => toasts.push(message) },
    window: { pet: { sendChat: async item => { sent.push(item.kind); return reply } } }
  })
  vm.runInContext(handlers, ctx)
  return { ctx, selected, sent, rows, toasts, errors, hearts: () => hearts, switches: () => switches }
}

test('heart and knock add chat messages without success toasts; heart still lights up', async () => {
  const f = fixture({ ok: true, data: { id: 'message' } })
  await f.ctx.sendCurrent({ kind: 'heart' })
  await f.ctx.sendCurrent({ kind: 'knock' })
  assert.deepEqual(f.sent, ['heart', 'knock'])
  assert.equal(f.rows.length, 2)
  assert.equal(f.hearts(), 1)
  assert.deepEqual(f.toasts, [])
})

test('choosing a heart recipient opens the chat without a success toast', async () => {
  const f = fixture({ ok: true, data: { id: 'message' } })
  await f.ctx.sendSelectedHeart(f.selected)
  assert.deepEqual(f.sent, ['heart'])
  assert.equal(f.switches(), 1)
  assert.equal(f.rows.length, 1)
  assert.deepEqual(f.toasts, [])
})

test('failed interaction still shows its error without treating the message as sent', async () => {
  const f = fixture({ ok: false, message: '网络异常' })
  await f.ctx.sendCurrent({ kind: 'knock' })
  await f.ctx.sendSelectedHeart(f.selected)
  assert.deepEqual(f.errors, ['未能发给好友：网络异常'])
  assert.equal(f.ctx.contactStatus.textContent, '未能发给好友：网络异常')
  assert.equal(f.rows.length, 0)
})
