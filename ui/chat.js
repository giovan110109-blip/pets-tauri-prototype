const conversation = document.querySelector('#conversation')
const timeline = document.querySelector('#messages')
const defaultContact = document.querySelector('h1').textContent
const chatHeading = document.querySelector('#conversation-heading')
const identitySlot = document.querySelector('#conversation-identity')
const chatsOpen = document.querySelector('#chats-open')
const groupsOpen = document.querySelector('#groups-open')
const directorySearch = document.querySelector('#conversation-search')
const friendSearch = document.querySelector('#friend-search')
const addContact = document.querySelector('#contact-add')
const reminderToggle = document.querySelector('#reminder-toggle')
const seenPreviews = new Map()
const shortTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })
let adding = false
let contactSignature
let identitySignature
const previous = document.querySelector('#previous')
const reload = document.querySelector('#reload')
const empty = document.querySelector('#empty')
const error = document.querySelector('#error')
const form = document.querySelector('.composer form')
const field = document.querySelector('#draft')
const mentions = globalThis.petGroupMentions
const send = document.querySelector('#send')
const presetOptions = document.querySelector('#preset-options')
const presetEmpty = document.querySelector('#preset-empty')
const quickSettings = document.querySelector('#quick-settings')
const heart = document.querySelector('#chat-heart')
const knock = document.querySelector('#knock')
const socialOpen = document.querySelector('#social-open')
let socialVersion
async function openSocialRecord(id) {
  const entry = selected
  if (!entry) return
  const label = conversationName(entry)
  const games = friends?.gamesVersion === 1
  if (isGroup(entry)) {
    if (games && !id) window.petSocial?.toggleDrawer({ id: entry.conversationId, name: label, group: true, games: { groupId: entry.conversationId, label } })
    return
  }
  const target = games && /^[a-f0-9]{24}$/i.test(entry.peer?.id ?? '') ? { peerId: entry.peer.id, label } : undefined
  let cap
  try { cap = await window.pet.socialCapabilities?.() } catch {}
  if (selected !== entry) return
  const version = cap?.ok ? cap.data?.version : undefined
  const footballEnabled = friends?.footballVersion === 1 && entry.canSend
  if (version !== 1 && !target && !footballEnabled) return
  if (version === 1) socialVersion = version
  const photoVersion = cap?.data?.photoVersion
  if (id) window.petSocial?.openRecord(entry.conversationId, id, label, photoVersion, target)
  else window.petSocial?.toggleDrawer({ id: entry.conversationId, name: label, photoVersion, games: target, socialEnabled: version === 1, footballEnabled, onFootball: () => void beginFootball(entry) })
}
function isFootball(message) {
  return message?.kind === 'text' && message.interaction === 'football'
}
async function beginFootball(entry) {
  if (selected?.conversationId !== entry.conversationId || friends?.footballVersion !== 1 || !canSend() || sending) return
  const accepted = await petFeedback.confirm({ title: '踢足球', message: '传给「' + conversationName(entry) + '」？', confirmLabel: '传球' })
  if (accepted && selected?.conversationId === entry.conversationId && friends?.footballVersion === 1 && !isGroup(selected)) {
    void sendCurrent({ kind: 'football' })
  }
}
function refreshFootballCards() {
  let latest
  const replied = new Set()
  for (const { message } of messages.values()) {
    if (!isFootball(message)) continue
    if (!latest || compareMessages(message, latest) > 0) latest = message
    if (message.sender === 'pet' && message.footballReplyTo) replied.add(message.footballReplyTo)
  }
  for (const { message, row, footballButton, footballStatus } of messages.values()) {
    if (!isFootball(message)) continue
    // One football status per conversation, even for unrelated rallies.
    row.hidden = message !== latest
    if (!footballButton) continue
    const done = message.footballReplied === true || replied.has(message.id)
    const allowed = !mode && selected?.canSend && !isGroup(selected) && friends?.footballVersion === 1
    footballButton.hidden = row.hidden || done || !allowed
    footballButton.disabled = sending
    footballStatus.textContent = done ? '已回踢' : allowed ? '轮到你了' : ''
  }
}
function gameResultTitle(message) {
  const mine = message.sender === 'pet'
  const name = message.gameKind === 'gomoku' ? '五子棋' : '你画我猜'
  const outcome = message.gameOutcome
  let result
  if (outcome === 'sender' || outcome === 'peer') result = (outcome === 'sender') === mine ? '你赢了' : '对方赢了'
  else if (outcome === 'tie') result = '平局'
  else if (outcome === 'group') result = message.gameLeader ? message.gameLeader + ' 最先猜对' : '无人猜中'
  else if (outcome === 'miss') result = mine ? '你猜错了' : '对方猜错了'
  else if (outcome === 'closed') result = '提前揭晓'
  else result = '本局结果'
  return result + ' · ' + name
}

// Older servers send fixed reminder copy without a game ID. The button only
// opens the selected conversation's game, and never accepts or starts a round.
const gameReminderActions = new Map([
  ['邀请你下一局五子棋，到「互动」查看。', { kind: 'gomoku', button: '进入游戏', text: '邀请你下一局五子棋。' }],
  ['五子棋轮到你了，到「互动」继续。', { kind: 'gomoku', button: '继续游戏', text: '五子棋轮到你了。' }],
  ['发了一张你画我猜，到「互动」猜一下。', { kind: 'draw', button: '进入游戏', text: '发了一张你画我猜。' }],
])
function gameReminderAction(message) {
  if (message.gameResult || message.kind !== 'reminder' || message.localDelivery || message.social || message.preset || message.reminderId) return
  if (message.gameNotice && ['draw','gomoku'].includes(message.gameKind)) {
    const draw = message.gameKind === 'draw'
    const mine = message.sender === 'pet'
    return {kind:message.gameKind,button:'查看对局',text:draw ? (mine ? '发出了一张画。' : '发来了一张画。') : (mine ? '发出了五子棋邀请。' : '邀请你下五子棋。')}
  }
  return gameReminderActions.get(message.text)
}
function gameReminderTarget(message, action) {
  if (!action || friends?.gamesVersion !== 1 || !selected || selected.conversationId !== message.conversationId) return
  const label = conversationName(selected)
  if (isGroup(selected)) {
    if (action.kind === 'draw' && /^pet-group:[a-f0-9]{24}$/i.test(selected.conversationId)) return { groupId: selected.conversationId, label }
  } else if (selected.canSend && /^[a-f0-9]{24}$/i.test(selected.peer?.id ?? '')) {
    return { peerId: selected.peer.id, label }
  }
}
let drawProgress = []
function renderGameReminder(entry) {
  if (!entry.gameButton) return
  const available = !mode && Boolean(gameReminderTarget(entry.message, entry.gameAction))
  entry.gameButton.hidden = !available
  const progress = entry.message.sender === 'pet' && entry.message.gameId &&
    drawProgress.find(p => p.gameId === entry.message.gameId && p.conversationId === entry.message.conversationId)
  entry.content.textContent = progress?.text || (available ? entry.gameAction.text : entry.message.text)
}
const chatStatus = document.querySelector('#chat-status')
const composer = document.querySelector('.composer')
const chatList = document.querySelector('#chat-list')
const panel = document.querySelector('#contacts-panel')
const contactStatus = document.querySelector('#contacts-status')
const query = document.querySelector('#contact-query')
const match = document.querySelector('#contact-match')
const contactsOpen = document.querySelector('#contacts-open')
const groupDialog = document.querySelector('#group-dialog')
const profileDialog = document.querySelector('#contact-profile-dialog')
let profileGeneration = 0
const groupForm = document.querySelector('#group-form')
const groupName = document.querySelector('#group-name')
const groupChoices = document.querySelector('#group-choices')
const groupSubmit = document.querySelector('#group-submit')
const groupLeave = document.querySelector('#group-leave')
const groupFeedback = document.querySelector('#group-feedback')
const groupCreate = document.querySelector('#group-create')
const groupManage = document.querySelector('#group-manage')
const quickReminders = document.querySelector('.quick-reminders')
let groupTarget
let groupBusy = false
const builtinPresets = new Map((globalThis.petQuickReminderPresets ?? []).map(([id, title, text]) => [id, [title, text]]))
const quickDialog = document.querySelector('#quick-dialog')
const quickOptions = document.querySelector('#quick-options')
const quickEditor = document.querySelector('#quick-editor')
const quickFeedback = document.querySelector('#quick-feedback')
let quickPreference = defaultQuickPrefs()
let quickDraft
let roleReminderCatalog
let roleReminderFailed = false
let roleReminderRequest = 0
let roleReminderLoading = false
const roleReminderId = (id) => typeof id === 'string' && /^(motion-[a-z-]{1,32}|public-action-[a-f0-9]{24}|official-reminder-[a-z0-9-]{1,45})$/.test(id)
let quickSaving = false
const QUICK_MAX = 24
let selection = 0
let selected
let friends
let mode = 'directory'
let viewReady = false
let restoreConversation
let rememberedView
let contactBusy = false
let contactGeneration = 0
let contactLoad = 0
let unread = new Map()
let pendingRequestIds
let friendPollRevision = 0
let mentionedUnread = new Set()
const retryDrafts = new Map()
const pendingReminders = new Map()
const textByConversation = new Map()
let listSignature
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const messages = new Map()
let participants
const avatarSources = new Map()
const avatarVersions = new WeakMap()
let historyBefore
let sending = false
let loading = false
let lastRead
let readInFlight
let readFrame = 0
const cachedOnly = new Set()

function showError(message = '') {
  petFeedback.callout(error, message)
}

function updateAvatar(avatar, sender) {
  const profile = participants?.[sender]
  const initial = Array.from(profile?.nickname?.trim() || (sender === 'admin' ? defaultContact : '我'))[0]
  paintAvatar(avatar, initial, profile?.avatar || (sender === 'admin' ? selected?.peer?.avatar : undefined))
}

function paintAvatar(avatar, initial, url) {
  const previous = avatarVersions.get(avatar)
  if (previous?.initial === initial && previous.url === url) return
  const version = { initial, url }
  avatarVersions.set(avatar, version)
  avatar.textContent = initial
  if (!url) return
  let source = avatarSources.get(url)
  if (!source) {
    if (avatarSources.size >= 64) avatarSources.delete(avatarSources.keys().next().value)
    source = window.pet.chatAvatar(url).catch(() => undefined)
    avatarSources.set(url, source)
  }
  void source.then((cached) => {
    if (avatarVersions.get(avatar) !== version || !cached) {
      if (!cached && avatarSources.get(url) === source) avatarSources.delete(url)
      return
    }
    const image = document.createElement('img')
    image.alt = ''
    image.referrerPolicy = 'no-referrer'
    image.addEventListener('error', () => image.remove(), { once: true })
    image.src = cached
    avatar.append(image)
  })
}

