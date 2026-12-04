const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = (name) => fs.readFileSync(path.join(__dirname, '..', 'ui', name), 'utf8')

function fixture({random = 0.999, loadAction, ids = ['custom-1']} = {}) {
  const callbacks = {}
  const requests = []
  const images = []
  const incoming = []
  const roleResults = []
  let imageDecode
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
    constructor() { images.push(this) }
    complete = true
    naturalWidth = 1000
    naturalHeight = 1000
    decode() { return imageDecode ? imageDecode(this) : Promise.resolve() }
  }
  const registrar = (name) => (fn) => { callbacks[name] = fn }
  const pet = {
    checkRole: registrar('checkRole'), cancelRoleCheck: registrar('cancelRoleCheck'),
    reportRoleCheck: (id, ok) => roleResults.push([id, ok]), onVisibility: registrar('visibility'), onTyping: registrar('typing'),
    onMotion: registrar('motion'), onLocalAction: registrar('localAction'), onChatUnread: registrar('unread'), onIncomingHeart: registrar('heart'), onIncomingText: registrar('text'), onIncomingConfirmation: registrar('confirmation'),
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
  callbacks.role = (visual) => {
    box.fixtureVisual = visual
    vm.runInContext(`applyVisual(fixtureVisual, new Map(Object.values(fixtureVisual.motions ?? {}).map((m) => {
      const asset = new Image()
      asset.src = roleAsset(fixtureVisual, m.sheet)
      return [m.sheet, asset]
    })))`, box)
  }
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
  return { callbacks, requests, incoming, roleResults, decodeWith: (fn) => { imageDecode = fn }, frames, images, classNames, advance, role, read: (expression) => vm.runInContext(expression, box) }
}

