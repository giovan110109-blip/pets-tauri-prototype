const canvas = document.querySelector('#sprite')
const context = canvas.getContext('2d')
const typingBricks = globalThis.petTypingBricks?.mount(document.querySelector('#typing-bricks'))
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
const haleyFrames = new WeakMap()
const messageButton = document.querySelector('#pet-message')
const heartButton = document.querySelector('#pet-heart')
const incomingHeart = document.querySelector('#incoming-heart-effect')
const heartRain = document.querySelector('#heart-rain')
const knockTap = document.querySelector('#knock-tap')
let incomingHeartTimer
let pendingHeartSheet
const incomingText = document.querySelector('#incoming-text-effect')
const musicNotes = document.querySelector('#music-notes')
const MUSIC = 'enjoyMusic'
const MUSIC_RETURN_IDLE_MS = 520
let musicResumeTimer, musicNeedsIdle = false
let incomingTextTimer

const { motions, reminderMotions, reactionMotions, typingMotion } = globalThis.petMotionData
const gestures = ['wave', 'think', 'jump', 'lookAround']
const reactions = Object.keys(reactionMotions)
const reservedRandomMotions = new Set(['idle','runLeft','runRight','typing',MUSIC])
const idleBlinkInterval = 11_000
const heartLitDuration = 3_500

let currentMotion = 'idle'
let isReminderMotion = false
const RANK={idle:0,input:1,friend:2,reminder:3,explicit:4}
let motionRank=RANK.idle
let motionEpoch=0
let activeScheduled, queuedScheduled=[]
function canStartMotion(rank) {
  return isVisible && ((pressedPointer===undefined&&!dragMotion)||rank===RANK.explicit) && rank>=motionRank
}
function queueScheduled(start) {
  if (!isVisible) return
  queuedScheduled.push({start, until:performance.now()+25_000})
  if(queuedScheduled.length>3)queuedScheduled.shift()
  if(motionRank<RANK.reminder)pumpScheduled()
}
function pumpScheduled(){
  if(!isVisible||dragMotion||pressedPointer!==undefined||motionRank>=RANK.reminder)return false
  queuedScheduled=queuedScheduled.filter(item=>item.until>performance.now())
  activeScheduled=queuedScheduled.shift()
  if(!activeScheduled)return false
  activeScheduled.start()
  return true
}
function keepInterruptedReminder(rank){
  if(rank!==RANK.explicit||!activeScheduled)return
  if(activeScheduled.until>performance.now())queuedScheduled=[activeScheduled,...queuedScheduled].slice(0,3)
  activeScheduled=undefined
}
function finishMotion(restart=true){
  if(motionRank===RANK.reminder)activeScheduled=undefined
  motionRank=RANK.idle
  playResting(restart)
}

let isVisible = false
let windowVisible = false, systemAsleep = false, lowPower = false
let isTyping = false, desktopTyping = false, localTypingTimer
let isMusicActive = false
let musicRevision = 0
let musicChoice, musicChoiceRequest = 0
let dragMotion
let lastIdleMotion
let randomMotionPending
const randomActionRetryAfter = new Map()
let cachedActionImage
let frameTimer
let idleTimer
let nextIdleBlink
let pressedPointer
let heartLitTimer
let heartLitUntil = 0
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
  if(activate){roleGeneration++;resetSurface()}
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
    if(isVisible)playResting(true)
  }
})

function softenHaleyFrame(source, x, y, width, height) {
  const key = x + ':' + y
  const frames = haleyFrames.get(source) ?? new Map()
  if (frames.has(key)) return frames.get(key)
  const frame = document.createElement('canvas')
  frame.width = width
  frame.height = height
  const painter = frame.getContext('2d', { willReadFrequently:true })
  if (!painter) return
  painter.drawImage(source, x, y, width, height, 0, 0, width, height)
  const pixels = painter.getImageData(0, 0, width, height)
  const data = pixels.data, original = data.slice(), stride = width * 4
  // 海莉的旧帧把抠图残留编码进了不透明的轮廓。只降低轮廓和红绿色边的覆盖率，保留内部像素。
  for (let row = 4; row < height - 4; row++) {
    for (let col = 4; col < width - 4; col++) {
      const i = row * stride + col * 4 + 3
      const alpha = original[i]
      if (!alpha) continue
      const near = Math.min(alpha, original[i-4], original[i+4], original[i-stride], original[i+stride],
        original[i-stride-4], original[i-stride+4], original[i+stride-4], original[i+stride+4])
      const far = Math.min(near, original[i-8], original[i+8], original[i-2*stride], original[i+2*stride])
      const red = original[i-3], green = original[i-2], blue = original[i-1]
      const spill = (red >= 135 && red > green * 2.25 && red > blue * 1.6) ||
        (green >= 80 && green > red * 1.4 && green > blue * 1.3)
      const atEdge = spill && Math.min(far, original[i-16], original[i+16], original[i-4*stride], original[i+4*stride],
        original[i-3*stride-12], original[i-3*stride+12], original[i+3*stride-12], original[i+3*stride+12]) < 96
      if (far < 96 || atEdge) data[i] = (alpha + 4 * near + 5 * far) * (atEdge ? 0.02 : 0.1)
    }
  }
  painter.putImageData(pixels, 0, 0)
  frames.set(key, frame)
  haleyFrames.set(source, frames)
  return frame
}

// Preserve the normal height. Extra-wide custom frames fit without cutting off
// props or feet; keep their baseline aligned with the ordinary role.
function fittedFrame(frameWidth, frameHeight, [dx, dy] = [0, 0]) {
  const scale = Math.min(canvas.width / frameWidth, canvas.height / frameHeight)
  const width = frameWidth * scale, height = frameHeight * scale
  return [(canvas.width - width) / 2 + dx * scale, canvas.height - height + dy * scale, width, height]
}

function draw(source, row, column, effect, offset) {
  const { width, height } = canvas
  context.clearRect(0, 0, width, height)
  if (role?.motions) {
    const { cellWidth, cellHeight } = role
    const destination = fittedFrame(cellWidth, cellHeight, offset)
    let x = column * cellWidth, y = row * cellHeight
    // 打字、吃饭和喝水使用另一批已经清理过边缘的素材。
    if (role.id === 'public-21c37850bd872a367430a3fb30aeda33' && cellWidth === 192 && cellHeight === 208 &&
        !['typing', 'lunch', 'water'].some((name) => role.motions[name]?.row === row && roleSheets.get(role.motions[name].sheet) === source)) {
      const softened = softenHaleyFrame(source, x, y, cellWidth, cellHeight)
      if (softened) { source = softened; x = y = 0 }
    }
    context.drawImage(source, x, y, cellWidth, cellHeight, ...destination)
    // 道具独立叠加，不改动角色原帧；没加载时基础动作照常播放。
    if (roleEffects?.naturalWidth && Number.isInteger(effect) && effect >= 0 &&
        (effect + 1) * cellWidth <= roleEffects.naturalWidth) {
      context.drawImage(roleEffects, effect * cellWidth, 0, cellWidth, cellHeight, ...destination)
    }
    return
  }
  context.drawImage(source, column * 192, row * 208, 192, 208, ...fittedFrame(192, 208, offset))
}

