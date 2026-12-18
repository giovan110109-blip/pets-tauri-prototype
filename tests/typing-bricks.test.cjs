const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {measure, makeBrick, advance, mount, keyLabel, validLabel, contacts, collide, simulate, keycapFont} = require('../ui/typing-bricks')
const silhouette = {left: 47, right: 130, start: 78, floor: 143}
const random = () => .5

test('release starts from rest and accelerates before the first contact', () => {
  const brick = makeBrick(silhouette, 176, 1, random)
  let prev = brick.y
  assert.equal(brick.vy, 0)
  advance(brick, 1 / 60)
  const step = brick.y - prev
  prev = brick.y
  advance(brick, 1 / 60)
  assert.ok(brick.y - prev > step)
  assert.equal(brick.bounces, 0)
  assert.equal(brick.opacity, 1)
})

test('the rotated corner stays above the floor, rebounds lose height, then settles and fades', () => {
  const brick = makeBrick(silhouette, 176, -1, random)
  const heights = [0, 0, 0]
  for (let i = 0; i < 1000 && brick.rest === null; i++) {
    advance(brick, 1 / 120)
    const corner = brick.half * (Math.abs(Math.sin(brick.angle)) + Math.abs(Math.cos(brick.angle)))
    assert.ok(brick.y + corner <= brick.floor + 1e-8)
    if (brick.bounces) heights[brick.bounces] = Math.max(heights[brick.bounces], brick.floor - brick.y - corner)
    assert.equal(brick.opacity, 1)
  }
  assert.equal(brick.bounces, 2)
  assert.ok(heights[1] > heights[2] && heights[2] > 0)
  assert.ok(heights[1] < (silhouette.floor - silhouette.start) / 4)
  assert.equal(brick.y + brick.half, brick.floor)
  assert.equal(brick.rest, 0)
  advance(brick, .12)
  assert.equal(brick.opacity, 1)
  advance(brick, .21)
  assert.ok(brick.opacity > 0 && brick.opacity < 1)
  advance(brick, .4)
  assert.equal(brick.opacity, 0)
})

test('typing pose defines keyboard, side margins and foot-level ground, respecting scaled artwork', () => {
  const width = 80, height = 100
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 20; y < 90; y++) for (let x = 22; x < 56; x++) data[(y * width + x) * 4 + 3] = 255
  const measured = measure({width,height,data}, 160, 160, 8, 0)
  assert.equal(measured.floor, 144)
  assert.equal(measured.left, 52)
  assert.equal(measured.right, 118)
  const left = makeBrick(measured, 176, -1, random)
  const right = makeBrick(measured, 176, 1, random)
  assert.ok(left.x + left.half < measured.left)
  assert.ok(right.x - right.half > measured.right)
  assert.equal(makeBrick({...measured,right:173}, 176, 1, random), null)
  assert.equal(measure({width,height,data:new Uint8ClampedArray(data.length)},160,160), null)
})

test('controller bounds rapid input, uses both sides with different colors, and clears when motion is reduced', () => {
  const names = ['document','matchMedia','requestAnimationFrame','cancelAnimationFrame','performance']
  const originals = names.map(n => Object.getOwnPropertyDescriptor(globalThis,n))
  let now = 900, mediaChange, seq = 0
  const callbacks = new Map(), elements = new Set(), media = {matches:false, addEventListener(_, f) {mediaChange=f}}
  const inject = (name,value) => Object.defineProperty(globalThis,name,{value,configurable:true,writable:true})
  inject('document',{createElement(){return {style:{colors:{},setProperty(key,value){this.colors[key]=value}},remove(){elements.delete(this)}}}})
  inject('matchMedia',() => media)
  inject('requestAnimationFrame',f => {callbacks.set(++seq,f);return seq})
  inject('cancelAnimationFrame',id => callbacks.delete(id))
  inject('performance',{now:() => now})
  try {
    const instance = mount({clientWidth:176,append(el){elements.add(el)}})
    let measures = 0
    const bounds = () => {measures++; return silhouette}
    instance.spawn('A',bounds)
    now+=100
    instance.spawn('Z',bounds)
    assert.equal(elements.size,2)
    assert.deepEqual([...elements].map(el => el.textContent), ['A','Z'])
    const [left,right] = elements
    assert.ok(parseFloat(left.style.transform.slice(10)) < silhouette.left)
    assert.ok(parseFloat(right.style.transform.slice(10)) > silhouette.right)
    assert.notEqual(left.style.colors['--brick-base'],right.style.colors['--brick-base'])
    instance.spawn('Ctrl',bounds)
    instance.spawn('C',bounds)
    assert.equal(elements.size,2)
    for (let i=0;i<8;i++) {
      now += 16.67
      for (const [id,cb] of [...callbacks]) {callbacks.delete(id);cb(now)}
    }
    assert.deepEqual([...elements].slice(2).map(el=>el.textContent), ['Ctrl','C'])
    const ctrl = [...elements][2]
    assert.ok(parseFloat(ctrl.style.colors['--brick-font']) < 7)
    let maximum = elements.size
    for (let i=0;i<60;i++) {
      now += 16.67
      for (const [id,cb] of [...callbacks]) {callbacks.delete(id);cb(now)}
      if (i % 5 === 0) instance.spawn('W',bounds)
      maximum = Math.max(maximum,elements.size)
    }
    assert.ok(maximum > 2 && maximum <= 9)
    assert.equal(measures,1)
    assert.equal(callbacks.size,1)
    media.matches = true
    mediaChange(media)
    instance.spawn('A',bounds)
    assert.equal(elements.size,0)
    assert.equal(callbacks.size,0)
  } finally {
    for (const [i,n] of names.entries()) {
      if (originals[i]) Object.defineProperty(globalThis,n,originals[i])
      else delete globalThis[n]
    }
  }
})

