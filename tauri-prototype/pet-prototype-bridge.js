(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  const canvas = document.querySelector('#sprite')
  canvas.addEventListener('contextmenu', event => {
    event.preventDefault()
    invoke('pet_context_menu').catch(console.error)
  })

  let down, moved = false
  let motion = () => {}
  canvas.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    down = [event.screenX, event.screenY]
    moved = false
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!event.isPrimary || !down || moved || !(event.buttons & 1)) return
    if (Math.hypot(event.screenX - down[0], event.screenY - down[1]) < 4) return
    moved = true
    invoke('drag_pet', {initialDx:event.screenX - down[0]}).catch(console.error)
  })
  // The original pet renderer handles pointer capture and calls this bridge.
  const subscribe = (name, callback, initial) => {
    if (initial !== undefined) queueMicrotask(() => callback(initial))
    listen(name, ({ payload }) => callback(payload)).catch(console.error)
  }
  const incoming = new Map()
  let queue = [], attempt, sequence = 0, nextText = 0, retry
  const priority = { heart: 0, confirmation: 1, knock: 2, text: 2 }
  const clearEffects = () => {
    clearTimeout(retry)
    queue = []
    attempt = undefined
    nextText = 0
  }
  const tryEffect = () => {
    clearTimeout(retry)
    const now = Date.now()
    queue = queue.filter(item => item.until > now)
    if (attempt || !queue.length) return
    const item = queue.find(item => !['text','knock'].includes(item.kind) || now >= nextText)
    if (!item) {
      retry = setTimeout(tryEffect, Math.max(20,nextText-now))
      return
    }
    const callback = incoming.get(item.kind === 'knock' ? 'text' : item.kind)
    if (!callback) return
    const serial = ++sequence
    attempt = {serial,item}
    callback(serial,item.id)
  }
  subscribe('prototype-effects-clear',clearEffects)
  subscribe('prototype-incoming', items => {
    if (!Array.isArray(items)) return
    const now = Date.now()
    for (const item of items) {
      if (!Object.hasOwn(priority,item.kind) || !/^[0-9a-f]{24}$/.test(item.id) ||
          !Number.isSafeInteger(item.ttlMs) || item.ttlMs <= 0 || item.ttlMs > 120000) continue
      if (item.kind === 'confirmation' && (attempt || queue.some(other => other.kind === 'heart' || other.kind === 'confirmation'))) continue
      if (['text','knock'].includes(item.kind) && queue.some(other => ['text','knock'].includes(other.kind))) continue
      if (!queue.some(other => other.kind === item.kind && other.id === item.id)) {
        queue.push({...item,until:now+item.ttlMs})
      }
    }
    queue = queue.sort((a,b) => priority[a.kind]-priority[b.kind]).slice(0,60)
    tryEffect()
  })
  window.pet = {
    onMotion(callback) {
      motion = callback
      subscribe('prototype-motion', callback)
      subscribe('prototype-reminder-motion', name => callback(name,true))
    },
    onDragMotion: callback => subscribe('prototype-drag-motion', callback),
    onVisibility: callback => subscribe('prototype-visible', value => {
      if (!value) clearEffects()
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
    onMusicChoice: callback => subscribe('prototype-music-choice', callback),
    musicAction: roleId => invoke('active_music_action',{roleId}),
    onMusicAudio: callback => subscribe('prototype-music-audio', callback),
    musicReady: (roleId, actionId) => invoke('music_role_ready', {roleId, actionId}).catch(console.error),
    onChatUnread: callback => subscribe('prototype-chat-unread', callback, false),
    onActionPreview: callback => subscribe('prototype-preview-action', callback),
    actionPreviewResult: (ticket,started) => invoke('action_preview_result',{ticket,started}).catch(console.error),
    onLocalAction: callback => subscribe('prototype-play-action', callback),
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
    drag(phase) {
      if (phase !== 'end' && phase !== 'cancel') return
      if (phase === 'end' && down && !moved) motion('gesture')
      down = undefined
      moved = false
    },
    idleActionIds: role => invoke("ambient_ids",{role}),
    idleAction: (role,id) => invoke("ambient_visual",{role,id}),
    onIncomingHeart: callback => incoming.set('heart',callback),
    onIncomingText: callback => incoming.set('text',callback),
    onIncomingConfirmation: callback => incoming.set('confirmation',callback),
    incomingActionReady: tryEffect,
    incomingActionResult(serial,started) {
      if (attempt?.serial !== serial || typeof started !== 'boolean') return
      const {item} = attempt
      attempt = undefined
      if (started || item.kind === 'confirmation') queue = queue.filter(other => other !== item)
      if (started && ['text','knock'].includes(item.kind)) nextText = Date.now()+8000
      retry = setTimeout(tryEffect,started ? 1600 : 250)
    },
    sendChat(draft) { return invoke("send_desktop_heart", {client:draft?.clientId}) },
    openChat() { return invoke('open_pet_chat').catch(console.error) },
  }
})()
