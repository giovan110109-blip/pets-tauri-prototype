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
const heartFeedback = document.querySelector('#pet-heart-feedback')
const unreadDot = document.querySelector('#pet-unread-dot')
const incomingHeart = document.querySelector('#incoming-heart-effect')
let incomingHeartTimer
let pendingHeartSheet
const incomingText = document.querySelector('#incoming-text-effect')
let incomingTextTimer

const { motions, reminderMotions, reactionMotions, typingMotion } = globalThis.petMotionData
const gestures = ['wave', 'think', 'jump', 'lookAround']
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
let heartFeedbackTimer
let pendingHeartId
let heartRetryAt = 0
let role
let roleSheets = new Map()
let roleEffects
let roleGeneration = 0
let localActionGeneration = 0

function roleAsset(visual, name) {
  return visual.assetUrls?.[name] ?? '../assets/roles/' + visual.id + '/' + name
}

let pendingRoleCheck
window.pet.cancelRoleCheck?.((id) => {
  if (pendingRoleCheck === id) pendingRoleCheck = undefined
})
window.pet.checkRole?.(async (requestId, visual, activate) => {
  pendingRoleCheck = requestId
  try {
    const images = new Map()
    if (visual.motions) {
      await Promise.all([...new Set(Object.values(visual.motions).map(({sheet}) => sheet))].map(async (name) => {
        const image = new Image()
        image.src = roleAsset(visual, name)
        await image.decode()
        images.set(name, image)
      }))
      for (const motion of Object.values(visual.motions)) {
        const image = images.get(motion.sheet)
        if ((motion.row + 1) * visual.cellHeight > image.naturalHeight ||
            motion.frames.some((f) => (f + 1) * visual.cellWidth > image.naturalWidth)) throw new Error('frame outside image')
      }
    } else {
      await sheet.decode()
    }
    if (pendingRoleCheck !== requestId) return
    if (activate) applyVisual(visual, images)
    pendingRoleCheck = undefined
    window.pet.reportRoleCheck(requestId, true)
  } catch {
    if (pendingRoleCheck !== requestId) return
    pendingRoleCheck = undefined
    window.pet.reportRoleCheck(requestId, false)
  }
})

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
  const finishedPriorityMotion = isReminderMotion
  play(isTyping ? 'typing' : dragMotion ?? 'idle', restart)
  if (finishedPriorityMotion && isVisible) window.pet.incomingActionReady()
}

function legacyMotionSheet(name) {
  return name === 'typing' && typingSheet.naturalWidth ? typingSheet :
    reminderMotions[name] ? reminderSheet : reactionMotions[name] ? reactionSheet : sheet
}

function restingMotionChoices() {
  const names = role?.motions ? Object.keys(role.motions)
    : Object.keys({ ...motions, ...reminderMotions, ...reactionMotions })
  return names.filter((name) => name !== 'idle' &&
    (role?.motions ? roleSheets.get(role.motions[name].sheet) : legacyMotionSheet(name))?.naturalWidth)
}

function canStartIdleMotion() {
  return currentMotion === 'idle' && isVisible && !isTyping && !dragMotion && pressedPointer === undefined && !isReminderMotion
}

function scheduleIdleMotion() {
  const first = lastIdleMotion === undefined
  const generation = localActionGeneration
  idleTimer = setTimeout(async () => {
    const stillIdle = () => generation === localActionGeneration && currentMotion === 'idle' && isVisible
    if (!stillIdle()) return
    if (!canStartIdleMotion()) { scheduleIdleMotion(); return }
    const roleId = role?.id
    // Main returns only IDs for the visible role and only while no priority tasks are playing.
    const custom = roleId ? await window.pet.idleActionIds(roleId).catch(() => undefined) : []
    if (!stillIdle()) return
    if (!custom || !canStartIdleMotion()) { scheduleIdleMotion(); return }
    const choices = [
      ...restingMotionChoices().map((id) => ({ id, key: 'built-in:' + id })),
      ...custom.map((id) => ({ id, key: 'local:' + id, local: true })),
    ]
    const different = choices.filter(({ key }) => key !== lastIdleMotion)
    const pool = different.length ? different : choices
    if (!pool.length) { scheduleIdleMotion(); return }
    const choice = pool[Math.floor(Math.random() * pool.length)]
    lastIdleMotion = choice.key
    if (!choice.local) { play(choice.id, false, false, true); return }
    const action = await window.pet.idleAction(roleId, choice.id).catch(() => undefined)
    if (!stillIdle()) return
    if (!action || !canStartIdleMotion() || !await playLocalAction(action, true)) {
      if (currentMotion === 'idle' && isVisible && idleTimer === pendingTimer) scheduleIdleMotion()
    }
  }, first ? 4_000 + Math.random() * 2_000 : 12_000 + Math.random() * 12_000)
  const pendingTimer = idleTimer
}