test('key labels fit the inner face at normal and tight sizes, with cached glyph metrics', () => {
  let measures = 0
  const context = {measureText(label) {
    measures++
    const width = {Home: 30, Pause: 30, Shift: 23, '▶Ⅱ': 19, '英数': 20, W: 9}[label]
    return {width, actualBoundingBoxLeft: label === 'W' ? 0 : 1, actualBoundingBoxRight: width}
  }}
  const widths = new Map()
  for (const size of [13, 16, 18]) {
    for (const label of ['Home', 'Pause', 'Shift', '▶Ⅱ', '英数', 'W']) {
      const font = keycapFont(label, size, context, widths)
      assert.ok(font * widths.get(label) <= size - 4, label)
      assert.ok(font > 0)
    }
  }
  assert.equal(measures, 6)
  assert.equal(keycapFont('W', 14, context, widths), 9)
})

test('ships as an aria-hidden click-through layer, no keyboard input recorded in the renderer', () => {
  const read = (filename) => fs.readFileSync(path.join(__dirname,'..',filename),'utf8')
  assert.match(read('ui/pet.html'), /id="typing-bricks" aria-hidden="true"/)
  assert.match(read('ui/pet.css'), /#typing-bricks\s*\{[^}]*pointer-events:\s*none/)
  assert.match(read('tauri-prototype/prepare-frontend.mjs'), /'typing-bricks\.js'/)
  assert.match(read('ui/pet.js'), /document\.hasFocus\(\)/)
  assert.doesNotMatch(read('tauri-prototype/pet-prototype-bridge.js'), /prototype-typing-bricks/)
  assert.doesNotMatch(read('ui/typing-bricks.js'), /keydown|localStorage|fetch\(/)
})

test('trusted physical key presses include modifiers, punctuation, numpad and function keys', () => {
  const event = {isTrusted:true,key:'q',target:{}}
  for (const [input,label] of [
    [{key:'q'},'Q'], [{key:'Control', code:'ControlLeft', ctrlKey:true},'Ctrl'],
    [{key:'c', code:'KeyC', ctrlKey:true},'C'], [{key:'!', code:'Digit1', shiftKey:true},'1'],
    [{key:'2', code:'Numpad2'},'2'], [{key:'?', code:'Slash'},'/'],
    [{key:' ', code:'Space'},'␣'], [{key:'Enter', code:'Enter'},'↵'],
    [{key:'ArrowRight'},'→'], [{key:'F19'},'F19'], [{key:'Meta'},'Cmd'], [{key:'Fn'},'Fn'],
  ]) assert.equal(keyLabel({...event,...input}),label)
  for (const rejected of [{isTrusted:false}, {defaultPrevented:true}, {isComposing:true}, {repeat:true},
    {key:'Unidentified'}, {key:'中'}, {key:'raw text'},
    {target:{isContentEditable:true}}, {target:{closest:()=>({})}}]) {
    assert.equal(keyLabel({...event,...rejected}), null)
  }
})

test('the renderer accepts all native Mac keycap labels and no unrecognized strings', () => {
  const native = fs.readFileSync(path.join(__dirname,'../tauri-prototype/src/mac_keycaps.rs'),'utf8')
  const labels = native.slice(native.indexOf('fn physical_label('), native.indexOf('fn keycap('))
    .matchAll(/=> (?:\(|return Some\()?"((?:[^"\\]|\\.)+)"/g)
  let count = 0
  for (const [,raw] of labels) {
    const label = JSON.parse('"'+raw+'"')
    assert.equal(validLabel(label),true,label)
    count++
  }
  assert.ok(count > 75)
  for (const invalid of ['<img>', 'NotAKey', 'typed text', '\n', null]) assert.equal(validLabel(invalid),false)
})

test('pet view shows the first real key, accepts cross-app events, and clears on blur or privacy pause', () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(path.join(__dirname,'../ui/pet.js'),'utf8')
  const listeners = {}, effects = []
  let nativeKey, nativeClear
  let focused = false
  let timers = 0
  const state = {
    window: {addEventListener: (name, fn) => { listeners[name] = fn },
      pet:{onKeycap:fn => {nativeKey = fn},onKeycapsClear:fn => {nativeClear = fn}}},
    document: {hasFocus: () => focused},
    petTypingBricks: {keyLabel,validLabel},
    typingBricks: {spawn: label => effects.push(label), clear: () => effects.push('clear')},
    isVisible: true, dragMotion: undefined, pressedPointer: undefined, lowPower: false,
    localTypingTimer: undefined,
    clearTimeout() {}, setTimeout: () => ++timers,
    readTypingBounds() {}, syncTyping() { state.currentMotion = 'typing' },
  }
  const start = source.indexOf('function showKeycap(')
  const end = source.indexOf('window.pet.onMusicAudio', start)
  assert.ok(start >= 0 && end > start)
  vm.runInNewContext(source.slice(start,end), state)
  listeners.keydown({isTrusted:true,key:'a',target:{}})
  assert.deepEqual(effects, [])
  focused = true
  listeners.keydown({isTrusted:true,key:'a',target:{}})
  listeners.keydown({isTrusted:true,key:'z',target:{}})
  assert.deepEqual(effects, ['A','Z'])
  nativeKey('A') // A focused press does not get rendered again by the native hook.
  focused = false
  listeners.blur()
  nativeKey('Ctrl')
  nativeKey('9')
  nativeKey('raw text')
  nativeClear()
  assert.deepEqual(effects, ['A','Z','clear','Ctrl','9','clear'])
  assert.equal(state.localTypingTimer, undefined)
})

test('angled keycaps separate at contact and rebound without crossing', () => {
  const first = {...makeBrick(silhouette, 176, -1, random), x: 35, y: 105, angle: .3, vx: 90, vy: 0, spin: 0}
  const second = {...makeBrick(silhouette, 176, -1, random), x: 47, y: 105, angle: -.45, vx: -90, vy: 0, spin: 0}
  assert.ok(contacts(first,second).length)
  assert.ok(collide(first,second))
  assert.equal(contacts(first,second).length,0)
  assert.ok(first.vx < 0 && second.vx > 0)
})

test('rapid falling keys resolve repeated and floor-level contacts, then disappear', () => {
  const bodies = []
  for (let frame=0;frame<300;frame++) {
    if (frame < 44 && frame%5 === 0) {
      const b = makeBrick(silhouette,176,-1,random)
      if (bodies.every(other => contacts(b,other).length === 0)) bodies.push(b)
    }
    simulate(bodies, 1/120)
    for (let i=0;i<bodies.length;i++) {
      const a=bodies[i]
      if (!a.opacity) continue
      const corner=a.half*(Math.abs(Math.sin(a.angle))+Math.abs(Math.cos(a.angle)))
      assert.ok(a.y+corner <= a.floor+1e-6)
      for (const b of bodies.slice(i+1)) {
        if (b.opacity) assert.ok((contacts(a,b)[0]?.depth ?? 0) < .15)
      }
    }
  }
  assert.ok(bodies.length > 2)
  assert.ok(bodies.every(b=>!b.opacity))
})

test('Windows background typing renders one anonymous brick and ignores focused duplicates', () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(path.join(__dirname, '../ui/pet.js'), 'utf8')
  const start = source.indexOf('window.pet.onTypingBrick?.(')
  assert.ok(start >= 0)
  const listener = source.slice(start, source.indexOf('function clearKeycaps()', start))
  const labels = []
  let focused = false, pulse
  const bricks = require('../ui/typing-bricks')
  vm.runInNewContext(listener, {
    window: {pet: {onTypingBrick: cb => { pulse = cb }}},
    document: {hasFocus: () => focused},
    showKeycap: label => labels.push(label),
    petTypingBricks: bricks,
  })
  pulse('private input')
  focused = true
  pulse('not duplicated')
  assert.equal(bricks.validLabel(bricks.anonymousLabel), true)
  assert.deepEqual(labels, [bricks.anonymousLabel])
})
