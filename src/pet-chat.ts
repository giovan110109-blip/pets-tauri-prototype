import { PRODUCTION_ORIGIN } from './backend-config'
const MESSAGE_ID = /^[0-9a-f]{24}$/
export const CHAT_REMINDER_WINDOW_MS = 120_000

export const chatPresets = {
  water: '喝水啦',
  stretch: '起来动一动啦',
  'look-away': '休息一下眼睛',
  lunch: '去吃饭啦',
  'end-of-day': '准备下班啦',
}

export type ChatPreset = keyof typeof chatPresets
export type ChatMessage = {
  id: string
  senderId?: string
  conversationId?: string
  seq?: number
  sender: 'admin' | 'pet'
  senderName: string
  kind: 'text' | 'heart' | 'reminder'
  text?: string
  reminderId?: string
  reminderAction?: { id: string; roleKey: string; manifestPath: string } | null
  preset?: ChatPreset
  createdAt: string
}
export function shouldPlayChatAction(message: ChatMessage, serverTime: number) {
  if (message.sender !== 'admin' || message.kind === 'text' || isGroupChatId(message.conversationId)) return false
  const age = serverTime - Date.parse(message.createdAt)
  if (!Number.isFinite(age) || age < 0 || age > CHAT_REMINDER_WINDOW_MS) return false
  return message.kind === 'reminder' || message.kind === 'heart'
}

type ChatParticipants = Record<ChatMessage['sender'], { nickname?: string; avatar: string }>
type ChatPage = { messages: ChatMessage[]; more: boolean; participants?: ChatParticipants }
export type ChatConversation = { conversationId: string; unread: boolean; unreadCount?: number; latestSeq?: number }
export type ChatPeer = { id: string; username: string; nickname: string; avatar: string }
export type ChatFriend = {
  id: string; conversationId: string; status: 'active' | 'removed' | 'blocked'; canSend: boolean;
  blockedByMe: boolean; peer: ChatPeer
}
export type ChatFriendRequest = { id: string; direction: 'incoming' | 'outgoing'; status: string; peer: ChatPeer }
export type ChatGroup = { conversationId: string; name: string; ownerId: string; memberCount: number; canManage?: boolean; members?: ChatPeer[] }
export type ChatFriends = { code: string; friendships: ChatFriend[]; requests: ChatFriendRequest[]; groups?: ChatGroup[]; legacy?: boolean }
export const isGroupChatId = (value: unknown): value is string => typeof value === 'string' && /^pet-group:[a-f0-9]{24}$/.test(value)
type ChatPoll = ChatPage & { conversations?: ChatConversation[]; incomingRequests?: string[]; unread: boolean; serverTime: number; recentReminders?: ChatMessage[]; recentHearts?: ChatMessage[] }
export function chatActionsForPoll(data: ChatPoll) {
  const actions = new Map<string, ChatMessage>()
  for (const message of data.messages) {
    if (shouldPlayChatAction(message, data.serverTime)) actions.set(message.id, message)
  }
  for (const message of data.recentReminders ?? []) {
    if (message.kind === 'reminder' && shouldPlayChatAction(message, data.serverTime)) actions.set(message.id, message)
  }
  for (const message of data.recentHearts ?? []) {
    if (message.kind === 'heart' && shouldPlayChatAction(message, data.serverTime)) actions.set(message.id, message)
  }
  return [...actions.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}
// Coalesce ordinary incoming text across all conversations without changing message delivery.
export const TEXT_NUDGE_COOLDOWN_MS = 8_000
const TEXT_NUDGE_PENDING_MS = 15_000
export function createTextMessageNudge() {
  const seen = new Set<string>()
  const pending = new Map<string | null, number>()
  let nextAt = 0
  return {
    receive(data: Pick<ChatPoll, 'messages' | 'conversations' | 'unread' | 'serverTime'>,
      viewing: string | null | undefined, now = Date.now()) {
      const unread = new Map(data.conversations?.map((item) => [item.conversationId, item.unread]))
      for (const message of data.messages) {
        if (message.kind !== 'text' || message.sender !== 'admin' || !isChatMessageId(message.id) || seen.has(message.id)) continue
        seen.add(message.id)
        if (seen.size > 256) seen.delete(seen.values().next().value!)
        const age = data.serverTime - Date.parse(message.createdAt)
        const key = message.conversationId ?? null
        if (!Number.isFinite(age) || age < 0 || age >= CHAT_REMINDER_WINDOW_MS ||
            viewing === key || now < nextAt || !(key === null ? data.unread : (unread.get(key) ?? data.unread))) continue
        const expires = now + Math.min(TEXT_NUDGE_PENDING_MS, CHAT_REMINDER_WINDOW_MS - age)
        if (!pending.has(key) && pending.size >= 40) pending.delete(pending.keys().next().value!)
        pending.set(key, Math.max(expires, pending.get(key) ?? 0))
      }
    },
    take(viewing: string | null | undefined, now = Date.now()) {
      if (now < nextAt) return false
      const unreadElsewhere = [...pending].some(([key, expires]) => key !== viewing && expires > now)
      pending.clear()
      if (!unreadElsewhere) return false
      nextAt = now + TEXT_NUDGE_COOLDOWN_MS
      return true
    },
    clearPending() { pending.clear() },
    clear() { seen.clear(); pending.clear(); nextAt = 0 },
  }
}

// 比心不打断正在显示的提醒，也不因拖动或隐藏而丢失。
export function createReceivedHeartQueue(onPlay: (id: string) => void, onFinish: () => void) {
  const waiting = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    enqueue(id: string, expiresAt: number) {
      if (waiting.has(id)) return
      if (waiting.size >= 60) waiting.delete(waiting.keys().next().value!)
      waiting.set(id, expiresAt)
    },
    isPlaying: () => timer !== undefined,
    playNext() {
      if (timer !== undefined) return
      for (const [id, expiresAt] of waiting) {
        waiting.delete(id)
        if (expiresAt <= Date.now()) continue
        timer = setTimeout(() => { timer = undefined; onFinish() }, 1_600)
        onPlay(id)
        break
      }
    },
    clear() {
      waiting.clear()
      clearTimeout(timer)
      timer = undefined
    },
  }
}

