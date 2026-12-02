const conversation = document.querySelector('#conversation')
const timeline = document.querySelector('#messages')
const contact = document.querySelector('#contact')
const previous = document.querySelector('#previous')
const reload = document.querySelector('#reload')
const empty = document.querySelector('#empty')
const error = document.querySelector('#error')
const form = document.querySelector('form')
const field = document.querySelector('textarea')
const send = document.querySelector('#send')
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const messages = new Map()
let historyBefore
let sending = false
let loading = false
let lastRead
let readInFlight
let draft

function showError(message = '') {
  error.textContent = message
  error.hidden = !message
}

function addMessages(items, position) {
  const oldHeight = conversation.scrollHeight
  const nearEnd = oldHeight - conversation.scrollTop - conversation.clientHeight < 48
  for (const message of items) {
    if (messages.has(message.id)) continue
    if (message.sender === 'admin' && message.senderName) contact.textContent = message.senderName
    const row = document.createElement('li')
    if (message.sender === 'pet') row.className = 'mine'
    const content = document.createElement('p')
    content.textContent = message.kind === 'heart' ? '❤️ 爱心' :
      message.kind === 'reminder' ? '提醒你' + message.text : message.text
    const time = document.createElement('time')
    time.dateTime = message.createdAt
    time.textContent = dateFormat.format(new Date(message.createdAt))
    row.append(content, time)
    messages.set(message.id, { message, row })
    const nextId = [...messages.keys()].filter((id) => id > message.id).sort()[0]
    timeline.insertBefore(row, nextId ? messages.get(nextId).row : null)
  }
  empty.hidden = messages.size > 0
  if (position === 'earlier') conversation.scrollTop += conversation.scrollHeight - oldHeight
  else if (position === 'end' || nearEnd) conversation.scrollTop = conversation.scrollHeight
}

async function markRead() {
  if (readInFlight || document.visibilityState !== 'visible') return
  const latest = [...messages.values()].filter(({ message }) => message.sender === 'admin').map(({ message }) => message.id).sort().at(-1)
  if (!latest || latest === lastRead) return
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
    const { messages: rows, more } = result.data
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
  send.disabled = sending || !field.value.trim()
}

window.pet.onChatMessages((items) => {
  addMessages(items)
  void markRead()
})
document.addEventListener('visibilitychange', () => void markRead())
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
  if (event.key === 'Escape' && !event.isComposing) window.pet.closeChat()
})

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = field.value.trim()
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
    if (field.value.trim() === text) field.value = ''
    draft = undefined
    addMessages([result.data], 'end')
  } finally {
    sending = false
    enableSend()
    field.focus()
  }
})

void loadHistory()