function hasMusicMotion() {
  if (!musicChoice) return false
  if (!musicChoice.builtIn) return true
  const m = role?.motions?.[MUSIC]
  return Boolean(m?.frames?.length && roleSheets.get(m.sheet)?.naturalWidth)
}

function reportMusicRole() {
  const ready = isVisible && hasMusicMotion()
  window.pet.musicReady?.(ready ? role.id : null, ready ? musicChoice.action.id : null)
}

function canReturnToMusic() {
  return isVisible && isMusicActive && !dragMotion && !isTyping && pressedPointer === undefined &&
    incomingHeart.hidden && incomingText?.hidden !== false && hasMusicMotion()
}

function restingMotion() {
  if (dragMotion) return dragMotion
  if (pressedPointer!==undefined) return 'idle'
  if (isTyping && incomingHeart.hidden && incomingText?.hidden !== false) return 'typing'
  if (!musicNeedsIdle && canReturnToMusic()) return MUSIC
  return 'idle'
}

function resetMusicResume() {
  clearTimeout(musicResumeTimer)
  musicResumeTimer = undefined
  musicNeedsIdle = false
}

function holdMusicResume() {
  clearTimeout(musicResumeTimer)
  musicResumeTimer = undefined
  if (isMusicActive && hasMusicMotion()) musicNeedsIdle = true
}

function waitInIdleBeforeMusic() {
  if (!musicNeedsIdle || musicResumeTimer !== undefined || !canReturnToMusic() ||
      currentMotion !== 'idle' || isReminderMotion) return
  const returningRole = role
  musicResumeTimer = setTimeout(() => {
    musicResumeTimer = undefined
    if (role !== returningRole || currentMotion !== 'idle' || isReminderMotion || !canReturnToMusic()) return
    musicNeedsIdle = false
    playResting()
  }, MUSIC_RETURN_IDLE_MS)
}

function playResting(restart = false) {
  const finishedPriorityMotion = isReminderMotion
  if(!isVisible)return
  if(dragMotion||pressedPointer!==undefined){
    if(currentMotion===MUSIC)holdMusicResume()
    if(motionRank===RANK.explicit&&currentMotion===(dragMotion||'idle')&&!restart)return
    play(dragMotion||'idle',restart,false,false,undefined,RANK.explicit)
    return
  }
  if(motionRank>=RANK.friend)return
  if(pumpScheduled())return
  motionRank=RANK.idle
  if ((currentMotion !== 'idle' && currentMotion !== MUSIC) ||
      (currentMotion === MUSIC && !canReturnToMusic())) holdMusicResume()
  play(restingMotion(), restart)
  waitInIdleBeforeMusic()
  if (finishedPriorityMotion && isVisible) window.pet.incomingActionReady()
}

function legacyMotionSheet(name) {
  return name === 'typing' && typingSheet.naturalWidth ? typingSheet :
    reminderMotions[name] ? reminderSheet : reactionMotions[name] ? reactionSheet : sheet
}

function restingMotionChoices() {
  const names = role?.motions ? Object.keys(role.motions)
    : Object.keys({ ...motions, ...reminderMotions, ...reactionMotions })
  return names.filter((name) => !reservedRandomMotions.has(name) &&
    (role?.motions ? roleSheets.get(role.motions[name].sheet) : legacyMotionSheet(name))?.naturalWidth)
}

function canStartIdleMotion() {
  return currentMotion === 'idle' && motionRank===RANK.idle && isVisible && !isTyping && !dragMotion && pressedPointer === undefined && !isReminderMotion
}

async function playRandomMotion(explicit=false) {
  const allowed=()=>explicit?canStartMotion(RANK.explicit)&&pressedPointer===undefined&&(!dragMotion):canStartIdleMotion()
  if (randomMotionPending || !allowed()) return
  const previous = localActionGeneration, roleId = role?.id
  const stillIdle = () => previous === localActionGeneration && role?.id === roleId && allowed()
  const ticket=randomMotionPending={}
  try {
    // This IPC only reads local/cached actions. Never wait for a download on click.
    const custom = roleId ? await window.pet.idleActionIds(roleId).catch(() => undefined) : []
    if (!stillIdle() || !custom) return
    const choices = [
      ...restingMotionChoices().map((id) => ({ id, key: 'built-in:' + id })),
      ...custom.filter((id) => (randomActionRetryAfter.get(id) ?? 0) <= performance.now())
        .map((id) => ({ id, key: 'local:' + id, local: true })),
    ]
    const different = choices.filter(({ key }) => key !== lastIdleMotion)
    const pool = different.length ? different : choices
    if (!pool.length) return
    const choice = pool[Math.floor(Math.random() * pool.length)]
    if (!choice.local) {
      lastIdleMotion = choice.key
      play(choice.id,false,false,true,undefined,explicit?RANK.explicit:RANK.idle)
      return true
    }
    const action = await window.pet.idleAction(roleId, choice.id).catch(() => undefined)
    if (action && stillIdle() && await playLocalAction(action, true, undefined, explicit?RANK.explicit:RANK.idle)) {
      lastIdleMotion = choice.key
      return true
    }
    // Skip a missing/damaged file briefly while the background cache repairs it.
    if (role?.id === roleId && allowed()) {
      if (randomActionRetryAfter.size >= 128) randomActionRetryAfter.clear()
      randomActionRetryAfter.set(choice.id, performance.now() + 60_000)
    }
  } finally {
    if(randomMotionPending===ticket)randomMotionPending=undefined
  }
}

function scheduleIdleMotion() {
  if (lowPower||pressedPointer!==undefined||dragMotion) return
  const first = lastIdleMotion === undefined
  idleTimer = setTimeout(async () => {
    if (currentMotion !== 'idle' || !isVisible || idleTimer !== pendingTimer) return
    if (lowPower) return
    const played = await playRandomMotion()
    if (!played && !lowPower && currentMotion === 'idle' && isVisible && idleTimer === pendingTimer) scheduleIdleMotion()
  }, first ? 4_000 + Math.random() * 2_000 : 12_000 + Math.random() * 12_000)
  const pendingTimer = idleTimer
}