function play(name, restart = false, reminderMotion = false, once = false) {
  if (role?.motions && !role.motions[name]) {
    // 未随角色提供的动作只回到本角色待机，不借用另一角色的图集。
    name = 'idle'
    reminderMotion = false
  }
  if (name === currentMotion && !restart && isReminderMotion === reminderMotion) return
  localActionGeneration++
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
    legacyMotionSheet(name)
  if (!role || !source?.naturalWidth || !isVisible) return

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
    if (name === 'idle' && frames.length > 1 && index === 0) {
      const now = performance.now()
      nextIdleBlink ??= now + idleBlinkInterval
      frameDelay = Math.max(0, nextIdleBlink - now)
    } else if (name === 'idle' && index === 1) {
      nextIdleBlink = performance.now() + idleBlinkInterval
    }
    if (name === 'idle' && frames.length === 1) return
    index++
    if (loop && !reminderMotion && !once && index === frames.length) index = 0
    frameTimer = setTimeout(index === frames.length ? playResting : drawNext, frameDelay)
  }
  drawNext()

  if (name === 'idle') scheduleIdleMotion()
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
  heartSheetReady(reactionSheet)
}
reactionSheet.onerror = () => {
  if (reactionMotions[currentMotion]) playResting()
  heartSheetReady(reactionSheet)
}
typingSheet.onload = () => {
  if (!role?.motions && currentMotion === 'typing') play(currentMotion, true, isReminderMotion)
}
sheet.src = '../assets/spritesheet.webp'
reminderSheet.src = '../assets/reminder-sprites.webp'
reactionSheet.src = '../assets/reaction-sprites.webp'
typingSheet.src = '../assets/typing-sprites.webp'
function applyVisual(visual, images) {
  const interruptedHeart = pendingHeartSheet || !incomingHeart.hidden
  localActionGeneration++
  roleGeneration++
  pendingHeartSheet = undefined
  pendingHeartId = undefined
  heartRetryAt = 0
  clearHeartFeedback()
  clearIncomingHeart()
  clearIncomingText()
  heartButton.disabled = false
  isReminderMotion = false
  dragMotion = undefined
  lastGesture = lastIdleMotion = undefined
  role = visual
  roleSheets = images
  roleEffects = visual.effects ? new Image() : undefined
  if (roleEffects) roleEffects.src = '../assets/roles/' + visual.id + '/effects.svg'
  document.title = visual.displayName
  canvas.setAttribute('aria-label', visual.displayName)
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  // 使用已解码的同一张图集先画一帧；即使窗口还没显示，也不把旧角色留在画布上。
  const idle = visual.motions?.idle
  context.filter = 'none'
  draw(idle ? images.get(idle.sheet) : sheet, idle?.row ?? 0, idle?.frames[0] ?? 0, idle?.effectFrames?.[0])
  playResting(true)
  if (interruptedHeart && isVisible) window.pet.incomingActionReady()
}

async function playLocalAction(action, ambient = false) {
  if ((ambient && !canStartIdleMotion()) || !isVisible || dragMotion || (isReminderMotion && !action.official) || (action.roleId && role?.id !== action.roleId)) return
  const generation = ++localActionGeneration
  const image = new Image()
  image.src = action.imageUrl
  try { await image.decode() } catch { return }
  if (generation !== localActionGeneration || !isVisible || dragMotion || (ambient && !canStartIdleMotion())) return
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  currentMotion = 'local-action'
  isReminderMotion = !ambient
  context.filter = 'none'
  const scale = canvas.height / action.frameHeight
  const width = action.frameWidth * scale
  let frame = 0
  function next() {
    if (generation !== localActionGeneration) return
    if (frame >= action.frameCount) return playResting(!ambient)
    context.clearRect(0, 0, canvas.width, canvas.height)
    const column = action.frames?.[frame] ?? frame
    const row = action.row ?? 0
    context.drawImage(image, column * action.frameWidth, row * action.frameHeight, action.frameWidth, action.frameHeight,
      (canvas.width - width) / 2, 0, width, canvas.height)
    const delay = action.delays?.[frame] ?? action.frameMs
    frame++
    frameTimer = setTimeout(next, delay)
  }
  next()
  return true
}
window.pet.onLocalAction?.((action) => void playLocalAction(action))
function clearIncomingHeart() {
  clearTimeout(incomingHeartTimer)
  incomingHeart.hidden = true
  canvas.classList.remove('heart-received')
}

