(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  const canvas = document.querySelector('#sprite')
  canvas.addEventListener('contextmenu', event => {
    event.preventDefault()
    invoke('pet_context_menu').catch(console.error)
  })

  const dragThreshold = 3
  let press, gestureId = 0
  let motion = () => {}
  // The renderer owns pointer capture; use that same event stream for click/drag.

  const subscribe = (name, callback, initial) => {
    if (initial !== undefined) queueMicrotask(() => callback(initial))
    listen(name, ({ payload }) => callback(payload)).catch(console.error)
  }
  const incoming = new Map()
  let footballArrival, footballClear
  let queue = [], attempt, sequence = 0, nextText = 0, retry, messageNotice
  const priority = { heart: 0, confirmation: 1, knock: 2, text: 2, interaction: 2 }
  const clearEffects = () => {
    clearTimeout(retry)
    queue = []
    attempt = undefined
    nextText = 0
    messageNotice?.(false)
    footballClear?.()
  }
  const tryEffect = () => {
    clearTimeout(retry)
    const now = Date.now()
    queue = queue.filter(item => item.until > now)
    if (attempt || !queue.length) return
    const eligibleAt = item => ['text','interaction'].includes(item.kind) ? nextText : now
    const item = queue.find(item => now >= eligibleAt(item))
    if (!item) {
      retry = setTimeout(tryEffect, Math.max(20,Math.min(...queue.map(eligibleAt))-now))
      return
    }
    const callback = incoming.get(['knock','interaction'].includes(item.kind) ? 'text' : item.kind)
    if (!callback) return
    const serial = ++sequence
    attempt = {serial,item}
    callback(serial,item.id,item.kind)
  }
  subscribe('prototype-effects-clear',clearEffects)
  subscribe('prototype-incoming', items => {
    if (!Array.isArray(items)) return
    const now = Date.now()
    let hasMessage = false
    for (const item of items) {
      if (item?.kind === 'football' && /^[0-9a-f]{24}$/i.test(item.id) &&
        /^(?:pet-friends:[0-9a-f]{24}:[0-9a-f]{24}|[0-9a-f]{24}:jingjing)$/i.test(item.conversationId) &&
        Number.isSafeInteger(item.ttlMs) && item.ttlMs > 0 && item.ttlMs <= 120000) {
        footballArrival?.(item)
        continue
      }
      if (!item || !Object.hasOwn(priority,item.kind) || !/^[0-9a-f]{24}$/.test(item.id) ||
          !Number.isSafeInteger(item.ttlMs) || item.ttlMs <= 0 || item.ttlMs > 120000) continue
      hasMessage ||= item.kind === 'text'
      if (item.kind === 'confirmation' && (attempt || queue.some(other => other.kind === 'heart' || other.kind === 'confirmation'))) continue
      if (['text','interaction'].includes(item.kind) && queue.some(other => other.kind === item.kind)) continue
      if (!queue.some(other => other.kind === item.kind && other.id === item.id)) {
        queue.push({...item,until:now+item.ttlMs})
      }
    }
    if (hasMessage) messageNotice?.(true)
    queue = queue.sort((a,b) => priority[a.kind]-priority[b.kind]).slice(0,60)
    tryEffect()
  })
  window.pet = {
    onContextGreeting: callback => subscribe('prototype-context-greeting', callback),
    onMotion(callback) {
      motion = callback
      subscribe('prototype-motion', callback)
      subscribe('prototype-bubble-motion',payload=>{
        if(payload?.motion&&['reminder','friend'].includes(payload.source))callback(payload.motion,payload.source)
      })
    },
    onDragMotion: callback => subscribe('prototype-drag-motion', payload => {
      if (payload?.gestureId !== gestureId) return
      if (payload.action === null) press = undefined
      callback(payload.action)
    }),
    onVisibility: callback => subscribe('prototype-visible', value => {
      if (!value) {
        clearEffects()
        press = undefined
      }
      callback(value)
    }, true),
    onDesktopSystem(callback) {
      let received = false
      listen('prototype-desktop-system', ({payload}) => {
        received = true
        callback(payload)
      }).then(() => invoke('desktop_system_state')).then(value => {
        if (!received) callback(value)
      }).catch(console.error)
    },
    onTyping: callback => subscribe('prototype-typing', callback, false),
    onKeycap: callback => subscribe('prototype-keycap', callback),
    onTypingBrick: callback => subscribe('prototype-typing-brick', callback),
    onKeycapsClear: callback => subscribe('prototype-keycaps-clear', callback),
    onMusicChoice: callback => subscribe('prototype-music-choice', callback),
    musicAction: roleId => invoke('active_music_action',{roleId}),
    onMusicAudio: callback => subscribe('prototype-music-audio', callback),
    musicReady: (roleId, actionId) => invoke('music_role_ready', {roleId, actionId}).catch(console.error),
    onChatUnread: callback => subscribe('prototype-chat-unread', callback, false),
    onActionPreview: callback => subscribe('prototype-preview-action', callback),
    actionPreviewResult: (ticket,started) => invoke('action_preview_result',{ticket,started}).catch(console.error),
    onLocalAction: callback=>{
      subscribe('prototype-play-action',callback)
      subscribe('prototype-bubble-motion',payload=>{
        if(payload?.action&&['reminder','friend'].includes(payload.source))callback(payload.action,payload.source)
      })
    },
    onEffectsClear:callback=>subscribe('prototype-effects-clear',()=>{
      press=undefined
      gestureId=gestureId===0xffffffff?1:gestureId+1
      callback()
    }),
    checkRole(callback) {
      let revision = 0
      const render = payload => {
        if (!payload?.visual || payload.revision <= revision) return
        revision = payload.revision
        clearEffects()
        void callback(revision, payload.visual, true)
      }
      listen('prototype-role', ({ payload }) => render(payload))
        .then(() => invoke('current_role')).then(render).catch(console.error)
    },
    reportRoleCheck(_id, ready) {
      if (!ready) console.error('当前角色图集无法加载')
    },
    drag(phase, event) {
      if (phase === 'start') {
        gestureId = gestureId === 0xffffffff ? 1 : gestureId + 1
        press = { x: event.screenX, y: event.screenY, moved: false }
        return
      }
      if (!press) return
      if (phase === 'cancel') {
        press = undefined
        return
      }
      const initialDx = event.screenX - press.x
      const initialDy = event.screenY - press.y
      const distance = Math.hypot(initialDx, initialDy)
      if (phase === 'move' && !press.moved && (event.buttons & 1) && distance >= dragThreshold) {
        press.moved = true
        invoke('drag_pet', { initialDx, initialDy, gestureId }).catch(console.error)
      } else if (phase === 'end') {
        const clicked = !press.moved && distance < dragThreshold
        press = undefined
        if (clicked) motion('gesture')
      }
    },
    idleActionIds: role => invoke("ambient_ids",{role}),
    idleAction: (role,id) => invoke("ambient_visual",{role,id}),
    incomingAction: (roleId,event) => invoke('active_incoming_action',{roleId,event}),
    incomingActionPending: serial => attempt?.serial === serial && attempt.item.until > Date.now(),
    onFootballArrival: callback => { footballArrival = callback },
    onFootballClear: callback => { footballClear = callback },
    playFootballOnDesktop: (incoming,footballVariant,footballHead,footballRevision,footballReturned) => invoke('visitor_control',{
      action: incoming ? 'football-in' : 'football-out', footballVariant, footballHead, footballRevision, footballReturned,
    }),
    onFootballKick: callback => subscribe('prototype-football-kick',callback),
    onFootballContact: callback => subscribe('prototype-football-contact',callback),
    onFootballLanded: callback => subscribe('prototype-football-landed',callback),
    onFootballBump: callback => subscribe('prototype-football-bump',callback),
    onFootballReplied: callback => subscribe('prototype-football-replied',callback),
    footballQuick: () => invoke('social_request',{op:'footballQuick',input:{}}),
    replyFootball: (conversationId, id, clientId) => invoke('chat_request', {
      op: 'footballReply', payload: { kind: 'football', conversationId, footballReplyTo: id, clientId },
    }),
    onIncomingHeart: callback => incoming.set('heart',callback),
    onHeartRainReplay: callback => subscribe('prototype-heart-rain-replay',callback),
    onKnockReplay: callback => subscribe('prototype-knock-replay',callback),
    onIncomingText: callback => incoming.set('text',callback),
    onMessageNotice: callback => { messageNotice = callback },
    onIncomingConfirmation: callback => incoming.set('confirmation',callback),
    incomingActionReady: tryEffect,
    incomingActionResult(serial,started) {
      if (attempt?.serial !== serial || typeof started !== 'boolean') return
      const {item} = attempt
      attempt = undefined
      if (started || item.kind === 'confirmation') queue = queue.filter(other => other !== item)
      if (started && ['text','interaction'].includes(item.kind)) nextText = Date.now()+1600
      retry = setTimeout(tryEffect,started ? 1600 : 250)
    },
    sendChat(draft) { return invoke("send_desktop_heart", {client:draft?.clientId}) },
    openDesktopReminder() {return invoke('desk_panel',{action:'open-reminder'}).catch(console.error)},
    openDeskPanel() {return invoke('desk_panel',{action:'open'}).catch(console.error)},
    onDeskCount(callback) {
      let active=false
      listen('prototype-desk-count',({payload})=>{active=true;callback(payload)})
        .then(()=>invoke('desk_panel',{action:'counts'})).then(v=>{if(!active&&v?.ok)callback(v)}).catch(console.error)
    },
    openChat(unread = false) { return invoke('open_pet_chat',{unread}).catch(console.error) },
    openGames(target) { return invoke('game_room',{action:'open',target}).catch(console.error) },
    onGameNotices(callback) {
      let delivered=false
      return listen('prototype-game-notices',({payload}) => { delivered=true; callback(payload) }).then(() => invoke('pet_game_notices')).then(data => {
        if (!delivered) callback(data)
      }).catch(console.error)
    },
  }
})()