function updateMessageAvatar(avatar, message, members) {
  if (!isGroup(selected)) {
    updateAvatar(avatar, message.sender)
    return
  }
  const member = members.get(message.senderId)
  const label = member ? peerName(member) : message.senderName?.trim() || (message.sender === 'pet' ? '我' : '群')
  paintAvatar(avatar, Array.from(label)[0], member?.avatar)
}

function groupMembersById() {
  return new Map((selected?.members ?? []).map((member) => [member.id, member]))
}

function renderMentionText(content, message, members) {
  content.textContent = message.text ?? ''
  const ids = Array.isArray(message.mentionIds) ? message.mentionIds : []
  if (!ids.length && message.mentionAll !== true) return
  if (message.sender !== 'pet' && ids.includes(friends?.selfId)) {
    const notice = document.createElement('strong')
    notice.className = 'mention-message-label'
    notice.textContent = message.mentionAll === true ? '提到了全体成员' : '提到了你'
    content.prepend(notice, ' ')
  }
  const tokens = message.mentionAll === true ? ['@全体成员'] :
    [...new Set(ids.map((id) => members.get(id)?.nickname?.trim()).filter(Boolean))]
      .map((name) => '@' + name).sort((a, b) => b.length - a.length)
  const text = message.text ?? ''
  if (!tokens.length || !text) return
  const rendered = document.createDocumentFragment()
  let from = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@' || (i > 0 && !/[\s([{，。！？：；、]/u.test(text[i - 1]))) continue
    const token = tokens.find((value) => text.startsWith(value, i) &&
      (i + value.length === text.length || /[\s)\]}，。！？：；、,.!?;:]/u.test(text[i + value.length])))
    if (!token) continue
    const mark = document.createElement('mark')
    mark.className = 'mention-highlight'
    mark.textContent = token
    rendered.append(text.slice(from, i), mark)
    from = i + token.length
    i = from - 1
  }
  if (!from) return
  rendered.append(text.slice(from))
  for (const node of [...content.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove()
  if (content.firstChild) content.append(' ')
  content.append(rendered)
}

function isChatKnock(message) {
  // Current server stores knock as a text row with a typed interaction marker.
  return message.kind === 'knock' || (message.kind === 'text' && message.interaction === 'knock')
}

function knockChip(isMine, animate = false) {
  const card = document.createElement('button')
  card.type = 'button'
  card.className = 'knock-chip'
  card.setAttribute('aria-label', isMine ? '轻轻敲了对方两下，重播' : '轻轻敲了你两下，重播')
  card.title = '重播敲敲'
  const mark = document.createElement('span')
  mark.className = 'knock-mark'
  mark.setAttribute('aria-hidden', 'true')
  const text = document.createElement('span')
  text.textContent = isMine ? '轻轻敲了对方两下' : '轻轻敲了你两下'
  const replay = document.createElement('span')
  replay.className = 'knock-replay'
  replay.setAttribute('aria-hidden', 'true')
  replay.textContent = '↻'
  const move = () => {
    card.classList.remove('knock-arrived')
    void card.offsetWidth
    card.classList.add('knock-arrived')
  }
  card.append(mark, text, replay)
  card.addEventListener('animationend', () => card.classList.remove('knock-arrived'))
  card.addEventListener('click', () => {
    move()
    window.pet.replayKnock?.()
  })
  if (animate) move()
  return card
}

function upgradeKnockCard(entry, message, group) {
  // Older local cache records didn't retain interaction. Hydrate in place when
  // history supplies the real marker; don't turn literal "敲敲你" text into a knock.
  if (group || !entry || isChatKnock(entry.message) || !isChatKnock(message)) return false
  entry.bubble.classList.add('knock-card')
  entry.content.replaceChildren(knockChip(message.sender === 'pet'))
  entry.message = message
  return true
}

function addMessages(items, position, animateReactions = false) {
  rememberPreviews(items.filter((item) => !item.localDelivery))
  const oldHeight = conversation.scrollHeight
  const nearEnd = oldHeight - conversation.scrollTop - conversation.clientHeight < 48
  const group = isGroup(selected)
  const members = group ? groupMembersById() : undefined
  for (const message of items) {
    if (message.kind === 'reminder' && message.sender === 'pet' && typeof message.clientId === 'string') {
      const localId = 'local:' + message.clientId
      const pending = pendingReminders.get(localId)
      if (pending && pending.item.conversationId === selected?.conversationId && message.conversationId === pending.item.conversationId) {
        pendingReminders.delete(localId)
        retryDrafts.delete(pending.key)
        messages.get(localId)?.row.remove()
        messages.delete(localId)
      }
    }
    if (messages.has(message.id)) {
      const existing = messages.get(message.id)
      upgradeKnockCard(existing, message, group)
      if (isFootball(message) && message.footballReplied === true) existing.message.footballReplied = true
      if (message.confirmedAt) applyConfirmation(message)
      continue
    }
    const row = document.createElement('li')
    if (message.sender === 'pet') row.className = 'mine'
    const avatar = document.createElement('span')
    avatar.className = 'avatar'
    avatar.setAttribute('aria-hidden', 'true')
    updateMessageAvatar(avatar, message, members)
    const bubble = document.createElement('div')
    bubble.className = 'message'
    const content = document.createElement('p')
    if (message.kind === 'heart') {
      content.className = 'heart-message'
      bubble.classList.add('heart-card')
      const replay = document.createElement('button')
      replay.type = 'button'
      replay.className = 'heart-replay'
      replay.setAttribute('aria-label', '重播爱心雨')
      replay.title = '重播爱心雨'
      const icon = document.createElement('span')
      icon.setAttribute('aria-hidden', 'true')
      icon.className = 'heart-icon'
      const glass = document.createElement('span')
      glass.className = 'glass-heart'
      icon.append(glass)
      replay.append(icon, '爱心')
      replay.addEventListener('click', () => {
        content.classList.remove('heart-arrived')
        void icon.offsetWidth
        content.classList.add('heart-arrived')
        window.pet.replayHeartRain?.()
      })
      glass.addEventListener('animationend', () => content.classList.remove('heart-arrived'))
      if (animateReactions) content.classList.add('heart-arrived')
      content.append(replay)
    } else if (!group && isFootball(message)) {
      bubble.classList.add('football-card')
      const icon = document.createElement('span')
      icon.className = 'football-chat-icon'
      icon.setAttribute('aria-hidden', 'true')
      const title = document.createElement('strong')
      title.textContent = message.sender === 'pet' ? (message.footballReplyTo ? '你把球踢回去了' : '你传球给好友') : (message.footballReplyTo ? '好友把球踢回来了' : '好友传球给你')
      content.append(icon, title)
    } else if (!group && isChatKnock(message)) {
      bubble.classList.add('knock-card')
      content.append(knockChip(message.sender === 'pet', animateReactions))
    } else if (group && message.kind === 'text') {
      renderMentionText(content, message, members)
    } else {
      content.textContent = message.text
    }
    const time = document.createElement('time')
    time.dateTime = message.createdAt
    time.textContent = shortTime.format(new Date(message.createdAt))
    time.title = dateFormat.format(new Date(message.createdAt))
    if (group && message.sender !== 'pet') {
      const sender = document.createElement('span')
      sender.className = 'group-sender'
      sender.textContent = message.senderName?.trim() || '群成员'
      bubble.append(sender)
    }
    if (message.gameResult) {
      bubble.classList.add('game-result')
      const headline = document.createElement('strong')
      headline.textContent = gameResultTitle(message)
      const outcome = message.gameOutcome
      const decisive = outcome === 'sender' || outcome === 'peer'
      if (decisive) bubble.dataset.result = (outcome === 'sender') === (message.sender === 'pet') ? 'won' : 'lost'
      else if (outcome === 'group' && message.gameLeader) bubble.dataset.result = 'rank'
      bubble.append(headline,content,time)
    } else if (message.kind === 'reminder') {
      bubble.classList.add('reminder-card')
      const heading = document.createElement('div')
      heading.className = 'reminder-heading'
      const badge = document.createElement('span')
      badge.className = 'reminder-bell'
      badge.setAttribute('aria-hidden', 'true')
      const title = document.createElement('strong')
      title.textContent = message.gameNotice ? '游戏邀请' : message.sender === 'pet' ? '提醒对方' : '收到提醒'
      content.classList.add('reminder-body')
      heading.append(title, time)
      bubble.append(badge, heading, content)
    } else {
      bubble.append(content, time)
    }
    if (!group && (message.social === 'visit' || message.social === 'photo')) {
      const details = document.createElement('button')
      details.type = 'button'
      details.className = 'reminder-confirm-button social-message-open'
      details.textContent = message.social === 'visit' ? '看串门' : '查看合照'
      details.addEventListener('click', () => void openSocialRecord(message.id))
      bubble.append(details)
    }
    const gameAction = gameReminderAction(message)
    const receipt = message.kind === 'reminder' && !group && !message.gameNotice && !gameAction ? document.createElement('div') : undefined
    if (receipt) {
      receipt.className = 'reminder-receipt'
      bubble.append(receipt)
    }
    const profile = group && message.senderId
      ? profileTrigger(avatar, message.senderId, selected.conversationId, message.senderName || '群成员') : avatar
    row.append(profile, bubble)
    let gameButton
    if (gameAction) {
      gameButton = document.createElement('button')
      gameButton.type = 'button'
      gameButton.className = 'reminder-confirm-button social-message-open game-reminder-open'
      gameButton.textContent = gameAction.button
      gameButton.onclick = () => {
        const target = !mode && gameReminderTarget(message, gameAction)
        if (target) window.petSocial?.openGameFromReminder(gameAction.kind, {...target,gameId:message.gameId})
      }
      bubble.append(gameButton)
    }
    let footballButton, footballStatus
    if (!group && isFootball(message) && message.sender === 'admin' && /^[0-9a-f]{24}$/i.test(message.id)) {
      footballStatus = document.createElement('span')
      footballStatus.className = 'football-chat-status'
      footballButton = document.createElement('button')
      footballButton.type = 'button'
      footballButton.className = 'reminder-confirm-button football-chat-return'
      footballButton.textContent = '回踢'
      footballButton.onclick = () => {
        if (!footballButton.hidden && message.conversationId === selected?.conversationId && !isGroup(selected)) {
          void sendCurrent({ kind: 'football', footballReplyTo: message.id })
        }
      }
      bubble.append(footballStatus, footballButton)
    }
    const entry = { message, row, avatar, bubble, receipt, content, gameAction, gameButton, footballButton, footballStatus }
    renderGameReminder(entry)
    messages.set(message.id, entry)
    renderConfirmation(entry)
    const next = [...messages.values()].filter((entry) => compareMessages(entry.message, message) > 0)
      .sort((a, b) => compareMessages(a.message, b.message))[0]
    timeline.insertBefore(row, next?.row ?? null)
  }
  refreshFootballCards()
  for (const divider of timeline.querySelectorAll('.date-divider')) divider.remove()
  let lastDay
  for (const row of [...timeline.children]) {
    if (row.hidden) continue
    const date = new Date(row.querySelector('time').dateTime)
    const day = date.toDateString()
    if (day === lastDay) continue
    lastDay = day
    const divider = document.createElement('li')
    divider.className = 'date-divider'
    divider.textContent = day === new Date().toDateString() ? '今天' : date.toLocaleDateString('zh-CN')
    timeline.insertBefore(divider, row)
  }
  empty.hidden = messages.size > 0
  if (position === 'earlier') conversation.scrollTop += conversation.scrollHeight - oldHeight
  else if (position === 'end' || nearEnd) conversation.scrollTop = conversation.scrollHeight
}

function renderConfirmation(entry) {
  const { message, receipt } = entry
  if (!receipt) return
  receipt.replaceChildren()
  if (message.localDelivery) {
    const draft = pendingReminders.get(message.id)
    if (draft) {
      const status = document.createElement('span')
      status.role = 'status'
      status.className = draft.error ? 'reminder-send-error' : 'reminder-send-status'
      status.textContent = draft.stale ? '这项提醒已不可用' : draft.error ? '发送失败' : '发送中…'
      if (draft.error) status.title = draft.error
      receipt.append(status)
      if (draft.error && !draft.stale) {
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.className = 'reminder-confirm-button'
        retry.textContent = '重试'
        retry.title = draft.error
        retry.setAttribute('aria-label', '重试发送提醒：' + message.text)
        retry.onclick = () => void sendCurrent(draft.value, draft)
        receipt.append(retry)
      }
    }
  } else if (message.confirmedAt) {
    const status = document.createElement('span')
    status.role = 'status'
    status.textContent = message.sender === 'pet' ? '✓ 对方已确认' : '✓ 已确认'
    receipt.append(status)
  } else if (message.sender === 'pet') {
    const status = document.createElement('span')
    status.className = 'reminder-send-status'
    status.role = 'status'
    status.textContent = '已发送'
    receipt.append(status)
  } else if (message.sender === 'admin' && friends?.interactions === true &&
      selected?.canSend && !isGroup(selected) && selected.conversationId === message.conversationId) {
    const confirm = document.createElement('button')
    confirm.type = 'button'
    confirm.className = 'reminder-confirm-button reminder-ack'
    confirm.textContent = '确认'
    confirm.onclick = async () => {
      const scope = selection
      confirm.disabled = true
      showError()
      try {
        const result = await window.pet.confirmChatReminder(message.id, message.conversationId)
        if (scope !== selection) return
        if (result.ok) applyConfirmation(result.data)
        else showError(result.message || '未能确认提醒，请重试')
      } catch {
        if (scope === selection) showError('未能确认提醒，请重试')
      } finally {
        confirm.disabled = false
      }
    }
    receipt.append(confirm)
  }
  receipt.hidden = !receipt.childElementCount
}

function applyConfirmation(message) {
  const entry = messages.get(message.id)
  if (!entry || entry.message.conversationId !== message.conversationId || entry.message.kind !== 'reminder' ||
      !message.confirmedAt || entry.message.confirmedAt) return
  entry.message = { ...entry.message, confirmedAt: message.confirmedAt }
  renderConfirmation(entry)
}

function compareMessages(a, b) {
  if (Number.isSafeInteger(a.seq) && Number.isSafeInteger(b.seq) && a.seq !== b.seq) return a.seq - b.seq
  if (a.localDelivery || b.localDelivery) return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  return a.id.localeCompare(b.id)
}

async function markRead() {
  if ((mode && mode !== 'groups') || groupDialog.open || profileDialog.open || readInFlight || document.visibilityState !== 'visible' || !document.hasFocus()) return
  const viewport = conversation.getBoundingClientRect()
  let latest
  for (const { message, row } of messages.values()) {
    if (message.sender !== 'admin' || cachedOnly.has(message.id) || (lastRead && compareMessages(message, lastRead) <= 0) || (latest && compareMessages(message, latest) <= 0)) continue
    const bounds = row.getBoundingClientRect()
    const visible = Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top)
    if (bounds.height > 0 && visible >= Math.min(bounds.height, 24)) latest = message
  }
  if (!latest) return
  const scope = selection
  readInFlight = latest
  try {
    const result = await window.pet.readChat(latest.id, selected?.conversationId)
    if (result.ok && scope === selection) {
      lastRead = latest
      if (selected) {
        unread.set(selected.conversationId, result.data.unreadCount ?? result.data.unread)
        if (result.data.mentionedUnread === true) mentionedUnread.add(selected.conversationId)
        else if (result.data.mentionedUnread === false || !result.data.unread) mentionedUnread.delete(selected.conversationId)
        renderList()
      }
    }
  } finally {
    if (scope === selection) {
      readInFlight = undefined
      if (lastRead === latest) {
        const receivedLater = [...messages.values()].some(({ message }) => message.sender === 'admin' && compareMessages(message, latest) > 0)
        if (receivedLater) void markRead()
      }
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

function lastGroupSeq() {
  let max = 0
  for (const { message } of messages.values()) if (Number.isSafeInteger(message.seq)) max = Math.max(max, message.seq)
  return max
}

async function loadHistory(before, passive = false, fresh = false) {
  if (loading || (friends && !friends.legacy && !selected)) return
  const scope = selection
  loading = true
  if (!passive) {
    previous.disabled = true
    reload.hidden = true
    showError()
  }
  try {
    if (!before && !passive && !fresh && typeof window.pet.cachedChatHistory === 'function') {
      const cached = await window.pet.cachedChatHistory(selected?.conversationId).catch(() => undefined)
      if (scope !== selection) return
      if (cached?.ok && cached.data.messages.length) {
        participants = cached.data.participants
        if (participants) renderIdentity()
        for (const row of cached.data.messages) {
          if (!messages.has(row.id)) cachedOnly.add(row.id)
        }
        addMessages(cached.data.messages, 'end')
        historyBefore = cached.data.more ? cached.data.messages[0]?.id : undefined
        previous.hidden = !historyBefore
      }
    }
    const result = await window.pet.chatHistory(before, selected?.conversationId, fresh)
    if (scope !== selection) return
    if (!result.ok) {
      if ([401, 403, 404].includes(result.status) && cachedOnly.size) {
        for (const id of cachedOnly) {
          messages.get(id)?.row.remove()
          messages.delete(id)
        }
        cachedOnly.clear()
        refreshFootballCards()
  for (const divider of timeline.querySelectorAll('.date-divider')) divider.remove()
      }
      if (!passive) {
        reload.hidden = Boolean(before)
        showError(result.message)
      }
      return
    }
    const { messages: rows, more, participants: profiles, stale } = result.data
    if (profiles) {
      participants = profiles
      renderIdentity()
      if (!isGroup(selected)) {
        for (const { message, avatar } of messages.values()) updateAvatar(avatar, message.sender)
      }
    }
    const latestInView = passive ? lastGroupSeq() : 0
    const snapshotGap = passive && latestInView > 0 && more && rows[0]?.seq > latestInView + 1
    if (snapshotGap) {
      messages.clear()
      timeline.replaceChildren()
    }
    const previousFirst = messages.get(historyBefore)?.message
    if (!passive || snapshotGap || historyBefore === undefined || !more ||
        (rows[0] && previousFirst && compareMessages(rows[0], previousFirst) < 0)) {
      historyBefore = more ? rows[0]?.id : undefined
      previous.hidden = !historyBefore
    }
    for (const row of rows) cachedOnly.delete(row.id)
    addMessages(rows, before ? 'earlier' : passive && !snapshotGap ? 'sync' : 'end')
    void markRead()
    if (stale && !fresh) {
      loading = false
      await loadHistory(undefined, true, true)
    }
  } finally {
    if (scope === selection) {
      loading = false
      previous.disabled = false
    }
  }
}

function canSend() {
  return Boolean(isGroup(selected) || selected?.canSend || friends?.legacy)
}

function enableSend() {
  const disabled = sending || !canSend()
  field.disabled = !canSend()
  send.disabled = disabled || !(field.value ?? '').trim()
  heart.disabled = reminderToggle.disabled = disabled
  knock.disabled = disabled
}

function isGroup(entry) { return entry?.conversationId?.startsWith('pet-group:') === true }
function conversationName(entry) { return isGroup(entry) ? entry.name : peerName(entry.peer) }
function conversations() {
  return [...(friends?.friendships ?? []).filter((entry) => entry.conversationId), ...(friends?.groups ?? [])]
}
function peerName(peer) { return peer.nickname?.trim() || peer.username || '联系人' }

function person(peer) {
  const wrapper = document.createElement('span')
  wrapper.className = 'contact-person'
  const avatar = document.createElement('span')
  avatar.className = 'avatar'
  avatar.setAttribute('aria-hidden', 'true')
  paintAvatar(avatar, Array.from(peerName(peer))[0], peer.avatar)
  const name = document.createElement('span')
  name.className = 'contact-name'
  name.textContent = peerName(peer)
  wrapper.append(avatar, name)
  return wrapper
}

function button(label, callback) {
  const control = document.createElement('button')
  control.type = 'button'
  control.className = 'contact-control'
  if (typeof label === 'string') control.textContent = label
  else control.append(label)
  control.addEventListener('click', callback)
  return control
}

function profileTrigger(content, userId, conversationId, name) {
  if (!userId || !friends?.friendProfiles || typeof window.pet.chatContactProfile !== 'function') return content
  const trigger = button(content, () => void openContactProfile(userId, conversationId))
  trigger.className = 'profile-trigger'
  trigger.setAttribute('aria-label', '查看' + name + '的资料')
  return trigger
}

async function openContactProfile(userId, conversationId, existing = false) {
  const version = ++profileGeneration
  const info = document.querySelector('#contact-profile-info')
  const status = document.querySelector('#contact-profile-status')
  const actions = document.querySelector('#contact-profile-actions')
  const note = (message = '') => { status.textContent = message; status.hidden = !message }
  const current = () => version === profileGeneration && profileDialog.open
  info.replaceChildren()
  actions.replaceChildren()
  note('正在读取资料…')
  if (!existing) profileDialog.showModal()
  try {
    const result = await window.pet.chatContactProfile(userId, conversationId)
    if (!current()) return
    if (!result.ok) { note(result.message || '暂时无法查看这份资料。'); return }
    const entry = result.data
    const bio = document.createElement('p')
    bio.className = 'contact-profile-bio'
    bio.textContent = entry.bio || '还没有填写简介'
    info.append(person(entry), bio)
    note()
    if (entry.friendStatus === 'available') {
      const add = button('添加好友', async () => {
        add.disabled = true
        note('正在发送申请…')
        try {
          const reply = await window.pet.chatGroupFriendRequest(userId, conversationId)
          if (!reply.ok) { if (current()) note(reply.message || '发送失败，请重试。'); return }
          if (current()) {
            actions.replaceChildren()
            note('申请已发出。')
          }
          petFeedback.toast('好友申请已发送。')
          await refreshFriends(true).catch(() => {})
        } catch { if (current()) note('暂时无法发送申请，请重试。') }
        finally { if (current() && add.isConnected) add.disabled = false }
      })
      actions.append(add)
    } else if (entry.friendStatus === 'friend') {
      actions.append(button('发消息', async () => {
        try { await refreshFriends(true) } catch { if (current()) note('暂时无法开始私聊，请重试。'); return }
        if (!current()) return
        const friend = friends?.friendships.find((row) => row.peer.id === userId && row.canSend && row.conversationId)
        if (!friend) { note('当前无法开始私聊。'); return }
        profileDialog.close()
        if (groupDialog.open) groupDialog.close()
        openConversation(friend)
      }))
    } else if (entry.friendStatus === 'incoming') {
      actions.append(button('处理好友申请', async () => {
        profileDialog.close()
        if (groupDialog.open) groupDialog.close()
        await setMode('contacts')
        document.querySelector('#friend-requests').open = true
        document.querySelector('#friend-requests summary').focus()
      }))
    } else if (entry.friendStatus === 'outgoing') note('申请已发出。')
  } catch {
    if (current()) {
      note('暂时无法读取资料。')
      actions.append(button('重试', () => void openContactProfile(userId, conversationId, true)))
    }
  }
}

document.querySelector('#contact-profile-close').addEventListener('click', () => profileDialog.close())
profileDialog.addEventListener('close', () => {
  profileGeneration++
  document.querySelector('#contact-profile-info').replaceChildren()
  scheduleMarkRead()
})

function showStatus(message = '') {
  chatStatus.textContent = message
  chatStatus.hidden = !message
}

function groupAvatar(entry) {
  const members = entry.members?.slice(0, 4) ?? []
  if (members.length < 2) return person({ nickname: entry.name }).firstElementChild
  const mosaic = document.createElement('span')
  mosaic.className = 'group-avatar'
  mosaic.setAttribute('aria-hidden', 'true')
  for (const member of members) mosaic.append(person(member).firstElementChild)
  return mosaic
}

function conversationLabel(entry) {
  return entry ? conversationName(entry) : participants?.admin?.nickname?.trim() || defaultContact
}

function renderIdentity() {
  const group = isGroup(selected)
  const url = participants?.admin?.avatar || selected?.peer?.avatar
  const name = conversationLabel(selected)
  const signature = JSON.stringify([name, group, url, selected?.peer?.id, selected?.members, selected?.memberCount, friends?.friendProfiles])
  if (signature === identitySignature) return
  identitySignature = signature
  const avatar = group ? groupAvatar(selected) : person({ nickname: name, avatar: url }).firstElementChild
  const copy = document.createElement('span')
  copy.className = 'identity-copy'
  const title = document.createElement('strong')
  title.textContent = name
  title.title = name
  const meta = document.createElement('small')
  meta.textContent = group ? '群聊 · ' + selected.memberCount + ' 人' : '私聊'
  copy.append(title, meta)
  if (!group && selected?.status === 'active' && selected.canSend) {
    const presence = window.petPresence?.badge(selected.peer.id)
    if (presence) meta.append(presence)
  }
  identitySlot.replaceChildren(group ? avatar : profileTrigger(avatar, selected?.peer?.id, undefined, name), copy)
  document.title = name + ' · 桌宠聊天'
}

function rememberPreviews(items) {
  for (const item of items) {
    const id = item.conversationId || selected?.conversationId
    if (!id || !item.id) continue
    const known = seenPreviews.get(id)
    if (!known || item.createdAt > known.createdAt ||
        (item.createdAt === known.createdAt && compareMessages(item, known) > 0)) seenPreviews.set(id, item)
  }
}

function showBadge(node, count) {
  node.hidden = !count
  node.textContent = count === true ? '•' : count > 99 ? '99+' : count ? String(count) : ''
  node.setAttribute('aria-label', count === true ? '有未读消息' : count ? count + ' 条待查看' : '')
}

function matchesSearch(query, ...values) {
  return !query || values.some((value) => String(value ?? '').toLocaleLowerCase().includes(query))
}

function incomingFriendRequests() {
  return (friends?.requests ?? []).filter((row) => row.direction === 'incoming' && row.status === 'pending')
}

function showNavigationDot(control, selector, label, notice) {
  document.querySelector(selector).hidden = !notice
  if (notice) control.setAttribute('aria-label', label + '，' + notice)
  else control.removeAttribute('aria-label')
}

function renderList() {
  const pending = pendingRequestIds?.size ?? incomingFriendRequests().length
  const invites = friends?.groupInvitations?.some((row) => row.status === 'pending') ?? false
  let directUnread = false
  let groupUnread = false
  for (const [conversationId, count] of unread) if (count) {
    if (isGroup({ conversationId })) groupUnread = true
    else directUnread = true
  }
  showNavigationDot(chatsOpen, '#chat-dot', '聊天', directUnread && '有未读私聊')
  showNavigationDot(contactsOpen, '#friend-dot', '好友', pending > 0 && '有待处理好友申请')
  showNavigationDot(groupsOpen, '#group-dot', '群聊', groupUnread && invites ? '有未读消息和群聊邀请'
    : groupUnread ? '有未读群消息' : invites && '有待处理群聊邀请')
  showBadge(document.querySelector('#request-count'), pending)
  const groups = mode === 'groups'
  const open = groups || mode === 'directory'
  chatList.hidden = !open
  renderGroupInvitations(!groups)
  if (!open) return
  const search = directorySearch.value.trim().toLocaleLowerCase()
  document.querySelector('#directory-title').textContent = groups ? '我的群聊' : '最近聊天'
  const placeholder = groups ? '搜索群聊' : '搜索会话'
  directorySearch.placeholder = placeholder
  directorySearch.setAttribute('aria-label', placeholder)
  const entries = conversations().filter((entry) => (!groups || isGroup(entry)) &&
    matchesSearch(search, conversationName(entry), entry.peer?.username))
  entries.sort((a, b) => (seenPreviews.get(b.conversationId)?.createdAt ?? '').localeCompare(seenPreviews.get(a.conversationId)?.createdAt ?? ''))
  const requests = !groups && !search ? incomingFriendRequests() : []
  const invitations = !groups && !search ? (friends?.groupInvitations || []).filter(i => i.status === 'pending') : []
  const signature = JSON.stringify([mode, search, requests, invitations, Boolean(friends), Array.isArray(friends?.groups), entries.map((entry) =>
    [entry, unread.get(entry.conversationId), mentionedUnread.has(entry.conversationId), seenPreviews.get(entry.conversationId)])])
  if (listSignature === signature) return
  listSignature = signature
  const list = document.querySelector('#conversation-items')
  list.replaceChildren()
  for (const item of [...requests,...invitations]) {
    const group = invitations.includes(item)
    const summary = document.createElement('span')
    summary.className = 'identity-copy'
    const title = document.createElement('strong')
    title.textContent = group ? item.groupName : peerName(item.peer)
    const detail = document.createElement('small')
    detail.textContent = group ? peerName(item.inviter) + ' 邀请你加入' : '申请添加你为好友'
    summary.append(title,detail)
    const respond = action => contactAction(() => group ? window.pet.respondChatGroupInvitation(item.id,action)
      : window.pet.chatFriendRespond(item.id,action), action === 'reject' ? '已拒绝。' : group ? '已加入群聊。' : '已同意好友申请。')
    list.append(row(summary,button('拒绝',()=>respond('reject')),button(group ? '加入' : '同意',()=>respond('accept'))))
  }
  for (const entry of entries) {
    const group = isGroup(entry)
    const message = seenPreviews.get(entry.conversationId)
    const copy = document.createElement('span')
    copy.className = 'identity-copy'
    const name = document.createElement('strong')
    name.textContent = conversationName(entry)
    const preview = document.createElement('small')
    preview.textContent = message?.gameResult ? gameResultTitle(message) + ' · ' + message.text : message
      ? (group && message.senderName ? message.senderName + '：' : '') + (message.kind === 'heart' ? '爱心' : gameReminderAction(message)?.text || message.text)
      : group ? entry.memberCount + ' 位成员' : '私聊'
    if (group && mentionedUnread.has(entry.conversationId)) {
      const flag = document.createElement('span')
      flag.className = 'mention-directory-label'
      flag.textContent = '有人 @ 我'
      preview.prepend(flag, ' ')
    }
    copy.append(name, preview)
    const aside = document.createElement('span')
    aside.className = 'directory-aside'
    if (message) {
      const time = document.createElement('time')
      time.dateTime = message.createdAt
      const date = new Date(message.createdAt)
      time.textContent = date.toDateString() === new Date().toDateString() ? shortTime.format(date) : date.toLocaleDateString('zh-CN')
      aside.append(time)
    }
    const badge = document.createElement('span')
    badge.className = 'contact-badge'
    showBadge(badge, unread.get(entry.conversationId))
    aside.append(badge)
    const control = button('', () => openConversation(conversations().find((row) => row.conversationId === entry.conversationId) ?? entry))
    control.className = 'directory-entry'
    control.append(group ? groupAvatar(entry) : person(entry.peer).firstElementChild, copy, aside)
    list.append(control)
  }
  if (!entries.length) {
    const emptyList = document.createElement('p')
    emptyList.className = 'directory-empty'
    emptyList.textContent = !friends ? '正在加载会话…' : groups && !Array.isArray(friends.groups)
      ? '当前服务器还不支持群聊。' : search ? '没有找到匹配的会话。' : groups ? '还没有群聊。' : '还没有会话，先去添加好友吧。'
    list.append(emptyList)
  }
}

function openConversation(entry) {
  restoreConversation = undefined
  mode = undefined
  contactGeneration++
  toggleReminders(false)
  switchConversation(entry)
  if (isGroup(entry) && !loading) void loadHistory(undefined, true)
  scheduleMarkRead()
}

function switchConversation(entry, force = false) {
  if (!force && selected?.conversationId === entry?.conversationId) {
    const membersChanged = isGroup(entry) && JSON.stringify(selected?.members) !== JSON.stringify(entry.members)
    selected = entry
    if (membersChanged) {
      const members = groupMembersById()
      for (const { message, avatar } of messages.values()) updateMessageAvatar(avatar, message, members)
    }
    updateView()
    return
  }
  clearTimeout(heartGlowTimer)
  heart.classList.remove('heart-sent')
  textByConversation.set(selected?.conversationId ?? '', field.value ?? '')
  selected = entry
  roleReminderRequest++
  roleReminderCatalog = undefined
  roleReminderLoading = false
  if (quickDialog.open) quickDialog.close()
  selection++
  participants = undefined
  timeline.replaceChildren()
  messages.clear()
  cachedOnly.clear()
  historyBefore = undefined
  previous.hidden = true
  reload.hidden = true
  empty.hidden = true
  loading = false
  lastRead = undefined
  readInFlight = undefined
  field.value = textByConversation.get(entry?.conversationId ?? '') ?? ''
  field.placeholder = isGroup(entry) ? (friends?.mentionsVersion === 1 ? '发群消息，输入 @ 提及成员…' : '发群消息…') : '写条消息…'
  toggleReminders(false)
  showError()
  showStatus()
  updateView()
  restorePendingReminders()
  if (entry || friends?.legacy) void loadHistory()
}

function row(personNode, ...controls) {
  const element = document.createElement('div')
  element.className = 'contact-row'
  element.append(personNode, ...controls)
  return element
}

let invitationSignature
function renderGroupInvitations(hidden) {
  const section = document.querySelector('#group-invitations')
  section.hidden = hidden || !friends?.friendProfiles
  if (section.hidden) return
  const records = friends.groupInvitations ?? []
  const pending = records.filter((entry) => entry.status === 'pending')
  showBadge(document.querySelector('#invitation-count'), pending.length)
  const signature = JSON.stringify(records)
  if (signature === invitationSignature) return
  invitationSignature = signature
  if (pending.length) section.open = true
  const list = document.querySelector('#invitation-items')
  list.replaceChildren()
  if (!pending.length) list.append('暂无待处理的群聊邀请')
  for (const entry of pending) {
    const card = document.createElement('article')
    const title = document.createElement('strong')
    title.textContent = entry.groupName
    const inviter = person(entry.inviter)
    const controls = document.createElement('div')
    const note = document.createElement('p')
    note.setAttribute('role', 'status')
    const respond = async (action) => {
      if (contactBusy) return
      contactBusy = true
      accept.disabled = reject.disabled = true
      note.textContent = '处理中…'
      try {
        const result = await window.pet.respondChatGroupInvitation(entry.id, action)
        if (!result.ok) { note.textContent = result.message || '暂时无法处理邀请。'; return }
        petFeedback.toast(action === 'accept' ? '已加入群聊。' : '已拒绝群聊邀请。')
        if (friends?.groupInvitations) friends.groupInvitations = friends.groupInvitations.filter((item) => item.id !== entry.id)
        renderList()
        await refreshFriends(true).catch(() => {})
      } catch { note.textContent = '暂时无法处理邀请，请重试。' }
      finally { contactBusy = false; accept.disabled = reject.disabled = false }
    }
    const accept = button('接受', () => void respond('accept'))
    const reject = button('拒绝', () => void respond('reject'))
    controls.append(accept, reject)
    card.append(title, row(inviter, document.createTextNode('邀请你加入')), controls, note)
    list.append(card)
  }
}

function renderContacts() {
  const items = document.querySelector('#contacts-items')
  const requests = document.querySelector('#contacts-requests')
  const chooser = mode === 'heart'
  const ready = Boolean(friends && !friends.legacy)
  document.querySelector('#contacts-title').textContent = chooser ? '发爱心给谁？' : '我的好友'
  document.querySelector('#contacts-back').hidden = !chooser
  addContact.hidden = chooser || !ready
  addContact.setAttribute('aria-expanded', String(adding))
  addContact.lastChild.textContent = adding ? ' 收起' : ' 添加好友'
  document.querySelector('#friend-search-box').hidden = chooser || !ready
  document.querySelector('#friend-requests').hidden = chooser || !ready
  document.querySelector('#contact-tools').hidden = chooser || !ready || !adding
  document.querySelector('#contact-code').textContent = friends?.code || '尚未获取'
  document.querySelector('#contact-copy').disabled = !friends?.code
  const search = friendSearch.value.trim().toLocaleLowerCase()
  const signature = JSON.stringify([mode, search, friends?.friendships, friends?.requests, friends?.friendProfiles])
  if (contactSignature === signature) return
  contactSignature = signature
  const expanded = [...items.querySelectorAll('.friend-actions:not([hidden])')].map((element) => element.dataset.friendId)
  items.replaceChildren()
  requests.replaceChildren()
  if (!friends || friends.legacy) return
  if (chooser) {
    const available = friends.friendships.filter((entry) => entry.canSend && entry.conversationId)
    if (!available.length) {
      items.append(button('先添加好友', () => void setMode('contacts')))
    } else {
      items.append(...available.map((entry) => row(button(person(entry.peer), () => void sendSelectedHeart(entry)))))
    }
    return
  }
  let found = 0
  for (const entry of friends.friendships) {
    if (!matchesSearch(search, peerName(entry.peer), entry.peer.username)) continue
    found++
    const status = { active: entry.canSend ? '' : '暂不可发送', removed: '已解除', blocked: '不可发送' }[entry.status]
    const controls = []
    const identity = person(entry.peer)
    if (entry.status === 'active' && entry.canSend) {
      const presence = window.petPresence?.badge(entry.peer.id)
      if (presence) identity.append(presence)
    }
    if (status) {
      const label = document.createElement('small')
      label.className = 'friend-state'
      label.textContent = status
      identity.append(label)
    }
    if (entry.canSend && friends.gamesVersion === 1 && window.pet.openGames) {
      const play = button('游戏', () => window.pet.openGames({peerId:entry.peer.id,label:peerName(entry.peer)})
        .catch(() => showError('游戏窗口未能打开。')))
      play.setAttribute('aria-label','和' + peerName(entry.peer) + '玩游戏')
      controls.push(play)
    }
    if (entry.conversationId) {
      const chat = button('聊天', () => openConversation(entry))
      chat.className = 'friend-chat icon-button'
      chat.setAttribute('aria-label', '和' + peerName(entry.peer) + '聊天')
      chat.title = chat.getAttribute('aria-label')
      chat.replaceChildren(chatsOpen.querySelector('svg').cloneNode(true))
      controls.push(chat)
    }
    const actions = document.createElement('div')
    actions.className = 'friend-actions'
    actions.hidden = !expanded.includes(entry.id)
    actions.id = 'friend-actions-' + found
    if (entry.blockedByMe) actions.append(button('解除拉黑', () => void changeFriend(entry, 'unblock')))
    else {
      if (entry.status === 'active') actions.append(button('解除好友', () => void changeFriend(entry, 'remove')))
      actions.append(button('拉黑', () => void changeFriend(entry, 'block')))
    }
    const menu = button('⋯', () => {
      actions.hidden = !actions.hidden
      menu.setAttribute('aria-expanded', String(!actions.hidden))
    })
    menu.className = 'icon-button'
    menu.setAttribute('aria-label', peerName(entry.peer) + '的好友操作')
    menu.setAttribute('aria-controls', actions.id)
    menu.setAttribute('aria-expanded', String(!actions.hidden))
    const friendRow = row(entry.status === 'active' ? profileTrigger(identity, entry.peer.id, undefined, peerName(entry.peer)) : identity, ...controls, menu, actions)
    friendRow.classList.add('friend-row')
    actions.dataset.friendId = entry.id
    items.append(friendRow)
  }
  if (!found) {
    const note = document.createElement('p')
    note.className = 'directory-empty'
    note.textContent = search ? '没有找到匹配的好友。' : '还没有好友，输入对方的好友码试试吧。'
    items.append(note)
  }
  if (!friends.requests.length) requests.append('暂无申请')
  for (const request of friends.requests) {
    const status = { pending: '待确认', accepted: '已同意', rejected: '已拒绝', cancelled: '已撤销', canceled: '已撤销' }[request.status] || request.status
    const controls = [document.createTextNode((request.direction === 'incoming' ? '收到 · ' : '发出 · ') + status)]
    if (request.status === 'pending' && request.direction === 'incoming') {
      controls.push(button('同意', () => void contactAction(() => window.pet.chatFriendRespond(request.id, 'accept'), '已同意好友申请。')))
      controls.push(button('拒绝', () => void contactAction(() => window.pet.chatFriendRespond(request.id, 'reject'), '已拒绝好友申请。')))
    }
    requests.append(row(person(request.peer), ...controls))
  }
}

function toggleReminders(show) {
  if (show) {
    void loadRoleReminders()
    renderQuickSelection()
  }
  if (!show && !quickReminders.hidden && quickReminders.contains(document.activeElement) && !reminderToggle.hidden) {
    reminderToggle.focus({ preventScroll: true })
  }
  quickReminders.hidden = !show
  reminderToggle.setAttribute('aria-expanded', String(show))
}

function updateView() {
  // The legacy single conversation is only available after the backend confirms it.
  if (!mode && !selected && !friends?.legacy) mode = 'directory'
  const contacts = mode === 'contacts' || mode === 'heart'
  const inChat = !mode
  if (viewReady && !restoreConversation && (mode || selected || friends?.legacy)) {
    const view = mode ?? selected?.conversationId ?? (friends.legacy ? 'legacy' : 'directory')
    if (view !== rememberedView) {
      rememberedView = view
      window.pet.rememberChatView(view)
    }
  }
  const activeGroup = inChat && isGroup(selected)
  const groupTab = mode === 'groups' || activeGroup
  chatsOpen.setAttribute('aria-pressed', String(!contacts && !groupTab))
  contactsOpen.setAttribute('aria-pressed', String(contacts))
  groupsOpen.setAttribute('aria-pressed', String(groupTab))
  groupCreate.hidden = mode !== 'groups' || !Array.isArray(friends?.groups)
  groupManage.hidden = !activeGroup
  reminderToggle.hidden = heart.hidden = activeGroup
  knock.hidden = !inChat || activeGroup || friends?.interactions !== true || !selected?.canSend
  if (socialOpen) socialOpen.hidden = !inChat || (activeGroup ? friends?.gamesVersion !== 1 : !selected?.canSend || (socialVersion !== 1 && friends?.gamesVersion !== 1 && friends?.footballVersion !== 1))
  window.petSocial?.retainDrawer(inChat && !socialOpen?.hidden ? selected?.conversationId : undefined)
  for (const entry of messages.values()) if (entry.receipt && entry.message.sender === 'admin' && !entry.message.confirmedAt) {
    const canConfirm = !knock.hidden && entry.message.sender === 'admin' && entry.message.conversationId === selected?.conversationId
    if (canConfirm !== !entry.receipt.hidden) renderConfirmation(entry)
  }
  for (const entry of messages.values()) renderGameReminder(entry)
  refreshFootballCards()
  if (!inChat || activeGroup) toggleReminders(false)
  panel.hidden = !contacts
  chatHeading.hidden = !inChat
  document.querySelector('#conversation-back').hidden = Boolean(friends?.legacy)
  conversation.hidden = !inChat
  conversation.classList.toggle('group-conversation', activeGroup)
  composer.hidden = !inChat
  mentions?.set(selected, friends?.selfId, inChat && activeGroup && friends?.mentionsVersion === 1 && canSend(),
    friends?.mentionAllVersion === 1, paintAvatar)
  if (mode) showStatus()
  if (contacts) renderContacts()
  if (inChat) {
    renderIdentity()
    if (!sending && friends && !canSend()) showStatus(selected ? '当前会话仅可查看历史消息' : '先添加好友，再开始聊天')
    else if (!sending && chatStatus.textContent === '当前会话仅可查看历史消息') showStatus()
  }
  enableSend()
  renderList()
}

async function refreshFriends(fresh = false) {
  if (!window.pet.chatFriends) return
  const scope = ++contactLoad
  const pollRevision = friendPollRevision
  const result = await window.pet.chatFriends(fresh)
  if (scope !== contactLoad) return
  if (!result.ok) {
    if ((mode === 'contacts' || mode === 'heart') && !contactBusy) contactStatus.textContent = result.message
    else if (!friends) showError(result.message)
    return
  }
  const wasKnown = Boolean(friends)
  const { previews, conversations: lastConversations, ...directory } = result.data
  friends = directory
  if (fresh && pollRevision === friendPollRevision) pendingRequestIds = undefined
  rememberPreviews(previews ?? [])
  if (lastConversations?.length) {
    unread = new Map(lastConversations.map((row) => [row.conversationId, row.unreadCount ?? row.unread]))
    mentionedUnread = new Set(lastConversations.filter((row) => row.mentionedUnread === true).map((row) => row.conversationId))
  }
  const entries = conversations()
  const validIds = new Set(entries.map((row) => row.conversationId))
  for (const id of seenPreviews.keys()) if (!validIds.has(id)) seenPreviews.delete(id)
  const next = entries.find((row) => row.conversationId === (restoreConversation ?? selected?.conversationId))
  if (restoreConversation) {
    mode = next || friends.legacy ? undefined : restoreConversation.startsWith('pet-group:') ? 'groups' : 'directory'
    restoreConversation = undefined
  } else if (friends.legacy && mode === 'directory') mode = undefined
  else if (!mode && !next && !friends.legacy) mode = isGroup(selected) ? 'groups' : 'directory'
  switchConversation(next, !wasKnown)
  if ((mode === 'contacts' || mode === 'heart') && friends.legacy) contactStatus.textContent = '当前服务器还不支持联系人管理'
}

async function setMode(next) {
  restoreConversation = undefined
  contactGeneration++
  if (mode !== next) {
    if (next === 'directory' || next === 'groups') directorySearch.value = ''
    if (next === 'contacts') { friendSearch.value = ''; adding = false }
  }
  mode = next
  match.replaceChildren()
  contactStatus.textContent = ''
  showError()
  updateView()
  if (mode) await refreshFriends()
  else scheduleMarkRead()
}

async function contactAction(run, message) {
  if (contactBusy) return
  const scope = contactGeneration
  contactBusy = true
  contactStatus.textContent = '处理中…'
  try {
    const result = await run()
    if (scope === contactGeneration) {
      contactStatus.textContent = ''
      if (result.ok) match.replaceChildren()
      petFeedback.toast(result.ok ? message : result.message, result.ok ? 'success' : 'danger')
    }
    if (result.ok) await refreshFriends(true).catch(() => {})
  } catch {
    if (scope === contactGeneration) {
      contactStatus.textContent = ''
      petFeedback.toast('暂时无法处理好友操作，请重试。', 'danger')
    }
  } finally {
    contactBusy = false
  }
}

async function changeFriend(entry, action) {
  if (contactBusy) return
  const verb = { remove: '解除好友', block: '拉黑', unblock: '解除拉黑' }[action]
  const scope = contactGeneration
  if (action !== 'unblock') {
    const accepted = await petFeedback.confirm({
      title: verb, message: verb + '「' + peerName(entry.peer) + '」？',
      detail: action === 'block' ? '拉黑后，对方无法继续给你发送消息。' : '解除后将无法继续私聊，历史消息仍可查看。',
      confirmLabel: verb, destructive: true,
    })
    if (!accepted || scope !== contactGeneration) return
  }
  void contactAction(() => window.pet.chatFriendChange(entry.id, action), '已' + verb + '：' + peerName(entry.peer))
}

async function lookup() {
  const code = query.value.trim().toUpperCase()
  match.replaceChildren()
  if (!/^[0-9A-F]{16}$/.test(code)) {
    contactStatus.textContent = ''
    petFeedback.toast('请输入 16 位好友码。', 'warning')
    query.focus()
    return
  }
  const scope = ++contactGeneration
  contactStatus.textContent = '查找中…'
  const result = await window.pet.chatFriendLookup(code).catch(() => ({ message: '暂时无法查找好友，请重试。' }))
  if (scope !== contactGeneration || code !== query.value.trim().toUpperCase()) return
  if (!result.ok) { contactStatus.textContent = ''; petFeedback.toast(result.message, 'danger'); return }
  contactStatus.textContent = '确认是这位好友后再发送申请。'
  const preview = person(result.data.peer)
  match.replaceChildren(row(preview, button('发送申请', () =>
    void contactAction(() => window.pet.chatFriendRequest(code), '好友申请已发送。'))))
}

function savedDraft(conversationId, channel, value) {
  const key = JSON.stringify([conversationId ?? '', channel, value.kind, value.text, value.preset, value.reminderId, value.reminderRole, value.mentionIds, value.mentionAll, value.footballReplyTo])
  let item = retryDrafts.get(key)
  if (!item) {
    item = { ...value, conversationId, clientId: crypto.randomUUID() }
    if (retryDrafts.size >= 100) retryDrafts.delete(retryDrafts.keys().next().value)
    retryDrafts.set(key, item)
  }
  return { key, item }
}

async function sendSelectedHeart(entry) {
  if (contactBusy || !entry?.canSend || !entry.conversationId) return
  const scope = contactGeneration
  contactBusy = true
  const { key, item } = savedDraft(entry.conversationId, 'home', { kind: 'heart' })
  try {
    contactStatus.textContent = '正在发给 ' + peerName(entry.peer) + '…'
    const result = await window.pet.sendChat(item).catch(() => ({ ok: false, message: '暂时无法确认发送结果，请重试。' }))
    if (result.ok) retryDrafts.delete(key)
    if (scope !== contactGeneration) return
    if (result.ok) {
      await setMode(undefined)
      switchConversation(entry)
      addMessages([result.data], 'end', true)
    } else {
      contactStatus.textContent = '未能发给' + peerName(entry.peer) + '：' + result.message
      await refreshFriends().catch(() => {})
    }
  } finally {
    contactBusy = false
  }
}

let heartGlowTimer
function lightSentHeart() {
  heart.classList.add('heart-sent')
  clearTimeout(heartGlowTimer)
  heartGlowTimer = setTimeout(() => heart.classList.remove('heart-sent'), 3500)
}

function restorePendingReminders() {
  const id = selected?.conversationId
  if (mode || isGroup(selected) || (!id && !friends?.legacy)) return
  const rows = [...pendingReminders.values()].filter((entry) => entry.item.conversationId === id).map((entry) => entry.message)
  if (rows.length) addMessages(rows, 'end')
}

// 本地卡片不会进入聊天缓存或未读。重试直接复用卡片绑定的请求，
// 即使服务端已写入但响应丢失，也只会返回原消息。
function stageReminder(item, key, value, existing) {
  const id = 'local:' + item.clientId
  const draft = existing ?? pendingReminders.get(id) ?? {
    item, key, value,
    message: { id, conversationId: item.conversationId, createdAt: new Date().toISOString(), sender: 'pet',
      kind: 'reminder', localDelivery: true, text: value.text || builtinPresets.get(value.preset)?.[1] || value.label || '快捷提醒' },
  }
  draft.error = undefined
  pendingReminders.set(id, draft)
  const entry = messages.get(id)
  if (entry) renderConfirmation(entry)
  else addMessages([draft.message], 'end')
  return draft
}

async function sendCurrent(value, retry) {
  if (!canSend() || sending || mode || (isGroup(selected) && value.kind !== 'text') ||
      (value.kind === 'football' && friends?.footballVersion !== 1) ||
      (value.kind === 'knock' && (friends?.interactions !== true || !selected?.canSend))) return
  const scope = selection
  if (retry && (retry.item.conversationId !== selected?.conversationId ||
      pendingReminders.get(retry.message.id) !== retry || !retry.error)) return
  const { key, item } = retry ?? savedDraft(selected?.conversationId, 'chat',
    value.kind === 'reminder' ? { kind: 'reminder', ...(value.reminderId
      ? { reminderId: value.reminderId, reminderRole: value.reminderRole, text: value.text }
      : value.preset ? { preset: value.preset } : { text: value.text }) } : value)
  const recipient = conversationLabel(selected)
  sending = true
  enableSend()
  showError()
  showStatus()
  if (value.kind === 'football') refreshFootballCards()
  const draft = value.kind === 'reminder' ? stageReminder(item, key, value, retry) : undefined
  if (draft) toggleReminders(false)
  try {
    let result
    try { result = await window.pet.sendChat(item) } catch {
      result = { ok: false, message: '暂时无法确认发送结果，请重试' }
    }
    const sameConversation = scope === selection || (draft && !mode && selected?.conversationId === draft.item.conversationId)
    if (draft && !result.ok && !pendingReminders.has(draft.message.id)) return // HTTPS 增量已确认发送结果。
    if (result.ok) {
      retryDrafts.delete(key)
      if (draft) {
        pendingReminders.delete(draft.message.id)
        if (sameConversation) {
          messages.get(draft.message.id)?.row.remove()
          messages.delete(draft.message.id)
        }
      }
    } else if (draft) {
      draft.error = result.message || '暂时无法确认发送结果，请重试'
      draft.stale = Boolean(value.reminderId && result.message === '提醒选项已更新，请刷新后再试')
      if (draft.stale) retryDrafts.delete(key)
      if (sameConversation) {
        const entry = messages.get(draft.message.id)
        if (entry) renderConfirmation(entry)
      }
    }
    if (!sameConversation) return
    if (!result.ok) {
      if (value.kind === 'football' && value.footballReplyTo && result.status === 409 && result.message === '这次传球已经回踢') {
        const prior = messages.get(value.footballReplyTo)
        if (prior) prior.message.footballReplied = true
        retryDrafts.delete(key)
        return
      }
      if (!draft || draft.stale) showError('未能发给' + recipient + '：' + result.message)
      if (draft?.stale) toggleReminders(true)
      else if (!friends?.legacy) void refreshFriends()
      return
    }
    if (value.kind === 'text' && (field.value ?? '').trim() === value.text) {
      field.value = ''
      mentions?.clear()
    }
    if (value.kind === 'reminder' || value.kind === 'knock') toggleReminders(false)
    if (value.kind === 'heart') lightSentHeart()
    addMessages([result.data], 'end', true)
  } finally {
    sending = false
    enableSend()
    if (value.kind === 'football') refreshFootballCards()
    if (value.kind === 'text' && scope === selection && !mode) field.focus()
  }
}

function defaultQuickPrefs() {
  return [...builtinPresets].map(([id, [title, text]]) => ({ id, title, text, enabled: true }))
}

async function loadRoleReminders() {
  if (friends?.roleReminderVersion !== 2 || !selected?.canSend || isGroup(selected) || !window.pet.chatRoleReminders) return
  const request = ++roleReminderRequest
  const conversationId = selected.conversationId
  roleReminderLoading = true
  roleReminderFailed = false
  roleReminderCatalog = undefined
  try {
    const result = await window.pet.chatRoleReminders(conversationId)
    if (request !== roleReminderRequest || selected?.conversationId !== conversationId) return
    const usable = (item) => item && roleReminderId(item.id) && typeof item.label === 'string' && typeof item.text === 'string'
    if (result?.ok && result.data && Array.isArray(result.data.motions) && Array.isArray(result.data.extensions)) {
      roleReminderCatalog = { ...result.data, motions: result.data.motions.filter(usable), extensions: result.data.extensions.filter(usable) }
    } else roleReminderFailed = true
  } catch { if (request === roleReminderRequest) roleReminderFailed = true }
  finally {
    if (request === roleReminderRequest) {
      roleReminderLoading = false
      renderQuickSelection()
    }
  }
}

function renderQuickSelection() {
  const focused = presetOptions.contains(document.activeElement) ? document.activeElement.dataset.preset : undefined
  const catalog = roleReminderCatalog
  const modern = friends?.roleReminderVersion === 2
  const roleChoices = modern && catalog?.roleKey
    ? [...catalog.motions, ...catalog.extensions].sort((a, b) => a.order - b.order)
      .map(({id, label, text}) => ({id, title: label, text}))
    : []
  const personalSupported = friends?.personalReminderVersion === 1
  // A successful but empty role catalog should still allow the original text reminders.
  // Never attach an action or a role ID when falling back.
  const basicOnly = modern && Boolean(catalog) && !roleChoices.length && personalSupported
  const choices = modern ? (basicOnly ? defaultQuickPrefs() : roleChoices)
    : quickPreference.filter((row) => row.enabled && !roleReminderId(row.id))
  quickSettings.textContent = modern ? '管理我的动作' : '提醒设置'
  let limited = false
  const buttons = choices.map(({ id, title, text }) => {
    const builtin = builtinPresets.get(id)?.[1] === text
    const control = document.createElement('button')
    control.type = 'button'
    control.dataset.preset = id
    control.textContent = title
    control.title = text
    control.disabled = !catalog && !builtin && !personalSupported
    limited ||= control.disabled
    control.addEventListener('click', () => {
      if (quickReminders.hidden || !canSend() || sending || mode || isGroup(selected) ||
          (catalog ? catalog !== roleReminderCatalog : !builtin && friends?.personalReminderVersion !== 1)) return
      toggleReminders(false)
      void sendCurrent({ kind: 'reminder', ...(basicOnly ? { text }
        : catalog ? { reminderId: id, reminderRole: catalog.roleKey, text }
        : builtin ? { preset: id } : { text }), label: title })
    })
    return control
  })
  presetEmpty.hidden = buttons.length > 0
  if (modern && roleReminderFailed && !roleReminderLoading && window.pet.chatRoleReminders && selected?.canSend && !isGroup(selected)) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = '重试读取'
    retry.addEventListener('click', () => {
      if (quickReminders.hidden || roleReminderLoading) return
      quickSettings.focus({ preventScroll: true })
      const pending = loadRoleReminders()
      renderQuickSelection()
      return pending
    })
    buttons.push(retry)
  }
  presetOptions.replaceChildren(...buttons)
  presetEmpty.textContent = roleReminderLoading ? '正在读取对方的动作…'
    : modern && (roleReminderFailed || !catalog) ? '暂时读不到对方的提醒。' : '暂无可用提醒'
  document.querySelector('#preset-limited').hidden = !limited
  if (focused) (buttons.find((item) => item.dataset.preset === focused && !item.disabled) ??
    buttons.find((item) => !item.disabled) ?? quickSettings).focus({ preventScroll: true })
}

function setQuickFeedback(note = '') {
  quickFeedback.hidden = !note
  quickFeedback.textContent = note
}

function enableQuickEditor() {
  document.querySelector('#quick-add').disabled = quickSaving || quickDraft?.length >= QUICK_MAX
  document.querySelector('#quick-save').disabled = document.querySelector('#quick-close').disabled =
    document.querySelector('#quick-reset').disabled = quickSaving
  quickOptions.inert = quickSaving
}

function renderQuickSettings(focusIndex, focusControl = 'title') {
  quickOptions.replaceChildren()
  quickDraft.forEach((item, index) => {
    const card = document.createElement('div')
    card.className = 'quick-card'
    const field = (labelText, key, length) => {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'text'
      input.value = item[key]
      input.required = true
      input.maxLength = length
      input.dataset.control = key
      input.addEventListener('input', () => { item[key] = input.value; setQuickFeedback() })
      label.append(labelText, input)
      return label
    }
    const actions = document.createElement('div')
    actions.className = 'quick-card-actions'
    const enabledLabel = document.createElement('label')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = item.enabled
    checkbox.addEventListener('change', () => { item.enabled = checkbox.checked; setQuickFeedback() })
    enabledLabel.append(checkbox, '启用')
    const move = (position, control) => {
      const [entry] = quickDraft.splice(index, 1)
      quickDraft.splice(position, 0, entry)
      renderQuickSettings(position, control)
    }
    const control = (label, key, run, disabled = false) => {
      const b = button(label, run)
      b.dataset.control = key
      b.setAttribute('aria-label', label + (item.title.trim() || '提醒') + '（第 ' + (index + 1) + ' 项）')
      b.disabled = disabled
      return b
    }
    actions.append(enabledLabel,
      control('上移', 'up', () => move(index - 1, 'up'), index === 0),
      control('下移', 'down', () => move(index + 1, 'down'), index === quickDraft.length - 1),
      control('移除', 'remove', () => {
        quickDraft.splice(index, 1)
        renderQuickSettings(Math.min(index, quickDraft.length - 1))
      }))
    card.append(field('按钮名称', 'title', 24), field('发送文字', 'text', 100), actions)
    quickOptions.append(card)
  })
  enableQuickEditor()
  if (focusIndex !== undefined) {
    const focus = quickOptions.children[focusIndex]
    const control = focus?.querySelector('[data-control="' + focusControl + '"]:not(:disabled)') ??
      focus?.querySelector('[data-control="title"]')
    ;(control ?? document.querySelector('#quick-add')).focus()
  }
}

function groupNote(message = '') {
  groupFeedback.textContent = message
  groupFeedback.hidden = !message
}

function eligibleGroupFriends(target) {
  const memberIds = new Set((target?.members ?? []).map((entry) => entry.id))
  const pending = new Set(target?.pendingInvitationUserIds ?? [])
  return (friends?.friendships ?? []).filter((entry) => entry.status === 'active' && entry.canSend &&
    entry.peer?.id && !memberIds.has(entry.peer.id) && !pending.has(entry.peer.id))
}

function openGroupDialog(target) {
  if ((mode && mode !== 'groups') || groupDialog.open || !Array.isArray(friends?.groups)) return
  groupTarget = target
  groupNote()
  groupName.value = ''
  groupName.required = !target
  document.querySelector('#group-name-row').hidden = Boolean(target)
  document.querySelector('#group-dialog-title').textContent = target?.name || '创建群聊'
  const memberSummary = document.querySelector('#group-members')
  memberSummary.hidden = !target
  memberSummary.replaceChildren()
  if (target) {
    const heading = document.createElement('strong')
    heading.textContent = '群成员（' + target.memberCount + '）'
    const list = document.createElement('div')
    list.className = 'group-member-list'
    for (const member of target.members ?? []) {
      const identity = person(member)
      const presence = window.petPresence?.badge(member.id, target.conversationId)
      if (presence) identity.append(presence)
      list.append(profileTrigger(identity, member.id, target.conversationId, peerName(member)))
    }
    memberSummary.append(heading, list)
  }
  const canInvite = !target || (target.canInvite === true && target.memberCount < 20)
  document.querySelector('#group-select').hidden = !canInvite
  groupChoices.replaceChildren()
  if (canInvite) {
    const contacts = eligibleGroupFriends(target)
    if (!contacts.length) groupChoices.textContent = target ? '没有可以邀请的好友。' : '请先添加好友。'
    for (const entry of contacts) {
      const label = document.createElement('label')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = entry.peer.id
      checkbox.addEventListener('change', enableGroupSubmit)
      label.append(checkbox, person(entry.peer))
      groupChoices.append(label)
    }
  }
  groupSubmit.hidden = !canInvite
  groupSubmit.textContent = target ? '发送邀请' : '创建群聊'
  groupLeave.hidden = !target
  groupLeave.disabled = false
  groupLeave.textContent = '退出群聊'
  if (target && target.memberCount >= 20) groupNote('群聊人数已满。')
  else if (target && !friends?.friendProfiles) groupNote('当前服务器尚不支持确认式群邀请。')
  enableGroupSubmit()
  groupDialog.showModal()
  if (!target) groupName.focus()
}

function enableGroupSubmit() {
  groupSubmit.disabled = groupBusy || (!groupTarget && !groupName.value.trim()) ||
    !groupChoices.querySelector('input:checked')
}

function applyGroupResult(group) {
  if (!isGroup(group) || !friends || !Array.isArray(friends.groups)) return
  friends.groups = [...friends.groups.filter((entry) => entry.conversationId !== group.conversationId), group]
  openConversation(group)
}

groupForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (groupBusy || groupSubmit.hidden || groupSubmit.disabled) return
  const memberIds = [...groupChoices.querySelectorAll('input:checked')].map((field) => field.value)
  const name = groupName.value.trim()
  const target = groupTarget
  if (!target && Array.from(name).length > 40) { groupNote('群名称最多 40 个字符。'); return }
  if (memberIds.length < 1 || memberIds.length + (target?.memberCount ?? 1) > 20) {
    groupNote('请选择至少 1 位好友，群聊最多 20 人。')
    return
  }
  groupBusy = true
  groupSubmit.disabled = groupLeave.disabled = true
  groupNote()
  try {
    const result = target
      ? await window.pet.addChatGroupMembers(target.conversationId, memberIds)
      : await window.pet.createChatGroup(name, memberIds)
    if (!result.ok) { groupNote(result.message || '操作失败，请稍后重试。'); return }
    contactLoad++
    groupDialog.close()
    const results = result.data?.results ?? result.data?.invitationResults
    if (Array.isArray(results)) {
      const invited = results.filter((entry) => entry.status === 'invited').length
      const pending = results.filter((entry) => entry.status === 'pending').length
      const other = results.length - invited - pending
      const summary = [invited && ('已邀请 ' + invited + ' 人'), pending && (pending + ' 人已有待处理邀请'), other && (other + ' 人当前不可邀请')].filter(Boolean).join('，')
      if (!target) applyGroupResult(result.data)
      if (summary) petFeedback.toast(summary + '。', other ? 'warning' : 'success')
      else if (!target) petFeedback.toast('群聊已创建。')
    } else {
      applyGroupResult(result.data)
      petFeedback.toast(target ? '已添加群成员。' : '群聊已创建。')
    }
    await refreshFriends(true).catch(() => {})
  } catch {
    groupNote('无法连接群聊服务，请稍后重试。')
  } finally {
    groupBusy = false
    groupLeave.disabled = false
    enableGroupSubmit()
  }
})

