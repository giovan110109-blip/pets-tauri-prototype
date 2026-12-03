const canvas = document.querySelector('#sprite')
const context = canvas.getContext('2d')
const sheet = new Image()
const reminderSheet = new Image()
const reactionSheet = new Image()
const typingSheet = new Image()
// 以待机图集为基准，补偿其他图集在素材中的亮度差异。
const sheetFilters = new Map([
  [reminderSheet, 'brightness(1.05)'],
  [reactionSheet, 'brightness(1.08)'],
  [typingSheet, 'brightness(1.09)'],
])
const messageButton = document.querySelector('#pet-message')
const heartButton = document.querySelector('#pet-heart')
const unreadDot = document.querySelector('#pet-unread-dot')

const think = { row: 7, frames: [0, 1, 2, 3, 3, 3, 4, 5], delay: 200 }
const typingMotion = {
  row: 0,
  frames: [0, 1, 2, 1, 2, 0, 1, 2, 1, 2, 0, 3],
  delay: [95, 145, 145, 145, 145, 90, 145, 145, 145, 145, 120, 480],
  loop: true,
}
const motions = {
  idle: { row: 0, frames: [0, 1, 2, 3, 4, 5], delay: 240, loop: true },
  runRight: { row: 1, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
  runLeft: { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: 75, loop: true },
  // 第 1、2 帧是抬手后的两个摆手姿势，第 3 帧换了另一只手。
  wave: { row: 3, frames: [0, 1, 2, 1, 2, 1, 2, 1, 0], delay: 145 },
  jump: { row: 4, frames: [0, 1, 2, 3, 4], delay: 115 },
  think,
  // 键盘素材加载前仍可播放原来的思考姿势。
  typing: { row: think.row, frames: [2, 3], delay: 600, loop: true },
  lookAround: { row: 8, frames: [0, 1, 2, 3, 4, 5], delay: 170 },
}
const reminderMotions = {
  lunch: { row: 0, frames: [0, 1, 2, 3, 4, 5], delay: [350, 350, 380, 560, 500, 360] },
  'end-of-day': { row: 1, frames: [0, 1, 2, 3, 4, 3, 4, 3, 5], delay: [380, 320, 240, 180, 180, 180, 180, 180, 500] },
  water: { row: 2, frames: [0, 1, 2, 3, 4, 5, 6, 7], delay: [220, 300, 220, 550, 270, 550, 360, 440] },
  stretch: { row: 3, frames: [0, 1, 2, 3, 2, 4, 5], delay: [230, 300, 350, 720, 240, 400, 360] },
  'look-away': { row: 4, frames: [0, 1, 2, 3, 4, 5], delay: [300, 420, 650, 650, 320, 380] },
}
const reactionMotions = {
  missYou: { row: 0, frames: [0, 1, 2, 1, 0], delay: [150, 230, 770, 220, 120] },
  loveYou: { row: 1, frames: [0, 1, 2, 1, 0], delay: [150, 230, 840, 180, 110] },
  hug: { row: 2, frames: [0, 1, 2, 1, 0], delay: [135, 185, 760, 175, 130] },
  cheer: { row: 3, frames: [0, 1, 2, 1, 2], delay: [150, 210, 125, 500, 130] },
  shy: { row: 4, frames: [0, 1, 2, 0], delay: [180, 370, 800, 160] },
}
const idleMotions = ['think', 'jump', 'lookAround']
const gestures = ['wave', ...idleMotions]
const reactions = Object.keys(reactionMotions)
const clickMotions = [...gestures, ...reactions]
const idleBlinkInterval = 11_000
const heartLitDuration = 3_500

let currentMotion = 'idle'
let isReminderMotion = false
let isVisible = false
let isTyping = false
let dragMotion
let lastIdleMotion
let lastGesture
let frameTimer
let idleTimer
let nextIdleBlink
let pressedPointer
let heartLitTimer
let heartLitUntil = 0
let pendingHeartId
let role
let roleSheets = new Map()
let roleEffects
let roleGeneration = 0

function draw(source, row, column, effect) {
  const { width, height } = canvas
  // 张开双臂时需要更宽的裁切范围，原图集仍按原宽度居中绘制。
  context.clearRect(0, 0, width, height)
  if (role?.motions) {
    const { cellWidth, cellHeight } = role
    const scale = height / cellHeight
    const renderWidth = cellWidth * scale
    context.drawImage(source, column * cellWidth, row * cellHeight, cellWidth, cellHeight,
      (width - renderWidth) / 2, 0, renderWidth, height)
    // 道具独立叠加，不改动角色原帧；没加载时基础动作照常播放。
    if (roleEffects?.naturalWidth && Number.isInteger(effect) && effect >= 0 &&
        (effect + 1) * cellWidth <= roleEffects.naturalWidth) {
      context.drawImage(roleEffects, effect * cellWidth, 0, cellWidth, cellHeight,
        (width - renderWidth) / 2, 0, renderWidth, height)
    }
    return
  }
  const frameWidth = source === reactionSheet ? width : 118
  context.drawImage(source, column * 192 + (192 - frameWidth) / 2, row * 208,
    frameWidth, height, (width - frameWidth) / 2, 0, frameWidth, height)
}

function playResting(restart = false) {
  play(isTyping ? 'typing' : dragMotion ?? 'idle', restart)
}

function play(name, restart = false, reminderMotion = false) {
  if (role?.motions && !role.motions[name]) {
    // 未随角色提供的动作只回到本角色待机，不借用另一角色的图集。
    name = 'idle'
    reminderMotion = false
  }
  if (name === currentMotion && !restart && isReminderMotion === reminderMotion) return
  currentMotion = name
  isReminderMotion = reminderMotion
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  if (restart || isTyping || dragMotion) nextIdleBlink = undefined
  const reminder = reminderMotions[name]
  const reaction = reactionMotions[name]
  const typing = name === 'typing' && typingSheet.naturalWidth ? typingMotion : undefined
  const roleMotion = role?.motions?.[name]
  const source = role?.motions ? roleSheets.get(roleMotion?.sheet) :
    typing ? typingSheet : reminder ? reminderSheet : reaction ? reactionSheet : sheet
  if (!source?.naturalWidth || !isVisible) return

  context.filter = role?.motions ? 'none' : (sheetFilters.get(source) ?? 'none')
  const motion = roleMotion ?? typing ?? reminder ?? reaction ?? motions[name]
  if (!motion) return
  const { row, frames, loop } = motion
  let delay = motion.delayMs ?? motion.delay
  if (name === 'loveYou' && heartLitUntil > performance.now() && Array.isArray(delay)) {
    // 延长比心完成的那一帧，不把抬手和收手也放慢。
    const extra = Math.max(0, heartLitUntil - performance.now() - delay.reduce((sum, ms) => sum + ms, 0))
    const pose = Math.floor(frames.length / 2)
    delay = delay.map((ms, index) => index === pose ? ms + extra : ms)
  }
  let index = 0
  function drawNext() {
    draw(source, row, frames[index], motion.effectFrames?.[index])
    let frameDelay = Array.isArray(delay) ? delay[index] : delay
    if (name === 'idle' && index === 0) {
      const now = performance.now()
      nextIdleBlink ??= now + idleBlinkInterval
      frameDelay = Math.max(0, nextIdleBlink - now)
    } else if (name === 'idle' && index === 1) {
      nextIdleBlink = performance.now() + idleBlinkInterval
    }
    index++
    if (loop && !reminderMotion && index === frames.length) index = 0
    frameTimer = setTimeout(index === frames.length ? playResting : drawNext, frameDelay)
  }
  drawNext()

  if (name === 'idle') {
    const first = lastIdleMotion === undefined
    idleTimer = setTimeout(() => {
      const choices = idleMotions.filter((motion) => motion !== lastIdleMotion && (!role?.motions || role.motions[motion]))
      if (!choices.length) return
      lastIdleMotion = first && choices.includes('jump') ? 'jump' : choices[Math.floor(Math.random() * choices.length)]
      play(lastIdleMotion)
    }, first ? 4_000 + Math.random() * 2_000 : 12_000 + Math.random() * 12_000)
  }
}

function playGesture(candidates) {
  if (!isVisible || isTyping || dragMotion || isReminderMotion) return
  const available = role?.motions ? candidates.filter((name) => roleSheets.get(role.motions[name]?.sheet)?.naturalWidth) : (reactionSheet.naturalWidth ? candidates : gestures)
  if (!available.length) return
  const choices = available.filter((motion) => motion !== lastGesture)
  const selectable = choices.length ? choices : available
  lastGesture = selectable[Math.floor(Math.random() * selectable.length)]
  play(lastGesture, true)
}

sheet.onload = () => {
  if (!role?.motions && !reminderMotions[currentMotion] && !reactionMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reminderSheet.onload = () => {
  if (!role?.motions && reminderMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reminderSheet.onerror = () => {
  if (reminderMotions[currentMotion]) playResting()
}
reactionSheet.onload = () => {
  if (!role?.motions && reactionMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reactionSheet.onerror = () => {
  if (reactionMotions[currentMotion]) playResting()
}
typingSheet.onload = () => {
  if (!role?.motions && currentMotion === 'typing') play(currentMotion, true, isReminderMotion)
}
sheet.src = '../assets/spritesheet.webp'
reminderSheet.src = '../assets/reminder-sprites.webp'
reactionSheet.src = '../assets/reaction-sprites.webp'
typingSheet.src = '../assets/typing-sprites.webp'
window.pet.onRole((visual) => {
  roleGeneration++
  pendingHeartId = undefined
  clearHeartFeedback()
  heartButton.disabled = false
  isReminderMotion = false
  dragMotion = undefined
  lastGesture = lastIdleMotion = undefined
  role = visual
  roleSheets = new Map()
  roleEffects = visual.effects ? new Image() : undefined
  if (roleEffects) roleEffects.src = '../assets/roles/' + visual.id + '/effects.svg'
  document.title = visual.displayName
  canvas.setAttribute('aria-label', visual.displayName)
  context.clearRect(0, 0, canvas.width, canvas.height)
  const generation = roleGeneration
  for (const name of new Set(Object.values(visual.motions ?? {}).map((m) => m.sheet))) {
    const image = new Image()
    roleSheets.set(name, image)
    image.onload = () => {
      if (generation !== roleGeneration || visual.motions[currentMotion]?.sheet !== name) return
      play(currentMotion, true, isReminderMotion)
    }
    image.onerror = () => {
      if (generation === roleGeneration && visual.motions[currentMotion]?.sheet === name && currentMotion !== 'idle') play('idle', true)
    }
    image.src = '../assets/roles/' + visual.id + '/' + name
  }
  playResting(true)
})
window.pet.onMotion((name) => {
  const source = reminderMotions[name] ? reminderSheet : reactionMotions[name] ? reactionSheet : sheet
  if (source !== sheet || gestures.includes(name) || name === 'typing') {
    // 提醒指定的表情也要完整播完，期间输入状态仍继续记录。
    const activeSheet = role?.motions ? roleSheets.get(role.motions[name]?.sheet) :
      name === 'typing' && typingSheet.naturalWidth ? typingSheet : source
    if (isVisible && !dragMotion && activeSheet && (activeSheet.naturalWidth || !activeSheet.complete)) play(name, true, true)
    return
  }
  dragMotion = name === 'runLeft' || name === 'runRight' ? name : undefined
  if (name === 'gesture') playGesture(clickMotions)
  else if (!isReminderMotion || dragMotion) playResting()
})
window.pet.onTyping((typing) => {
  if (typing === isTyping) return
  isTyping = typing
  if (!isReminderMotion) playResting()
})
window.pet.onVisibility((visible) => {
  if (visible === isVisible) return
  isVisible = visible
  playResting(true)
})

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || pressedPointer !== undefined) return
  pressedPointer = event.pointerId
  canvas.setPointerCapture(pressedPointer)
  window.pet.drag('start')
})
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerId === pressedPointer) window.pet.drag('move')
})
function finishDrag(event) {
  if (event.pointerId !== pressedPointer) return
  pressedPointer = undefined
  window.pet.drag(event.type === 'pointerup' ? 'end' : 'cancel')
}
canvas.addEventListener('pointerup', finishDrag)
canvas.addEventListener('pointercancel', finishDrag)
canvas.addEventListener('lostpointercapture', finishDrag)

window.pet.onChatUnread((unread) => {
  unreadDot.hidden = !unread
  messageButton.setAttribute('aria-label', unread ? '消息，有未读消息' : '消息')
})
messageButton.addEventListener('click', () => window.pet.openChat())
function clearHeartFeedback() {
  clearTimeout(heartLitTimer)
  heartLitUntil = 0
  heartButton.classList.remove('is-lit', 'is-pulsing')
}
heartButton.addEventListener('click', async () => {
  if (heartButton.classList.contains('is-pulsing')) {
    heartButton.classList.remove('is-pulsing')
    void heartButton.offsetWidth
  }
  clearTimeout(heartLitTimer)
  heartLitUntil = performance.now() + heartLitDuration
  heartButton.classList.add('is-lit', 'is-pulsing')
  heartLitTimer = setTimeout(clearHeartFeedback, heartLitDuration)
  if (!dragMotion) play('loveYou', true, true)
  heartButton.disabled = true
  const generation = roleGeneration
  try {
    pendingHeartId ??= crypto.randomUUID()
    const result = await window.pet.sendChat({ kind: 'heart', clientId: pendingHeartId })
    if (generation === roleGeneration && result.ok) pendingHeartId = undefined
  } finally {
    if (generation === roleGeneration) heartButton.disabled = false
  }
})