function play(name, restart = false, reminderMotion = false, once = false, pose,
  rank=reminderMotion?RANK.friend:name===MUSIC||name==='typing'?RANK.input:RANK.idle) {
  if(!canStartMotion(rank))return false
  keepInterruptedReminder(rank)
  motionRank=rank
  const customMusic = name === MUSIC && !once && !reminderMotion && !musicChoice?.builtIn ? musicChoice : undefined
  if (!customMusic && role?.motions && !role.motions[name]) {
    // 未随角色提供的动作只回到本角色待机，不借用另一角色的图集。
    name = 'idle'
    reminderMotion = false
  }
  if (name === currentMotion && !restart && isReminderMotion === reminderMotion) return true
  if (name !== 'idle' && name !== MUSIC) holdMusicResume()
  const generation=++localActionGeneration
  const previous = currentMotion
  currentMotion = name
  if (name === 'idle' && !once && rank === RANK.idle && !lowPower && isVisible) canvas.classList.add('breathing')
  else canvas.classList.remove('breathing')
  if (musicNotes) musicNotes.hidden = !(name === MUSIC && isMusicActive && isVisible && hasMusicMotion() && !lowPower)
  isReminderMotion = rank>=RANK.friend
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  if (restart || isTyping || dragMotion) nextIdleBlink = undefined
  const reminder = reminderMotions[name]
  const reaction = reactionMotions[name]
  const typing = name === 'typing' && typingSheet.naturalWidth ? typingMotion : undefined
  const roleMotion = role?.motions?.[name]
  const source = customMusic?.image ?? (role?.motions ? roleSheets.get(roleMotion?.sheet) :
    legacyMotionSheet(name))
  if(!role||!source?.naturalWidth){
    if(rank>=RANK.friend)frameTimer=setTimeout(()=>{if(generation===localActionGeneration)finishMotion()},220)
    return false
  }

  context.filter = customMusic || role?.motions ? 'none' : (sheetFilters.get(source) ?? 'none')
  const motion = customMusic?.motion ?? roleMotion ?? typing ?? reminder ?? reaction ?? motions[name]
  if (!motion) return
  const { row, frames, loop } = motion
  if (pose && frames.length) {
    const index = Math.min(frames.length - 1, Math.floor(frames.length / 4))
    draw(source, row, frames[index], undefined, motion.offsets?.[frames[index]])
    frameTimer = setTimeout(()=>{if(generation===localActionGeneration)finishMotion()},pose.holdMs)
    return
  }
  let delay = motion.delayMs ?? motion.delay
  if (name === 'loveYou' && heartLitUntil > performance.now() && Array.isArray(delay)) {
    // 延长比心完成的那一帧，不把抬手和收手也放慢。
    const extra = Math.max(0, heartLitUntil - performance.now() - delay.reduce((sum, ms) => sum + ms, 0))
    const pose = Math.floor(frames.length / 2)
    delay = delay.map((ms, index) => index === pose ? ms + extra : ms)
  }
  const gentle = ['think', 'lookAround']
  let fade = !lowPower && pressedPointer === undefined && !dragMotion && rank === RANK.idle &&
    ((previous === 'idle' && gentle.includes(name)) || (name === 'idle' && gentle.includes(previous))) &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  let blending = false
  const remaining = frameClock()
  let index = 0
  function drawNext() {
    if(generation!==localActionGeneration||!isVisible)return
    if (name === MUSIC && index === 0 && !isMusicActive && !once && !reminderMotion) return finishMotion()
    const before = fade && snapshotSprite()
    fade = false
    if (customMusic) drawLocalFrame(source, customMusic.action, frames[index], row)
    else draw(source, row, frames[index], motion.effectFrames?.[index], motion.offsets?.[frames[index]])
    blending = Boolean(before)
    if (before) blendSprite(before, generation, () => blending)
    let frameDelay = Array.isArray(delay) ? delay[index] : delay
    if (name === 'idle' && !once && frames.length > 1 && index === 0) {
      const now = performance.now()
      nextIdleBlink ??= now + idleBlinkInterval
      frameDelay = Math.max(0, nextIdleBlink - now)
    } else if (name === 'idle' && !once && index === 1) {
      nextIdleBlink = performance.now() + idleBlinkInterval
    }
    if (name === 'idle' && !once && (frames.length === 1 || lowPower)) return
    if(lowPower&&rank===RANK.input)frameDelay=Math.max(96,frameDelay)
    index++
    if ((name === MUSIC ? isMusicActive && pressedPointer === undefined : loop) &&
        !reminderMotion && !once && index === frames.length) index = 0
    frameTimer = setTimeout(index === frames.length ? () => {if(generation===localActionGeneration)finishMotion(name===MUSIC)} : drawNext, remaining(frameDelay, name === 'idle'))
  }
  drawNext()

  if (name === 'idle' && !once && rank===RANK.idle) scheduleIdleMotion()
  return true
}

// 保留每个姿势，长时间卡顿后最多缩短下一帧的四分之一。
function frameClock() {
  let due = performance.now()
  return (delay, reset = false) => {
    const now = performance.now()
    due = (reset ? now : Math.max(now - delay / 4, Math.min(due, now))) + delay
    return due - now
  }
}

function snapshotSprite() {
  const copy = document.createElement('canvas')
  copy.width = canvas.width
  copy.height = canvas.height
  copy.getContext('2d').drawImage(canvas, 0, 0)
  return copy
}

function blendSprite(before, generation, firstFrame) {
  const after = snapshotSprite()
  const start = performance.now()
  function paint() {
    if (generation !== localActionGeneration || !firstFrame() || !isVisible) return
    const t = lowPower ? 1 : Math.min(1, (performance.now() - start) / 60)
    context.save()
    context.filter = 'none'
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'lighter'
    context.globalAlpha = 1 - t
    context.drawImage(before, 0, 0)
    context.globalAlpha = t
    context.drawImage(after, 0, 0)
    context.restore()
    if (t < 1) requestAnimationFrame(paint)
  }
  paint()
}

sheet.onload = () => {
  if (!role?.motions && !reminderMotions[currentMotion] && !reactionMotions[currentMotion]) play(currentMotion,true,isReminderMotion,isReminderMotion,undefined,motionRank)
}
reminderSheet.onload = () => {
  if (!role?.motions && reminderMotions[currentMotion]) play(currentMotion,true,isReminderMotion,isReminderMotion,undefined,motionRank)
}
reminderSheet.onerror = () => {
  if (reminderMotions[currentMotion]) finishMotion()
}
reactionSheet.onload = () => {
  if (!role?.motions && reactionMotions[currentMotion]) play(currentMotion,true,isReminderMotion,isReminderMotion,undefined,motionRank)
  heartSheetReady(reactionSheet)
}
reactionSheet.onerror = () => {
  if (reactionMotions[currentMotion]) finishMotion()
  heartSheetReady(reactionSheet)
}
typingSheet.onload = () => {
  if (!role?.motions && currentMotion === 'typing') play(currentMotion,true,isReminderMotion,isReminderMotion,undefined,motionRank)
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
  lastIdleMotion = undefined
  randomActionRetryAfter.clear()
  resetMusicResume()
  if (role?.id !== visual.id) {
    isMusicActive = false
    if (musicNotes) musicNotes.hidden = true
  }
  resetSurface()
  role = visual
  roleSheets = images
  musicChoice = undefined
  void refreshMusicChoice(visual.id)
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

async function refreshMusicChoice(roleId) {
  if (role?.id !== roleId) return
  const request = ++musicChoiceRequest
  let selected
  try {
    const action = await window.pet.musicAction?.(roleId)
    if (action?.roleId === roleId && action.builtIn === true && action.id === MUSIC) {
      selected = {action,builtIn:true}
    } else if (action?.roleId === roleId && action.frameCount >= 2) {
      const image = new Image()
      image.src = action.imageUrl
      await image.decode()
      if (image.naturalWidth === action.frameWidth * action.frameCount && image.naturalHeight === action.frameHeight) {
        selected = {action,image,motion:{row:0,frames:Array.from({length:action.frameCount},(_,i)=>i),delayMs:action.frameMs}}
      }
    }
  } catch { /* Missing or evicted assets fall back to the role's dedicated built-in motion, if any. */ }
  if (request !== musicChoiceRequest || role?.id !== roleId) return
  musicChoice = selected
  if (!hasMusicMotion()) resetMusicResume()
  reportMusicRole()
  if (!isReminderMotion && (currentMotion === MUSIC || (currentMotion === 'idle' && isMusicActive))) playResting(true)
}
window.pet.onMusicChoice?.(roleId => void refreshMusicChoice(roleId))

function drawLocalFrame(image, action, column, row) {
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, column * action.frameWidth, row * action.frameHeight, action.frameWidth, action.frameHeight,
    ...fittedFrame(action.frameWidth, action.frameHeight))
}

