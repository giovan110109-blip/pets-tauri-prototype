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
const findMessage = document.querySelector('#message-search')
const pinControl = document.querySelector('#chat-pin')
const quoteBar = document.querySelector('#chat-quote')
const newCount = document.querySelector('#chat-new-count')
let firstUnreadOnOpen=false, unseenCount=0, searchBack, activeQuote, searchRevision=0
const recallsInFlight=new Set()
const field = document.querySelector('#draft')
const mentions = globalThis.petGroupMentions
const send = document.querySelector('#send')
const presetOptions = document.querySelector('#preset-options')
const presetEmpty = document.querySelector('#preset-empty')
const quickSettings = document.querySelector('#quick-settings')
const heart = document.querySelector('#chat-heart')
const knock = document.querySelector('#knock')
const socialOpen = document.querySelector('#social-open')
let pluginRealms=false, pluginScope='', pluginGeneration=0, pluginBusy=false, pluginRows=[], pluginLastCheck=0
const pluginCards=document.querySelector('#chat-extension-rooms')
function clearPluginRooms(scope=''){
  pluginScope=scope;++pluginGeneration;pluginBusy=false;pluginRows=[];pluginLastCheck=0
  if(pluginCards){pluginCards.replaceChildren();pluginCards.hidden=true}
}
function renderPluginRooms(){
  if(!pluginCards)return
  pluginCards.replaceChildren();pluginCards.hidden=!pluginRows.length
  if(!pluginRows.length)return
  const open=document.createElement('button');open.type='button';open.className='pet-button'
  const incoming=pluginRows.filter(r=>r.status==='invited'&&r.selfSeat===1)
  const row=incoming[0]||pluginRows[0]
  open.textContent=pluginRows.length===1 ? row.name+' · '+(incoming.length?'查看邀请':row.status==='active'?(row.mode==='shared-care'?'共同养护':'继续对局'):'等待好友') :
    '小游戏 · '+(incoming.length?incoming.length+' 个邀请':pluginRows.length+' 个对局')
  open.onclick=()=>{if(!mode&&selected?.peer?.id===pluginScope&&selected.canSend)
    window.pet.openGames({kind:'plugin',peerId:pluginScope,...(pluginRows.length===1?{roomId:row.id}:{})}).catch(()=>showStatus('未能打开小游戏'))}
  pluginCards.append(open)
}
function syncPluginRooms(peer){
  if(!pluginCards)return
  const scope=pluginRealms && typeof peer==='string' ? peer : ''
  if(scope!==pluginScope)clearPluginRooms(scope)
  if(!scope||document.hidden||pluginBusy||Date.now()-pluginLastCheck<7000)return
  const rev=pluginGeneration;pluginBusy=true;pluginLastCheck=Date.now()
  window.pet.plugin('rooms',{peerId:scope}).then(data=>{
    if(pluginGeneration!==rev||!Array.isArray(data?.rooms))return
    pluginRows=data.rooms.filter(r=>r.peerId===scope&&['invited','active'].includes(r.status)&&window.PetGamePlugins.roomId(r.id))
    renderPluginRooms()
  }).catch(()=>{}).finally(()=>{if(pluginGeneration===rev)pluginBusy=false})
}
let pluginAccountGeneration=0
function enableChatPlugins(){
  if(!pluginCards||!window.pet.plugin)return
  const rev=++pluginAccountGeneration
  window.pet.plugin('enabled').then(on=>on&&window.pet.plugin('catalog')).then(data=>{
    if(rev!==pluginAccountGeneration)return
    pluginRealms=Array.isArray(data?.games)
    syncPluginRooms(!mode&&selected?.canSend&&!isGroup(selected)?selected.peer?.id:null)
  }).catch(()=>{})
}
const pluginTick=pluginCards?setInterval(()=>syncPluginRooms(!mode&&selected?.canSend&&!isGroup(selected)?selected.peer?.id:null),9000):null
window.addEventListener?.('pagehide',()=>{clearInterval(pluginTick);++pluginAccountGeneration;clearPluginRooms()},{once:true})
let socialVersion
async function openSocialRecord(id,quick) {
  const entry = selected
  if (!entry?.conversationId || (!isGroup(entry) && !entry.canSend && !id)) {
    showStatus('请选择可以互动的好友或群聊。')
    return
  }
  const social = window.petSocial
  if (!social?.toggleDrawer) { showStatus('互动暂不可用，请稍后再试。'); return }
  const label = conversationName(entry)
  const games = friends?.gamesVersion === 1
  if (isGroup(entry)) {
    if (games && !id) social.toggleDrawer({ id: entry.conversationId, name: label, group: true, games: { groupId: entry.conversationId, label } })
    else showStatus('这个群聊暂不支持互动。')
    return
  }
  const target = games && /^[a-f0-9]{24}$/i.test(entry.peer?.id ?? '') ? { peerId: entry.peer.id, label } : undefined
  let cap
  try { cap = await window.pet.socialCapabilities?.() } catch {}
  if (selected !== entry) return
  const version = cap?.ok ? cap.data?.version : undefined
  const footballEnabled = friends?.footballVersion === 1 && entry.canSend
  if (version !== 1 && !target && !footballEnabled) { showStatus('暂时没有可用互动，请稍后再试。'); return }
  if (version === 1) socialVersion = version
  const photoVersion = cap?.data?.photoVersion
  if (quick && version === 1 && entry.canSend && (quick !== 'invite' || photoVersion)) {
    social.open(entry.conversationId,label,photoVersion,'',target,true,quick)
  } else if(quick) showStatus('该好友暂不可使用此互动。')
  else if (id) social.openRecord(entry.conversationId, id, label, photoVersion, target)
  else social.toggleDrawer({ id: entry.conversationId, name: label, photoVersion, games: target, socialEnabled: version === 1, plugins:typeof pluginRealms!=='undefined'&&pluginRealms, footballEnabled, onFootball: () => void beginFootball(entry) })
}
async function replayVisit(entry,id,control) {
  if (!entry?.conversationId || selected?.conversationId !== entry.conversationId || isGroup(selected) || control.disabled) return
  control.disabled = true
  try {
    if (typeof window.pet.socialPlayVisit !== 'function') throw new Error('互动暂不可用，请稍后再试。')
    const result = await window.pet.socialPlayVisit(entry.conversationId,id)
    if (result === false || result?.ok === false) throw new Error(result?.message || '桌宠现在不方便播放')
  } catch (err) {
    if (selected?.conversationId === entry.conversationId) showStatus(err?.message || '串门暂时不能播放，请稍后再试。')
  } finally {
    control.disabled = false
  }
}
function isFootball(message) {
  return message?.kind === 'text' && message.interaction === 'football'
}
function beginFootball(entry) {
  if (selected?.conversationId !== entry.conversationId || friends?.footballVersion !== 1 || !canSend() || sending || isGroup(selected)) return
  void sendCurrent({ kind: 'football' })
}
function refreshFootballCards() {
  let latest
  const replied = new Set()
  for (const { message } of messages.values()) {
    if (!isFootball(message)) continue
    if (!latest || compareMessages(message, latest) > 0) latest = message
    if (message.sender === 'pet' && message.footballReplyTo) replied.add(message.footballReplyTo)
  }
  for (const entry of messages.values()) {
    const { message, row, footballButton, footballStatus } = entry
    if (!isFootball(message)) continue
    // One football status per conversation, even for unrelated rallies.
    row.hidden = message !== latest
    entry.footballRow = messages.get(latest.id).row
    if (!footballButton) continue
    const done = message.footballReplied === true || replied.has(message.id)
    const allowed = !mode && selected?.canSend && !isGroup(selected) && friends?.footballVersion === 1
    footballButton.hidden = row.hidden || done || !allowed
    footballButton.disabled = sending
    footballStatus.textContent = done ? '已回踢' : allowed ? '轮到你了' : ''
  }
}
function gameResultSummary(message) {
  const mine = message.sender === 'pet'
  const name = message.gameKind === 'gomoku' ? '五子棋' : '你画我猜'
  const outcome = message.gameOutcome
  let result
  if (outcome === 'sender' || outcome === 'peer') result = (outcome === 'sender') === mine ? '你赢了' : '对方赢了'
  else if (outcome === 'tie') result = '平局'
  else if (outcome === 'group') result = message.gameLeader ? '最先猜对 · ' + [...message.gameLeader].slice(0,12).join('') : '无人猜中'
  else if (outcome === 'miss') {
    const left = String(message.text || '').match(/还可以猜\s*([1-3])\s*次/)?.[1]
    result = (mine ? '你猜错了' : '对方猜错了') + (left ? ' · 还剩 '+left+' 次' : '')
  }
  else if (outcome === 'closed') result = '提前揭晓 · 不计胜负'
  else result = '本局结果'
  const answers = []
  if (message.gameKind === 'draw' && message.gameGuess &&
      (outcome === 'miss' || (['sender','peer'].includes(outcome) && message.gameTerm))) {
    answers.push([mine ? '我的答案' : '对方的答案',message.gameGuess])
    if (outcome !== 'miss') answers.push(['正确答案',message.gameTerm])
  }
  const detail = answers.length ? answers.map(pair=>pair.join('：')).join('\n') : String(message.text || '')
  return {title:result + ' · ' + name,detail,answers}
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
const chatMedia=window.matchMedia?.('(min-width:720px)')
let wideSidebar='directory'
let sidebarReturn
const sidebarNode=tab=>document.querySelector((tab==='contacts'?'#contacts-panel':'#chat-list')+' > .pet-window-body')
function captureSidebar(tab=sideMode()){
  if(!['contacts','directory','groups'].includes(tab))return
  const target=sidebarNode(tab)
  return target&&!target.closest('[hidden]')?{tab,top:target.scrollTop,search:(tab==='contacts'?friendSearch:directorySearch).value}:undefined
}
function restoreSidebar(snapshot){
  if(!snapshot)return
  if(snapshot.tab==='contacts')friendSearch.value=snapshot.search;else directorySearch.value=snapshot.search
  listSignature=undefined
  updateView()
  requestAnimationFrame(()=>{const list=sidebarNode(snapshot.tab);if(list&&sideMode()===snapshot.tab)list.scrollTop=snapshot.top})
}
const wide=()=>Boolean(chatMedia?.matches)
const sideMode=()=>wide()&&!mode?wideSidebar:mode
function reflectLayout(){
  document.body.classList.toggle('wide-chat',wide())
  const control=document.querySelector('#chat-layout')
  if(control){
    const label=wide()?'切换小窗':'切换宽屏'
    control.title=label;control.setAttribute('aria-label',label)
  }
  updateView()
}
async function useSidebar(next){
  if(!wide()||mode||(!selected&&!friends?.legacy))return setMode(next)
  wideSidebar=next
  if(next==='directory'||next==='groups')directorySearch.value=window.pet.chatSearch?.(next)??''
  else friendSearch.value=window.pet.chatSearch?.(next)??''
  updateView()
}
let viewReady = false
let restoreConversation
let restoreSocial
let pendingAnchor
let anchorFrame
const workspaceKey = () => selected?.conversationId ?? 'legacy'
function rememberDraft() {
  if (!viewReady || mode || (!selected && !friends?.legacy)) return
  const value = field.value ?? ''
  textByConversation.set(selected?.conversationId ?? '', value)
  window.pet.rememberChatDraft?.(workspaceKey(),value)
}
function rememberPosition() {
  if (!viewReady || mode || loading || searchBack || pendingAnchor || !messages.size || !conversation.clientHeight) return
  const key = workspaceKey()
  if (conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop < 12) {
    window.pet.rememberChatPosition?.(key)
    return
  }
  const top = conversation.getBoundingClientRect().top
  let first
  for (const {row,message} of messages.values()) {
    if (row.hidden || !/^[0-9a-f]{24}$/.test(message.id)) continue
    const rect=row.getBoundingClientRect()
    if(rect.bottom>top && rect.top<top+conversation.clientHeight && (!first || rect.top<first.y)) first={id:message.id,y:rect.top}
  }
  if(first) window.pet.rememberChatPosition?.(key,{id:first.id,offset:Math.round(first.y-top)})
}
function restoreAnchor() {
  const anchor=pendingAnchor
  if(!anchor || mode || anchor.key!==workspaceKey()) return false
  const entry=messages.get(anchor.id)
  const row=entry?.footballRow ?? entry?.row
  if(!row || row.hidden) return false
  conversation.scrollTop += row.getBoundingClientRect().top-conversation.getBoundingClientRect().top-anchor.offset
  if(anchor.explicit) {
    if(entry.message?.recalledAt)showStatus('对方已撤回这条消息。')
    row.classList.add('notification-target')
    setTimeout(()=>row.classList.remove('notification-target'),1500)
  }
  pendingAnchor=undefined
  return true
}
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
const unreadFilter=document.querySelector('#only-unread')
const unreadTabs=new Set()
unreadFilter?.addEventListener('click',()=>{
  const tab=sideMode()
  if(unreadTabs.has(tab))unreadTabs.delete(tab)
  else unreadTabs.add(tab)
  renderList()
})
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

function renderQuote() {
  if(!quoteBar)return
  quoteBar.hidden=!activeQuote
  if(!activeQuote)return
  const target=messages.get(activeQuote)?.message
  document.querySelector('#chat-quote-label').textContent=target?.recalledAt?'原消息已撤回':
    '引用 · '+(target?.text?.slice(0,80)||'查看原消息')
}
function chooseQuote(id) {
  activeQuote=id
  window.pet.quoteChat?.(workspaceKey(),id)
  renderQuote()
}
function renderCount() {
  if(newCount){newCount.hidden=!unseenCount;newCount.textContent=unseenCount+' 条新消息'}
}
function currentPosition(){
  const viewport=conversation.getBoundingClientRect()
  if(conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight<12)return {bottom:true}
  const first=[...messages.values()].filter(({row,message})=>/^[a-f0-9]{24}$/.test(message.id)&&!row.hidden)
    .map(({row,message})=>({id:message.id,rect:row.getBoundingClientRect()}))
    .filter(({rect})=>rect.bottom>viewport.top&&rect.top<viewport.bottom).sort((a,b)=>a.rect.top-b.rect.top)[0]
  return first?{id:first.id,offset:first.rect.top-viewport.top}:undefined
}
function jumpMessage(id, returnable=false) {
  if(!/^[a-f0-9]{24}$/.test(id)||mode)return
  if(returnable&&!searchBack){
    searchBack=currentPosition()
    const back=document.querySelector('#jump-back')
    if(back)back.hidden=!searchBack
  }
  pendingAnchor={id,key:workspaceKey(),offset:0,explicit:true}
  if(!restoreAnchor()&&!loading)void loadHistory(undefined,false,true)
}
function refreshQuotes() {
  for(const entry of messages.values()){
    const node=entry.quote
    if(!node)continue
    const reference=messages.get(entry.message.replyTo)?.message
    node.textContent=reference?.recalledAt?'原消息已撤回':reference?.text?'引用 · '+reference.text.slice(0,110):'引用消息 ›'
  }
  renderQuote()
}
const messageMenu=document.querySelector('#chat-message-menu')
let menuState
function messageActionState(message,enabled){
  const quote=enabled && message?.kind==='text' && !message.recalledAt && !message.localDelivery &&
    !message.interaction && !message.social && /^[a-f0-9]{24}$/.test(message.id)
  return {quote,recall:quote && message.sender==='pet' && Math.abs(Date.now()-Date.parse(message.createdAt))<120_000}
}
function closeMessageMenu(restore=false){
  if(!menuState)return false
  const {anchor}=menuState
  menuState=undefined
  messageMenu.hidden=true
  messageMenu.replaceChildren()
  if(restore && anchor.isConnected)anchor.focus({preventScroll:true})
  return true
}
function openMessageMenu(event,id,anchor,keyboard=false){
  const message=messages.get(id)?.message
  const allowed=messageActionState(message,friends?.chatDetailVersion===1)
  if(!messageMenu||!allowed.quote||!anchor.isConnected)return
  event.preventDefault()
  closeMessageMenu()
  menuState={id,anchor,scope:selection}
  const add=(title,action,tone)=>{
    const btn=button(title,()=>{
      const active=menuState,current=messages.get(id)?.message
      if(active?.id!==id||active.scope!==selection||!anchor.isConnected)return
      const can=messageActionState(current,friends?.chatDetailVersion===1)
      closeMessageMenu(true)
      if(can[action]){
        if(action==='quote'){chooseQuote(id);field.focus()}
        else void recallMessage(current,anchor)
      }
    })
    btn.className='pet-button'
    if(tone)btn.dataset.tone=tone
    btn.setAttribute('role','menuitem')
    messageMenu.append(btn)
  }
  add('引用','quote')
  if(allowed.recall&&window.pet.recallChatMessage)add('撤回','recall','danger')
  const bound=anchor.getBoundingClientRect()
  const place=(value,size,limit)=>Math.max(6,Math.min(value,limit-size-6))
  messageMenu.hidden=false
  const x=keyboard?bound.left:event.clientX,y=keyboard?bound.bottom:event.clientY
  messageMenu.style.left=place(x,messageMenu.offsetWidth,document.documentElement.clientWidth)+'px'
  messageMenu.style.top=place(y,messageMenu.offsetHeight,document.documentElement.clientHeight)+'px'
  messageMenu.firstElementChild?.focus({preventScroll:true})
}
messageMenu?.addEventListener('keydown',event=>{
  if(event.key==='Tab'){closeMessageMenu(true);return}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return
  const rows=[...messageMenu.querySelectorAll('[role=menuitem]')]
  if(!rows.length)return
  event.preventDefault()
  const current=rows.indexOf(document.activeElement)
  const next=event.key==='Home'?0:event.key==='End'?rows.length-1:(current+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length
  rows[next]?.focus()
})
document.addEventListener('pointerdown',event=>{if(menuState&&!messageMenu.contains(event.target))closeMessageMenu()},true)
conversation.addEventListener('scroll',()=>closeMessageMenu(),{passive:true})
let sizeTimer
window.addEventListener('resize',()=>{
  closeMessageMenu()
  clearTimeout(sizeTimer)
  sizeTimer=setTimeout(()=>window.pet.rememberChatSize?.(),300)
})
async function recallMessage(message,trigger){
  if(!window.pet.recallChatMessage||recallsInFlight.has(message.id)||message.recalledAt)return
  const scope=selection,id=message.id
  recallsInFlight.add(id)
  try{
    const accepted=await petFeedback.confirm({title:'撤回这条消息？',message:'双方会看到撤回提示。',confirmLabel:'撤回',destructive:true,trigger})
    if(!accepted||scope!==selection||!trigger.isConnected||!messageActionState(messages.get(id)?.message,friends?.chatDetailVersion===1).recall)return
    trigger.disabled=true
    const res=await window.pet.recallChatMessage(id,selected?.conversationId)
    if(scope!==selection)return
    if(res.ok)addMessages([res.data])
    else showStatus(res.message||'当前不能撤回这条消息。')
  }catch{if(scope===selection)showStatus('暂时无法撤回，请重试。')}
  finally{
    recallsInFlight.delete(id)
    if(trigger.isConnected)trigger.disabled=false
  }
}
function addMessages(items, position, animateReactions = false) {
  rememberPreviews(items.filter((item) => !item.localDelivery))
  const oldHeight = conversation.scrollHeight
  const nearEnd = oldHeight - conversation.scrollTop - conversation.clientHeight < 48
  const group = isGroup(selected)
  const members = group ? groupMembersById() : undefined
  for (const message of items) {
    if (!message.localDelivery && message.sender === 'pet' && typeof message.clientId === 'string') {
      const localId = 'local:' + message.clientId
      const pending = pendingReminders.get(localId)
      if (pending && pending.item.conversationId === selected?.conversationId && (message.conversationId === pending.item.conversationId || (!pending.item.conversationId && friends?.legacy))) {
        pendingReminders.delete(localId)
        window.pet.saveChatDelivery?.(pending.item.clientId)
        retryDrafts.delete(pending.key)
        messages.get(localId)?.row.remove()
        messages.delete(localId)
      }
    }
    if (messages.has(message.id)) {
      const existing = messages.get(message.id)
      if(message.recalledAt&&!existing.message.recalledAt){
        existing.message=message
        existing.content.textContent='消息已撤回';existing.content.classList.add('is-recalled')
        existing.quote?.remove();existing.quote=undefined;existing.bubble.removeAttribute('tabindex');existing.bubble.removeAttribute('aria-haspopup');if(menuState?.id===message.id)closeMessageMenu()
      }
      if(existing.message.recalledAt)continue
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
      const summary=gameResultSummary(message)
      headline.textContent = summary.title
      if (summary.answers.length) {
        content.classList.add('draw-answers')
        content.replaceChildren()
        for (const [label,answer] of summary.answers) {
          const caption = document.createElement('span')
          caption.textContent = label + '：'
          const value = document.createElement('b')
          value.textContent = answer
          content.append(caption,value)
        }
      } else content.textContent = summary.detail
      const outcome = message.gameOutcome
      const decisive = outcome === 'sender' || outcome === 'peer'
      if (decisive) bubble.dataset.result = (outcome === 'sender') === (message.sender === 'pet') ? 'won' : 'lost'
      else if (outcome === 'group' && message.gameLeader) bubble.dataset.result = 'rank'
      const board = message.gameKind === 'gomoku' && !group && message.gameBoard &&
        window.PetGomoku?.resultBoard(message.gameBoard,summary.title,summary.detail)
      if (board) {
        bubble.classList.add('gomoku-result')
        const caption = document.createElement('div')
        caption.className = 'gomoku-caption'
        caption.append('五子棋',time)
        headline.textContent = summary.title.split(' · ')[0]
        content.textContent = summary.detail.replace(/^五子棋 · /,'')
        bubble.append(caption,headline,content,board)
      } else bubble.append(headline,content,time)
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
      const entry = selected
      details.addEventListener('click', () => message.social === 'visit'
        ? void replayVisit(entry,message.id,details)
        : void openSocialRecord(message.id))
      bubble.append(details)
    }
    const gameAction = gameReminderAction(message)
    if(message.recalledAt){content.textContent='消息已撤回';content.classList.add('is-recalled')}
    let quote
    if(message.replyTo&&!message.recalledAt){
      quote=button('引用消息 ›',()=>jumpMessage(message.replyTo,true))
      quote.className='chat-quote-card';bubble.insertBefore(quote,content)
    }
    if(messageActionState(message,friends?.chatDetailVersion===1).quote){
      bubble.tabIndex=0
      bubble.setAttribute('aria-haspopup','menu')
      bubble.addEventListener('contextmenu',event=>openMessageMenu(event,message.id,bubble))
      bubble.addEventListener('keydown',event=>{
        if(event.target!==bubble||event.isComposing)return
        if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))openMessageMenu(event,message.id,bubble,true)
      })
    }
    const receipt = message.localDelivery || (message.kind === 'reminder' && !group && !message.gameNotice && !gameAction) ? document.createElement('div') : undefined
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
      let deciding=false
      footballButton.onclick = async () => {
        const valid=()=>footballButton.isConnected && !footballButton.hidden && message.conversationId===selected?.conversationId && !isGroup(selected)
        if(deciding || !valid())return
        deciding=true
        try {
          if(!valid())return
          if(valid())await sendCurrent({kind:'football',footballReplyTo:message.id})
        } finally {deciding=false}
      }
      bubble.append(footballStatus, footballButton)
    }
    const entry = { message, row, avatar, bubble, receipt, content, quote, gameAction, gameButton, footballButton, footballStatus }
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
  refreshQuotes()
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
        retry.setAttribute('aria-label', '重试发送：' + message.text)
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

const visibleReads = new Set()
function updateUnreadJump() {
  const button = document.querySelector('#first-unread')
  if (button) button.hidden = !!mode || !selected || !(legacyJump || unread.get(selected.conversationId))
}
let exactRead = false, legacyJump = false
let readTimer, readFailures=0, reportedConversation
function cancelReadRetry(){
  clearTimeout(readTimer)
  readTimer=undefined
  readFailures=0
}
function reportReading(){
  const reading=!mode && !legacyJump && !restoreConversation && !pendingAnchor && !firstUnreadOnOpen && !searchBack && !document.querySelector('dialog[open],wa-dialog[open]') &&
    document.visibilityState==='visible' && document.hasFocus() &&
    conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight<50
  const id=reading?selected?.conversationId:null
  if(id===reportedConversation)return
  reportedConversation=id
  void window.pet.readingChat?.(id)?.catch(()=>{reportedConversation=undefined})
}
function unreadValue(row){
  return row.ordinaryUnreadCount ?? row.unreadCount ?? row.unread
}
async function markRead() {
  updateUnreadJump()
  if (legacyJump || restoreConversation || pendingAnchor || firstUnreadOnOpen || searchBack || document.querySelector('dialog[open],wa-dialog[open]') || mode || groupDialog.open || profileDialog.open || readInFlight || document.visibilityState !== 'visible' || !document.hasFocus()) return
  const viewport = conversation.getBoundingClientRect()
  const ids = []
  let latest
  for (const { message, row: originalRow, footballRow } of messages.values()) {
    // Only exact reads can acknowledge folded passes without advancing past unseen text.
    const row = exactRead && footballRow ? footballRow : originalRow
    if (row.hidden || message.recalledAt || message.sender !== 'admin' || cachedOnly.has(message.id)) continue
    if (exactRead ? visibleReads.has(message.id) : lastRead && compareMessages(message, lastRead) <= 0) continue
    const bounds = row.getBoundingClientRect()
    const visible = Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top)
    if (bounds.height > 0 && visible >= Math.min(bounds.height, 24)) {
      ids.push(message.id)
      if (!latest || compareMessages(message, latest) > 0) latest = message
      if (exactRead && ids.length === 30) break
    }
  }
  if (!latest) return
  const scope = selection
  readInFlight = latest
  try {
    const batch = exactRead
    const result = await (batch ? window.pet.readVisibleChat(ids, selected?.conversationId)
      : window.pet.readChat(latest.id, selected?.conversationId,latest.seq)).catch(()=>undefined)
    if (!result?.ok && scope===selection && !readTimer && readFailures<3 && ![401,403,404].includes(result?.status)){
      readTimer=setTimeout(()=>{
        readTimer=undefined
        if(scope===selection)void markRead()
      },1000 * 2**readFailures++)
    }
    if (result?.ok && scope === selection) {
      cancelReadRetry()
      if (batch) for (const id of ids) visibleReads.add(id)
      lastRead = latest
      if (selected) {
        unread.set(selected.conversationId, unreadValue(result.data))
        updateUnreadJump()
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
        if (exactRead || receivedLater) void markRead()
      }
    }
  }
}