type ChatRead = { unread: boolean; unreadCount?: number }
export type ChatSend = { kind: 'text' | 'heart' | 'reminder'; text?: string; preset?: ChatPreset; reminderId?: string; clientId: string; conversationId?: string }
export type ChatResult<T> = { ok: true; data: T } | { ok: false; message: string; retryAfterSeconds?: number }

export function isChatMessageId(id: unknown): id is string {
  return typeof id === 'string' && MESSAGE_ID.test(id)
}

class ChatError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterSeconds?: number) {
    super(message)
  }
}

export function createPetChat(options: {
  origin?: string
  getToken: () => string | undefined
  verifyAccess: () => Promise<void>
  isOpen: () => boolean
  onPoll: (result: ChatPoll) => void
  onHistoryActions?: (messages: ChatMessage[], serverTime: number) => void
  onUnread: (unread: boolean) => void
  onDelivered?: (ids: string[]) => void
}) {
  const origin = options.origin ?? PRODUCTION_ORIGIN
  let session = new AbortController()
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let suspended = false
  let repeat = false
  let failures = 0
  const unreadByConversation = new Map<string, boolean>()
  const pendingReads = new Map<string, string>()
  const participants = new Map<string, ChatParticipants>()
  let writableConversations = new Set<string>()
  let multi: boolean | undefined
  let groupsEnabled = false
  let friendsRequest: Promise<ChatFriends> | undefined
  let friendsFetched = 0

  function avatarUrl(value: string) {
    const url = value && URL.parse(value, origin)
    return url && url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  }

  async function api<T>(path: string, body?: object, signal?: AbortSignal, namespace = '/chat', onResponse?: (response: Response) => void): Promise<T> {
    const token = options.getToken()
    if (!token) throw new ChatError('请先登录桌宠账号。', 401)
    const current = session
    const response = await fetch(`${origin}/api/pets${namespace}${path}`, {
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-request-timestamp': String(Date.now()),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: AbortSignal.any([session.signal, AbortSignal.timeout(6_000), ...(signal ? [signal] : [])]),
    })
    const result = await response.json().catch(() => null) as { success?: boolean; data?: T; message?: string; details?: { retryAfterSeconds?: unknown } } | null
    current.signal.throwIfAborted()
    if (current !== session) throw new Error('账号已切换')
    if (response.status === 401 || response.status === 403) void options.verifyAccess()
    if (!response.ok || result?.success !== true || result.data === undefined) {
      const rawWait = response.status === 429 && body && namespace === '/chat' && path === '/messages'
        ? result?.details?.retryAfterSeconds ?? response.headers.get('Retry-After') : undefined
      const seconds = typeof rawWait === 'number' || typeof rawWait === 'string' && /^\d+$/.test(rawWait) ? Number(rawWait) : 0
      const wait = Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 300 ? seconds : undefined
      const message = wait ? '发送太快了，请等 ' + wait + ' 秒再试。'
        : result?.message || (response.status === 404 ? '桌宠聊天服务尚未上线' : '')
      throw new ChatError(message || '暂时无法连接桌宠聊天', response.status, wait)
    }
    onResponse?.(response)
    return result.data
  }

  async function result<T>(load: () => Promise<T>): Promise<ChatResult<T>> {
    try {
      return { ok: true, data: await load() }
    } catch (error) {
      return { ok: false, message: error instanceof ChatError ? error.message : '网络连接失败，请稍后重试',
        ...(error instanceof ChatError && error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}) }
    }
  }

  function fetchFriends(force = false): Promise<ChatFriends> {
    if (friendsRequest) return friendsRequest
    if (!force && multi === false && Date.now() - friendsFetched < 120_000) {
      return Promise.resolve({ code: '', friendships: [], requests: [], legacy: true })
    }
    const scope = session
    friendsRequest = api<ChatFriends>('?groups=1', undefined, undefined, '/friends').then((data) => {
      if (scope !== session) throw new Error('账号已切换')
      if (!Array.isArray(data.friendships) || !Array.isArray(data.requests)) throw new Error('好友列表无效')
      for (const { peer } of [...data.friendships, ...data.requests]) peer.avatar = avatarUrl(peer.avatar)
      if (Array.isArray(data.groups)) {
        data.groups = data.groups.filter((group) => isGroupChatId(group?.conversationId) && typeof group?.name === 'string')
        for (const group of data.groups) {
          for (const member of group.members ?? []) member.avatar = avatarUrl(member.avatar)
        }
        groupsEnabled = true
      } else {
        groupsEnabled = false
      }
      writableConversations = new Set(data.friendships.filter((row) => row.canSend && row.conversationId).map((row) => row.conversationId!))
      multi = true
      return data
    }).catch((error) => {
      if (error instanceof ChatError && [404, 405].includes(error.status) && scope === session) {
        multi = false
        groupsEnabled = false
        return { code: '', friendships: [], requests: [], legacy: true }
      }
      throw error
    }).finally(() => {
      if (scope === session) {
        friendsRequest = undefined
        friendsFetched = Date.now()
      }
    })
    return friendsRequest
  }

  function friendApi<T>(path: string, body: object) {
    return result(() => api<T>(path, body, undefined, '/friends'))
  }

  function applyUnread(key: string, unread: boolean) {
    if (!key) options.onUnread(unread)
    else {
      unreadByConversation.set(key, unread)
      options.onUnread([...unreadByConversation.values()].some(Boolean))
    }
  }

  function schedule(delay: number) {
    clearTimeout(timer)
    if (!suspended && options.getToken()) timer = setTimeout(() => void poll(), delay)
  }

  async function poll() {
    if (suspended || request || !options.getToken()) return
    const current = new AbortController()
    request = current
    let delay = options.isOpen() ? 10_000 : 30_000
    try {
      if (multi !== true) await fetchFriends().catch(() => undefined)
      if (request !== current) return
      const data = await api<ChatPoll>(multi ? '/poll?all=1' + (groupsEnabled ? '&groups=1' : '') : '/poll', undefined, current.signal)
      if (request !== current) return
      if (!Array.isArray(data.messages) || typeof data.unread !== 'boolean' || !Number.isFinite(data.serverTime) ||
        data.messages.some((row) => !isChatMessageId(row?.id)) || [data.recentReminders, data.recentHearts].some((recent) =>
          recent !== undefined && (!Array.isArray(recent) || recent.length > 30 ||
            recent.some((row) => !isChatMessageId(row?.id))))) throw new Error('桌宠消息响应无效')
      if (Array.isArray(data.conversations)) {
        unreadByConversation.clear()
        for (const row of data.conversations) unreadByConversation.set(row.conversationId, row.unread)
      }
      options.onUnread(data.unread)
      options.onPoll(data)
      const groups = new Map<string, string[]>()
      for (const message of data.messages) {
        const key = message.conversationId ?? ''
        const ids = groups.get(key) ?? []
        ids.push(message.id)
        groups.set(key, ids)
      }
      for (const key of pendingReads.keys()) if (!groups.has(key) && (key || !multi)) groups.set(key, [])
      for (const [key, ids] of groups) {
        const readThrough = pendingReads.get(key)
        try {
          const ack = await api<ChatRead>('/ack', { conversationId: key || undefined, received: ids, readThrough }, current.signal)
          if (request !== current) return
          if (pendingReads.get(key) === readThrough) pendingReads.delete(key)
          options.onDelivered?.(ids)
          applyUnread(key, ack.unread)
        } catch (error) {
          if (!isGroupChatId(key) || !(error instanceof ChatError) || error.status !== 404) throw error
          pendingReads.delete(key)
          unreadByConversation.delete(key)
          options.onUnread([...unreadByConversation.values()].some(Boolean))
        }
      }
      failures = 0
      delay = data.more ? 1_000 : options.isOpen() ? 10_000 : 30_000
    } catch (error) {
      if (request !== current) return
      failures = Math.min(failures + 1, 3)
      delay = 15_000 * 2 ** failures
      if (error instanceof ChatError && (error.status === 401 || error.status === 403)) options.onUnread(false)
    } finally {
      if (request === current) {
        request = undefined
        schedule(repeat ? 0 : delay)
        repeat = false
      }
    }
  }

  function refresh() {
    if (request) repeat = true
    else schedule(0)
  }
  function changeGroup<T>(path: string, data: object) {
    return result(async () => {
      if (!groupsEnabled) throw new ChatError('当前服务器还未开放群聊', 404)
      const result = await api<T>(path, data)
      refresh()
      return result
    })
  }
  const groupPath = (conversationId: string) => '/groups/' + encodeURIComponent(conversationId.slice('pet-group:'.length))

  return {
    refresh,
    pause() {
      suspended = true
      repeat = false
      clearTimeout(timer)
      request?.abort()
      request = undefined
    },
    resume() {
      suspended = false
      failures = 0
      if (!request) schedule(0)
    },
    accessChanged() {
      request?.abort()
      request = undefined
      session.abort()
      session = new AbortController()
      failures = 0
      repeat = false
      pendingReads.clear()
      unreadByConversation.clear()
      participants.clear()
      writableConversations.clear()
      multi = undefined
      groupsEnabled = false
      friendsRequest = undefined
      friendsFetched = 0
      options.onUnread(false)
      schedule(0)
    },
    quickReminders: (conversationId?: string) => result(async () => {
      try {
        return await api<{ items: Array<{ id: string; label: string; text: string; order: number }> }>(conversationId ? '?conversationId=' + encodeURIComponent(conversationId) : '', undefined, undefined, '/quick-reminders')
      } catch (error) {
        if (error instanceof ChatError && [404, 405].includes(error.status)) return { items: [], legacy: true }
        throw error
      }
    }),
    friends: () => result(() => fetchFriends(true)),
    createGroup: (name: string, memberIds: string[]) => changeGroup<ChatGroup>('/groups', { name, memberIds }),
    addGroupMembers: (conversationId: string, memberIds: string[]) =>
      changeGroup<ChatGroup>(groupPath(conversationId) + '/members', { memberIds }),
    leaveGroup: (conversationId: string) =>
      changeGroup<{ conversationId: string; left: boolean }>(groupPath(conversationId) + '/leave', {}),
    friendLookup: (code: string) => result(async () => {
      const data = await api<{ peer: ChatPeer }>('/lookup', { code }, undefined, '/friends')
      data.peer.avatar = avatarUrl(data.peer.avatar)
      return data
    }),
    friendRequest: (code: string) => friendApi<{ id: string | null; status: string }>('/requests', { code }),
    friendRespond: (id: string, action: 'accept' | 'reject') => friendApi('/requests/' + encodeURIComponent(id) + '/respond', { action }),
    friendChange: (id: string, action: 'remove' | 'block' | 'unblock') => friendApi('/' + encodeURIComponent(id) + '/' + action, {}),
    history: (before?: string, conversationId?: string) => result(async () => {
      const query = new URL('/messages', origin)
      if (before) query.searchParams.set('before', before)
      if (conversationId) query.searchParams.set('conversationId', conversationId)
      let serverTime = NaN
      const page = await api<ChatPage>(query.pathname + query.search, undefined, undefined, '/chat', (response) => {
        // HTTP Date is rounded down to seconds. Count the remainder so freshly sent hearts
        // in the same second do not appear to be in the future.
        serverTime = Date.parse(response.headers.get('Date') ?? '') + 999
      })
      if (!before && options.onHistoryActions && Number.isFinite(serverTime) &&
          (conversationId ? writableConversations.has(conversationId) : multi === false)) {
        const hearts = page.messages.filter((row) => row?.kind === 'heart' && isChatMessageId(row.id) &&
          (!row.conversationId || row.conversationId === conversationId) && shouldPlayChatAction(row, serverTime))
        if (hearts.length) options.onHistoryActions(hearts, serverTime)
      }
      for (const profile of Object.values(page.participants ?? {})) profile.avatar = avatarUrl(profile.avatar)
      if (page.participants) participants.set(conversationId ?? '', page.participants)
      return page
    }),
    avatar: (sender: ChatMessage['sender'], conversationId?: string) => participants.get(conversationId ?? '')?.[sender]?.avatar,
    send: (draft: ChatSend) => result(() => {
      if (isGroupChatId(draft.conversationId) && draft.kind !== 'text') throw new ChatError('群聊目前只支持文字消息', 400)
      return api<ChatMessage>('/messages', draft)
    }),
    read: (readThrough: string, conversationId?: string) => result(async () => {
      const key = conversationId ?? ''
      const existing = pendingReads.get(key)
      if (!existing || existing < readThrough || isGroupChatId(key)) pendingReads.set(key, readThrough)
      const scope = session
      const data = await api<ChatRead>('/ack', { readThrough, conversationId })
      if (scope === session) {
        if (pendingReads.get(key) === readThrough) pendingReads.delete(key)
        applyUnread(key, data.unread)
      }
      return data
    }),
  }
}