async function playLocalAction(action,ambient=false,decoded,rank=ambient?RANK.idle:RANK.explicit) {
  if (!canStartMotion(rank) || (ambient&&rank===RANK.idle&&!canStartIdleMotion()) || (action.roleId&&role?.id!==action.roleId)) {
    if(rank===RANK.reminder)finishMotion()
    return false
  }
  keepInterruptedReminder(rank)
  if(rank>=RANK.friend)motionRank=rank
  clearTimeout(frameTimer)
  const generation=++localActionGeneration
  const cached = cachedActionImage?.src === action.imageUrl ? cachedActionImage : undefined
  const image = decoded || cached || new Image()
  if (!decoded && !cached) {
    image.src = action.imageUrl
    try { await image.decode() } catch {
      if(generation===localActionGeneration)finishMotion()
      return false
    }
  }
  if(generation!==localActionGeneration||!canStartMotion(rank)||(ambient&&rank===RANK.idle&&!canStartIdleMotion()))return false
  clearTimeout(frameTimer)
  clearTimeout(idleTimer)
  holdMusicResume()
  canvas.classList.remove('breathing')
  cachedActionImage = image.naturalWidth * image.naturalHeight <= 1024 * 1024 ? image : undefined
  const remaining = frameClock()
  currentMotion = 'local-action'
  if (musicNotes) musicNotes.hidden = true
  isReminderMotion = rank>=RANK.friend
  context.filter = 'none'
  let frame = 0
  function next() {
    if (generation !== localActionGeneration) return
    if (frame >= action.frameCount) return finishMotion(!ambient)
    drawLocalFrame(image, action, action.frames?.[frame] ?? frame, action.row ?? 0)
    const delay = action.delays?.[frame] ?? action.frameMs
    frame++
    frameTimer = setTimeout(next, remaining(delay))
  }
  next()
  return true
}
window.pet.onLocalAction?.((action,source)=>{
  if(!action)return
  if(source==='reminder')queueScheduled(()=>void playLocalAction(action,false,undefined,RANK.reminder))
  else void playLocalAction(action,false,undefined,source==='friend'?RANK.friend:RANK.explicit)
})
window.pet.onActionPreview?.(async ({ticket,action}) => {
  const ready=action&&pressedPointer===undefined&&!dragMotion&&canStartMotion(RANK.explicit)
  const started=ready&&(action.builtIn?playBuiltInIncoming(action,RANK.explicit):await playLocalAction(action))
  window.pet.actionPreviewResult(ticket,Boolean(started))
})
function clearIncomingHeart(keepRain = false) {
  clearTimeout(incomingHeartTimer)
  incomingHeart.hidden = true
  canvas.classList.remove('heart-received')
  if (!keepRain) stopHeartRain()
}

// Rain has its own lifetime; a longer effect or a replay must not block role actions.
let heartRainTimer
function stopHeartRain() {
  clearTimeout(heartRainTimer)
  if (heartRain) heartRain.hidden = true
}
function startHeartRain() {
  if (!heartRain || !isVisible || lowPower) return
  stopHeartRain()
  void heartRain.offsetWidth
  heartRain.hidden = false
  // Last drop starts at 1100 ms and falls for 1750 ms.
  heartRainTimer = setTimeout(stopHeartRain, 2900)
}

// Sample only around the two knocks, never from the idle animation loop. Use
// the upper solid silhouette instead of a fixed Y; custom sprites have padding.
function findKnockAnchor(data, width, height) {
  let left = width, right = -1, top = height, bottom = -1
  const at = (x,y) => data[(y * width + x) * 4 + 3] ?? 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (at(x,y) < 96) continue
    left = Math.min(left,x); right = Math.max(right,x)
    top = Math.min(top,y); bottom = Math.max(bottom,y)
  }
  if (right - left < 4 || bottom - top < 4) return null
  const span = right - left
  const upper = Math.min(height - 2, top + Math.ceil((bottom - top) * .65))
  const center = left + span * .44
  let best = null
  for (let x = Math.max(1, Math.ceil(left + span * .27)); x <= Math.min(width - 2, left + span * .67); x++) {
    for (let y = top; y <= upper; y++) {
      if (at(x,y) < 150 || at(x,y+1)<150 || (at(x-1,y+1)<120 && at(x+1,y+1)<120)) continue
      const score = y + Math.abs(x-center) * .65
      if (!best || score < best.score) best = { x, y:y + 1, score }
      break
    }
  }
  return best && { x:best.x,y:best.y }
}

let knockTimer, trackingKnock = []
function stopKnockEffect() {
  clearTimeout(knockTimer)
  for (const timer of trackingKnock) clearTimeout(timer)
  trackingKnock = []
  canvas.classList.remove('knock-tapped')
  if (knockTap) knockTap.hidden = true
}
function positionKnockTap() {
  const { width, height, clientWidth, clientHeight, offsetLeft, offsetTop } = canvas
  if (!width || !height || !clientWidth || !clientHeight) return false
  let hit
  try { hit = findKnockAnchor(context.getImageData(0,0,width,height).data,width,height) } catch { return false }
  if (!hit) return false
  const left = offsetLeft + hit.x * clientWidth / width
  const top = offsetTop + hit.y * clientHeight / height
  knockTap.style.left = left + 'px'
  knockTap.style.top = top + 'px'
  knockTap.dataset.edge = top < 15 ? 'top' : ''
  return true
}
function playKnockEffect(nudge = true) {
  if (!knockTap || !isVisible || lowPower) return
  stopKnockEffect()
  if (!positionKnockTap()) return
  knockTap.dataset.nudge = String(nudge)
  void knockTap.offsetWidth
  if (nudge) canvas.classList.add('knock-tapped')
  knockTap.hidden = false
  trackingKnock = [102, 297].map((delay) => setTimeout(positionKnockTap, delay))
  knockTimer = setTimeout(stopKnockEffect, 540)
}

function heartSheetReady(image) {
  if (pendingHeartSheet !== image) return
  pendingHeartSheet = undefined
  if (isVisible) window.pet.incomingActionReady()
}

let lastReceivedHeartId
function canPlayIncomingAction() {
  return canStartMotion(RANK.friend)&&motionRank<RANK.friend&&incomingHeart.hidden&&incomingText?.hidden!==false
}

function incomingBuiltInSheet(name) {
  return role?.motions ? roleSheets.get(role.motions[name]?.sheet) : legacyMotionSheet(name)
}

function playBuiltInIncoming(action,rank=RANK.friend) {
  if(!canStartMotion(rank)||!role||action.roleId!==role.id||!incomingBuiltInSheet(action.id)?.naturalWidth)return false
  return play(action.id,true,true,true,undefined,rank)
}