function scheduleMarkRead() {
  if (readFrame) return
  readFrame = requestAnimationFrame(() => {
    readFrame = 0
    reportReading()
    void markRead()
  })
}

function lastGroupSeq() {
  let max = 0
  for (const { message } of messages.values()) if (Number.isSafeInteger(message.seq)) max = Math.max(max, message.seq)
  return max
}

async function reconcileCurrentMessages(scope) {
  if(!window.pet.chatSendStatus||mode||scope!==selection)return
  const active=selected?.conversationId
  for(const draft of [...pendingReminders.values()].filter(x=>x.error&&x.item.conversationId===active).slice(0,24)){
    const checked=await window.pet.chatSendStatus(draft.item).catch(()=>undefined)
    if(scope!==selection||mode)return
    if(checked?.ok&&checked.data.message) addMessages([checked.data.message])
  }
}
async function loadHistory(before, passive = false, fresh = false) {
  if (loading || (friends && !friends.legacy && !selected)) return
  const scope = selection
  loading = true
  if (!passive) {
    previous.disabled = true
    reload.hidden = true
    if(typeof document!=='undefined') document.querySelector('#chat-reconnect')?.setAttribute('hidden','')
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
      if (pendingAnchor?.explicit && [403,404].includes(result.status)){
        pendingAnchor=undefined
        showStatus(result.status===403?'当前账号无权查看此会话。':'会话或消息已不可用。')
      }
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
        if(!result.status||result.status>=500){
          document.querySelector('#chat-reconnect')?.removeAttribute('hidden')
          showError()
        }else showError(result.message || '暂时无法读取这段聊天。')
      }
      return
    }
    const { messages: rows, more, participants: profiles, stale, firstUnread } = result.data
    if (!before && typeof exactRead !== 'undefined') {
      exactRead = result.data.exactRead === true && !!window.pet.readVisibleChat
      if (exactRead || firstUnreadOnOpen) legacyJump = false
    }
    if(!before&&typeof firstUnreadOnOpen!=='undefined'&&firstUnreadOnOpen&&!restoreConversation){
      // Reserve the unread button's height before scrolling to the target.
      updateUnreadJump()
      firstUnreadOnOpen=false
      if(!pendingAnchor&&typeof firstUnread==='string'){
        if (messages.get(firstUnread)?.footballRow) cachedOnly.delete(firstUnread)
        pendingAnchor={id:firstUnread,key:workspaceKey(),offset:8,explicit:true}
      }
    }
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
    if(!before&&(!passive||fresh)&&window.pet.chatSendStatus)void reconcileCurrentMessages(scope)
    if(typeof restoreConversation!=='undefined'&&restoreConversation)return
    if(!restoreAnchor() && pendingAnchor?.key===workspaceKey() && !mode) {
      const anchor=pendingAnchor
      if(window.pet.chatMessageAround&&!anchor.attemptedDirect){
        anchor.attemptedDirect=true
        const exact=await window.pet.chatMessageAround(anchor.id,selected?.conversationId).catch(()=>undefined)
        if(scope!==selection||mode)return
        if(pendingAnchor===anchor && [403,404].includes(exact?.status)){
          pendingAnchor=undefined
          showStatus(exact.status===403?'无权查看原消息。':'原消息已不可用。')
          return
        }
        if(pendingAnchor===anchor && (!exact || !exact.ok && (!exact.status || exact.status>=500))){
          anchor.attemptedDirect=false
          document.querySelector('#chat-reconnect')?.removeAttribute('hidden')
          showStatus('定位失败，重新连接后可重试。')
          return
        }
        if(pendingAnchor===anchor&&exact?.ok){
          for (const row of exact.data.messages) cachedOnly.delete(row.id)
          addMessages(exact.data.messages,'earlier')
          restoreAnchor()
        }
      }
      if(pendingAnchor!==anchor){void markRead();return}
      if(historyBefore && historyBefore!==before && (anchor.pages??0)<24) {
        anchor.pages=(anchor.pages??0)+1
        loading=false
        await loadHistory(historyBefore,true)
      } else {
        pendingAnchor=undefined
        if(anchor.explicit) showStatus('未找到这条消息。')
      }
    }
    if(typeof reportReading==='function')reportReading()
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
function peerPrefs(id){return window.pet.friendMeta?.(id)??{}}
function peerName(peer) { return peerPrefs(peer?.id).note || peer?.nickname?.trim() || peer?.username || '联系人' }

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
  const origin=captureSidebar()
  const originFocus=document.activeElement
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
    const identity=person(entry)
    const presence=window.petPresence?.badge(userId,undefined,true)
    if(presence)identity.append(presence)
    else{const unknown=document.createElement('small');unknown.textContent='状态未知';identity.append(unknown)}
    info.append(identity, bio)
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
      const withFriend=async run=>{
        try {await refreshFriends(true)}catch{if(current())note('无法核对好友状态，请重试。');return}
        if(!current())return
        const friend=friends?.friendships.find(row=>row.peer.id===userId&&row.canSend&&row.conversationId)
        if(!friend){note('好友关系当前不可发送，已停止这项操作。');return}
        profileDialog.close();if(groupDialog.open)groupDialog.close()
        if(origin){restoreSidebar(origin);originFocus?.focus?.({preventScroll:true})}
        try{await run(friend)}catch{showStatus('暂时无法打开这项互动。')}
      }
      const shortcuts=document.createElement('div');shortcuts.className='friend-profile-shortcuts'
      const openPhoto=which=>withFriend(async friend=>{
        const cap=await window.pet.socialCapabilities?.().catch(()=>undefined)
        if(!cap?.ok||cap.data?.version!==1){showStatus('该好友的互动功能暂不可用。');return;}
        window.petSocial?.open(friend.conversationId,peerName(friend.peer),cap.data.photoVersion,'',
          {peerId:userId,label:peerName(friend.peer)},true,which)
      })
      const shortcut = (label, path, callback) => {
        const control = button(label, callback)
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        icon.setAttribute('viewBox', '0 0 24 24')
        icon.setAttribute('aria-hidden', 'true')
        const line = document.createElementNS(icon.namespaceURI, 'path')
        line.setAttribute('d', path)
        icon.append(line)
        const mark = document.createElement('span')
        mark.className = 'friend-shortcut-icon'
        mark.append(icon)
        control.prepend(mark)
        return control
      }
      shortcuts.append(shortcut('游戏','M6 7h12l3 8-2 3-4-3H9l-4 3-2-3zM8 9v4M6 11h4m6 0h.1m2 1h.1',()=>void withFriend(f=>window.pet.openGames?.({peerId:userId,label:peerName(f.peer)}))),
        shortcut('送花','M12 21v-8m0 5c2-3 5-3 6-3m-6 3c-2-3-5-3-6-3M12 5c-2-4-6-1-4 2-4 1-2 5 1 4 0 4 5 4 6 0 3 1 5-3 1-4 2-3-2-6-4-2z',()=>void openPhoto('visit')),shortcut('合照','M4 7h4l2-3h4l2 3h4v13H4zM15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',()=>void openPhoto('invite')),
        shortcut('提醒','M7 9a5 5 0 0 1 10 0v4l2 3H5l2-3zM10 19a2 2 0 0 0 4 0',()=>void withFriend(f=>{openConversation(f);toggleReminders(true)})))
      const common=document.createElement('section');common.className='friend-common'
      const heading=document.createElement('h3');heading.textContent='共同回忆';common.append(heading,
        button('合照相册',()=>void openPhoto('album')),
        button('五子棋战绩',()=>void withFriend(f=>window.pet.openGames?.({kind:'gomoku',peerId:userId,label:peerName(f.peer)}))))
      const prefs=document.createElement('section');prefs.className='friend-local-settings'
      const make=(label,value,limit)=>{
        const wrap=document.createElement('label'),title=document.createElement('span'),input=document.createElement('input')
        title.textContent=label;input.value=value;input.maxLength=limit;input.className='pet-field';wrap.append(title,input);return {wrap,input}
      }
      const defaults=peerPrefs(userId)
      const alias=make('好友备注',defaults.note||'',32),group=make('好友分组',defaults.group||'',24)
      const follow=make('特别关注','',1);follow.input.type='checkbox';follow.input.checked=!!defaults.follow
      const mute=make('消息免打扰','',1);mute.input.type='checkbox';mute.input.disabled=true
      const save=()=>{
        window.pet.saveFriendMeta?.(userId,{note:alias.input.value,group:group.input.value,follow:follow.input.checked})
        listSignature=contactSignature=identitySignature=undefined;updateView();note()
      }
      for(const input of [alias.input,group.input,follow.input])input.addEventListener('change',save)
      mute.input.addEventListener('change',async()=>{
        const next=mute.input.checked;mute.input.disabled=true
        try{const res=await window.pet.chatFriendMute(userId,next);if(!res.ok||res.muted!==next)throw Error(res.message||'无法保存免打扰。')}
        catch(error){if(current()){mute.input.checked=!next;note(error.message)}}
        finally{if(current())mute.input.disabled=false}
      })
      if(window.pet.chatFriendMute)void window.pet.chatFriendMute(userId).then(res=>{
        if(current()&&res?.ok){mute.input.checked=res.muted;mute.input.disabled=false}
      }).catch(()=>{})
      prefs.append(alias.wrap,follow.wrap,mute.wrap,group.wrap);info.append(shortcuts,common,prefs)
      if(window.pet.socialAlbumCount){
        const friend=friends?.friendships.find(row=>row.peer.id===userId&&row.canSend&&row.conversationId)
        if(friend)void window.pet.socialAlbumCount(friend.conversationId).then(res=>{
          if(current()&&res?.ok&&Number.isInteger(res.data?.count))common.children[1].textContent='合照相册 · '+res.data.count+' 张'
        }).catch(()=>{})
      }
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
  // The old dialog's close event may arrive after another profile was opened.
  if (profileDialog.open) return
  profileGeneration++
  document.querySelector('#contact-profile-info').replaceChildren()
  document.querySelector('#contact-profile-actions').replaceChildren()
  const status = document.querySelector('#contact-profile-status')
  status.textContent = ''
  status.hidden = true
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
    if (!known || (item.id===known.id&&item.recalledAt)||(item.createdAt > known.createdAt && !known.recalledAt) ||
        (item.createdAt > known.createdAt)||(item.createdAt === known.createdAt && compareMessages(item, known) > 0)) seenPreviews.set(id, item)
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
  const tab = sideMode()
  const groups = tab === 'groups'
  const open = groups || tab === 'directory'
  chatList.hidden = !open
  renderGroupInvitations(!groups)
  if (!open) return
  const search = directorySearch.value.trim().toLocaleLowerCase()
  document.querySelector('#directory-title').textContent = groups ? '我的群聊' : '最近聊天'
  const placeholder = groups ? '搜索群聊' : '搜索会话'
  directorySearch.placeholder = placeholder
  directorySearch.setAttribute('aria-label', placeholder)
  const onlyUnread=unreadTabs.has(tab)
  unreadFilter?.setAttribute('aria-pressed',String(onlyUnread))
  const entries = conversations().filter((entry) => (!groups || isGroup(entry)) &&
    (!onlyUnread || unread.get(entry.conversationId)) &&
    matchesSearch(search, conversationName(entry), entry.peer?.username,entry.peer?.nickname,peerPrefs(entry.peer?.id).group))
  entries.sort((a, b) => (window.pet.chatPin?.(b.conversationId)??0)-(window.pet.chatPin?.(a.conversationId)??0) || Number(mentionedUnread.has(b.conversationId))-Number(mentionedUnread.has(a.conversationId)) || Number(!!peerPrefs(b.peer?.id).follow)-Number(!!peerPrefs(a.peer?.id).follow) || (seenPreviews.get(b.conversationId)?.createdAt ?? '').localeCompare(seenPreviews.get(a.conversationId)?.createdAt ?? ''))
  const requests = !onlyUnread && !groups && !search ? incomingFriendRequests() : []
  const invitations = !onlyUnread && !groups && !search ? (friends?.groupInvitations || []).filter(i => i.status === 'pending') : []
  const signature = JSON.stringify([tab,onlyUnread, selected?.conversationId, search, requests, invitations, Boolean(friends), Array.isArray(friends?.groups), entries.map((entry) =>
    [entry, window.pet.chatPin?.(entry.conversationId), unread.get(entry.conversationId), mentionedUnread.has(entry.conversationId), seenPreviews.get(entry.conversationId)])])
  if (listSignature === signature) return
  listSignature = signature
  const list = document.querySelector('#conversation-items')
  list.replaceChildren()
  if(onlyUnread&&!entries.length){
    const empty=document.createElement('p')
    empty.className='directory-empty'
    empty.textContent='暂无匹配的未读会话'
    list.append(empty)
    return
  }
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
    const result=message?.gameResult ? gameResultSummary(message) : undefined
    preview.textContent = message?.recalledAt?'消息已撤回':result ? result.title + ' · ' + result.detail : message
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
    if (window.pet.chatPin?.(entry.conversationId)) control.classList.add('pinned')
    control.setAttribute('aria-current',String(entry.conversationId===selected?.conversationId))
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
  sidebarReturn=captureSidebar() ?? sidebarReturn
  legacyJump=false
  firstUnreadOnOpen=Boolean(unread.get(entry?.conversationId))
  pendingAnchor=undefined
  restoreSocial=undefined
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
    if (!mode && !loading && (firstUnreadOnOpen || (pendingAnchor && pendingAnchor.key === workspaceKey()))) {
      if (firstUnreadOnOpen || !restoreAnchor()) {
        void loadHistory(undefined, false, true)
      } else {
        reportReading()
        void markRead()
      }
    }
    return
  }
  if (profileDialog.open) profileDialog.close()
  clearTimeout(heartGlowTimer)
  heart.classList.remove('heart-sent')
  if(selected) textByConversation.set(selected.conversationId, field.value ?? '')
  selected = entry
  activeQuote=window.pet.chatQuote?.(workspaceKey())
  searchBack=undefined;unseenCount=0;renderCount()
  const jumpBack=document.querySelector('#jump-back');if(jumpBack)jumpBack.hidden=true
  if(findMessage?.open)findMessage.close()
  if(!mode && !firstUnreadOnOpen && (!pendingAnchor || pendingAnchor.key!==workspaceKey())){
    const saved=window.pet.chatPosition?.(workspaceKey())
    pendingAnchor=saved?{...saved,key:workspaceKey()}:undefined
  }
  roleReminderRequest++
  roleReminderCatalog = undefined
  roleReminderLoading = false
  if (quickDialog.open) quickDialog.close()
  closeMessageMenu()
  cancelReadRetry()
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
  visibleReads.clear()
  exactRead = false
  lastRead = undefined
  readInFlight = undefined
  field.value = textByConversation.get(entry?.conversationId ?? '') ?? window.pet.chatDraft?.(workspaceKey()) ?? ''
  renderQuote()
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
    card.dataset.requestId=entry.id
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
  for (const entry of [...friends.friendships].sort((a,b)=>Number(!!peerPrefs(b.peer.id).follow)-Number(!!peerPrefs(a.peer.id).follow))) {
    if (!matchesSearch(search, peerName(entry.peer), entry.peer.username, entry.peer.nickname,peerPrefs(entry.peer.id).group)) continue
    found++
    const status = { active: entry.canSend ? '' : '暂不可发送', removed: '已解除', blocked: '不可发送' }[entry.status]
    const controls = []
    const identity = person(entry.peer)
    if (entry.status === 'active' && entry.canSend) {
      const presence = window.petPresence?.badge(entry.peer.id)
      if (presence) identity.append(presence)
    }
    const prefs=peerPrefs(entry.peer.id)
    if(prefs.follow||prefs.group){const label=document.createElement('small');label.className='friend-meta-chip';label.textContent=[prefs.follow?'特别关注':null,prefs.group].filter(Boolean).join(' · ');identity.append(label)}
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
      if (entry.status === 'active') actions.append(button('解除好友', event => void changeFriend(entry, 'remove', event.currentTarget)))
      actions.append(button('拉黑', event => void changeFriend(entry, 'block', event.currentTarget)))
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
    const card=row(person(request.peer), ...controls)
    card.dataset.requestId=request.id
    requests.append(card)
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
  reportReading()
  const tab=sideMode()
  const contacts = tab === 'contacts' || tab === 'heart'
  const inChat = !mode
  if (viewReady && !restoreConversation && (mode || selected || friends?.legacy)) {
    const view = mode ?? selected?.conversationId ?? (friends.legacy ? 'legacy' : 'directory')
    if (view !== rememberedView) {
      rememberedView = view
      window.pet.rememberChatView(view)
    }
  }
  const activeGroup = inChat && isGroup(selected)
  syncPluginRooms(inChat && !activeGroup && selected?.canSend ? selected.peer?.id : null)
  const groupTab = tab === 'groups' || (!wide() && activeGroup)
  chatsOpen.setAttribute('aria-pressed', String(!contacts && !groupTab))
  contactsOpen.setAttribute('aria-pressed', String(contacts))
  groupsOpen.setAttribute('aria-pressed', String(groupTab))
  groupCreate.hidden = tab !== 'groups' || !Array.isArray(friends?.groups)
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
  const shell=document.querySelector('.chat-shell')
  if(shell)shell.dataset.activeChat=String(inChat)
  const titlebar=shell?.querySelector('.pet-titlebar')
  const content=shell?.querySelector('.chat-content')
  if(!wide()&&inChat&&titlebar&&chatHeading.parentElement!==titlebar)titlebar.insertBefore(chatHeading,titlebar.querySelector('#chat-layout'))
  else if((wide()||!inChat)&&content&&chatHeading.parentElement!==content)content.insertBefore(chatHeading,conversation)
  const prompt=document.querySelector('#chat-select-prompt')
  if(prompt)prompt.hidden=!wide()||inChat
  chatHeading.hidden = !inChat
  if(pinControl){
    const pinned=!!window.pet.chatPin?.(workspaceKey())
    pinControl.hidden=!inChat||(!selected&&!friends?.legacy)
    pinControl.textContent=pinned?'取消置顶':'置顶'
    pinControl.setAttribute('aria-pressed',String(pinned))
  }
  const find=document.querySelector('#chat-find-message')
  if(find)find.hidden=!inChat||friends?.chatDetailVersion!==1
  document.querySelector('#conversation-back').hidden = Boolean(friends?.legacy)
  conversation.hidden = !inChat
  conversation.classList.toggle('group-conversation', activeGroup)
  composer.hidden = !inChat
  mentions?.set(selected, friends?.selfId, inChat && activeGroup && friends?.mentionsVersion === 1 && canSend(),
    friends?.mentionAllVersion === 1, paintAvatar)
  if (mode) showStatus()
  if (contacts) renderContacts()
  if (inChat) {
    field.setAttribute('rows',wide()?'2':'1')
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
    else if (restoreConversation){
      document.querySelector('#chat-reconnect')?.removeAttribute('hidden')
      showError(result.message||'暂时无法定位会话，请重试。')
    }else if (!friends) showError(result.message)
    return
  }
  const wasKnown = Boolean(friends)
  const { previews, conversations: lastConversations, ...directory } = result.data
  friends = directory
  if(!wasKnown || fresh)enableChatPlugins()
  if (fresh && pollRevision === friendPollRevision) pendingRequestIds = undefined
  rememberPreviews(previews ?? [])
  if (Array.isArray(lastConversations)) {
    unread = new Map(lastConversations.map((row) => [row.conversationId, unreadValue(row)]))
    mentionedUnread = new Set(lastConversations.filter((row) => row.mentionedUnread === true).map((row) => row.conversationId))
  }
  const entries = conversations()
  const validIds = new Set(entries.map((row) => row.conversationId))
  for (const id of seenPreviews.keys()) if (!validIds.has(id)) seenPreviews.delete(id)
  const next = entries.find((row) => row.conversationId === (restoreConversation ?? selected?.conversationId))
  if(restoreConversation && !next && !friends.legacy && !fresh)return refreshFriends(true)
  const quick=restoreConversation ? restoreSocial : undefined
  if (restoreConversation) {
    if(!next && !friends.legacy){
      firstUnreadOnOpen=false
      pendingAnchor=undefined
      petFeedback.toast('该会话已不可用，请检查好友或群成员状态。','warning')
    }
    mode = next || (friends.legacy && (restoreConversation==='legacy' || restoreConversation.endsWith(':jingjing'))) ? undefined : restoreConversation.startsWith('pet-group:') ? 'groups' : 'directory'
    restoreConversation = undefined
  } else if (friends.legacy && mode === 'directory') mode = undefined
  else if (!mode && !next && !friends.legacy) mode = isGroup(selected) ? 'groups' : 'directory'
  switchConversation(next, !wasKnown)
  if(quick){
    restoreSocial=undefined
    if(quick==='compose'){if(!mode&&!field.disabled)field.focus({preventScroll:true})}
    else if(next)void openSocialRecord(undefined,quick)
  }
  if ((mode === 'contacts' || mode === 'heart') && friends.legacy) contactStatus.textContent = '当前服务器还不支持联系人管理'
}

