import { QUICK_REMINDER_PRESETS, type QuickReminderPresetId } from './quick-reminder-defaults'
import { PRODUCTION_ORIGIN } from './backend-config'
import { isRoleReminderId, readRoleOptions, validateRolePreferenceItems, type RolePreferences, type RolePreferenceItem } from './role-action-assembly'
import { createPetChatPush } from './pet-chat-push'
import type { SocialPose, SocialRecord } from './pet-social-contract'
import type { createChatDataCache } from './chat-data-cache'
const MESSAGE_ID = /^[0-9a-f]{24}$/
const CHAT_ACTION_WINDOW_MS = 120_000

export function chatActionTimeLeft(createdAt: string, serverTime: number) {
  const age = serverTime - Date.parse(createdAt)
  // 旧服务端在查询前取时间。容许同一次轮询中刚写入的消息略晚于这个时间。
  return Number.isFinite(age) && age >= -6_000 ? CHAT_ACTION_WINDOW_MS - Math.max(0, age) : 0
}

export type ChatPreset = QuickReminderPresetId
export const chatPresets = Object.fromEntries(
  QUICK_REMINDER_PRESETS.map(([id, , text]) => [id, text])
) as Record<ChatPreset, string>

export type ChatMessage = {
  id: string
  senderId?: string
  mentionIds?: string[]
  conversationId?: string
  seq?: number
  sender: 'admin' | 'pet'
  senderName: string
  interaction?: 'knock'
  social?: 'visit' | 'photo'
  clientId?: string
  confirmedAt?: string
  kind: 'text' | 'heart' | 'reminder'
  text?: string
  reminderId?: string
  reminderAction?: { id: string; roleKey: string; manifestPath?: string; motion?: string; assetId?: string } | null
  preset?: ChatPreset
  createdAt: string
}
export function shouldPlayChatAction(message: ChatMessage, serverTime: number) {
  if (message.sender !== 'admin' || (message.kind === 'text' && message.interaction !== 'knock') || isGroupChatId(message.conversationId)) return false
  return (message.kind === 'reminder' || message.kind === 'heart' || message.interaction === 'knock') && chatActionTimeLeft(message.createdAt, serverTime) > 0
}

