const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = (name) => fs.readFileSync(path.join(__dirname, '..', 'ui', name), 'utf8')

function fixture({random = 0.999, loadAction, ids = ['custom-1'], captureThrows = false} = {}) {
  const callbacks = {}
  const requests = []
  const images = []
  const incoming = []
  const roleResults = []
  let imageDecode
  const frames = [], boxes = []
  const timers = new Map()
  const classNames = new Set()
  let time = 0, nextId = 0
  const drag = [], pointer = new Map(), outside = new Map()
  const node = {
    width: 208, height: 208, setAttribute() {}, addEventListener() {},
    classList: { remove: (name) => classNames.delete(name), add: (name) => classNames.add(name) },
    getContext: () => ({ save() {}, restore() {}, clearRect() {}, drawImage: (image, ...args) => { frames.push(image.src); boxes.push(args) } }),
  }
  const sprite = {
    ...node,
    addEventListener: (event, fn) => pointer.set(event, fn),
    setPointerCapture() { if (captureThrows) throw Error('capture rejected') },
  }
  const heartEffect = {hidden:true}, textEffect = {hidden:true}, messageNotice = {hidden:true,setAttribute(){},addEventListener(){}}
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
    reportRoleCheck: (id, ok) => roleResults.push([id, ok]), onVisibility: registrar('visibility'), onDesktopSystem:registrar('desktopSystem'), onEffectsClear:registrar('effectsClear'), onTyping: registrar('typing'),
    drag: (phase,event) => drag.push([phase, event.pointerId]),
    onMotion: registrar('motion'), onDragMotion: registrar('dragMotion'), onLocalAction: registrar('localAction'), onChatUnread: registrar('unread'), onIncomingHeart: registrar('heart'), onIncomingText: registrar('text'), onDeskCount: registrar('deskCount'), onIncomingConfirmation: registrar('confirmation'),
    incomingActionResult: (attempt, started) => incoming.push([attempt, started]),
    incomingActionReady: () => incoming.push('ready'),
    idleActionIds: async (roleId) => { requests.push(['pool', roleId]); return ids },
    idleAction: async (roleId, id) => {
      requests.push(['load', roleId, id])
      return loadAction ? loadAction() : { id, roleId, imageUrl: 'custom-sheet', frameWidth: 32, frameHeight: 32, frameCount: 2, frameMs: 100 }
    },
  }
  const box = vm.createContext({
    requestAnimationFrame: fn => box.setTimeout(fn, 16),
    document: { createElement: () => ({getContext: () => ({drawImage() {}})}), querySelector: (selector) => selector === '#sprite' ? sprite : selector === '#incoming-heart-effect' ? heartEffect : selector === '#incoming-text-effect' ? textEffect : selector === '#pet-desk-pending' ? messageNotice : node }, window: { pet, addEventListener: (event, fn) => outside.set(event, fn) }, Image,
    queueMicrotask,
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
  const fire = (target, type, args) => {
    (target === 'canvas' ? pointer : outside).get(type)({
      type, target: target === 'canvas' ? sprite : node, isPrimary: true, pointerId: 1,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, ...args,
    })
  }
  return { callbacks, requests, incoming, roleResults, drag, fire, messageNotice, decodeWith: (fn) => { imageDecode = fn }, frames, boxes, images, classNames, advance, role, read: (expression) => vm.runInContext(expression, box) }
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
  assert.deepEqual(f.incoming.at(-1), [1, true])
  f.callbacks.typing(false)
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

test('explicit action beats a reminder, which queues behind a drag and then returns to current typing', async () => {
  const f=fixture({ids:[]})
  f.callbacks.typing(true)
  f.callbacks.dragMotion('runRight')
  f.callbacks.motion('water','reminder')
  assert.equal(f.read('currentMotion'),'runRight')
  f.callbacks.dragMotion(null)
  assert.equal(f.read('currentMotion'),'water')
  f.callbacks.motion('loveYou')
  assert.equal(f.read('currentMotion'),'loveYou')
  await f.advance(210)
  assert.equal(f.read('currentMotion'),'water')
  await f.advance(425)
  assert.equal(f.read('currentMotion'),'typing')
})
test('a reminder supersedes friend motion and continues even as typing and other friend actions arrive',async()=>{
  const f=fixture()
  f.callbacks.motion('wave','friend')
  assert.equal(f.read('currentMotion'),'wave')
  f.callbacks.motion('water','reminder')
  f.callbacks.typing(true)
  f.callbacks.motion('wave','friend')
  assert.equal(f.read('currentMotion'),'water')
  await f.advance(225)
  assert.equal(f.read('currentMotion'),'typing')
})
test('locked, hidden, role or account replacement cancels stale animation work',async()=>{
  let release
  const f=fixture({loadAction:()=>new Promise(r=>{release=r})})
  f.callbacks.motion('gesture')
  await new Promise(setImmediate)
  assert.ok(release)
  f.callbacks.effectsClear()
  release({id:'custom-1',roleId:'test-role',imageUrl:'stale-account',frameWidth:32,frameHeight:32,frameCount:2,frameMs:100})
  await new Promise(setImmediate)
  assert.ok(!f.frames.includes('stale-account'))
  for(let i=0;i<20;i++){
    f.callbacks.motion('water','reminder')
    f.callbacks.desktopSystem({asleep:true,lowPower:false})
    const stopped=f.frames.length
    await f.advance((i+1)*250)
    assert.equal(f.frames.length,stopped)
    assert.equal(f.read('queuedScheduled.length'),0)
    f.callbacks.desktopSystem({asleep:false,lowPower:false})
    f.callbacks.role(f.role('role-'+i))
  }
  f.callbacks.visibility(false)
  const hidden=f.frames.length
  await f.advance(30000)
  assert.equal(f.frames.length,hidden)
  assert.equal(f.read('queuedScheduled.length'),0)
})
test('low power keeps a static idle, skips ambient requests, and preserves explicit motions',async()=>{
  const f=fixture()
  f.callbacks.desktopSystem({asleep:false,lowPower:true})
  const start=f.frames.length
  await f.advance(4000)
  assert.equal(f.frames.length,start)
  assert.deepEqual(f.requests,[])
  f.callbacks.motion('water')
  await f.advance(4260)
  assert.equal(f.frames.filter(x=>x.endsWith('/water.webp')).length,2)
  assert.equal(f.read('currentMotion'),'idle')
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

test('capture failure falls back to window events and a fresh press recovers from a lost release', () => {
  const f = fixture({captureThrows: true})
  f.fire('canvas', 'pointerdown')
  f.fire('other', 'pointermove')
  f.fire('other', 'pointerup')
  f.fire('canvas', 'pointerdown', {isPrimary: false, pointerId: 9})
  f.fire('canvas', 'pointerdown')
  f.fire('canvas', 'pointerdown', {pointerId: 2})
  f.fire('canvas', 'pointercancel', {pointerId: 2})
  assert.deepEqual(f.drag, [['start',1],['move',1],['end',1],['start',1],['start',2],['cancel',2]])
  assert.equal(f.read('pressedPointer'), undefined)
})

test('Tauri bridge sends a small drag once, keeps short clicks, and ignores stale native finishes', () => {
  const listeners = new Map(), commands = [], motions = [], native = []
  const window = {
    __TAURI__: {
      core: {invoke: async (name, args) => commands.push({name, ...args})},
      event: {listen: (name, cb) => { listeners.set(name, cb); return Promise.resolve() }},
    },
  }
  const file = path.join(__dirname, '..', 'tauri-prototype', 'pet-prototype-bridge.js')
  const script = fs.readFileSync(file, 'utf8')
  vm.runInNewContext(script, {window, document: {querySelector: () => ({addEventListener() {}})}, console})
  window.pet.onMotion(name => motions.push(name))
  window.pet.onDragMotion(action => native.push(action))
  const gesture = (phase,x,y,buttons) => window.pet.drag(phase,{screenX:x,screenY:y,buttons})
  const emit = (gestureId, action) => listeners.get('prototype-drag-motion')({payload:{gestureId,action}})
  gesture('start', 10, 10, 1)
  gesture('move', 12, 10, 1)
  gesture('end', 11, 10, 0)
  gesture('start', 20, 20, 1)
  gesture('move', 20, 23, 1)
  gesture('move', 40, 60, 1)
  emit(2, 'runRight')
  gesture('start', 30, 30, 1)
  emit(2, null)
  gesture('end', 30, 30, 0)
  gesture('start', 50, 50, 1)
  gesture('end', 55, 50, 0)
  gesture('start', 40, 40, 1)
  gesture('cancel', 40, 40, 0)
  gesture('end', 40, 40, 0)
  assert.deepEqual(commands, [{name:'drag_pet', initialDx:0, initialDy:3, gestureId:2}])
  assert.deepEqual(motions, ['gesture','gesture'])
  assert.deepEqual(native, ['runRight'])
})

test('unread badge remains during an occupied animation until the conversation is read', async () => {
  const f=fixture()
  f.callbacks.motion('water',true)
  f.callbacks.deskCount({unreadChats:1,unreadChatsExact:true})
  assert.equal(f.messageNotice.hidden,false)
  assert.equal(f.read('currentMotion'),'water')
  await f.advance(2400)
  assert.doesNotMatch(f.messageNotice.textContent||'',/提醒|1/)
  f.callbacks.deskCount({unreadChats:0,unreadChatsExact:true})
  assert.equal(f.messageNotice.hidden,true)
})

test('new message notification bypasses the animation queue and does not fire for hearts or knocks', () => {
  const listeners = new Map(), displayed=[], animations=[]
  const window = {__TAURI__:{
    core:{invoke:async()=>{}},
    event:{listen:(name,fn)=>{listeners.set(name,fn);return Promise.resolve()}},
  }}
  const script=fs.readFileSync(path.join(__dirname,'..','tauri-prototype','pet-prototype-bridge.js'),'utf8')
  vm.runInNewContext(script,{window,document:{querySelector:()=>({addEventListener(){}})},
    console,clearTimeout(){},setTimeout(){return 1}})
  window.pet.onMessageNotice(on=>displayed.push(on))
  window.pet.onIncomingHeart(()=>animations.push('heart'))
  window.pet.onIncomingText(()=>animations.push('peek'))
  const incoming=(...kinds)=>listeners.get('prototype-incoming')({payload:kinds.map((kind,i)=>
    ({kind,id:String(i+1).padStart(24,'0'),ttlMs:5000}))})
  incoming('heart','knock')
  assert.deepEqual(displayed,[])
  incoming('text','text')
  assert.deepEqual(displayed,[true])
  assert.deepEqual(animations,['heart'],'the new-message notice did not wait for the heart animation')
  listeners.get('prototype-effects-clear')({payload:null})
  assert.deepEqual(displayed,[true,false])
})

test('an ordinary incoming message really plays the active role peek while typing, then resumes typing', async () => {
  const f=fixture()
  const role=f.role('with-look-around')
  role.motions.lookAround={...role.motions.wave,sheet:'look-around.webp'}
  f.callbacks.role(role)
  f.callbacks.typing(true)
  assert.equal(f.read('currentMotion'),'typing')
  f.callbacks.text(1,'message-id','text')
  assert.equal(f.read('currentMotion'),'lookAround')
  assert.match(f.frames.at(-1),/look-around.webp/)
  assert.deepEqual(f.incoming.at(-1),[1,true])
  f.callbacks.typing(false)
  f.callbacks.typing(true)
  assert.equal(f.read('currentMotion'),'lookAround','typing changes cannot cut off the peek')
  await f.advance(1600)
  assert.equal(f.read('currentMotion'),'typing')
})

test('a role without a peek sprite still moves in response, without mixing in another role', () => {
  const f=fixture()
  f.callbacks.typing(true)
  f.callbacks.text(1,'message-id','text')
  assert.equal(f.read('currentMotion'),'idle')
  assert.ok(f.classNames.has('text-received'))
  assert.deepEqual(f.incoming.at(-1),[1,true])
})

test('desktop pet draws the complete standard role cell at original height', () => {
  const f = fixture()
  f.callbacks.role({ ...f.role('wide-role'), cellWidth: 192, cellHeight: 208 })
  f.read('draw({ src: "role" }, 2, 1)')
  assert.deepEqual(f.boxes.at(-1), [192, 416, 192, 208, 8, 0, 192, 208])
  f.callbacks.role({ id: 'chibi-glasses', displayName: '阿强' })
  f.read('draw({ src: "builtin" }, 2, 1)')
  assert.deepEqual(f.boxes.at(-1), [192, 416, 192, 208, 8, 0, 192, 208])
})

test('extra-wide role and action frames both fit inside the canvas and keep their feet aligned', () => {
  const f = fixture()
  f.callbacks.role({ ...f.role('wide-role'), cellWidth: 416, cellHeight: 208 })
  f.read('draw({ src: "wide role" }, 0, 1)')
  assert.deepEqual(f.boxes.at(-1), [416, 0, 416, 208, 0, 104, 208, 104])
  f.read('drawLocalFrame({ src: "wide action" }, {frameWidth:416,frameHeight:208}, 1, 0)')
  assert.deepEqual(f.boxes.at(-1), [416, 0, 416, 208, 0, 104, 208, 104])
  f.read('drawLocalFrame({ src: "ordinary action" }, {frameWidth:118,frameHeight:208}, 1, 0)')
  assert.deepEqual(f.boxes.at(-1), [118, 0, 118, 208, 45, 0, 118, 208])
})

test('built-in 醒酒器 plays the 24-frame keyboard loop only while typing', async () => {
  const f = fixture({ ids: [] })
  const dir = path.join(__dirname,'../assets/roles/xingjiuqi')
  const role = JSON.parse(fs.readFileSync(path.join(dir,'pet.json'),'utf8'))
  const motion = role.motions.typing
  const atlas = fs.readFileSync(path.join(dir,motion.sheet))
  assert.equal(atlas.toString('ascii',8,16), 'WEBPVP8L')
  const dimensions = atlas.readUInt32LE(21)
  assert.equal((dimensions & 0x3fff)+1, role.cellWidth*24)
  assert.equal(((dimensions>>14) & 0x3fff)+1, role.cellHeight)
  assert.equal(motion.delayMs,50)
  f.callbacks.role(role)
  f.frames.length = 0
  f.boxes.length = 0
  f.callbacks.typing(true)
  await f.advance(1250)
  const draws = f.boxes.filter((_,i) => f.frames[i].endsWith('/typing-keyboard.webp'))
  assert.deepEqual(draws.map(args=>args[0]/role.cellWidth),[...Array.from({length:24},(_,i)=>i),0,1])
  assert.ok(draws.every(args=>args[1]===0 && args[2]===192 && args[3]===208 && args[6]===192 && args[7]===208))
  f.callbacks.typing(false)
  assert.equal(f.read('currentMotion'),'idle')
})

test('three distinct rapid knocks queue each reaction, while a repeated id is not replayed', () => {
  const listeners=new Map(), played=[]
  let next, now=0
  const window={__TAURI__:{core:{invoke:async()=>{}},event:{listen:(name,fn)=>{listeners.set(name,fn);return Promise.resolve()}}}}
  const script=fs.readFileSync(path.join(__dirname,'..','tauri-prototype','pet-prototype-bridge.js'),'utf8')
  vm.runInNewContext(script,{window,document:{querySelector:()=>({addEventListener(){}})},console,
    Date:{now:()=>now},clearTimeout(){},setTimeout:(fn,delay)=>{next=()=>{now+=delay;fn()};return 1}})
  window.pet.onIncomingText((ticket,id,kind)=>{
    assert.equal(kind,'knock')
    played.push(id)
    window.pet.incomingActionResult(ticket,true)
  })
  const ids=[1,2,3].map(i=>i.toString(16).padStart(24,'0'))
  listeners.get('prototype-incoming')({payload:[ids[0],ids[1],ids[1],ids[2]].map(id=>({kind:'knock',id,ttlMs:5000}))})
  assert.deepEqual(played,[ids[0]])
  next()
  next()
  assert.deepEqual(played,ids)
})

test('idle breath stops on input, low power and hide; interrupted fade cannot overwrite typing', async () => {
  const f = fixture()
  const role = f.role('gentle')
  role.motions.think = {...role.motions.wave, sheet:'think.webp'}
  f.callbacks.role(role)
  assert.ok(f.classNames.has('breathing'))
  f.read("play('think')")
  assert.ok(!f.classNames.has('breathing'))
  await f.advance(16)
  f.callbacks.typing(true)
  const count = f.frames.length
  await f.advance(80)
  assert.equal(f.frames.length, count)
  assert.equal(f.read('currentMotion'), 'typing')
  f.callbacks.typing(false)
  f.callbacks.desktopSystem({lowPower:true})
  assert.ok(!f.classNames.has('breathing'))
  f.callbacks.desktopSystem({lowPower:false})
  assert.ok(f.classNames.has('breathing'))
  f.callbacks.visibility(false)
  assert.ok(!f.classNames.has('breathing'))
})

test('frame clock compensates for late callbacks without a catch-up burst', async () => {
  const f = fixture()
  const remaining = f.read('frameClock()')
  assert.equal(remaining(100), 100)
  await f.advance(112)
  assert.equal(remaining(100), 88)
  await f.advance(500)
  assert.equal(remaining(100), 75)
})

test('repeat playback reuses one small image and clears it on hide', async () => {
  const f = fixture()
  const play = () => f.read("playLocalAction({imageUrl:'sheet',frameWidth:32,frameHeight:32,frameCount:2,frameMs:100})")
  await play()
  await f.advance(200)
  await play()
  assert.equal(f.images.filter(image => image.src === 'sheet').length, 1)
  f.callbacks.visibility(false)
  assert.equal(f.read('cachedActionImage'), undefined)
})

test('built-in gestures preserve duration and anchor repeated columns on the desktop', async () => {
  for (const id of ['chibi-glasses','jingjing','xingjiuqi']) {
    const f = fixture({ids:[]})
    const file = id === 'chibi-glasses' ? 'pet.json' : 'roles/' + id + '/pet.json'
    const role = JSON.parse(fs.readFileSync(path.join(__dirname,'../assets',file),'utf8'))
    f.callbacks.role(role)
    const data = role.motions ?? f.read('petMotionData.motions')
    for (const [name,total] of Object.entries({wave:1305,jump:575,think:1600,lookAround:1020})) {
      const m = data[name]
      const times = m.delayMs ?? m.delay
      assert.equal(times.length,m.frames.length)
      assert.equal(times.reduce((sum,t)=>sum+t,0),total)
      assert.ok(m.frames.every(col=>m.offsets[col].length === 2))
    }
    const wave = data.wave
    assert.equal(wave.frames.at(-1),0)
    f.read("play('wave',true,false,true)")
    const start = f.boxes.length - 1
    await f.advance(1304)
    assert.deepEqual(f.boxes.slice(start).map(box=>box.slice(4,6)),
      Array.from(wave.frames,col=>[8+wave.offsets[col][0],wave.offsets[col][1]]))
    await f.advance(1305)
    assert.equal(f.read('currentMotion'),'idle')
  }
})