async function setMode(next) {
  closeMessageMenu()
  firstUnreadOnOpen=false
  restoreConversation = undefined
  legacyJump=false
  restoreSocial=undefined
  contactGeneration++
  pendingAnchor=undefined
  if (next === 'directory' || next === 'groups') directorySearch.value = window.pet.chatSearch?.(next) ?? (mode===next?directorySearch.value:'')
  if (next === 'contacts') { friendSearch.value=window.pet.chatSearch?.(next) ?? (mode===next?friendSearch.value:''); if(mode!==next) adding=false }
  mode = next
  match.replaceChildren()
  contactStatus.textContent = ''
  showError()
  if(next==='directory'||next==='groups'||next==='contacts')wideSidebar=next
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

async function changeFriend(entry, action, trigger) {
  if (contactBusy) return
  const verb = { remove: '解除好友', block: '拉黑', unblock: '解除拉黑' }[action]
  const scope = contactGeneration
  if (action !== 'unblock') {
    const accepted = await petFeedback.confirm({
      title: verb, message: verb + '「' + peerName(entry.peer) + '」？',
      detail: action === 'block' ? '拉黑后，对方无法继续给你发送消息。' : '解除后将无法继续私聊，历史消息仍可查看。',
      confirmLabel: verb, destructive: true, trigger,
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
  const key = JSON.stringify([conversationId ?? '', channel, value.kind, value.text, value.preset, value.reminderId, value.reminderRole, value.mentionIds, value.mentionAll, value.footballReplyTo, value.replyTo])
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
  if (mode || (!id && !friends?.legacy)) return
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
      kind: value.kind, localDelivery: true, text: value.text || builtinPresets.get(value.preset)?.[1] || value.label || '快捷提醒' },
  }
  draft.error = undefined
  pendingReminders.set(id, draft)
  window.pet.saveChatDelivery?.(item.clientId,draft)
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
  const track = value.kind === 'reminder' || (value.kind === 'text' && typeof window.pet.chatSendStatus === 'function')
  const existing=track ? pendingReminders.get('local:'+item.clientId) : undefined
  const draft = track ? stageReminder(item, key, value, retry) : undefined
  if (value.kind==='reminder') toggleReminders(false)
  try {
    let result
    try {
      if ((retry||existing)&&window.pet.chatSendStatus){
        const checked=await window.pet.chatSendStatus(item)
        if(!checked?.ok)result={ok:false,message:checked?.message || '尚无法核对发送结果，请重连后再试'}
        else if(checked.data.message) result={ok:true,data:checked.data.message}
      }
      if(!result) result=await window.pet.sendChat(item)
    } catch {
      result = { ok: false, message: '暂时无法确认发送结果，请重试' }
    }
    const sameConversation = scope === selection || (draft && !mode && selected?.conversationId === draft.item.conversationId)
    if (draft && !result.ok && !pendingReminders.has(draft.message.id)) return // HTTPS 增量已确认发送结果。
    if (result.ok) {
      retryDrafts.delete(key)
      if (draft) {
        pendingReminders.delete(draft.message.id)
        window.pet.saveChatDelivery?.(item.clientId)
        if (sameConversation) {
          messages.get(draft.message.id)?.row.remove()
          messages.delete(draft.message.id)
        }
      }
    } else if (draft) {
      draft.error = result.message || '暂时无法确认发送结果，请重试'
      draft.stale = Boolean(value.reminderId && result.message === '提醒选项已更新，请刷新后再试')
      if (draft.stale) retryDrafts.delete(key)
      window.pet.saveChatDelivery?.(item.clientId,draft)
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
      rememberDraft()
      mentions?.clear()
      if(activeQuote===value.replyTo)chooseQuote(undefined)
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

let groupTrigger
function openGroupDialog(target, trigger) {
  if ((mode && mode !== 'groups') || groupDialog.open || !Array.isArray(friends?.groups)) return
  groupTarget = target
  groupTrigger = trigger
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
      label.className = 'group-choice'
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
  else document.querySelector('#group-cancel').focus()
}

function enableGroupSubmit() {
  document.querySelector('#group-cancel').disabled = document.querySelector('#group-close').disabled = groupBusy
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
  groupLeave.disabled = true
  enableGroupSubmit()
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
  groupLeave.disabled = true
  enableGroupSubmit()
  try {
    const result = await window.pet.leaveChatGroup(id)
    if (!result.ok) { groupNote(result.message || '退出失败，请稍后重试。'); return }
    contactLoad++
    if (friends?.groups) friends.groups = friends.groups.filter((entry) => entry.conversationId !== id)
    unread.delete(id)
    groupDialog.close()
    if (selected?.conversationId === id) switchConversation(conversations()[0])
    textByConversation.delete(id)
    window.pet.rememberChatDraft?.(id,'')
    window.pet.rememberChatPosition?.(id)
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
groupCreate.addEventListener('click', event => openGroupDialog(undefined,event.currentTarget))
groupManage.addEventListener('click', event => { if (isGroup(selected)) openGroupDialog(selected,event.currentTarget) })
groupName.addEventListener('input', enableGroupSubmit)
for(const id of ['#group-close','#group-cancel'])document.querySelector(id).addEventListener('click', () => { if (!groupBusy) groupDialog.close() })
groupDialog.addEventListener('cancel', (event) => { if (groupBusy) event.preventDefault() })
groupDialog.addEventListener('close', () => {
  if (groupTrigger?.isConnected && !groupTrigger.hidden) groupTrigger.focus({preventScroll:true})
  groupTrigger=undefined
  scheduleMarkRead()
})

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
  if(conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight>50){
    unseenCount+=rows.filter(row=>row.sender==='admin'&&!row.recalledAt&&!messages.has(row.id)).length
    renderCount()
  }
  addMessages(rows, undefined, true)
  void markRead()
})
window.pet.onChatConversations?.((items, incomingRequests) => {
  unread = new Map(items.map((row) => [row.conversationId, unreadValue(row)]))
  updateUnreadJump()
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
window.pet.onChatMode?.((view,anchor,quick) => {
  if(!viewReady){
    for(const draft of window.pet.savedChatDeliveries?.()||[]){
      draft.error ||= '发送结果待确认'
      pendingReminders.set(draft.message.id,draft)
      retryDrafts.set(draft.key,draft.item)
    }
  }
  viewReady = true
  searchBack=undefined
  const back=document.querySelector('#jump-back')
  if(back)back.hidden=true
  if (view === 'games') {
    void setMode('directory')
    window.petSocial?.openInbox(notice => {
      const entry = conversations().find(row => notice.groupId ? row.conversationId === notice.groupId : row.peer?.id === notice.peerId)
      return entry ? conversationName(entry) : undefined
    })
  } else if (view === 'directory' || view === 'groups' || view === 'contacts' || view === 'heart') {
    void setMode(view).then(async()=>{
      if(!anchor?.request || mode!==view)return
      const section=document.querySelector(view==='groups'?'#group-invitations':'#friend-requests')
      const find=()=>section.querySelector('[data-request-id="'+anchor.request+'"]')
      if(!find())await refreshFriends(true)
      if(mode!==view)return
      const card=find()
      if(!card)return petFeedback.toast('申请已处理或已失效。')
      section.open=true
      card.scrollIntoView({block:'nearest'})
      card.classList.add('notification-target')
      setTimeout(()=>card.classList.remove('notification-target'),1800)
    })
  } else {
    const key=view.endsWith(':jingjing') ? 'legacy' : view
    firstUnreadOnOpen=!!anchor?.firstUnread
    legacyJump=false
    const target=firstUnreadOnOpen||quick==='compose'?undefined:anchor ?? window.pet.chatPosition?.(key)
    if (target && (!exactRead || selected?.conversationId!==view)) legacyJump=true
    pendingAnchor=target?{...target,key}:undefined
    restoreConversation = view
    cancelReadRetry()
    restoreSocial = quick
    void refreshFriends()
  }
})
document.addEventListener('visibilitychange', scheduleMarkRead)
window.addEventListener('focus', scheduleMarkRead)
window.addEventListener('blur',()=>{reportedConversation=undefined;void window.pet.readingChat?.(null)?.catch(()=>{})})
document.addEventListener('close',scheduleMarkRead,true)
new MutationObserver(() => {
  reportReading()
  if (!document.querySelector('dialog[open],wa-dialog[open]')) scheduleMarkRead()
}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']})
function reconnectChat(){
  cancelReadRetry()
  if(restoreConversation)void refreshFriends(true)
  else if(viewReady&&!mode)void loadHistory(undefined,false,true)
}
window.addEventListener('online',reconnectChat)
window.addEventListener('offline',()=>{if(viewReady&&!mode){document.querySelector('#chat-reconnect')?.removeAttribute('hidden');showError()}})
conversation.addEventListener('scroll', () => {
  scheduleMarkRead()
  if(conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight<12&&unseenCount){unseenCount=0;renderCount()}
  if(!anchorFrame && !loading && !pendingAnchor && !mode) {
    const scope=selection
    anchorFrame=requestAnimationFrame(()=>{anchorFrame=undefined;if(scope===selection)rememberPosition()})
  }
}, { passive: true })
window.addEventListener('pagehide',rememberPosition)
document.querySelector('#close').addEventListener('click', () => window.pet.closeChat())
document.querySelector('#chat-layout')?.addEventListener('click',async()=>{
  try {await window.pet.chatLayout?.(!wide())} catch {showError('当前屏幕无法调整聊天窗口。')}
})
pinControl?.addEventListener('click',()=>{
  window.pet.pinChat?.(workspaceKey(),!window.pet.chatPin?.(workspaceKey()))
  listSignature=undefined;updateView()
})
document.querySelector('#chat-unquote')?.addEventListener('click',()=>chooseQuote(undefined))
document.querySelector('#first-unread')?.addEventListener('click',()=>{
  if (!selected || loading || mode) return
  searchBack=undefined
  document.querySelector('#jump-back').hidden=true
  pendingAnchor=undefined
  firstUnreadOnOpen=true
  void loadHistory(undefined,false,true)
})
newCount?.addEventListener('click',()=>{conversation.scrollTop=conversation.scrollHeight;unseenCount=0;renderCount();scheduleMarkRead()})
document.querySelector('#jump-back')?.addEventListener('click',()=>{
  if(searchBack?.bottom)conversation.scrollTop=conversation.scrollHeight
  else if(searchBack?.id){
    pendingAnchor={...searchBack,key:workspaceKey()}
    if(!restoreAnchor()&&!loading)void loadHistory(undefined,false,true)
  }
  searchBack=undefined;document.querySelector('#jump-back').hidden=true;scheduleMarkRead()
})
document.querySelector('#chat-find-message')?.addEventListener('click',()=>{
  if(findMessage&&!findMessage.open){findMessage.showModal();document.querySelector('#message-search-input').focus()}
})
document.querySelector('#close-message-search')?.addEventListener('click',()=>findMessage?.close())
findMessage?.addEventListener('close',()=>{searchRevision++;scheduleMarkRead()})

document.querySelector('#message-search-form')?.addEventListener('submit',async event=>{
  event.preventDefault()
  const query=document.querySelector('#message-search-input').value.trim()
  if(!query||[...query].length>40)return
  const scope=selection,revision=++searchRevision
  const results=document.querySelector('#message-search-results'),note=document.querySelector('#message-search-note')
  results.replaceChildren();note.textContent='正在搜索…'
  try{
    const res=await window.pet.chatMessageSearch(query,selected?.conversationId)
    if(revision!==searchRevision||scope!==selection||!findMessage.open)return
    if(!res?.ok){note.textContent=res?.message||'搜索失败，请重试。';return}
    note.textContent=res.data.messages.length?'':'最近 500 条消息里没有匹配内容'
    for(const row of res.data.messages){
      const result=button(row.text.slice(0,120),()=>{findMessage.close();jumpMessage(row.id,true)})
      result.title=new Date(row.createdAt).toLocaleString('zh-CN')
      results.append(result)
    }
  }catch{if(revision===searchRevision&&scope===selection)note.textContent='搜索失败，请重试。'}
})
chatMedia?.addEventListener('change',reflectLayout)
if(chatMedia)reflectLayout()
contactsOpen.addEventListener('click', () => void useSidebar('contacts'))
chatsOpen.addEventListener('click', () => {
  if (friends?.legacy) void setMode(undefined)
  else void useSidebar('directory')
})
groupsOpen.addEventListener('click', () => void useSidebar('groups'))
document.querySelector('#conversation-back').addEventListener('click',async()=>{
  const back=sidebarReturn;sidebarReturn=undefined
  await setMode(back?.tab??(isGroup(selected)?'groups':'directory'))
  restoreSidebar(back)
})
directorySearch.addEventListener('input', () => {window.pet.rememberChatSearch?.(sideMode(),directorySearch.value);renderList()})
friendSearch.addEventListener('input', () => {window.pet.rememberChatSearch?.('contacts',friendSearch.value);renderContacts()})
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
document.querySelector('#chat-reconnect-now')?.addEventListener('click',reconnectChat)
field.addEventListener('input', () => {rememberDraft();enableSend()})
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
let composingMessage=false
field.addEventListener('compositionstart',()=>{composingMessage=true})
field.addEventListener('compositionend',()=>{composingMessage=false})
field.addEventListener('keydown', (event) => {
  if(event.isComposing||event.keyCode===229||composingMessage)return
  if (mentions?.key(event)) return
  if (event.key !== 'Enter' || event.shiftKey) return
  event.preventDefault()
  form.requestSubmit()
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode===229 || event.repeat || composingMessage || event.defaultPrevented || findMessage?.open || petFeedback.confirming() || quickDialog.open || groupDialog.open || profileDialog.open || document.querySelector('.pet-social-dialog[open]')) return
  if (menuState) { event.preventDefault(); closeMessageMenu(true); return }
  const keepPlaying = document.querySelector('.pet-gomoku-keep-playing')
  if (keepPlaying && !keepPlaying.disabled) { event.preventDefault(); keepPlaying.click(); return }
  if (mentions?.isOpen()) { mentions.close(); event.preventDefault(); return }
  if (window.petSocial?.closeDrawer(true)) { event.preventDefault(); return }
  event.preventDefault()
  if (!quickReminders.hidden) { toggleReminders(false); reminderToggle.focus() }
  else if (mode === 'heart') void setMode(undefined)
  else if (mode && mode !== 'directory') void setMode('directory')
  else window.pet.closeChat()
}, { capture: true })
form.addEventListener('submit', (event) => {
  event.preventDefault()
  if(composingMessage)return
  const text = (field.value ?? '').trim()
  const targets = isGroup(selected) ? mentions?.payload() : undefined
  if (text) void sendCurrent({ kind: 'text', text, ...targets,...(activeQuote?{replyTo:activeQuote}:{}) })
})
heart.addEventListener('click', () => void sendCurrent({ kind: 'heart' }))
knock.addEventListener('click', () => void sendCurrent({ kind: 'knock' }))
socialOpen?.addEventListener('click', () => {
  if (window.petSocial?.closeDrawer()) return
  toggleReminders(false)
  showStatus()
  void openSocialRecord().catch(() => showStatus('互动暂不可用，请稍后再试。'))
})
if (window.pet.socialCapabilities) void window.pet.socialCapabilities().then((cap) => {
  if (!cap?.ok) return
  socialVersion = cap.data?.version
  updateView()
}).catch(() => {})
renderQuickSelection()
void loadQuickReminders()
