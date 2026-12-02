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
let pendingHeartId

function draw(source, row, column) {
  const { width, height } = canvas
  // 张开双臂时需要更宽的裁切范围，原图集仍按原宽度居中绘制。
  const frameWidth = source === reactionSheet ? width : 118
  context.clearRect(0, 0, width, height)
  context.drawImage(source, column * 192 + (192 - frameWidth) / 2, row * 208,
    frameWidth, height, (width - frameWidth) / 2, 0, frameWidth, height)
}

function playResting(restart = false) {
  play(isTyping ? 'typing' : dragMotion ?? 'idle', restart)
}

function play(name, restart = false, reminderMotion = false) {
  if (name === currentMotion && !restart && isReminderMotion === reminderMotion) return
  currentMotion = name
  isReminderMotion = reminderMotion
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  if (restart || isTyping || dragMotion) nextIdleBlink = undefined
  const reminder = reminderMotions[name]
  const reaction = reactionMotions[name]
  const typing = name === 'typing' && typingSheet.naturalWidth ? typingMotion : undefined
  const source = typing ? typingSheet : reminder ? reminderSheet : reaction ? reactionSheet : sheet
  if (!source.naturalWidth || !isVisible) return

  context.filter = sheetFilters.get(source) ?? 'none'
  const { row, frames, delay, loop } = typing ?? reminder ?? reaction ?? motions[name]
  let index = 0
  function drawNext() {
    draw(source, row, frames[index])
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
      const choices = idleMotions.filter((motion) => motion !== lastIdleMotion)
      lastIdleMotion = first ? 'jump' : choices[Math.floor(Math.random() * choices.length)]
      play(lastIdleMotion)
    }, first ? 4_000 + Math.random() * 2_000 : 12_000 + Math.random() * 12_000)
  }
}

function playGesture(candidates) {
  if (!isVisible || isTyping || dragMotion || isReminderMotion) return
  const available = reactionSheet.naturalWidth ? candidates : gestures
  const choices = available.filter((motion) => motion !== lastGesture)
  lastGesture = choices[Math.floor(Math.random() * choices.length)]
  play(lastGesture, true)
}

sheet.onload = () => {
  if (!reminderMotions[currentMotion] && !reactionMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reminderSheet.onload = () => {
  if (reminderMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reminderSheet.onerror = () => {
  if (reminderMotions[currentMotion]) playResting()
}
reactionSheet.onload = () => {
  if (reactionMotions[currentMotion]) play(currentMotion, true, isReminderMotion)
}
reactionSheet.onerror = () => {
  if (reactionMotions[currentMotion]) playResting()
}
typingSheet.onload = () => {
  if (currentMotion === 'typing') play(currentMotion, true, isReminderMotion)
}
sheet.src = '../assets/spritesheet.webp'
reminderSheet.src = '../assets/reminder-sprites.webp'
reactionSheet.src = '../assets/reaction-sprites.webp'
typingSheet.src = '../assets/typing-sprites.webp'
window.pet.onMotion((name) => {
  const source = reminderMotions[name] ? reminderSheet : reactionMotions[name] ? reactionSheet : sheet
  if (source !== sheet || gestures.includes(name) || name === 'typing') {
    // 提醒指定的表情也要完整播完，期间输入状态仍继续记录。
    const activeSheet = name === 'typing' && typingSheet.naturalWidth ? typingSheet : source
    if (isVisible && !dragMotion && (activeSheet.naturalWidth || !activeSheet.complete)) play(name, true, true)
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
heartButton.addEventListener('click', async () => {
  heartButton.disabled = true
  try {
    pendingHeartId ??= crypto.randomUUID()
    const result = await window.pet.sendChat({ kind: 'heart', clientId: pendingHeartId })
    if (result.ok) pendingHeartId = undefined
  } finally {
    heartButton.disabled = false
  }
})