test('idle picks from character motions plus cached actions and returns to blinking after the clip', async () => {
  const f = fixture()
  assert.equal(f.read('restingMotionChoices().join(",")'), 'wave,loveYou,water')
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
  const visual = f.role // expose a genuinely looped non-system motion in the fixture
  const current = f.read('role')
  visual({...current,motions:{...current.motions,wave:{...current.motions.wave,loop:true}}})
  await f.advance(4800)
  assert.equal(f.read('lastIdleMotion'), 'built-in:wave')
  assert.equal(f.frames.filter((name) => name.endsWith('/wave.webp')).length, 2)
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

test('receiving a heart plays this role’s shy animation, not loveYou, or a visible fallback if missing', async () => {
  const f = fixture()
  const visual = f.role('has-shy')
  visual.motions.shy = { ...visual.motions.loveYou, sheet: 'shy.webp' }
  f.callbacks.role(visual)
  f.callbacks.visibility(false)
  f.callbacks.heart(1, 'first-heart')
  assert.deepEqual(f.incoming, [[1, false]])
  f.callbacks.visibility(true)
  f.callbacks.heart(2, 'first-heart')
  assert.equal(f.read('currentMotion'), 'shy')
  assert.match(f.frames.at(-1), /has-shy\/shy\.webp$/)
  assert.equal(f.read('incomingHeart.hidden'), false)
  assert.deepEqual(f.incoming.at(-1), [2, true])
  await f.advance(1500)
  assert.equal(f.read('incomingHeart.hidden'), true)
  f.callbacks.heart(3, 'first-heart')
  assert.equal(f.read('incomingHeart.hidden'), true, 'a retry repeats only the receipt')
  assert.deepEqual(f.incoming.at(-1), [3, true])
  const r = f.role('imported-without-shy')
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
  r.motions.shy = { ...r.motions.loveYou, sheet: 'shy.webp' }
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
  assert.equal(f.read('currentMotion'),'shy')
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

test('explicit reminder confirmation plays a single nod with a labeled status and restores the text effect', async () => {
  const f = fixture()
  f.callbacks.typing(true)
  f.callbacks.confirmation(1, 'confirmed-message')
  assert.deepEqual(f.incoming.at(-1), [1, false])
  f.callbacks.typing(false)
  f.callbacks.confirmation(2, 'confirmed-message')
  assert.deepEqual(f.incoming.at(-1), [2, true])
  assert.equal(f.classNames.has('confirmation-received'), true)
  assert.equal(f.read('incomingText.textContent'), '收到啦')
  await f.advance(1600)
  assert.equal(f.classNames.has('confirmation-received'), false)
  assert.equal(f.read('incomingText.hidden'), true)
  assert.equal(f.read('incomingText.textContent'), '···')
})

test('incoming heart waits for shy art to settle instead of consuming the event early', async () => {
  const f = fixture()
  f.callbacks.role({ id: 'chibi-glasses', displayName: '阿强' })
  const image = f.images.find((asset) => asset.src.endsWith('/reaction-sprites.webp'))
  image.complete = false
  image.naturalWidth = 0
  f.callbacks.heart(1, 'new-heart')
  assert.deepEqual(f.incoming.at(-1), [1, false])
  assert.equal(f.read('incomingHeart.hidden'), true)
  image.complete = true
  image.naturalWidth = 64
  image.onload()
  assert.equal(f.incoming.at(-1), 'ready')
  f.callbacks.heart(2, 'new-heart')
  assert.deepEqual(f.incoming.at(-1), [2, true])
  assert.equal(f.read('currentMotion'), 'shy')
  // The next heart waits until both the effect and the animation end.
  await f.advance(220)
  f.callbacks.heart(3, 'next-heart')
  assert.deepEqual(f.incoming.at(-1), [3, false])
  await f.advance(1520)
  assert.equal(f.incoming.at(-1), 'ready')
  f.callbacks.heart(4, 'next-heart')
  assert.equal(f.read('currentMotion'), 'shy')
  assert.deepEqual(f.incoming.at(-1), [4, true])
})

test('desktop only acknowledges a role after its first frame; failed or superseded checks keep the visible role', async () => {
  const f = fixture()
  let done
  f.decodeWith(() => new Promise((resolve) => { done = resolve }))
  const slow = f.callbacks.checkRole('slow-switch', { ...f.role('jingjing'), motions: { idle: f.role('jingjing').motions.idle } }, true)
  assert.match(f.frames.at(-1), /test-role/)
  assert.deepEqual(f.roleResults, [])
  f.callbacks.cancelRoleCheck('slow-switch')
  done()
  await slow
  assert.match(f.frames.at(-1), /test-role/)
  assert.deepEqual(f.roleResults, [])
  f.decodeWith(() => Promise.reject(new Error('missing image')))
  await f.callbacks.checkRole('broken', f.role('jingjing'), true)
  assert.deepEqual(f.roleResults, [['broken', false]])
  assert.match(f.frames.at(-1), /test-role/)
  f.decodeWith(undefined)
  await f.callbacks.checkRole('valid', f.role('jingjing'), true)
  assert.deepEqual(f.roleResults, [['broken', false], ['valid', true]])
  assert.match(f.frames.at(-1), /jingjing/)
})

test('click and idle share loaded public expansions and one no-repeat history', async () => {
  const id = 'public:' + 'd'.repeat(24)
  const f = fixture({ ids: [id] })
  f.callbacks.motion('gesture')
  await new Promise(setImmediate)
  await f.advance(500)
  assert.deepEqual(f.requests, [['pool','test-role'],['load','test-role',id]])
  assert.equal(f.frames.filter((x) => x === 'custom-sheet').length, 2)
  assert.equal(f.read('lastIdleMotion'), 'local:' + id)
  await f.advance(24500)
  assert.equal(f.read('lastIdleMotion'), 'built-in:water')
  assert.equal(f.frames.filter((x) => x === 'custom-sheet').length, 2)
})

test('click does not replace typing, drag, or an in-progress reminder', async () => {
  const f = fixture()
  f.callbacks.typing(true)
  f.callbacks.motion('gesture')
  await f.advance(100)
  assert.equal(f.read('currentMotion'), 'typing')
  assert.deepEqual(f.requests, [])
  f.callbacks.typing(false)
  f.read('pressedPointer = 12')
  f.callbacks.motion('gesture')
  await new Promise(setImmediate)
  assert.deepEqual(f.requests, [])
  f.read('pressedPointer = undefined')
  f.callbacks.motion('water', true)
  f.callbacks.motion('gesture')
  await f.advance(170)
  assert.equal(f.read('currentMotion'), 'water')
  assert.deepEqual(f.requests, [])
})

test('a click waiting for an extra does not play it after role change', async () => {
  let release
  const f = fixture({loadAction: () => new Promise((r) => { release = r })})
  f.callbacks.motion('gesture')
  await new Promise(setImmediate)
  assert.ok(release)
  const visual=f.read('role')
  f.role({...visual,id:'next-role'})
  release({imageUrl:'stale-sheet',roleId:'test-role',frameCount:2,frameWidth:32,frameHeight:32,frameMs:100})
  await f.advance(1000)
  assert.ok(!f.frames.includes('stale-sheet'))
})
