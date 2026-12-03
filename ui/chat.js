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
const send = document.querySelector('#send')
const presetOptions = document.querySelector('#preset-options')
const presetEmpty = document.querySelector('#preset-empty')
const quickSettings = document.querySelector('#quick-settings')
const heart = document.querySelector('#chat-heart')
const chatStatus = document.querySelector('#chat-status')
const composer = document.querySelector('.composer')
const chatList = document.querySelector('#chat-list')
const panel = document.querySelector('#contacts-panel')
const contactStatus = document.querySelector('#contacts-status')
const query = document.querySelector('#contact-query')
const match = document.querySelector('#contact-match')
const contactsOpen = document.querySelector('#contacts-open')
const groupDialog = document.querySelector('#group-dialog')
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
const presets = new Map()
const builtinPresets = new Map([['water', '喝水'], ['stretch', '伸展'], ['look-away', '休息眼睛'], ['lunch', '吃饭'], ['end-of-day', '下班']])
const quickDialog = document.querySelector('#quick-dialog')
const quickOptions = document.querySelector('#quick-options')
const preferenceKey = 'pets-quick-reminder-presets-v1'
let quickPreference = sanitizeQuickPrefs()
try { quickPreference = sanitizeQuickPrefs(JSON.parse(localStorage.getItem(preferenceKey))) } catch {}
let quickLoad = 0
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
const retryDrafts = new Map()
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

