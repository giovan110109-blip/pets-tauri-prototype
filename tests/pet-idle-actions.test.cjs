const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = (name) => fs.readFileSync(path.join(__dirname, '..', 'ui', name), 'utf8')

function fixture({random = 0.999, loadAction, ids = ['custom-1']} = {}) {
  const callbacks = {}
  const requests = []
  const incoming = []
  const frames = []
  const timers = new Map()
  const classNames = new Set()
  let time = 0, nextId = 0
  const node = {
    width: 152, height: 208, setAttribute() {}, addEventListener() {},
    classList: { remove: (name) => classNames.delete(name), add: (name) => classNames.add(name) },
    getContext: () => ({ clearRect() {}, drawImage: (image) => frames.push(image.src) }),
  }
  const heartEffect = {hidden:true}, textEffect = {hidden:true}
  class Image {
    naturalWidth = 1000
    naturalHeight = 1000
    decode() { return Promise.resolve() }
  }
  const registrar = (name) => (fn) => { callbacks[name] = fn }
  const pet = {
    onRole: registrar('role'), onVisibility: registrar('visibility'), onTyping: registrar('typing'),
    onMotion: registrar('motion'), onLocalAction: registrar('localAction'), onChatUnread: registrar('unread'), onIncomingHeart: registrar('heart'), onIncomingText: registrar('text'),
    incomingActionResult: (attempt, started) => incoming.push([attempt, started]),
    incomingActionReady: () => incoming.push('ready'),
    idleActionIds: async (roleId) => { requests.push(['pool', roleId]); return ids },
    idleAction: async (roleId, id) => {
      requests.push(['load', roleId, id])
      return loadAction ? loadAction() : { id, roleId, imageUrl: 'custom-sheet', frameWidth: 32, frameHeight: 32, frameCount: 2, frameMs: 100 }
    },
  }
  const box = vm.createContext({
    document: { querySelector: (selector) => selector === '#incoming-heart-effect' ? heartEffect : selector === '#incoming-text-effect' ? textEffect : node }, window: { pet }, Image,
    Math: Object.assign(Object.create(Math), { random: () => random }),
    performance: { now: () => time },
    setTimeout: (fn, ms) => { timers.set(++nextId, { fn, at: time + ms }); return nextId },
    clearTimeout: (id) => timers.delete(id),
  })
  vm.runInContext(source('pet-motion-data.js'), box)
  vm.runInContext(source('pet.js'), box)
  const motion = (name, loop) => ({ sheet: name + '.webp', frames: [0, 1], row: 0, delayMs: 100, loop })
  const role = (id) => ({ id, displayName: id, cellWidth: 32, cellHeight: 32,
    motions: { idle: motion('idle', true), wave: motion('wave'), typing: motion('typing', true),
      runRight: motion('run', true), loveYou: motion('heart'), water: motion('water') } })
  callbacks.role(role('test-role'))
  callbacks.visibility(true)
  async function advance(until) {
    while (true) {
      const next = [...timers].filter(([, item]) => item.at <= until).sort((a,b) => a[1].at-b[1].at)[0]
      if (!next) break
      const [id, item] = next
      time = item.at
      timers.delete(id)
      await item.fn()
    }
    time = until
  }
  return { callbacks, requests, incoming, frames, classNames, advance, role, read: (expression) => vm.runInContext(expression, box) }
}

test('idle picks from character motions plus cached actions and returns to blinking after the clip', async () => {
  const f = fixture()
  assert.equal(f.read('restingMotionChoices().join(",")'), 'wave,typing,runRight,loveYou,water')
  await f.advance(6200)
  assert.deepEqual(f.requests, [['pool', 'test-role'], ['load', 'test-role', 'custom-1']])
  assert.equal(f.frames.filter((name) => name === 'custom-sheet').length, 2)
  assert.equal(f.read('currentMotion'), 'idle')
  await f.advance(30400)
  assert.equal(f.requests.filter(([kind]) => kind === 'load').length, 1)
  assert.equal(f.read('lastIdleMotion'), 'built-in:water')
})

test('a looped role motion plays only once when picked during idle', async () => {
  const f = fixture({random: 0.25, ids: []})
  await f.advance(4800)
  assert.equal(f.read('lastIdleMotion'), 'built-in:typing')
  assert.equal(f.frames.filter((name) => name.endsWith('/typing.webp')).length, 2)
  assert.equal(f.read('currentMotion'), 'idle')
})