type ChatParticipants = Record<ChatMessage['sender'], { nickname?: string; avatar: string }>
export type ChatPage = { messages: ChatMessage[]; more: boolean; participants?: ChatParticipants; stale?: boolean }
export type ChatConversation = { conversationId: string; unread: boolean; unreadCount?: number; latestSeq?: number; mentionedUnread?: boolean }
export type ChatPeer = { id: string; username: string; nickname: string; avatar: string }
export type ChatFriend = {
  id: string; conversationId: string; status: 'active' | 'removed' | 'blocked'; canSend: boolean;
  blockedByMe: boolean; peer: ChatPeer
}
export type ChatFriendRequest = { id: string; direction: 'incoming' | 'outgoing'; status: string; peer: ChatPeer }
export type ChatGroup = { conversationId: string; name: string; ownerId: string; memberCount: number; canManage?: boolean; canInvite?: boolean; pendingInvitationUserIds?: string[]; invitationResults?: GroupInviteResult['results']; members?: ChatPeer[] }
export type ContactProfile = {
  id: string; nickname: string; avatar: string; bio: string
  friendStatus: 'self' | 'friend' | 'outgoing' | 'incoming' | 'available' | 'unavailable'
  conversationId?: string; requestId?: string
}
export type GroupInvitation = {
  id: string; groupId: string; conversationId: string; groupName: string
  inviter: { id: string; nickname: string; avatar: string }
  status: string; createdAt: string; expiresAt: string
}
export type GroupInviteResult = { results: Array<{ userId: string; status: string; invitationId?: string }> }
export type ChatFriends = { friendProfiles?: boolean; groupInvitations?: GroupInvitation[]; code: string; friendships: ChatFriend[]; requests: ChatFriendRequest[]; groups?: ChatGroup[]; legacy?: boolean; interactions?: boolean; pushVersion?: number; mentionsVersion?: number; personalReminderVersion?: number; roleReminderVersion?: number }
export const isGroupChatId = (value: unknown): value is string => typeof value === 'string' && /^pet-group:[a-f0-9]{24}$/.test(value)
export type ChatPoll = ChatPage & { notificationFloor?: number; sync?: { cursor: number; reset: boolean; more: boolean; messages: ChatMessage[]; directory?: boolean; social?: boolean }; conversations?: ChatConversation[]; incomingRequests?: string[]; unread: boolean; serverTime: number; recentReminders?: ChatMessage[]; recentHearts?: ChatMessage[]; recentKnocks?: ChatMessage[]; recentConfirmations?: ChatMessage[] }
export function chatActionsForPoll(data: ChatPoll) {
  const actions = new Map<string, ChatMessage>()
  const fresh = (row: ChatMessage) => isNewChatNotification(row.createdAt, data.notificationFloor) && shouldPlayChatAction(row, data.serverTime)
  for (const message of data.messages) {
    if (fresh(message)) actions.set(message.id, message)
  }
  for (const message of data.recentReminders ?? []) {
    if (message.kind === 'reminder' && fresh(message)) actions.set(message.id, message)
  }
  for (const message of data.recentHearts ?? []) {
    if (message.kind === 'heart' && fresh(message)) actions.set(message.id, message)
  }
  for (const message of data.recentKnocks ?? []) {
    if (message.interaction === 'knock' && fresh(message)) actions.set(message.id, message)
  }
  return [...actions.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}
// History and unread do not use this floor; only desktop effects do.
export const isNewChatNotification = (value: string, floor?: number) =>
  floor === undefined || Date.parse(value) > floor

// Coalesce ordinary incoming text across all conversations without changing message delivery.
const TEXT_NUDGE_COOLDOWN_MS = 8_000
export function createTextMessageNudge() {
  const seen = new Set<string>()
  let pendingUntil = 0
  let nextAt = 0
  return {
    receive(data: Pick<ChatPoll, 'messages' | 'serverTime' | 'notificationFloor' | 'sync'>, now = Date.now()) {
      const rows = new Map(data.messages.map((row) => [row.id, row]))
      for (const row of (data.sync?.reset ? [] : data.sync?.messages) ?? []) if (!rows.has(row.id)) rows.set(row.id, row)
      for (const message of rows.values()) {
        if (!isNewChatNotification(message.createdAt, data.notificationFloor)) continue
        if (message.kind !== 'text' || message.interaction === 'knock' || message.social || message.sender !== 'admin' || !isChatMessageId(message.id) || seen.has(message.id)) continue
        const timeLeft = chatActionTimeLeft(message.createdAt, data.serverTime)
        if (timeLeft <= 0) continue
        seen.add(message.id)
        if (seen.size > 256) seen.delete(seen.values().next().value!)
        pendingUntil = Math.max(pendingUntil, now + timeLeft)
      }
    },
    ready(now = Date.now()) { return now >= nextAt && now < pendingUntil },
    started(now = Date.now()) {
      pendingUntil = 0
      nextAt = now + TEXT_NUDGE_COOLDOWN_MS
    },
    clear() { seen.clear(); pendingUntil = nextAt = 0 },
  }
}

// 保留爱心，直到渲染层确认动作开始或超过时效。
export function createReceivedHeartQueue() {
  const waiting = new Map<string, number>()
  return {
    enqueue(id: string, expiresAt: number) {
      if (waiting.has(id)) return
      if (waiting.size >= 60) waiting.delete(waiting.keys().next().value!)
      waiting.set(id, expiresAt)
    },
    next(now = Date.now()) {
      for (const [id, expiresAt] of waiting) {
        if (expiresAt > now) return id
        waiting.delete(id)
      }
    },
    remove(id: string) { waiting.delete(id) },
    clear() { waiting.clear() },
  }
}

type ChatRead = { unread: boolean; unreadCount?: number; mentionedUnread?: boolean }
export type ChatSend = { kind: 'text' | 'heart' | 'reminder' | 'knock'; text?: string; preset?: ChatPreset; reminderId?: string; reminderRole?: string; clientId: string; conversationId?: string; mentionIds?: string[] }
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
  cache?: ReturnType<typeof createChatDataCache>
  getToken: () => string | undefined
  verifyAccess: () => Promise<void>
  isOpen: () => boolean
  onPoll: (result: ChatPoll, displayMessages: ChatMessage[]) => void
  onHistoryActions?: (messages: ChatMessage[], serverTime: number) => void
  onDirectoryChanged?: () => void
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
  const historyRequests = new Map<string, Promise<ChatPage>>()
  const lastReads = new Map<string, { id: string; data: ChatRead }>()
  let lastConversations: ChatConversation[] = []
  let lastPollStarted = 0
  let writableConversations = new Set<string>()
  let multi: boolean | undefined
  let groupsEnabled = false
  let friendsRequest: Promise<ChatFriends> | undefined
  let friendsData: ChatFriends | undefined
  let friendsFetched = 0
  const cache = options.cache
  let pushAdvertised = false
  let pushCursor: number | undefined
  let notificationRecovery = 0
  let notificationFloor: number | undefined
  function beginNotificationRecovery() { notificationRecovery++ }
  const signal = typeof WebSocket === "function" ? createPetChatPush({
    origin, getToken: options.getToken,
    onReady: () => refresh(),
    onChange: (revision) => {
      if (revision === undefined || revision !== pushCursor) refresh()
    },
    onDisconnect: (wasReady) => { if (wasReady) beginNotificationRecovery(); refresh() },
  }) : undefined
  const maxAge = 60_000
  const historyKey = (conversationId = '', before = '') => conversationId + '/' + before

  function compareMessages(a: ChatMessage, b: ChatMessage) {
    return a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq
      ? a.seq - b.seq : a.id.localeCompare(b.id)
  }

  function mergeLatest(page: ChatPage, rows: ChatMessage[]): ChatPage {
    const merged = new Map(page.messages.map((row) => [row.id, row]))
    for (const row of rows) merged.set(row.id, row)
    const messages = [...merged.values()].sort(compareMessages)
    return { ...page, messages: messages.slice(-80), more: page.more || messages.length > 80 }
  }

  function rememberMessages(rows: ChatMessage[], live: boolean, conversationId?: string) {
    const saved = cache?.get()
    if (!saved) return
    let changed = false
    const batches = new Map<string, ChatMessage[]>()
    for (const row of rows) {
      if (!isChatMessageId(row?.id) || !Number.isFinite(Date.parse(row.createdAt))) continue
      const id = row.conversationId ?? conversationId ?? ''
      const key = ':' + id
      const previous = saved.previews[key]
      if (id && (!previous || row.createdAt > previous.createdAt ||
        (row.createdAt === previous.createdAt && compareMessages(row, previous) > 0))) {
        delete saved.previews[key]
        saved.previews[key] = row.conversationId ? row : { ...row, conversationId: id }
        changed = true
      }
      if (!live) continue
      const batch = batches.get(id) ?? []
      batch.push(row)
      batches.set(id, batch)
    }
    for (const [id, batch] of batches) {
      const key = historyKey(id)
      const current = saved.histories[key]
      const page = current?.page ?? { messages: [], more: true }
      const first = page.messages[0]
      const incoming = batch.filter((row) => (!first || !page.more || compareMessages(row, first) > 0) &&
        !page.messages.some((known) => known.id === row.id))
      if (!incoming.length) continue
      const last = page.messages.at(-1)?.seq
      const merged = mergeLatest(page, incoming)
      const newest = merged.messages.at(-1)?.seq
      if (isGroupChatId(id) && Number.isSafeInteger(last) && Number.isSafeInteger(newest) &&
        newest! - last! > incoming.filter((row) => Number.isSafeInteger(row.seq) && row.seq! > last!).length) {
        if (current.at) { current.at = 0; changed = true }
        continue
      }
      delete saved.histories[key]
      saved.histories[key] = { page: merged, at: current?.at ?? 0 }
      changed = true
    }
    if (changed && live) saveCache()
  }

  // 回执只改已有历史行，不作为新消息插入，不参与已读或未读计算。
  function rememberConfirmations(rows: ChatMessage[]) {
    if (!rows.length) return
    const saved = cache?.get()
    if (!saved) return
    const confirmed = new Map(rows.filter((row) => row.kind === 'reminder' && row.confirmedAt).map((row) => [row.id, row]))
    let changed = false
    for (const entry of Object.values(saved.histories)) {
      entry.page.messages = entry.page.messages.map((message) => {
        const row = confirmed.get(message.id)
        if (!row || row.conversationId !== message.conversationId || message.confirmedAt === row.confirmedAt) return message
        changed = true
        return { ...message, confirmedAt: row.confirmedAt }
      })
    }
    if (changed) saveCache()
  }

  function saveCache() {
    const saved = cache?.get()
    if (!saved) return
    for (const key of Object.keys(saved.histories).slice(0, -60)) delete saved.histories[key]
    for (const key of Object.keys(saved.previews).slice(0, -200)) delete saved.previews[key]
    cache?.save()
  }

  function avatarUrl(value: string) {
    const url = value && URL.parse(value, origin)
    return url && url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  }

  async function api<T>(path: string, body?: object, signal?: AbortSignal, namespace = '/chat', onResponse?: (response: Response) => void, method?: 'PUT'): Promise<T> {
    const token = options.getToken()
    if (!token) throw new ChatError('请先登录桌宠账号。', 401)
    const current = session
    const response = await fetch(`${origin}/api/pets${namespace}${path}`, {
      method: method ?? (body ? 'POST' : 'GET'),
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
    if (!force && friendsData && Date.now() - friendsFetched < maxAge) return Promise.resolve(friendsData)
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
      if (Array.isArray(data.groupInvitations)) for (const invitation of data.groupInvitations) {
        if (invitation?.inviter) invitation.inviter.avatar = avatarUrl(invitation.inviter.avatar)
      }
      writableConversations = new Set(data.friendships.filter((row) => row.canSend && row.conversationId).map((row) => row.conversationId!))
      multi = true
      const advertised = data.pushVersion === 1 && typeof WebSocket === 'function'
      if (advertised && !pushAdvertised) pushCursor = cache?.get()?.pushCursor
      pushAdvertised = advertised
      if (advertised && !suspended) signal?.start()
      if (!advertised) signal?.stop()
      return data
    }).catch((error): ChatFriends => {
      if (error instanceof ChatError && [404, 405].includes(error.status) && scope === session) {
        multi = false
        groupsEnabled = false
        pushAdvertised = false
        signal?.stop()
        return { code: '', friendships: [], requests: [], legacy: true }
      }
      throw error
    }).then((data) => {
      if (scope !== session) throw new Error('账号已切换')
      friendsData = data
      friendsFetched = Date.now()
      const saved = cache?.get()
      if (saved && JSON.stringify(saved.directory) !== JSON.stringify(data)) {
        const ids = new Set([...data.friendships, ...(data.groups ?? [])].map((row) => row.conversationId))
        for (const key of Object.keys(saved.histories)) {
          const [id] = key.split('/')
          if (id ? !ids.has(id) : !data.legacy) delete saved.histories[key]
        }
        for (const key of Object.keys(saved.previews)) if (!ids.has(key.slice(1))) delete saved.previews[key]
        saved.directory = data
        saveCache()
        options.onDirectoryChanged?.()
      }
      return data
    }).finally(() => { if (scope === session) friendsRequest = undefined })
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

  // 连通时不定时拉整轮消息，只保留分钟级对账，以防写通知时故障。
  // 服务端不支持推送时保持老版行为；支持但断线时降频兜底。
  function idleDelay() { return signal?.ready ? 300_000 : pushAdvertised ? 60_000 : options.isOpen() ? 10_000 : 30_000 }

  function schedule(delay: number) {
    clearTimeout(timer)
    if (!suspended && options.getToken()) timer = setTimeout(() => void poll(), delay)
  }

  async function poll() {
    if (suspended || request || !options.getToken()) return
    const current = new AbortController()
    request = current
    lastPollStarted = Date.now()
    const recoveryAtStart = notificationRecovery
    let delay = idleDelay()
    try {
      const directory = fetchFriends().catch(() => undefined)
      if (multi === undefined) await directory
      if (request !== current) return
      const path = multi ? '/poll?all=1' + (groupsEnabled ? '&groups=1' : '') +
        (pushAdvertised ? '&sync=1' + (pushCursor === undefined ? '' : '&after=' + pushCursor) : '') : '/poll'
      const data = await api<ChatPoll>(path, undefined, current.signal)
      if (request !== current) return
      if (!Array.isArray(data.messages) || typeof data.unread !== 'boolean' || !Number.isFinite(data.serverTime) ||
        data.messages.some((row) => !isChatMessageId(row?.id)) || [data.recentReminders, data.recentHearts, data.recentKnocks, data.recentConfirmations].some((recent) =>
          recent !== undefined && (!Array.isArray(recent) || recent.length > 60 ||
            recent.some((row) => !isChatMessageId(row?.id))))) throw new Error('桌宠消息响应无效')
      if (Array.isArray(data.conversations)) {
        lastConversations = data.conversations
        unreadByConversation.clear()
        for (const row of data.conversations) unreadByConversation.set(row.conversationId, row.unread)
      }
      if (data.sync && (!Number.isSafeInteger(data.sync.cursor) || data.sync.cursor < 0 ||
          typeof data.sync.more !== 'boolean' || typeof data.sync.reset !== 'boolean' || !Array.isArray(data.sync.messages) ||
          data.sync.messages.length > 30 || data.sync.messages.some((row) => !isChatMessageId(row?.id)))) throw new Error('桌宠增量响应无效')
      if (data.sync?.directory) {
        // Directory reconciliation is separate from unread/cursor delivery.
        const activeSession = session
        void Promise.resolve(friendsRequest).catch(() => undefined).then(() => {
          if (session === activeSession && !suspended) return fetchFriends(true)
        }).catch(() => undefined)
      }
      if (request !== current) return
      if (data.sync?.reset) {
        // 游标超出保留窗口时历史仍在服务器；让可见窗口重新读取最新页。
        const saved = cache?.get()
        if (saved) for (const page of Object.values(saved.histories)) page.at = 0
      }
      if (notificationRecovery || (data.sync?.reset && pushCursor !== undefined)) {
        notificationFloor = Math.max(notificationFloor ?? 0, data.serverTime)
        if (notificationRecovery === recoveryAtStart) notificationRecovery = 0
      }
      const rows = new Map(data.messages.map((row) => [row.id, row]))
      for (const row of data.sync?.messages ?? []) rows.set(row.id, row)
      const displayMessages = [...rows.values()]
      rememberMessages(displayMessages, true)
      rememberConfirmations(data.recentConfirmations ?? [])
      options.onUnread(data.unread)
      // 其他设备确认送达后，爱心仍可能只存在于增量消息里。只处理当前可互动私聊，
      // 不把游标重建的历史、群消息、自己的发送或过期消息变成桌面动作。
      const cursorHearts = !data.sync?.reset ? (data.sync?.messages ?? []).filter((row) =>
        row.kind === 'heart' && row.conversationId && writableConversations.has(row.conversationId) &&
        shouldPlayChatAction(row, data.serverTime)) : []
      options.onPoll(cursorHearts.length ? {
        ...data, notificationFloor, recentHearts: [...(data.recentHearts ?? []), ...cursorHearts],
      } : { ...data, notificationFloor }, displayMessages)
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
          const ack = await api<ChatRead>('/ack', { conversationId: key || undefined, received: ids, readThrough,
            ...(isGroupChatId(key) && friendsData?.mentionsVersion === 1 ? { includeMentions: true } : {}) }, current.signal)
          if (request !== current) return
          if (pendingReads.get(key) === readThrough) pendingReads.delete(key)
          if (readThrough) lastReads.set(key, { id: readThrough, data: ack })
          options.onDelivered?.(ids)
          applyUnread(key, ack.unread)
        } catch (error) {
          if (!isGroupChatId(key) || !(error instanceof ChatError) || error.status !== 404) throw error
          pendingReads.delete(key)
          unreadByConversation.delete(key)
          options.onUnread([...unreadByConversation.values()].some(Boolean))
        }
      }
      if (data.sync) {
        pushCursor = data.sync.cursor
        const saved = cache?.get()
        if (saved && saved.pushCursor !== pushCursor) { saved.pushCursor = pushCursor; saveCache() }
      }
      failures = 0
      delay = data.more || data.sync?.more ? 1_000 : idleDelay()
    } catch (error) {
      if (request !== current) return
      failures = Math.min(failures + 1, 3)
      delay = 15_000 * 2 ** failures
      if (error instanceof ChatError && (error.status === 401 || error.status === 403)) options.onUnread(false)
      else beginNotificationRecovery()
    } finally {
      if (request === current) {
        request = undefined
        schedule(repeat ? 0 : delay)
        repeat = false
      }
    }
  }

  function refresh(minInterval = 0) {
    if (minInterval && (request || Date.now() - lastPollStarted < minInterval)) return
    if (request) repeat = true
    else schedule(0)
  }
  function changeGroup<T>(path: string, data: object) {
    return result(async () => {
      if (multi === undefined) await fetchFriends()
      if (!groupsEnabled) throw new ChatError('当前服务器还未开放群聊', 404)
      const result = await api<T>(path, data)
      refresh()
      return result
    })
  }
  const groupPath = (conversationId: string) => '/groups/' + encodeURIComponent(conversationId.slice('pet-group:'.length))

  async function fetchHistory(before?: string, conversationId?: string) {
    const query = new URL('/messages', origin)
    if (before) query.searchParams.set('before', before)
    if (conversationId) query.searchParams.set('conversationId', conversationId)
    let serverTime = NaN
    const page = await api<ChatPage>(query.pathname + query.search, undefined, undefined, '/chat', (response) => {
      // HTTP Date is rounded down to seconds. Count the remainder for newly sent hearts.
      serverTime = Date.parse(response.headers.get('Date') ?? '') + 999
    })
    if (!before && !notificationRecovery && options.onHistoryActions && Number.isFinite(serverTime) &&
      (conversationId ? writableConversations.has(conversationId) : multi === false)) {
      const hearts = page.messages.filter((row) => row?.kind === 'heart' && isChatMessageId(row.id) &&
        (!row.conversationId || row.conversationId === conversationId) && isNewChatNotification(row.createdAt, notificationFloor) && shouldPlayChatAction(row, serverTime))
      if (hearts.length) options.onHistoryActions(hearts, serverTime)
    }
    for (const profile of Object.values(page.participants ?? {})) profile.avatar = avatarUrl(profile.avatar)
    return page
  }

  return {
    refresh,
    pause() {
      suspended = true
      signal?.stop()
      repeat = false
      clearTimeout(timer)
      request?.abort()
      request = undefined
    },
    resume() {
      if (suspended || (!lastPollStarted && cache?.get()?.pushCursor !== undefined)) beginNotificationRecovery()
      suspended = false
      if (pushAdvertised) signal?.start()
      failures = 0
      if (!request) schedule(0)
    },
    accessChanged() {
      signal?.stop()
      pushAdvertised = false
      pushCursor = undefined
      notificationFloor = undefined
      notificationRecovery = cache?.get()?.pushCursor !== undefined ? 1 : 0
      request?.abort()
      request = undefined
      session.abort()
      session = new AbortController()
      failures = 0
      repeat = false
      pendingReads.clear()
      unreadByConversation.clear()
      historyRequests.clear()
      lastReads.clear()
      lastConversations = []
      lastPollStarted = 0
      writableConversations.clear()
      multi = undefined
      groupsEnabled = false
      friendsRequest = undefined
      friendsData = undefined
      friendsFetched = 0
      options.onUnread(false)
      schedule(0)
    },
    friends: (force = false) => result(async () => {
      if (!options.getToken()) throw new ChatError('请先登录桌宠账号。', 401)
      const saved = cache?.get()
      const scope = session
      if (force && friendsRequest) await friendsRequest.catch(() => undefined)
      scope.signal.throwIfAborted()
      const directory = (!force ? saved?.directory : undefined) ?? await fetchFriends(force || !cache)
      return { ...directory, previews: Object.values(saved?.previews ?? {}), conversations: lastConversations }
    }),
    createGroup: (name: string, memberIds: string[]) => changeGroup<ChatGroup>('/groups', { name, memberIds }),
    addGroupMembers: (conversationId: string, memberIds: string[]) =>
      changeGroup<ChatGroup | GroupInviteResult>(groupPath(conversationId) + '/members', { memberIds }),
    leaveGroup: async (conversationId: string) => {
      const scope = session
      const reply = await changeGroup<{ conversationId: string; left: boolean }>(groupPath(conversationId) + '/leave', {})
      const saved = cache?.get()
      if (scope === session && reply.ok && reply.data.left && saved) {
        if (saved.directory?.groups) {
          saved.directory = { ...saved.directory, groups: saved.directory.groups.filter((row) => row.conversationId !== conversationId) }
        }
        delete saved.previews[':' + conversationId]
        for (const key of Object.keys(saved.histories)) if (key.startsWith(conversationId + '/')) delete saved.histories[key]
        saveCache()
      }
      return reply
    },
    socialCapabilities: () => result(() => api<{ version: number; photoVersion?: number; visitVersion?: number; visitArtVersion?: number }>('/capabilities', undefined, undefined, '/social')),
    socialList: (conversationId: string, before?: string) => result(() => api<{ items: SocialRecord[]; more: boolean; canInteract?: boolean }>(
      '?' + new URLSearchParams({ conversationId, ...(before ? { before } : {}) }), undefined, undefined, '/social')),
    socialRecord: (conversationId: string, id: string) => result(() => api<SocialRecord>(
      '/record?' + new URLSearchParams({ conversationId, id }), undefined, undefined, '/social')),
    socialRecent: () => result(() => api<{ items: SocialRecord[] }>('/recent', undefined, undefined, '/social')),
    socialVisit: (conversationId: string, clientId: string, roleId: string, frame?: string, visitArt?: string) =>
      result(() => api<SocialRecord>('/visit', { conversationId, clientId, roleId, ...(frame && { frame, visitVersion: 2 }),
        ...(visitArt && { visitArt, visitVersion: 3 }) }, undefined, '/social')),
    socialPhotoInvite: (conversationId: string, clientId: string, roleId: string, pose: SocialPose, frame?: string) =>
      result(() => api<SocialRecord>('/photo', { conversationId, clientId, roleId, pose, frame, photoVersion: 2 }, undefined, '/social')),
    socialPhotoRespond: (conversationId: string, id: string, action: 'accept' | 'reject' | 'cancel', roleId?: string, pose?: SocialPose, frame?: string) =>
      result(() => api<SocialRecord>('/photo/' + encodeURIComponent(id) + '/respond',
        { conversationId, action, ...(action === 'accept' ? { roleId, pose, frame, photoVersion: 2 } : {}) }, undefined, '/social')),
    contactProfile: (userId: string, conversationId?: string) => result(async () => {
      const query = new URLSearchParams({ userId })
      if (conversationId) query.set('conversationId', conversationId)
      const card = await api<ContactProfile>('/profile?' + query, undefined, undefined, '/friends')
      return { ...card, avatar: avatarUrl(card.avatar) }
    }),
    groupFriendRequest: (peerId: string, conversationId: string) =>
      friendApi('/requests', { peerId, conversationId }),
    respondGroupInvitation: (id: string, action: 'accept' | 'reject') =>
      changeGroup<{ id: string; status: string; conversationId?: string }>('/group-invitations/' + encodeURIComponent(id) + '/respond', { action }),
    friendLookup: (code: string) => result(async () => {
      const data = await api<{ peer: ChatPeer }>('/lookup', { code }, undefined, '/friends')
      data.peer.avatar = avatarUrl(data.peer.avatar)
      return data
    }),
    friendRequest: (code: string) => friendApi<{ id: string | null; status: string }>('/requests', { code }),
    friendRespond: (id: string, action: 'accept' | 'reject') => friendApi('/requests/' + encodeURIComponent(id) + '/respond', { action }),
    friendChange: (id: string, action: 'remove' | 'block' | 'unblock') => friendApi('/' + encodeURIComponent(id) + '/' + action, {}),
    history: (before?: string, conversationId?: string, force = false) => result(async () => {
      if (!options.getToken()) throw new ChatError('请先登录桌宠账号。', 401)
      const key = historyKey(conversationId, before)
      const saved = cache?.get()
      const known = saved?.histories[key]
      if (known && !force) {
        const latestSeq = lastConversations.find((row) => row.conversationId === conversationId)?.latestSeq
        const stale = !before && (Date.now() - known.at >= maxAge ||
          (latestSeq ?? 0) > (known.page.messages.at(-1)?.seq ?? 0))
        return { ...known.page, stale }
      }
      const pending = historyRequests.get(key)
      if (pending) return pending
      const scope = session
      const loading = fetchHistory(before, conversationId).then((page) => {
        scope.signal.throwIfAborted()
        if (!saved || !Array.isArray(page.messages) || typeof page.more !== 'boolean') return page
        const current = saved.histories[key]
        const latest = page.messages.at(-1)
        // A poll or send can update this page while the request is in flight.
        const newer = !before && current !== known ? current?.page.messages.filter((row) =>
          (!latest || compareMessages(row, latest) > 0) && !known?.page.messages.some((old) => old.id === row.id)) : undefined
        const snapshot = newer?.length ? mergeLatest(page, newer) : page
        // 后返回的较早历史请求不能撤掉已通过轮询/点击确认的状态。
        const confirmations = new Map(current?.page.messages.filter((row) => row.confirmedAt).map((row) => [row.id, row.confirmedAt]))
        if (confirmations.size) snapshot.messages = snapshot.messages.map((row) =>
          row.confirmedAt || !confirmations.has(row.id) ? row : { ...row, confirmedAt: confirmations.get(row.id) })
        delete saved.histories[key]
        saved.histories[key] = { page: snapshot, at: Date.now() }
        rememberMessages(snapshot.messages, false, conversationId)
        saveCache()
        return snapshot
      }).finally(() => { if (scope === session) historyRequests.delete(key) })
      historyRequests.set(key, loading)
      return loading
    }),
    send: (draft: ChatSend) => result(async () => {
      if (isGroupChatId(draft.conversationId) && draft.kind !== 'text') throw new ChatError('群聊目前只支持文字消息', 400)
      const scope = session
      const message = await api<ChatMessage>('/messages', draft)
      scope.signal.throwIfAborted()
      rememberMessages([message], true, draft.conversationId)
      return message
    }),
    roleReminders: (conversationId: string) => result(async () => {
      const data = await api<{ roleKey: string | null; motions: unknown; extensions: unknown }>(
        '?roleActions=1&conversationId=' + encodeURIComponent(conversationId), undefined, undefined, '/quick-reminders')
      const motions = readRoleOptions(data?.motions), extensions = readRoleOptions(data?.extensions)
      if (!motions || !extensions || !data || (data.roleKey !== null && (typeof data.roleKey !== 'string' || !/^[a-z0-9-]{1,50}$/.test(data.roleKey)))) {
        throw new Error('角色提醒列表无效')
      }
      return { roleKey: data.roleKey, motions, extensions }
    }),
    rolePreferences: (roleKey: string, update?: { items: RolePreferenceItem[]; revision: number }) => result(async () => {
      const data = await api<RolePreferences>('/role-preferences/' + encodeURIComponent(roleKey), update,
        undefined, '/quick-reminders', undefined, update ? 'PUT' : undefined)
      const items = validateRolePreferenceItems(data?.items)
      const defaults = data?.defaults === undefined ? undefined : readRoleOptions(data.defaults)
      if (!data || data.roleKey !== roleKey || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
          !items || (data.defaults !== undefined && !defaults) || items.some((item) => !isRoleReminderId(item.id)))
        throw new ChatError('角色提醒设置格式无效', 500)
      return { roleKey, items, revision: data.revision, defaults }
    }),
    confirmReminder: (id: string, conversationId: string) => result(async () => {
      const scope = session
      const message = await api<ChatMessage>('/reminder-confirmation', { id, conversationId })
      scope.signal.throwIfAborted()
      if (message.id !== id || message.conversationId !== conversationId || message.kind !== 'reminder' || message.sender !== 'admin' ||
          typeof message.confirmedAt !== 'string' || !Number.isFinite(Date.parse(message.confirmedAt))) throw new Error('提醒回执无效')
      rememberConfirmations([message])
      return message
    }),
    read: (readThrough: string, conversationId?: string) => result(async () => {
      const key = conversationId ?? ''
      const current = lastConversations.find((row) => row.conversationId === key)
      const acknowledged = lastReads.get(key)
      if (acknowledged?.id === readThrough) return current ?? acknowledged.data
      const existing = pendingReads.get(key)
      if (!existing || existing < readThrough || isGroupChatId(key)) pendingReads.set(key, readThrough)
      const scope = session
      const data = await api<ChatRead>('/ack', { readThrough, conversationId, ...(pushAdvertised ? { syncRead: true } : {}),
        ...(isGroupChatId(conversationId) && friendsData?.mentionsVersion === 1 ? { includeMentions: true } : {}) })
      if (scope === session) {
        lastReads.set(key, { id: readThrough, data })
        if (current && lastConversations.includes(current)) Object.assign(current, data)
        if (pendingReads.get(key) === readThrough) pendingReads.delete(key)
        applyUnread(key, data.unread)
      }
      return data
    }),
  }
}