groupLeave.addEventListener('click', async () => {
  if (!groupTarget || groupBusy) return
  const id = groupTarget.conversationId
  const accepted = await petFeedback.confirm({
    title: '退出群聊', message: '退出「' + groupTarget.name + '」？',
    detail: '退出后将不能查看本群消息。', confirmLabel: '退出群聊', destructive: true, trigger: groupLeave,
  })
  if (!accepted || !groupDialog.open || groupTarget?.conversationId !== id || groupBusy) return
  groupBusy = true
  groupLeave.disabled = groupSubmit.disabled = true
  try {
    const result = await window.pet.leaveChatGroup(id)
    if (!result.ok) { groupNote(result.message || '退出失败，请稍后重试。'); return }
    contactLoad++
    if (friends?.groups) friends.groups = friends.groups.filter((entry) => entry.conversationId !== id)
    unread.delete(id)
    groupDialog.close()
    if (selected?.conversationId === id) switchConversation(conversations()[0])
    textByConversation.delete(id)
    mentionedUnread.delete(id)
    mentions?.delete(id)
    petFeedback.toast('已退出群聊。')
    await refreshFriends(true)
  } catch {
    groupNote('无法连接群聊服务，请稍后重试。')
  } finally {
    groupBusy = false
    groupLeave.disabled = false
    enableGroupSubmit()
  }
})
groupCreate.addEventListener('click', () => openGroupDialog())
groupManage.addEventListener('click', () => { if (isGroup(selected)) openGroupDialog(selected) })
groupName.addEventListener('input', enableGroupSubmit)
document.querySelector('#group-close').addEventListener('click', () => { if (!groupBusy) groupDialog.close() })
groupDialog.addEventListener('cancel', (event) => { if (groupBusy) event.preventDefault() })
groupDialog.addEventListener('close', scheduleMarkRead)