async function prepareIncomingChoice(event) {
  const selectedRole=role,epoch=motionEpoch
  if (!selectedRole || typeof window.pet.incomingAction !== 'function') return
  try {
    const action = await window.pet.incomingAction(selectedRole.id, event)
    if (!action || epoch!==motionEpoch || role !== selectedRole || action.roleId !== selectedRole.id) return
    if (action.builtIn) return incomingBuiltInSheet(action.id)?.naturalWidth ? { action } : undefined
    const image = new Image()
    image.src = action.imageUrl
    await image.decode()
    if (epoch===motionEpoch && role === selectedRole && image.naturalWidth === action.frameCount * action.frameWidth &&
        image.naturalHeight === action.frameHeight) return { action, image }
  } catch { /* Cache removed, broken or stale: use the event's original reaction. */ }
}
function tryIncomingChoice(prepared,rank=RANK.friend) {
  if (!prepared) return false
  if (prepared.action.builtIn) {
    return playBuiltInIncoming(prepared.action,rank)
  }
  // Image was decoded before accepting the event. A decoded start draws frame one synchronously.
  if(!canStartMotion(rank))return false
  void playLocalAction(prepared.action,false,prepared.image,rank)
  return true
}

function incomingStillPending(attempt) {
  return window.pet.incomingActionPending?.(attempt) !== false
}

function playHeartFeedback(selected, source) {
  clearIncomingText()
  clearIncomingHeart()
  void canvas.offsetWidth // Restart only the small fallback motion on repeated hearts.
  incomingHeart.hidden = false
  startHeartRain()
  holdMusicResume()
  if (!tryIncomingChoice(selected)) {
    if (source?.naturalWidth) play('shy', true, true)
    else {
      canvas.classList.add('heart-received')
      if(currentMotion===MUSIC||currentMotion==='typing')playResting(true)
    }
  }
  incomingHeartTimer = setTimeout(() => {
    clearIncomingHeart(true)
    if (isVisible && !isReminderMotion) window.pet.incomingActionReady()
    if (currentMotion === 'idle' && isMusicActive) playResting()
  }, 1_400)
}

function canPlayHeart(){
  // An accepted heart retains its existing precedence over an ordinary text peek.
  return canStartMotion(RANK.friend)&&incomingHeart.hidden
}
window.pet.onHeartRainReplay?.(async () => {
  if (!isVisible) return
  // A local replay never sends a message or replaces a running reminder or drag.
  if (!canPlayHeart()) return startHeartRain()
  const revision = roleGeneration
  const selected = await prepareIncomingChoice('heart')
  if (revision !== roleGeneration || !isVisible) return
  if (!canPlayHeart()) return startHeartRain()
  playHeartFeedback(selected, incomingBuiltInSheet('shy'))
})