test('typing, role switches and priority animation interrupt ambient actions', async () => {
  const f = fixture()
  await f.advance(6000)
  assert.equal(f.read('currentMotion'), 'local-action')
  f.callbacks.typing(true)
  await f.advance(6100)
  assert.equal(f.read('currentMotion'), 'typing')
  assert.equal(f.frames.filter((name) => name === 'custom-sheet').length, 1)
  f.callbacks.motion('loveYou')
  assert.equal(f.read('currentMotion'), 'loveYou')
  await f.advance(6400)
  assert.equal(f.read('currentMotion'), 'typing')
  f.callbacks.typing(false)
  f.callbacks.role(f.role('second-role'))
  await f.advance(12600)
  assert.deepEqual(f.requests.slice(-2), [['pool','second-role'], ['load','second-role','custom-1']])
})

test('blocked or unreadable cached actions do not stop the idle timer', async () => {
  const busy = fixture({ids: null})
  await busy.advance(6000)
  assert.deepEqual(busy.requests, [['pool', 'test-role']])
  assert.equal(busy.read('currentMotion'), 'idle')
  await busy.advance(12000)
  assert.equal(busy.requests.length, 2)
  assert.ok(busy.frames.filter((name) => name.endsWith('/idle.webp')).length > 2)
  const corrupt = fixture({loadAction: () => undefined})
  await corrupt.advance(6200)
  assert.equal(corrupt.read('currentMotion'), 'idle')
  await corrupt.advance(30000)
  assert.equal(corrupt.read('lastIdleMotion'), 'built-in:water')
})

test('received heart plays the role animation or a visible fallback when the role has no heart asset', async () => {
  const f = fixture()
  f.callbacks.visibility(false)
  f.callbacks.heart(1, 'first-heart')
  assert.deepEqual(f.incoming, [[1, false]])
  f.callbacks.visibility(true)
  f.callbacks.heart(2, 'first-heart')
  assert.equal(f.read('currentMotion'), 'loveYou')
  assert.equal(f.read('incomingHeart.hidden'), false)
  assert.deepEqual(f.incoming.at(-1), [2, true])
  await f.advance(1500)
  assert.equal(f.read('incomingHeart.hidden'), true)
  f.callbacks.heart(3, 'first-heart')
  assert.equal(f.read('incomingHeart.hidden'), true, 'a retry repeats only the receipt')
  assert.deepEqual(f.incoming.at(-1), [3, true])
  const r = f.role('imported-without-love')
  delete r.motions.loveYou
  f.callbacks.role(r)
  f.callbacks.heart(4, 'second-heart')
  assert.equal(f.read('incomingHeart.hidden'), false)
  assert.equal(f.classNames.has('heart-received'), true)
  assert.equal(f.read('currentMotion'), 'idle')
  assert.deepEqual(f.incoming.at(-1), [4, true])
  await f.advance(2900)
  assert.equal(f.classNames.has('heart-received'), false)
  assert.equal(f.read('incomingHeart.hidden'), true)
})

test('ordinary text uses the recipient look-around sprite or a small fallback and yields to a heart', async () => {
  const f = fixture()
  const r = f.role('with-look-around')
  r.motions.lookAround = {...r.motions.wave, sheet:'look-around.webp'}
  f.callbacks.role(r)
  f.callbacks.motion('water')
  f.callbacks.text(1)
  assert.equal(f.read('currentMotion'),'water')
  assert.deepEqual(f.incoming, [[1, false]])
  await f.advance(200)
  assert.equal(f.incoming.at(-1), 'ready')
  f.callbacks.text(2)
  assert.equal(f.read('currentMotion'),'lookAround')
  assert.equal(f.read('incomingText.hidden'),false)
  f.callbacks.heart(3, 'first-heart')
  assert.equal(f.read('currentMotion'),'loveYou')
  assert.equal(f.read('incomingText.hidden'),true)
  await f.advance(1700)
  f.callbacks.role(f.role('without-look-around'))
  f.callbacks.text(4)
  assert.equal(f.classNames.has('text-received'),true)
  assert.equal(f.read('currentMotion'),'idle')
  await f.advance(3200)
  assert.equal(f.classNames.has('text-received'),false)
  assert.equal(f.read('incomingText.hidden'),true)
})
