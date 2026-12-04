const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDesktopChatEffects } = require('../build/desktop-chat-effects')

test('canceling desktop chat effects clears queued work and ignores old renderer acknowledgments', t => {
  const sent = [], recorded = []
  const effects = createDesktopChatEffects({
    send: (attempt, effect) => sent.push([attempt, effect]),
    record: id => recorded.push(id),
    finished: () => assert.fail('cancelled work cannot advance the queue'),
  })
  t.after(() => effects.reset())
  effects.enqueueHeart('old-heart', Date.now() + 5000)
  effects.enqueueConfirmation('old-confirmation', 5000)
  effects.tryStart(false)
  assert.deepEqual(sent, [[1, { kind: 'heart', id: 'old-heart' }]])
  assert.equal(effects.busy(), true)
  effects.reset()
  effects.tryStart(false)
  assert.equal(sent.length, 1)
  effects.enqueueHeart('new-heart', Date.now() + 5000)
  effects.tryStart(false)
  assert.deepEqual(sent[1], [2, { kind: 'heart', id: 'new-heart' }])
  effects.rendererResult(1, true)
  assert.deepEqual(recorded, [])
  effects.rendererResult(2, true)
  effects.rendererResult(2, true)
  assert.deepEqual(recorded, ['new-heart'])
})

test('a renderer refusal retries a live heart but consumes a confirmation once', t => {
  const sent = [], recorded = []
  const effects = createDesktopChatEffects({
    send: (attempt, effect) => sent.push([attempt, effect]),
    record: id => recorded.push(id),
    finished() {},
  })
  t.after(() => effects.reset())
  effects.enqueueConfirmation('confirmation', 5000)
  effects.tryStart(true)
  assert.equal(sent.length, 0)
  effects.tryStart(false)
  effects.rendererResult(1, false)
  effects.tryStart(false)
  assert.deepEqual(recorded, ['confirmation'])
  assert.equal(sent.length, 1)
  effects.enqueueHeart('heart', Date.now() + 5000)
  effects.tryStart(true)
  effects.rendererResult(2, false)
  effects.tryStart(true)
  assert.deepEqual(sent.slice(1), [[2, { kind: 'heart', id: 'heart' }], [3, { kind: 'heart', id: 'heart' }]])
})