function showError(message = '') {
  error.textContent = message
  error.hidden = !message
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
    if (avatarVersions.get(avatar) !== version) return
    const image = document.createElement('img')
    image.alt = ''
    image.referrerPolicy = 'no-referrer'
    image.addEventListener('error', () => image.remove(), { once: true })
    image.src = cached || url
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

function addMessages(items, position, animateHearts = false) {
  rememberPreviews(items)
  const oldHeight = conversation.scrollHeight
  const nearEnd = oldHeight - conversation.scrollTop - conversation.clientHeight < 48
  const group = isGroup(selected)
  const members = group ? groupMembersById() : undefined
  for (const message of items) {
    if (messages.has(message.id)) continue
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
      if (animateHearts) content.classList.add('heart-arrived')
      const icon = document.createElement('span')
      icon.setAttribute('aria-hidden', 'true')
      icon.className = 'heart-icon'
      icon.textContent = '♥'
      content.append(icon, '爱心')
    } else {
      content.textContent = message.text
    }
    if (message.kind === 'reminder') {
      bubble.classList.add('reminder-card')
      const title = document.createElement('strong')
      title.textContent = message.sender === 'pet' ? '提醒对方' : '收到提醒'
      bubble.append(title)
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
    bubble.append(content, time)
    row.append(avatar, bubble)
    messages.set(message.id, { message, row, avatar })
    const next = [...messages.values()].filter((entry) => compareMessages(entry.message, message) > 0)
      .sort((a, b) => compareMessages(a.message, b.message))[0]
    timeline.insertBefore(row, next?.row ?? null)
  }
  for (const divider of timeline.querySelectorAll('.date-divider')) divider.remove()
  let lastDay
  for (const row of [...timeline.children]) {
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

function compareMessages(a, b) {
  if (Number.isSafeInteger(a.seq) && Number.isSafeInteger(b.seq) && a.seq !== b.seq) return a.seq - b.seq
  return a.id.localeCompare(b.id)
}

async function markRead() {
  if ((mode && mode !== 'groups') || groupDialog.open || readInFlight || document.visibilityState !== 'visible' || !document.hasFocus()) return
  const viewport = conversation.getBoundingClientRect()
  let latest
  for (const { message, row } of messages.values()) {
    if (message.sender !== 'admin' || (lastRead && compareMessages(message, lastRead) <= 0) || (latest && compareMessages(message, latest) <= 0)) continue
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
    const result = await window.pet.chatHistory(before, selected?.conversationId, fresh)
    if (scope !== selection) return
    if (!result.ok) {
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
  const signature = JSON.stringify([name, group, url, selected?.members, selected?.memberCount])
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
  identitySlot.replaceChildren(avatar, copy)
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

function renderList() {
  const pending = friends?.requests.filter((row) => row.direction === 'incoming' && row.status === 'pending').length ?? 0
  showBadge(document.querySelector('#friend-count'), pending)
  showBadge(document.querySelector('#request-count'), pending)
  const open = mode === 'groups' || mode === 'directory'
  chatList.hidden = !open
  if (!open) return
  const groups = mode === 'groups'
  const search = directorySearch.value.trim().toLocaleLowerCase()
  document.querySelector('#directory-title').textContent = groups ? '我的群聊' : '最近聊天'
  const placeholder = groups ? '搜索群聊' : '搜索会话'
  directorySearch.placeholder = placeholder
  directorySearch.setAttribute('aria-label', placeholder)
  const entries = conversations().filter((entry) => (!groups || isGroup(entry)) &&
    matchesSearch(search, conversationName(entry), entry.peer?.username))
  entries.sort((a, b) => (seenPreviews.get(b.conversationId)?.createdAt ?? '').localeCompare(seenPreviews.get(a.conversationId)?.createdAt ?? ''))
  const signature = JSON.stringify([mode, search, Boolean(friends), Array.isArray(friends?.groups), entries.map((entry) =>
    [entry, unread.get(entry.conversationId), seenPreviews.get(entry.conversationId)])])
  if (listSignature === signature) return
  listSignature = signature
  const list = document.querySelector('#conversation-items')
  list.replaceChildren()
  for (const entry of entries) {
    const group = isGroup(entry)
    const message = seenPreviews.get(entry.conversationId)
    const copy = document.createElement('span')
    copy.className = 'identity-copy'
    const name = document.createElement('strong')
    name.textContent = conversationName(entry)
    const preview = document.createElement('small')
    preview.textContent = message
      ? (group && message.senderName ? message.senderName + '：' : '') + (message.kind === 'heart' ? '爱心' : message.text)
      : group ? entry.memberCount + ' 位成员' : '私聊'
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
  selection++
  participants = undefined
  timeline.replaceChildren()
  messages.clear()
  historyBefore = undefined
  previous.hidden = true
  reload.hidden = true
  empty.hidden = true
  loading = false
  lastRead = undefined
  readInFlight = undefined
  field.value = textByConversation.get(entry?.conversationId ?? '') ?? ''
  field.placeholder = isGroup(entry) ? '发群消息…' : '写条消息…'
  toggleReminders(false)
  showError()
  showStatus()
  updateView()
  if (entry || friends?.legacy) void loadHistory()
  void loadQuickReminders(true)
}

function row(personNode, ...controls) {
  const element = document.createElement('div')
  element.className = 'contact-row'
  element.append(personNode, ...controls)
  return element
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
  const signature = JSON.stringify([mode, search, friends?.friendships, friends?.requests])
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
    if (status) {
      const label = document.createElement('small')
      label.className = 'friend-state'
      label.textContent = status
      identity.append(label)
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
    const friendRow = row(identity, ...controls, menu, actions)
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
  if (!show && !quickReminders.hidden && quickReminders.contains(document.activeElement) && !reminderToggle.hidden) {
    reminderToggle.focus({ preventScroll: true })
  }
  quickReminders.hidden = !show
  reminderToggle.setAttribute('aria-expanded', String(show))
}

function updateView() {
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
  if (!inChat || activeGroup) toggleReminders(false)
  panel.hidden = !contacts
  chatHeading.hidden = !inChat
  document.querySelector('#conversation-back').hidden = Boolean(friends?.legacy)
  conversation.hidden = !inChat
  conversation.classList.toggle('group-conversation', activeGroup)
  composer.hidden = !inChat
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
  rememberPreviews(previews ?? [])
  if (lastConversations?.length) unread = new Map(lastConversations.map((row) => [row.conversationId, row.unreadCount ?? row.unread]))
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
      contactStatus.textContent = result.ok ? message : result.message
      if (result.ok) match.replaceChildren()
    }
    if (result.ok) await refreshFriends(true)
  } finally {
    contactBusy = false
  }
}

function changeFriend(entry, action) {
  const verb = { remove: '解除好友', block: '拉黑', unblock: '解除拉黑' }[action]
  if (action !== 'unblock' && !window.confirm('确认' + verb + '：' + peerName(entry.peer) + '？')) return
  void contactAction(() => window.pet.chatFriendChange(entry.id, action), '已' + verb + '：' + peerName(entry.peer))
}

async function lookup() {
  const code = query.value.trim().toUpperCase()
  match.replaceChildren()
  if (!/^[0-9A-F]{16}$/.test(code)) { contactStatus.textContent = '请输入 16 位好友码。'; return }
  const scope = ++contactGeneration
  contactStatus.textContent = '查找中…'
  const result = await window.pet.chatFriendLookup(code)
  if (scope !== contactGeneration || code !== query.value.trim().toUpperCase()) return
  if (!result.ok) { contactStatus.textContent = result.message; return }
  contactStatus.textContent = '确认是这位好友后再发送申请。'
  const preview = person(result.data.peer)
  match.replaceChildren(row(preview, button('发送申请', () =>
    void contactAction(() => window.pet.chatFriendRequest(code), '好友申请已发送。'))))
}

function savedDraft(conversationId, channel, value) {
  const key = JSON.stringify([conversationId ?? '', channel, value.kind, value.text, value.preset, value.reminderId])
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
    const result = await window.pet.sendChat(item)
    if (result.ok) retryDrafts.delete(key)
    if (scope !== contactGeneration) return
    if (result.ok) {
      await setMode(undefined)
      switchConversation(entry)
      addMessages([result.data], 'end', true)
      showStatus('已发给' + peerName(entry.peer))
    } else {
      contactStatus.textContent = '未能发给' + peerName(entry.peer) + '：' + result.message
      await refreshFriends()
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

async function sendCurrent(value) {
  if (!canSend() || sending || mode || (isGroup(selected) && value.kind !== 'text')) return
  const scope = selection
  const { key, item } = savedDraft(selected?.conversationId, 'chat', value)
  const recipient = conversationLabel(selected)
  sending = true
  enableSend()
  showError()
  showStatus()
  try {
    const result = await window.pet.sendChat(item)
    if (result.ok) retryDrafts.delete(key)
    if (scope !== selection) return
    if (!result.ok) {
      showError('未能发给' + recipient + '：' + result.message)
      if (value.reminderId) void loadQuickReminders()
      if (!friends?.legacy) void refreshFriends()
      return
    }
    if (value.kind === 'text' && (field.value ?? '').trim() === value.text) field.value = ''
    if (value.kind === 'reminder') toggleReminders(false)
    if (value.kind === 'heart') {
      showStatus('已发给' + recipient)
      lightSentHeart()
    }
    addMessages([result.data], 'end', true)
  } finally {
    sending = false
    enableSend()
    if (value.kind === 'text' && scope === selection && !mode) field.focus()
  }
}

function sanitizeQuickPrefs(value) {
  const keys = [...builtinPresets.keys()]
  const clean = (items) => Array.isArray(items) ? [...new Set(items.filter((id) => builtinPresets.has(id)))] : []
  return {
    order: [...new Set([...clean(value?.order), ...keys])],
    hidden: clean(value?.hidden),
  }
}

function renderQuickSelection() {
  const focused = presetOptions.contains(document.activeElement) ? document.activeElement.dataset.preset : undefined
  const visible = quickPreference.order.filter((id) => !quickPreference.hidden.includes(id))
  const choices = [...visible.map((id) => [id, builtinPresets.get(id), { preset: id }]),
    ...Array.from(presets, ([id, item]) => [id, item.label, { reminderId: id }])]
  const buttons = choices.map(([id, title, value]) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.preset = id
    button.textContent = title
    button.title = title
    button.addEventListener('click', () => {
      if (quickReminders.hidden || !canSend() || sending || mode || isGroup(selected)) return
      toggleReminders(false)
      void sendCurrent({ kind: 'reminder', ...value })
    })
    return button
  })
  presetOptions.replaceChildren(...buttons)
  presetEmpty.hidden = buttons.length > 0
  if (focused) (buttons.find((button) => button.dataset.preset === focused) ?? buttons[0] ?? quickSettings).focus({ preventScroll: true })
}

function updateQuickPreference(value) {
  quickPreference = sanitizeQuickPrefs(value)
  try { localStorage.setItem(preferenceKey, JSON.stringify(quickPreference)) } catch {}
  renderQuickSelection()
  renderQuickSettings()
}

function renderQuickSettings() {
  quickOptions.replaceChildren()
  quickPreference.order.forEach((id, index) => {
    const label = document.createElement('label')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = !quickPreference.hidden.includes(id)
    checkbox.addEventListener('change', () => {
      updateQuickPreference({ ...quickPreference, hidden: checkbox.checked
        ? quickPreference.hidden.filter((entry) => entry !== id) : [...quickPreference.hidden, id] })
      quickOptions.children[index]?.querySelector('input')?.focus()
    })
    label.append(checkbox, builtinPresets.get(id))
    const move = (position) => {
      const next = [...quickPreference.order]
      ;[next[index], next[position]] = [next[position], next[index]]
      updateQuickPreference({ ...quickPreference, order: next })
      quickOptions.children[position]?.querySelector('input')?.focus()
    }
    const up = button('上移', () => move(index - 1))
    up.disabled = index === 0
    up.setAttribute('aria-label', builtinPresets.get(id) + '上移')
    const down = button('下移', () => move(index + 1))
    down.disabled = index === quickPreference.order.length - 1
    down.setAttribute('aria-label', builtinPresets.get(id) + '下移')
    quickOptions.append(row(label, up, down))
  })
}

function groupNote(message = '') {
  groupFeedback.textContent = message
  groupFeedback.hidden = !message
}

function eligibleGroupFriends(target) {
  const memberIds = new Set((target?.members ?? []).map((entry) => entry.id))
  return (friends?.friendships ?? []).filter((entry) => entry.status === 'active' && entry.canSend &&
    entry.peer?.id && !memberIds.has(entry.peer.id))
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
  memberSummary.textContent = target
    ? '成员（' + target.memberCount + '）' + ((target.members ?? []).length ? '：' + target.members.map(peerName).join('、') : '')
    : ''
  const canInvite = !target || (target.canManage === true && target.memberCount < 20)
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
  groupSubmit.textContent = target ? '邀请入群' : '创建群聊'
  groupLeave.hidden = !target
  groupLeave.disabled = false
  groupLeave.textContent = '退出群聊'
  if (target?.canManage && target.memberCount >= 20) groupNote('群聊人数已满。')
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
    applyGroupResult(result.data)
    await refreshFriends(true)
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
  if (groupLeave.textContent !== '确认退出') {
    groupLeave.textContent = '确认退出'
    groupNote('退出后将不能查看本群消息。')
    return
  }
  const id = groupTarget.conversationId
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
    showStatus('已退出群聊。')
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

let lastQuickRefresh = 0
async function loadQuickReminders(reset = false) {
  const scope = ++quickLoad
  const id = selected?.conversationId
  lastQuickRefresh = Date.now()
  if (reset) { presets.clear(); renderQuickSelection() }
  if (isGroup(selected) || (!id && !friends?.legacy)) return
  const result = await window.pet.chatQuickReminders?.(id)
  if (scope !== quickLoad || !result?.ok || result.data.legacy || !Array.isArray(result.data.items)) return
  const next = result.data.items.filter((entry) =>
    typeof entry.id === 'string' && typeof entry.label === 'string' && !builtinPresets.has(entry.id))
  if (JSON.stringify(next) === JSON.stringify([...presets.values()])) return
  presets.clear()
  for (const entry of next) presets.set(entry.id, entry)
  renderQuickSelection()
}

quickSettings.addEventListener('click', () => {
  renderQuickSettings()
  quickDialog.showModal()
})
document.querySelector('#quick-close').addEventListener('click', () => quickDialog.close())
document.querySelector('#quick-reset').addEventListener('click', () => updateQuickPreference(undefined))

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
  addMessages(rows, undefined, true)
  void markRead()
})
window.pet.onChatConversations?.((items) => {
  unread = new Map(items.map((row) => [row.conversationId, row.unreadCount ?? row.unread]))
  renderList()
  if (!mode && isGroup(selected)) {
    const group = items.find((row) => row.conversationId === selected.conversationId)
    if (Number.isSafeInteger(group?.latestSeq) && group.latestSeq > lastGroupSeq()) void loadHistory(undefined, true, true)
  }
  if (selected && Date.now() - lastQuickRefresh >= 30_000) void loadQuickReminders()
})
window.pet.onChatDirectoryChanged?.(() => { if (!contactBusy && !groupBusy) void refreshFriends() })
window.pet.onProfileChanged?.(() => { void refreshFriends(true); void loadHistory(undefined, true, true) })
window.pet.onChatMode?.((view) => {
  viewReady = true
  if (view === 'directory' || view === 'groups' || view === 'contacts' || view === 'heart') {
    void setMode(view)
  } else {
    restoreConversation = view
    void refreshFriends()
  }
})
document.addEventListener('visibilitychange', scheduleMarkRead)
window.addEventListener('focus', () => { scheduleMarkRead(); if (selected) void loadQuickReminders() })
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
  if (open) (presetOptions.querySelector('button') ?? quickSettings).focus({ preventScroll: true })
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
    contactStatus.textContent = '已复制好友码。'
  } catch { contactStatus.textContent = '请选择好友码并手动复制。' }
})
previous.addEventListener('click', () => void loadHistory(historyBefore))
reload.addEventListener('click', () => void loadHistory(undefined, false, true))
field.addEventListener('input', enableSend)
quickReminders.addEventListener('keydown', (event) => {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  const items = [...presetOptions.querySelectorAll('button'), quickSettings]
  const current = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next].focus()
})
field.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  form.requestSubmit()
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || quickDialog.open || groupDialog.open) return
  if (!quickReminders.hidden) { toggleReminders(false); reminderToggle.focus() }
  else if (mode === 'heart') void setMode(undefined)
  else if (mode && mode !== 'directory') void setMode('directory')
  else window.pet.closeChat()
}, { capture: true })
form.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = (field.value ?? '').trim()
  if (text) void sendCurrent({ kind: 'text', text })
})
heart.addEventListener('click', () => void sendCurrent({ kind: 'heart' }))
renderQuickSelection()