function heartSheetReady(image) {
  if (pendingHeartSheet !== image) return
  pendingHeartSheet = undefined
  if (isVisible) window.pet.incomingActionReady()
}

let lastReceivedHeartId
function canPlayIncomingAction() {
  return isVisible && pressedPointer === undefined && !dragMotion && !isReminderMotion && incomingHeart.hidden
}

window.pet.onIncomingHeart?.((attempt, id) => {
  if (id === lastReceivedHeartId) {
    window.pet.incomingActionResult(attempt, true)
    return
  }
  if (!canPlayIncomingAction()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  const motion = role?.motions?.shy
  const source = role?.motions ? roleSheets.get(motion?.sheet) : reactionSheet
  // 图集仍在加载时不要把爱心标成播过；角色确实没提供害羞帧才只显示反馈。
  if (source && !source.complete && !source.naturalWidth) {
    pendingHeartSheet = source
    window.pet.incomingActionResult(attempt, false)
    return
  }
  clearIncomingText()
  clearIncomingHeart()
  void canvas.offsetWidth // Restart only the small fallback motion on repeated hearts.
  incomingHeart.hidden = false
  if (source?.naturalWidth) play('shy', true, true)
  else canvas.classList.add('heart-received')
  incomingHeartTimer = setTimeout(() => {
    clearIncomingHeart()
    if (isVisible && !isReminderMotion) window.pet.incomingActionReady()
  }, 1_400)
  lastReceivedHeartId = id
  window.pet.incomingActionResult(attempt, true)
})

function clearIncomingText() {
  clearTimeout(incomingTextTimer)
  if (incomingText) incomingText.hidden = true
  canvas.classList.remove('text-received')
  canvas.classList.remove('confirmation-received')
  if (incomingText) {
    incomingText.textContent = '···'
    incomingText.ariaLabel = '收到新消息'
  }
}

window.pet.onIncomingConfirmation?.((attempt) => {
  if (!canPlayIncomingAction() || isTyping) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  clearIncomingText()
  void canvas.offsetWidth
  incomingText.textContent = '收到啦'
  incomingText.ariaLabel = '对方已确认提醒'
  incomingText.hidden = false
  canvas.classList.add('confirmation-received')
  incomingTextTimer = setTimeout(clearIncomingText, 1_400)
  window.pet.incomingActionResult(attempt, true)
})

window.pet.onIncomingText?.((attempt) => {
  if (!canPlayIncomingAction() || isTyping) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  clearIncomingText()
  void canvas.offsetWidth
  incomingText.hidden = false
  const source = role?.motions ? roleSheets.get(role.motions.lookAround?.sheet) : sheet
  if (source?.naturalWidth) play('lookAround', true, false, true)
  else canvas.classList.add('text-received')
  incomingTextTimer = setTimeout(clearIncomingText, 1_400)
  window.pet.incomingActionResult(attempt, true)
})

window.pet.onMotion((name) => {
  const source = reminderMotions[name] ? reminderSheet : reactionMotions[name] ? reactionSheet : sheet
  if (source !== sheet || gestures.includes(name) || name === 'typing') {
    // 提醒指定的表情也要完整播完，期间输入状态仍继续记录。
    const activeSheet = role?.motions ? roleSheets.get((role.motions[name] ?? role.motions.idle)?.sheet) :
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
  if (!visible) { clearIncomingHeart(); clearIncomingText() }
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
function displayHeartFeedback(message) {
  if (!heartFeedback || typeof message !== 'string' || !message) return
  clearTimeout(heartFeedbackTimer)
  heartFeedback.textContent = message
  heartFeedback.hidden = false
  heartFeedbackTimer = setTimeout(() => {
    heartFeedback.hidden = true
    heartFeedback.textContent = ''
  }, heartLitDuration)
}

heartButton.addEventListener('click', async () => {
  if (heartRetryAt > performance.now()) {
    displayHeartFeedback('请等 ' + Math.ceil((heartRetryAt - performance.now()) / 1000) + ' 秒再试。')
    return
  }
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
    if (generation === roleGeneration) {
      if (result.ok) pendingHeartId = undefined
      if (!result.ok && Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0) {
        heartRetryAt = performance.now() + result.retryAfterSeconds * 1000
      }
      if (result.ok || result.retryAfterSeconds) displayHeartFeedback(result.message)
    }
  } catch {
    if (generation === roleGeneration) displayHeartFeedback('发送失败，请稍后重试。')
  } finally {
    if (generation === roleGeneration) heartButton.disabled = false
  }
})