async function loadQuickReminders() {
  if (!window.pet.chatQuickReminders) return
  try {
    const result = await window.pet.chatQuickReminders()
    if (!result?.ok || !Array.isArray(result.data)) return
    quickPreference = result.data
    renderQuickSelection()
  } catch { /* 本地文件不可用时仍可使用默认提醒。 */ }
}

quickSettings.addEventListener('click', () => {
  if (friends?.roleReminderVersion === 2 && window.pet.openMyActions) {
    toggleReminders(false)
    window.pet.openMyActions()
    return
  }
  quickDraft = quickPreference.filter((item) => !roleReminderId(item.id)).map((item) => ({ ...item }))
  setQuickFeedback()
  renderQuickSettings()
  quickDialog.showModal()
})
document.querySelector('#quick-close').addEventListener('click', () => { if (!quickSaving) quickDialog.close() })
quickDialog.addEventListener('cancel', (event) => { if (quickSaving) event.preventDefault() })
quickDialog.addEventListener('close', () => {
  quickDraft = undefined
  const openControl = quickReminders.hidden ? reminderToggle : quickSettings
  openControl.focus({ preventScroll: true })
})
document.querySelector('#quick-add').addEventListener('click', () => {
  if (!quickDraft || quickSaving || quickDraft.length >= QUICK_MAX) return
  quickDraft.push({ id: 'custom-' + crypto.randomUUID(), title: '', text: '', enabled: true })
  renderQuickSettings(quickDraft.length - 1)
})
document.querySelector('#quick-reset').addEventListener('click', () => {
  if (quickSaving) return
  quickDraft = defaultQuickPrefs()
  renderQuickSettings()
  setQuickFeedback()
})
quickEditor.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!quickDraft || quickSaving) return
  const items = quickDraft.map((row) => ({ ...row, title: row.title.trim(), text: row.text.trim() }))
  if (items.some((row) => !row.title || !row.text)) {
    setQuickFeedback('请填写每条提醒的名称和发送文字。')
    return
  }
  quickSaving = true
  enableQuickEditor()
  setQuickFeedback()
  try {
    const result = await window.pet.saveChatQuickReminders(items)
    if (!result?.ok || !Array.isArray(result.data)) throw new Error(result?.message || '未能保存本机提醒，请重试。')
    quickPreference = result.data
    renderQuickSelection()
    quickDialog.close()
    petFeedback.toast('快捷提醒已保存。')
  } catch (error) {
    setQuickFeedback(error.message || '未能保存本机提醒，请重试。')
  } finally {
    quickSaving = false
    enableQuickEditor()
    if (quickDialog.open) document.querySelector('#quick-save').focus()
  }
})