window.pet.onIncomingHeart?.(async (attempt, id) => {
  if (id === lastReceivedHeartId) {
    window.pet.incomingActionResult(attempt, true)
    return
  }
  if (!canPlayHeart()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  const revision = roleGeneration
  const selected = window.pet.incomingAction ? await prepareIncomingChoice('heart') : undefined
  if (revision !== roleGeneration || !incomingStillPending(attempt)) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  if (!canPlayHeart()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  const source = incomingBuiltInSheet('shy')
  // 图集仍在加载时不要把爱心标成播过；角色确实没提供害羞帧才只显示反馈。
  if (!selected && source && !source.complete && !source.naturalWidth) {
    pendingHeartSheet = source
    window.pet.incomingActionResult(attempt, false)
    return
  }
  playHeartFeedback(selected, source)
  lastReceivedHeartId = id
  window.pet.incomingActionResult(attempt, true)
})


function clearIncomingText() {
  clearTimeout(incomingTextTimer)
  if (incomingText) incomingText.hidden = true
  canvas.classList.remove('text-received')
  canvas.classList.remove('confirmation-received')
  if (incomingText) {
    incomingText.toggleAttribute?.('data-plain-message', false)
    incomingText.toggleAttribute?.('data-knock', false)
    incomingText.textContent = '···'
    incomingText.ariaLabel = '收到新消息'
  }
}

window.pet.onIncomingConfirmation?.((attempt) => {
  if (!canPlayIncomingAction()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  clearIncomingText()
  void canvas.offsetWidth
  incomingText.textContent = '收到啦'
  incomingText.ariaLabel = '对方已确认提醒'
  incomingText.hidden = false
  holdMusicResume()
  canvas.classList.add('confirmation-received')
  if(currentMotion===MUSIC||currentMotion==='typing')playResting(true)
  incomingTextTimer = setTimeout(() => {
    clearIncomingText()
    if (currentMotion === 'idle' && isMusicActive) playResting()
  }, 1_400)
  window.pet.incomingActionResult(attempt, true)
})

function playTextFeedback(selected, kind) {
  clearIncomingText()
  void canvas.offsetWidth
  incomingText.toggleAttribute?.('data-plain-message', kind === 'text')
  if (kind === 'knock') {
    incomingText.toggleAttribute?.('data-knock', true)
    incomingText.textContent = '收到敲敲'
    incomingText.ariaLabel = '收到敲敲'
  }
  incomingText.hidden = false
  holdMusicResume()
  if (!tryIncomingChoice(selected)) {
    const candidates = kind === 'knock' ? ['lookAround', 'wave', 'think', 'jump'] : ['lookAround']
    const motion = candidates.find(name => incomingBuiltInSheet(name)?.naturalWidth)
    if (motion) play(motion,true,true,true,undefined,RANK.friend)
    else {
      if (kind !== 'knock') canvas.classList.add('text-received')
      if(currentMotion===MUSIC||currentMotion==='typing')playResting(true)
    }
  }
  // The overlay starts after frame one and never alters the action timer.
  if (kind === 'knock') playKnockEffect()
  incomingTextTimer = setTimeout(() => {
    clearIncomingText()
    if (currentMotion === 'idle' && (isMusicActive || (kind === 'text' && isTyping))) playResting()
  }, 1_400)
}

window.pet.onKnockReplay?.(async () => {
  if (!isVisible) return
  if (!canPlayIncomingAction()) return playKnockEffect(false)
  const revision = roleGeneration
  const selected = await prepareIncomingChoice('knock')
  if (revision !== roleGeneration || !isVisible) return
  if (!canPlayIncomingAction()) return playKnockEffect(false)
  playTextFeedback(selected, 'knock')
})

window.pet.onIncomingText?.(async (attempt, _id, kind) => {
  if (!canPlayIncomingAction()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  const revision = roleGeneration
  const selected = window.pet.incomingAction ? await prepareIncomingChoice(kind === 'interaction' ? 'interaction' : kind === 'knock' ? 'knock' : 'text') : undefined
  if (revision !== roleGeneration || !incomingStillPending(attempt) ||
      !canPlayIncomingAction()) {
    window.pet.incomingActionResult(attempt, false)
    return
  }
  if (kind === 'interaction') {
    // Keep the ordinary chat reminder but no additional desktop text.
    const fallback = ['wave','lookAround'].find(name => incomingBuiltInSheet(name)?.naturalWidth)
    if (selected || fallback) {
      holdMusicResume()
      if (!tryIncomingChoice(selected)) play(fallback, true, true, true)
    }
    window.pet.incomingActionResult(attempt, true)
    return
  }
  playTextFeedback(selected, kind)
  window.pet.incomingActionResult(attempt, true)
})

const football = document.querySelector('#pet-football')
const footballReply = document.querySelector('#pet-football-reply')
const footballFlight = document.querySelector('#pet-football-flight')
const footballTurns = new Map()
const footballAnimated = new Set()
const footballQueue = []
const reduceFootballMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
let footballBusy, footballAnimation, footballTimer, footballTransit, footballTransitTimer, footballFlightRevision = 0
function paintFootball() {
  if (!football) return
  clearTimeout(footballTimer)
  const now = Date.now()
  for (const [id, turn] of footballTurns) if (turn.until <= now) footballTurns.delete(id)
  const turn = footballTurns.values().next().value
  football.hidden = !turn || !isVisible || Boolean(footballTransit)
  if (turn) {
    footballReply.setAttribute('aria-label',turn.failed?'回踢失败，点球重试':'回踢足球')
    footballReply.disabled = Boolean(footballBusy)
    footballTimer = setTimeout(paintFootball, Math.max(0, turn.until - now + 5))
  }
}
function clearFootball() {
  footballTurns.clear()
  footballAnimated.clear()
  footballQueue.length = 0
  footballPaths.incoming.length = footballPaths.outgoing.length = 0
  clearTimeout(footballImpactTimer)
  footballSway?.cancel()
  footballStars?.cancel()
  clearTimeout(footballTransitTimer)
  footballTransit = undefined
  footballFlightRevision++
  footballBusy = undefined
  footballAnimation?.cancel()
  if (footballFlight) footballFlight.hidden = true
  paintFootball()
}
// Draw each trajectory once per shuffled set, independently for arrivals and kicks.
const footballPaths = { incoming: [], outgoing: [] }
function footballVariant(incoming) {
  const pool = incoming ? footballPaths.incoming : footballPaths.outgoing
  if (!pool.length) pool.push(0,1,2,3)
  return pool.splice(Math.floor(Math.random() * pool.length),1)[0]
}
function showFootballContact() {
  if (reduceFootballMotion()||!canStartMotion(RANK.explicit)||dragMotion||pressedPointer!==undefined)return
  const motion = 'runRight'
  if (incomingBuiltInSheet(motion)?.naturalWidth) {
    play(motion,true,false,true,{holdMs:140},RANK.explicit)
  } else {
    // Idle-only roles still make a single kick gesture without borrowing another role's frames.
    canvas.animate?.([{ transform: 'translateX(0)' }, { transform: 'translateX(3px)', offset: .22 },
      { transform: 'translateX(0)' }], { duration: 140, easing: 'ease-out' })
  }
}
window.pet.onFootballContact?.(revision => {
  if (revision === footballFlightRevision) showFootballContact()
})
function settleFootball(revision) {
  if (footballTransit?.revision !== revision) return
  clearTimeout(footballTransitTimer)
  footballTransit = undefined
  advanceFootball()
  paintFootball()
}
window.pet.onFootballLanded?.(revision => {
  if (!footballTransit?.local) settleFootball(revision)
})
let footballImpactTimer, footballSway, footballStars
function showFootballBump() {
  if (reduceFootballMotion() || lowPower || !canPlayIncomingAction()) return
  footballSway?.cancel()
  footballSway = canvas.animate?.([
    { transform: 'none' }, { transform: 'translate(-5px,3px) rotate(-9deg)', offset: .08 },
    { transform: 'rotate(7deg)', offset: .26 }, { transform: 'rotate(-5deg)', offset: .48 },
    { transform: 'rotate(3deg)', offset: .70 }, { transform: 'none' },
  ], { duration: 1100, easing: 'ease-out' })
}
window.pet.onFootballBump?.(showFootballBump)
function footballHead() {
  // Locate the top of the current role, not a fixed coordinate shared by every sprite.
  try {
    const { width, height } = canvas
    const rgba = context.getImageData(0, 0, width, height).data
    const row = (y, fn) => {
      for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3] >= 100) fn(x)
    }
    let top = -1, bottom = -1
    for (let y = 0; y < height; y++) {
      let count = 0
      row(y, () => count++)
      if (count < width * .035) continue
      if (top < 0) top = y
      bottom = y
    }
    if (top < 0 || bottom - top < height * .3) return
    const extent = bottom - top
    const y = Math.round(top + extent * .18)
    let first = width, last = 0
    for (let j = Math.max(top,y - 3); j <= y + 3; j++) row(j, x => {
      first = Math.min(first,x); last = Math.max(last,x)
    })
    if (last - first < width * .08) return
    const xScale = canvas.offsetWidth / width, yScale = canvas.offsetHeight / height
    if (!xScale || !yScale) return
    return [canvas.offsetLeft + (first+last)/2*xScale, canvas.offsetTop + y*yScale,
      Math.min(38, (last-first)/2*xScale)]
  } catch { /* Unreadable composition: play the normal ball flight. */ }
}
function animateFootball(id, incoming = false, returned = false) {
  if (!isVisible || !footballFlight || footballAnimated.has(id + incoming)) return
  footballAnimated.add(id + incoming)
  if (footballAnimated.size > 1024) footballAnimated.delete(footballAnimated.values().next().value)
  if (reduceFootballMotion() || lowPower || !footballFlight.animate) return
  footballQueue.push({ id, incoming, returned })
  advanceFootball()
}
function advanceFootball() {
  if (footballTransit || !isVisible || !footballQueue.length) return
  // The visible reply is independent of playback: every accepted ball
  // gets its turn, even when a newer ball replaces the visible reply target.
  const ball = footballQueue.shift()
  const transit = footballTransit = { ...ball, revision: ++footballFlightRevision, local: false }
  paintFootball()
  void playFootballFlight(transit)
}
async function playFootballFlight(transit) {
  const { incoming, returned, revision } = transit
  const variant = footballVariant(incoming)
  const head = incoming && variant === 3 ? footballHead() : undefined
  if (window.pet.playFootballOnDesktop) {
    footballTransitTimer = setTimeout(() => playFootballFallback(transit, variant, head), 5400)
    let opened = false
    try { opened = await window.pet.playFootballOnDesktop(incoming, variant, head, revision, returned) } catch {}
    if (opened || footballTransit !== transit || !isVisible) return
    clearTimeout(footballTransitTimer)
  }
  playFootballFallback(transit, variant, head)
}
function playFootballFallback(transit, variant, head) {
  if (footballTransit !== transit || !isVisible || transit.local) return
  transit.local = true
  const { incoming, returned, revision } = transit
  if (!incoming) showFootballContact()
  const ease = { duration: incoming ? (head ? 1080 : 650) : 490, delay: 0 }
  footballFlight.hidden = false
  const [peak, landing, rebound] = [[8,.44,0],[33,.70,8],[24,.52,15],[47,.86,3]][variant]
  const lift = returned && variant === 0 ? 0 : peak
  let arrival = [
    { transform: 'translate(65px,-'+lift+'px) rotate(213deg)', offset: 0 },
    { transform: 'translate(27px,0) rotate(88deg)', offset: landing },
    { transform: 'translate(12px,-'+rebound+'px) rotate(38deg)', offset: (1+landing)/2 },
    { transform: 'translate(0,0) rotate(0)', offset: 1 },
  ]
  if (head) {
    const [x,y,r] = head
    const hitX = Math.min(29,x+r+14-128.5), hitY = y-136.5
    arrival = [
      { transform: 'translate(65px,-50px) rotate(220deg)' },
      { transform: 'translate('+hitX+'px,'+hitY+'px) rotate(80deg)', offset: 400/1080 },
      { transform: 'translate(20px,0) rotate(60deg)', offset: .79 },
      { transform: 'translate(10px,-9px) rotate(30deg)', offset: .9 },
      { transform: 'translate(0,0) rotate(0)' },
    ]
    footballImpactTimer = setTimeout(() => {
      if (footballTransit !== transit) return
      showFootballBump()
      const stars = document.querySelector('#pet-football-stars')
      stars.style.left = x+'px'
      stars.style.top = Math.max(15,y-r-10)+'px'
      footballStars?.cancel()
      footballStars = stars.animate([
        {opacity:0,transform:'rotate(-12deg)'}, {opacity:1,transform:'rotate(12deg)',offset:.2},
        {opacity:1,transform:'rotate(-12deg)',offset:.5}, {opacity:1,transform:'rotate(12deg)',offset:.8},
        {opacity:0,transform:'rotate(-12deg)'},
      ],1350)
    },400)
  }
  const animation = footballFlight.animate(incoming ? arrival : [
    { transform: 'translate(0,0) rotate(0)', opacity: 1, offset: 0 },
    { transform: 'translate(' + 47 * landing * .52 + 'px,-' + peak + 'px) rotate(130deg)', opacity: 1, offset: landing * .52 },
    { transform: 'translate(' + 47 * landing + 'px,0) rotate(245deg)', opacity: 1, offset: landing },
    { transform: 'translate(44px,-' + rebound + 'px) rotate(298deg)', opacity: 1, offset: (1 + landing) / 2 },
    { transform: 'translate(47px,0) rotate(350deg)', opacity: 0, offset: 1 },
  ], ease)
  footballAnimation = animation
  animation.onfinish = () => {
    if (footballAnimation === animation) {
      footballFlight.hidden = true
      settleFootball(revision)
    }
  }
}
window.pet.onFootballArrival?.(item => {
  if (!isVisible || footballTurns.has(item.id) || footballAnimated.has(item.id + true)) return
  footballTurns.clear()
  footballTurns.set(item.id, { ...item, until: Date.now() + item.ttlMs })
  animateFootball(item.id, true, item.returned === true)
  paintFootball()
})
window.pet.onFootballClear?.(clearFootball)
window.pet.onFootballKick?.(item => {
  if (item?.replyTo) footballTurns.delete(item.replyTo)
  if (item?.id) animateFootball(item.id)
  paintFootball()
})
window.pet.onFootballReplied?.(id => { footballTurns.delete(id); paintFootball() })
footballReply?.addEventListener('click', async () => {
  const turn = footballTurns.values().next().value
  if (!turn || footballTransit || footballBusy || !window.pet.replyFootball) return
  turn.clientId ??= crypto.randomUUID()
  footballBusy = turn
  paintFootball()
  let reply
  try {
    if(footballTurns.get(turn.id)===turn && turn.until>Date.now())reply=await window.pet.replyFootball(turn.conversationId,turn.id,turn.clientId)
  } catch {}
  if (footballBusy !== turn) return
  footballBusy = undefined
  if (reply?.ok) {
    footballTurns.delete(turn.id)
    animateFootball(reply.data?.id || turn.id)
  } else if ([403,404,409].includes(reply?.status)) {
    footballTurns.delete(turn.id)
  } else {
    turn.failed=true
  }
  paintFootball()
})

window.pet.onContextGreeting?.(() => {
  if (!isVisible || dragMotion || isReminderMotion || isMusicActive || currentMotion !== 'idle') return
  if (role?.motions?.lookAround) play('lookAround', true)
  else play('wave', true)
})
window.pet.onMotion((name, source) => {
  if(source===true||source==='reminder'){
    queueScheduled(()=>{play(name,true,true,true,undefined,RANK.reminder)})
    return
  }
  if(source==='friend'){
    if(canPlayIncomingAction())play(name,true,true,true,undefined,RANK.friend)
    return
  }
  const sheetForMotion=incomingBuiltInSheet(name)
  if(name!=='gesture'){
    if(name!=='idle'&&sheetForMotion&&(sheetForMotion.naturalWidth||!sheetForMotion.complete))
      play(name,true,true,true,undefined,RANK.explicit)
    return
  }
  if(!canStartMotion(RANK.explicit)||pressedPointer!==undefined||dragMotion)return
  const serial=++tapSerial,tappedRole=role,epoch=motionEpoch
  const fallback=()=>void playRandomMotion(true)
  if(!window.pet.incomingAction)fallback()
  else void prepareIncomingChoice('click').then(art=>{
    if(serial!==tapSerial||role!==tappedRole||epoch!==motionEpoch||!canStartMotion(RANK.explicit)||pressedPointer!==undefined||dragMotion)return
    if(!tryIncomingChoice(art,RANK.explicit))fallback()
  })
})
window.pet.onDragMotion?.((name) => {
  if (!isVisible) return
  if (name === null) {
    pressedPointer = undefined
    if (!dragMotion) return
    dragMotion = undefined
    finishMotion(false)
    window.pet.incomingActionReady()
    return
  }
  if (name !== 'runLeft' && name !== 'runRight' && name !== 'idle') return
  if (dragMotion === name) return
  dragMotion = name
  playResting()
})
function syncTyping() {
  const typing = desktopTyping || localTypingTimer !== undefined
  if (!isVisible || typing === isTyping) return
  isTyping = typing
  if (!typing) typingBricks?.resetBounds()
  // New-message peek gets its one turn, then restingMotion resumes typing if needed.
  if (!isReminderMotion && incomingText?.hidden !== false) playResting()
}
window.pet.onTyping((typing) => {
  desktopTyping = typing
  syncTyping()
})
function readTypingBounds() {
  // Cache the silhouette per burst, never read back pixels for every key press.
  try {
    return globalThis.petTypingBricks.measure(context.getImageData(0, 0, canvas.width, canvas.height),
      canvas.clientWidth, canvas.clientHeight, canvas.offsetLeft, canvas.offsetTop)
  } catch {
    return null // A restricted custom image should never interrupt the typing pose.
  }
}
function showKeycap(label) {
  if (!globalThis.petTypingBricks?.validLabel(label) || !isVisible ||
      dragMotion || pressedPointer !== undefined || lowPower) return
  clearTimeout(localTypingTimer)
  localTypingTimer = setTimeout(() => {
    localTypingTimer = undefined
    syncTyping()
  }, 650)
  syncTyping()
  if (currentMotion === 'typing') typingBricks?.spawn(label, readTypingBounds)
}
window.addEventListener('keydown', (event) => {
  if (document.hasFocus()) showKeycap(globalThis.petTypingBricks?.keyLabel(event))
})
window.pet.onKeycap?.((label) => {
  if (!document.hasFocus()) showKeycap(label) // Do not paint a focused press twice.
})
window.pet.onTypingBrick?.(() => {
  if (!document.hasFocus()) showKeycap(globalThis.petTypingBricks?.anonymousLabel)
})
function clearKeycaps() {
  clearTimeout(localTypingTimer)
  localTypingTimer = undefined
  typingBricks?.clear()
  syncTyping()
}
window.addEventListener('blur', clearKeycaps)
window.pet.onKeycapsClear?.(clearKeycaps)
window.pet.onMusicAudio?.((event) => {
  if (!Number.isSafeInteger(event?.revision) || event.revision <= musicRevision || event.roleId !== role?.id) return
  musicRevision = event.revision
  isMusicActive = event.active === true && hasMusicMotion() && isVisible
  if (!isMusicActive) {
    resetMusicResume()
    if (musicNotes) musicNotes.hidden = true
    if (event.immediate && currentMotion === MUSIC) finishMotion(true)
    return
  }
  if (currentMotion === 'idle' && !isReminderMotion) playResting()
  else if (currentMotion === MUSIC && musicNotes) musicNotes.hidden = lowPower
})
function resetSurface(){
  cachedActionImage = undefined
  canvas.classList.remove('breathing')
  ++motionEpoch; ++localActionGeneration; ++musicChoiceRequest
  randomMotionPending=undefined
  motionRank=RANK.idle;activeScheduled=undefined;queuedScheduled=[];isReminderMotion=false
  clearTimeout(frameTimer);clearTimeout(idleTimer);clearTimeout(localTypingTimer)
  localTypingTimer=undefined;desktopTyping=false;isTyping=false;dragMotion=undefined;pressedPointer=undefined
  pendingHeartSheet=undefined;lastReceivedHeartId=undefined
  clearIncomingHeart();clearIncomingText();stopKnockEffect();clearFootball()
  typingBricks?.clear();resetMusicResume()
  canvas.getAnimations?.().forEach(animation=>animation.cancel())
}
function updateVisibility(){
  const visible=windowVisible&&!systemAsleep&&document.visibilityState!=='hidden'
  if(visible===isVisible)return
  isVisible=visible
  if(!visible){resetSurface();isMusicActive=false}
  else if(role&&!hasMusicMotion())void refreshMusicChoice(role.id)
  reportMusicRole()
  if(isVisible)playResting(true)
}
window.pet.onEffectsClear?.(()=>{
  roleGeneration++;pendingHeartId=undefined;heartRetryAt=0;clearHeartFeedback();heartButton.disabled=false
  resetSurface()
  if(isVisible){if(role&&!hasMusicMotion())void refreshMusicChoice(role.id);playResting(true)}
})
document.addEventListener?.('visibilitychange',updateVisibility)
window.addEventListener?.('pagehide',()=>{windowVisible=false;updateVisibility()})
window.pet.onVisibility((visible) => {
  windowVisible = visible
  updateVisibility()
})
window.pet.onDesktopSystem?.((state) => {
  if (!state) return
  const wasVisible = isVisible, changedPower = lowPower !== (state.lowPower === true)
  lowPower = state.lowPower === true
  systemAsleep = state.asleep === true
  updateVisibility()
  if(lowPower){typingBricks?.clear();stopHeartRain();stopKnockEffect()}
  if(changedPower&&wasVisible&&isVisible){
    if(currentMotion==='idle')playResting(true)
    if(currentMotion===MUSIC&&musicNotes)musicNotes.hidden=lowPower
  }
})

let tapSerial = 0
canvas.addEventListener('pointerdown', (event) => {
  if (event.isPrimary === false || event.button !== 0 || !isVisible) return
  typingBricks?.clear()
  // The OS may not give a pointerup back after native drag. A new press can always recover.
  tapSerial++
  pressedPointer = event.pointerId
  dragMotion=undefined
  playResting(true)
  try { canvas.setPointerCapture(pressedPointer) } catch { /* Window listeners cover an uncaptured pointer. */ }
  window.pet.drag('start', event)
})
function moveDrag(event) {
  if (event.pointerId !== pressedPointer) return
  if (!(event.buttons & 1)) return finishDrag(event)
  window.pet.drag('move', event)
}
canvas.addEventListener('pointermove', moveDrag)
function finishDrag(event) {
  if (event.pointerId !== pressedPointer) return
  pressedPointer = undefined
  window.pet.drag(event.type === 'pointerup' ? 'end' : 'cancel', event)
  if (!dragMotion)queueMicrotask(()=>{
    if(motionRank===RANK.explicit&&currentMotion==='idle'&&pressedPointer===undefined)finishMotion()
  })
}
canvas.addEventListener('pointerup', finishDrag)
canvas.addEventListener('pointercancel', finishDrag)
canvas.addEventListener('lostpointercapture', finishDrag)
for (const [type, handler] of [['pointermove', moveDrag], ['pointerup', finishDrag], ['pointercancel', finishDrag]]) {
  window.addEventListener?.(type, event => {
    if (event.target !== canvas) handler(event)
  })
}

const reminderBadge=document.querySelector('#pet-desk-pending')
let chatUnreadSignal
let reminderCounts
let legacyGameCount=0
function unreadChatCount(){
  if(reminderCounts?.unreadChatsExact)return reminderCounts.unreadChats||0
  return chatUnreadSignal===false?0:(reminderCounts?.unreadChats||Number(chatUnreadSignal===true))
}
function paintReminderBadge(){
  if(!reminderBadge)return
  const conversations=unreadChatCount()
  const other=reminderCounts?.reminderCount ?? reminderCounts?.pending ?? legacyGameCount
  const count=conversations+other
  reminderBadge.hidden=!count
  reminderBadge.setAttribute('aria-label','打开提醒，共 '+count+' 项')
}
window.pet.onChatUnread(unread=>{
  chatUnreadSignal=!!unread
  messageButton.setAttribute('aria-label',unread?'消息，有未读消息':'消息')
  paintReminderBadge()
})
window.pet.onDeskCount?.(counts=>{reminderCounts=counts;paintReminderBadge()})
window.pet.onGameNotices?.(items=>{
  legacyGameCount=new Set((Array.isArray(items)?items:[]).filter(i=>i?.kind&&i?.gameId).map(i=>i.kind+'/'+i.gameId)).size
  paintReminderBadge()
})
reminderBadge?.addEventListener('click',event=>{
  if(event.detail>1 || reminderBadge.hidden)return
  const unread=unreadChatCount()
  if(window.pet.openDesktopReminder)void window.pet.openDesktopReminder()
  else if(unread)void window.pet.openChat(true)
  else void window.pet.openDeskPanel?.()
})
messageButton.addEventListener('click', () => window.pet.openChat())
function clearHeartFeedback() {
  clearTimeout(heartLitTimer)
  heartLitUntil = 0
  heartButton.classList.remove('is-lit', 'is-pulsing')
}
heartButton.addEventListener('click', async () => {
  if (heartButton.disabled || heartRetryAt > performance.now()) return
  clearHeartFeedback()
  heartButton.disabled = true
  const generation = roleGeneration
  try {
    pendingHeartId ??= crypto.randomUUID()
    const result = await window.pet.sendChat({ kind: 'heart', clientId: pendingHeartId })
    if (generation === roleGeneration) {
      if (result.ok) {
        pendingHeartId = undefined
        void heartButton.offsetWidth
        heartLitUntil = performance.now() + heartLitDuration
        heartButton.classList.add('is-lit', 'is-pulsing')
        heartLitTimer = setTimeout(clearHeartFeedback, heartLitDuration)
        if(!dragMotion&&!pressedPointer)play('loveYou',true,true,true,undefined,RANK.explicit)
      } else if (Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0) {
        heartRetryAt = performance.now() + result.retryAfterSeconds * 1000
      }
    }
  } catch {
    // 主进程负责提示发送结果；IPC 中断时保留请求 ID 供重试。
  } finally {
    if (generation === roleGeneration) heartButton.disabled = false
  }
})
