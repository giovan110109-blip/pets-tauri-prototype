'use strict'

globalThis.petPresence = (() => {
  const pet = globalThis.pet
  const cache = new Map()
  let scheduled
  let nextRefresh
  const REFRESH_MS = 30_000
  const STALE_MS = 45_000

  function badge(userId, groupId, unknown = false) {
    const label = document.createElement('small')
    label.className = 'pet-presence'
    label.hidden = true
    if (typeof pet?.chatPresence !== 'function' || !/^[a-f0-9]{24}$/.test(userId ?? '')) return label
    label.dataset.presenceUser = userId
    if (groupId) label.dataset.presenceGroup = groupId
    if(unknown)label.dataset.presenceUnknown='true'
    return label
  }

  function paint(label, state) {
    const message = state === undefined ? (label.dataset.presenceUnknown==='true'?'状态未知':'') : state ? '在线' : '离线'
    if (label.textContent !== message) label.textContent = message
    if (label.hidden !== !message) label.hidden = !message
    label.classList.toggle('pet-presence-online', state === true)
  }

  function visibleLabels() {
    return [...document.querySelectorAll('[data-presence-user]')].filter((label) =>
      !label.parentElement?.closest('[hidden], dialog:not([open])'))
  }

  function schedule() {
    clearTimeout(scheduled)
    scheduled = setTimeout(reconcile, 150)
  }

  function reconcile() {
    clearTimeout(nextRefresh)
    if (document.hidden || typeof pet?.chatPresence !== 'function') return
    const now = Date.now()
    const labels = visibleLabels()
    const scopes = new Map()
    for (const label of labels) {
      const group = label.dataset.presenceGroup ?? ''
      const userId = label.dataset.presenceUser
      if (!scopes.has(group)) scopes.set(group, new Set())
      scopes.get(group).add(userId)
    }
    // Cache belongs to an exact visible authorization scope, e.g. one specific group.
    for (const group of cache.keys()) if (!scopes.has(group)) cache.delete(group)
    for (const [group, users] of scopes) {
      const signature = [...users].sort().join(',')
      let entry = cache.get(group)
      if (!entry || entry.signature !== signature) {
        entry = { signature, states: new Map(), refreshAt: 0, staleAt: 0, loading: false }
        cache.set(group, entry)
      }
      if (now >= entry.staleAt) entry.states.clear()
      if (now >= entry.refreshAt && !entry.loading) {
        entry.loading = true
        entry.refreshAt = now + REFRESH_MS
        const idsToFetch = signature.split(',')
        // 好友列表可能超过接口批量上限；单个群聊列表只需一次。
        void (async () => {
          const states = new Map()
          let received = false
          for (let index = 0; index < idsToFetch.length; index += 50) {
            if (cache.get(group) !== entry || document.hidden) break
            const ids = idsToFetch.slice(index, index + 50)
            const result = await pet.chatPresence(ids, group || undefined).catch(() => undefined)
            if (!result || !Array.isArray(result.knownIds) || !Array.isArray(result.onlineIds)) continue
            received = true
            const online = new Set(result.onlineIds)
            for (const id of result.knownIds) if (ids.includes(id)) states.set(id, online.has(id))
          }
          if (cache.get(group) !== entry) return
          entry.loading = false
          if (received) {
            entry.states = states
            entry.staleAt = Date.now() + STALE_MS
          }
          schedule()
        })()
      }
    }
    for (const label of labels) {
      paint(label, cache.get(label.dataset.presenceGroup ?? '')?.states.get(label.dataset.presenceUser))
    }
    if (scopes.size) {
      const next = [...cache.values()].flatMap((entry) =>
        [entry.loading ? Infinity : entry.refreshAt, entry.staleAt > now ? entry.staleAt : Infinity])
      const delay = Math.min(...next)
      if (Number.isFinite(delay)) nextRefresh = setTimeout(schedule, Math.max(1, delay - now))
    }
  }

  if (typeof pet?.chatPresence === 'function') {
    new MutationObserver(schedule).observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open'],
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        for (const label of visibleLabels()) paint(label, undefined)
        cache.clear()
      }
      schedule()
    })
  }
  return { badge }
})()