window.pet.onDrawProgress?.(items => {
  if (!drawProgress.length && !items.length) return
  drawProgress = items
  for (const entry of messages.values()) if (entry.gameAction?.kind === 'draw') renderGameReminder(entry)
})
window.pet.onChatSyncReset?.(() => { if (!mode) void loadHistory(undefined, true, true) })
window.pet.onChatConfirmations?.((items) => {
  for (const item of items) applyConfirmation(item)
})
window.pet.onChatMessages((items) => {
  rememberPreviews(items)
  renderList()
  const active = selected?.conversationId
  const rows = items.filter((message) => (message.conversationId || undefined) === active && (active || friends?.legacy))
  if (isGroup(selected)) {
    const latest = lastGroupSeq()
    const next = new Set(rows.map((row) => row.seq).filter((seq) => Number.isSafeInteger(seq) && seq > latest))
    if (latest > 0 && Math.max(latest, ...next) - latest > next.size) {
      if (!mode) void loadHistory(undefined, true, true)
      return
    }
  }
  for (const row of rows) cachedOnly.delete(row.id)
  addMessages(rows, undefined, true)
  void markRead()
})
window.pet.onChatConversations?.((items, incomingRequests) => {
  unread = new Map(items.map((row) => [row.conversationId, row.unreadCount ?? row.unread]))
  mentionedUnread = new Set(items.filter((row) => row.mentionedUnread === true).map((row) => row.conversationId))
  if (Array.isArray(incomingRequests)) {
    friendPollRevision++
    pendingRequestIds = new Set(incomingRequests)
    const saved = incomingFriendRequests()
    if (friends && !contactBusy && !groupBusy &&
        (saved.length !== pendingRequestIds.size || saved.some((row) => !pendingRequestIds.has(row.id)))) {
      void refreshFriends(true)
    }
  }
  renderList()
  if (!mode && isGroup(selected)) {
    const group = items.find((row) => row.conversationId === selected.conversationId)
    if (Number.isSafeInteger(group?.latestSeq) && group.latestSeq > lastGroupSeq()) void loadHistory(undefined, true, true)
  }
})
window.pet.onChatDirectoryChanged?.(() => { if (!contactBusy && !groupBusy) void refreshFriends() })
window.pet.onProfileChanged?.(() => {
  if (profileDialog.open) profileDialog.close()
  void refreshFriends(true); void loadHistory(undefined, true, true)
})
window.pet.onChatMode?.((view) => {
  viewReady = true
  if (view === 'games') {
    void setMode('directory')
    window.petSocial?.openInbox(notice => {
      const entry = conversations().find(row => notice.groupId ? row.conversationId === notice.groupId : row.peer?.id === notice.peerId)
      return entry ? conversationName(entry) : undefined
    })
  } else if (view === 'directory' || view === 'groups' || view === 'contacts' || view === 'heart') {
    void setMode(view)
  } else {
    restoreConversation = view
    void refreshFriends()
  }
})
document.addEventListener('visibilitychange', scheduleMarkRead)
window.addEventListener('focus', scheduleMarkRead)
conversation.addEventListener('scroll', scheduleMarkRead, { passive: true })
document.querySelector('#close').addEventListener('click', () => window.pet.closeChat())
contactsOpen.addEventListener('click', () => void setMode('contacts'))
chatsOpen.addEventListener('click', () => {
  if (friends?.legacy) void setMode(undefined)
  else void setMode('directory')
})
groupsOpen.addEventListener('click', () => void setMode('groups'))
document.querySelector('#conversation-back').addEventListener('click', () => void setMode(isGroup(selected) ? 'groups' : 'directory'))
directorySearch.addEventListener('input', renderList)
friendSearch.addEventListener('input', renderContacts)
addContact.addEventListener('click', () => {
  adding = !adding
  renderContacts()
  if (adding) query.focus()
})
reminderToggle.addEventListener('click', () => {
  const open = quickReminders.hidden
  toggleReminders(open)
  if (open) (presetOptions.querySelector('button:not(:disabled)') ?? quickSettings).focus({ preventScroll: true })
})
document.addEventListener('pointerdown', (event) => {
  if (quickReminders.hidden || quickDialog.open || event.composedPath().includes(reminderToggle) ||
      event.composedPath().includes(quickReminders)) return
  toggleReminders(false)
})
document.querySelector('#contacts-back').addEventListener('click', () => void setMode(undefined))
document.querySelector('#contact-find').addEventListener('click', () => void lookup())
query.addEventListener('input', () => { match.replaceChildren(); contactStatus.textContent = '' })
query.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) void lookup() })
document.querySelector('#contact-copy').addEventListener('click', async () => {
  if (!friends?.code) return
  try {
    await navigator.clipboard.writeText(friends.code)
    contactStatus.textContent = ''
    petFeedback.toast('已复制好友码。')
  } catch { petFeedback.toast('请选择好友码并手动复制。', 'warning') }
})
previous.addEventListener('click', () => void loadHistory(historyBefore))
reload.addEventListener('click', () => void loadHistory(undefined, false, true))
field.addEventListener('input', enableSend)
quickReminders.addEventListener('keydown', (event) => {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  const items = [...presetOptions.querySelectorAll('button:not(:disabled)'), quickSettings]
  const current = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next].focus()
})
field.addEventListener('keydown', (event) => {
  if (mentions?.key(event)) return
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  form.requestSubmit()
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || petFeedback.confirming() || quickDialog.open || groupDialog.open || profileDialog.open || document.querySelector('.pet-social-dialog[open]')) return
  if (mentions?.isOpen()) { mentions.close(); event.preventDefault(); return }
  if (window.petSocial?.closeDrawer(true)) { event.preventDefault(); return }
  if (!quickReminders.hidden) { toggleReminders(false); reminderToggle.focus() }
  else if (mode === 'heart') void setMode(undefined)
  else if (mode && mode !== 'directory') void setMode('directory')
  else window.pet.closeChat()
}, { capture: true })
form.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = (field.value ?? '').trim()
  const targets = isGroup(selected) ? mentions?.payload() : undefined
  if (text) void sendCurrent({ kind: 'text', text, ...targets })
})
heart.addEventListener('click', () => void sendCurrent({ kind: 'heart' }))
knock.addEventListener('click', () => void sendCurrent({ kind: 'knock' }))
socialOpen?.addEventListener('click', () => {
  if (window.petSocial?.closeDrawer()) return
  toggleReminders(false)
  void openSocialRecord()
})
if (window.pet.socialCapabilities) void window.pet.socialCapabilities().then((cap) => {
  if (!cap?.ok) return
  socialVersion = cap.data?.version
  updateView()
}).catch(() => {})
renderQuickSelection()
void loadQuickReminders()
