const conversation = document.querySelector('#conversation')
const timeline = document.querySelector('#messages')
const contact = document.querySelector('h1')
const defaultContact = contact.textContent
const previous = document.querySelector('#previous')
const reload = document.querySelector('#reload')
const empty = document.querySelector('#empty')
const error = document.querySelector('#error')
const form = document.querySelector('form')
const field = document.querySelector('#draft')
const send = document.querySelector('#send')
const sendPreset = document.querySelector('#send-preset')
const preset = document.querySelector('#preset')
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const messages = new Map()
let participants
const avatars = new Map()
const avatarVersions = new WeakMap()
let historyBefore
let sending = false
let loading = false
let lastRead
let readInFlight
let readFrame = 0
let draft
let reminderDraft

function showError(message = '') {
  error.textContent = message
  error.hidden = !message
}

function updateAvatar(avatar, sender) {
  const profile = participants?.[sender]
  const initial = Array.from(profile?.nickname?.trim() || (sender === 'admin' ? defaultContact : '我'))[0]
  const src = avatars.get(sender)?.src
  const previous = avatarVersions.get(avatar)
  if (previous?.initial === initial && previous.src === src) return
  avatarVersions.set(avatar, { initial, src })
  avatar.textContent = initial
  if (!src) return
  const image = document.createElement('img')
  image.alt = ''
  image.referrerPolicy = 'no-referrer'
  image.addEventListener('error', () => image.remove(), { once: true })
  image.src = src
  avatar.append(image)
}

function syncAvatars(profiles) {
  for (const sender of ['admin', 'pet']) {
    const url = profiles[sender]?.avatar || ''
    if (avatars.get(sender)?.url === url) continue
    const entry = { url, src: '' }
    avatars.set(sender, entry)
    if (!url) continue
    void window.pet.chatAvatar(sender).catch(() => undefined).then((cached) => {
      if (avatars.get(sender) !== entry) return
      entry.src = cached || url
      for (const { message, avatar } of messages.values()) {
        if (message.sender === sender) updateAvatar(avatar, sender)
      }
    })
  }
}

function addMessages(items, position) {
  const oldHeight = conversation.scrollHeight
  const nearEnd = oldHeight - conversation.scrollTop - conversation.clientHeight < 48
  for (const message of items) {
    if (messages.has(message.id)) continue
    const row = document.createElement('li')
    if (message.sender === 'pet') row.className = 'mine'
    const avatar = document.createElement('span')
    avatar.className = 'avatar'
    avatar.setAttribute('aria-hidden', 'true')
    updateAvatar(avatar, message.sender)
    const bubble = document.createElement('div')
    bubble.className = 'message'
    const content = document.createElement('p')
    content.textContent = message.kind === 'heart' ? '❤️ 爱心' :
      message.kind === 'reminder' ? '提醒你' + message.text : message.text
    const time = document.createElement('time')
    time.dateTime = message.createdAt
    time.textContent = dateFormat.format(new Date(message.createdAt))
    bubble.append(content, time)
    row.append(avatar, bubble)
    messages.set(message.id, { message, row, avatar })
    const nextId = [...messages.keys()].filter((id) => id > message.id).sort()[0]
    timeline.insertBefore(row, nextId ? messages.get(nextId).row : null)
  }
  empty.hidden = messages.size > 0
  if (position === 'earlier') conversation.scrollTop += conversation.scrollHeight - oldHeight
  else if (position === 'end' || nearEnd) conversation.scrollTop = conversation.scrollHeight
}

async function markRead() {
  if (readInFlight || document.visibilityState !== 'visible' || !document.hasFocus()) return
  const viewport = conversation.getBoundingClientRect()
  let latest
  for (const { message, row } of messages.values()) {
    if (message.sender !== 'admin' || (lastRead && message.id <= lastRead) || (latest && message.id <= latest)) continue
    const bounds = row.getBoundingClientRect()
    const visible = Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top)
    if (bounds.height > 0 && visible >= Math.min(bounds.height, 24)) latest = message.id
  }
  if (!latest) return
  readInFlight = latest
  try {
    const result = await window.pet.readChat(latest)
    if (result.ok) lastRead = latest
  } finally {
    readInFlight = undefined
    if (lastRead === latest) {
      const receivedLater = [...messages.values()].some(({ message }) => message.sender === 'admin' && message.id > latest)
      if (receivedLater) void markRead()
    }
  }
}

function scheduleMarkRead() {
  if (readFrame) return
  readFrame = requestAnimationFrame(() => {
    readFrame = 0
    void markRead()
  })
}

async function loadHistory(before) {
  if (loading) return
  loading = true
  previous.disabled = true
  reload.hidden = true
  showError()
  try {
    const result = await window.pet.chatHistory(before)
    if (!result.ok) {
      reload.hidden = Boolean(before)
      showError(result.message)
      return
    }
    const { messages: rows, more, participants: profiles } = result.data
    if (profiles) {
      participants = profiles
      syncAvatars(profiles)
      contact.textContent = profiles.admin?.nickname?.trim() || defaultContact
      document.title = `${contact.textContent} · 桌宠聊天`
      for (const { message, avatar } of messages.values()) updateAvatar(avatar, message.sender)
    }
    historyBefore = more ? rows[0]?.id : undefined
    previous.hidden = !historyBefore
    addMessages(rows, before ? 'earlier' : 'end')
    void markRead()
  } finally {
    loading = false
    previous.disabled = false
  }
}

function enableSend() {
  send.disabled = sending || !(field.value ?? '').trim()
  sendPreset.disabled = sending
}

window.pet.onChatMessages((items) => {
  addMessages(items)
  void markRead()
})
document.addEventListener('visibilitychange', scheduleMarkRead)
window.addEventListener('focus', scheduleMarkRead)
conversation.addEventListener('scroll', scheduleMarkRead, { passive: true })
document.querySelector('#close').addEventListener('click', () => window.pet.closeChat())
previous.addEventListener('click', () => void loadHistory(historyBefore))
reload.addEventListener('click', () => void loadHistory())
field.addEventListener('input', enableSend)
field.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  form.requestSubmit()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && !preset.open) window.pet.closeChat()
}, { capture: true })

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = (field.value ?? '').trim()
  if (!text || sending) return
  if (draft?.text !== text) draft = { kind: 'text', text, clientId: crypto.randomUUID() }
  sending = true
  enableSend()
  showError()
  try {
    const result = await window.pet.sendChat(draft)
    if (!result.ok) {
      showError(result.message)
      return
    }
    if ((field.value ?? '').trim() === text) field.value = ''
    draft = undefined
    addMessages([result.data], 'end')
  } finally {
    sending = false
    enableSend()
    field.focus()
  }
})

sendPreset.addEventListener('click', async () => {
  const choice = preset.value
  if (sending || typeof choice !== 'string' || !choice) return
  if (reminderDraft?.preset !== choice) {
    reminderDraft = { kind: 'reminder', preset: choice, clientId: crypto.randomUUID() }
  }
  sending = true
  enableSend()
  showError()
  try {
    const result = await window.pet.sendChat(reminderDraft)
    if (!result.ok) { showError(result.message); return }
    reminderDraft = undefined
    addMessages([result.data], 'end')
  } finally {
    sending = false
    enableSend()
  }
})

void loadHistory()
