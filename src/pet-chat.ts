import { PRODUCTION_ORIGIN } from './backend-config'
const MESSAGE_ID = /^[0-9a-f]{24}$/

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
  sender: 'admin' | 'pet'
  senderName: string
  kind: 'text' | 'heart' | 'reminder'
  text?: string
  preset?: ChatPreset
  createdAt: string
}
export function shouldPlayChatAction(message: ChatMessage, serverTime: number, live: boolean) {
  if (message.sender !== 'admin' || message.kind === 'text') return false
  const age = serverTime - Date.parse(message.createdAt)
  if (!Number.isFinite(age) || age < 0 || age > 120_000) return false
  // 首轮轮询也可能刚收到提醒，确认送达前需要让本次提醒有机会弹出。
  return message.kind === 'reminder' || (message.kind === 'heart' && live)
}

type ChatParticipants = Record<ChatMessage['sender'], { nickname?: string; avatar: string }>
type ChatPage = { messages: ChatMessage[]; more: boolean; participants?: ChatParticipants }
type ChatPoll = ChatPage & { unread: boolean; serverTime: number }
type ChatRead = { unread: boolean }
export type ChatSend = { kind: 'text' | 'heart' | 'reminder'; text?: string; preset?: ChatPreset; clientId: string }
export type ChatResult<T> = { ok: true; data: T } | { ok: false; message: string }

export function isChatMessageId(id: unknown): id is string {
  return typeof id === 'string' && MESSAGE_ID.test(id)
}

class ChatError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export function createPetChat(options: {
  origin?: string
  getToken: () => string | undefined
  verifyAccess: () => Promise<void>
  isOpen: () => boolean
  onPoll: (result: ChatPoll, live: boolean) => void
  onUnread: (unread: boolean) => void
  onDelivered: (ids: string[]) => void
}) {
  const origin = options.origin ?? PRODUCTION_ORIGIN
  let session = new AbortController()
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let suspended = false
  let repeat = false
  let failures = 0
  let live = false
  let pendingRead: string | undefined
  let participants: ChatParticipants | undefined

  async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const token = options.getToken()
    if (!token) throw new ChatError('请先登录桌宠账号。', 401)
    const current = session
    const response = await fetch(`${origin}/api/pets/chat${path}`, {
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
    const result = await response.json().catch(() => null) as { success?: boolean; data?: T; message?: string } | null
    current.signal.throwIfAborted()
    if (current !== session) throw new Error('账号已切换')
    if (response.status === 401 || response.status === 403) void options.verifyAccess()
    if (!response.ok || result?.success !== true || result.data === undefined) {
      const message = response.status === 404 ? '桌宠聊天服务尚未上线' : result?.message
      throw new ChatError(message || '暂时无法连接桌宠聊天', response.status)
    }
    return result.data
  }

  async function result<T>(load: () => Promise<T>): Promise<ChatResult<T>> {
    try {
      return { ok: true, data: await load() }
    } catch (error) {
      return { ok: false, message: error instanceof ChatError ? error.message : '网络连接失败，请稍后重试' }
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
      const data = await api<ChatPoll>('/poll', undefined, current.signal)
      if (request !== current) return
      if (!Array.isArray(data.messages) || typeof data.unread !== 'boolean' || !Number.isFinite(data.serverTime) ||
        data.messages.some(({ id }) => !isChatMessageId(id))) throw new Error('桌宠消息响应无效')
      options.onUnread(data.unread)
      options.onPoll(data, live && !data.more)
      const ids = data.messages.map((message) => message.id)
      const readThrough = pendingRead
      if (ids.length || readThrough) {
        const ack = await api<ChatRead>('/ack', { received: ids, readThrough }, current.signal)
        if (request !== current) return
        if (pendingRead === readThrough) pendingRead = undefined
        options.onDelivered(ids)
        options.onUnread(ack.unread)
      }
      // 爱心等即时互动只在正常轮询阶段播放；提醒另按发送时间判断。
      live = !data.more
      failures = 0
      delay = data.more ? 1_000 : options.isOpen() ? 10_000 : 30_000
    } catch (error) {
      if (request !== current) return
      live = false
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

  return {
    refresh() {
      if (request) repeat = true
      else schedule(0)
    },
    pause() {
      suspended = true
      live = false
      repeat = false
      clearTimeout(timer)
      request?.abort()
      request = undefined
    },
    resume() {
      suspended = false
      live = false
      failures = 0
      if (!request) schedule(0)
    },
    accessChanged() {
      request?.abort()
      request = undefined
      session.abort()
      session = new AbortController()
      live = false
      failures = 0
      repeat = false
      pendingRead = undefined
      participants = undefined
      options.onUnread(false)
      schedule(0)
    },
    history: (before?: string) => result(async () => {
      const page = await api<ChatPage>('/messages' + (before ? '?before=' + before : ''))
      for (const profile of Object.values(page.participants ?? {})) {
        if (!profile.avatar) continue
        const url = URL.parse(profile.avatar, origin)
        profile.avatar = url?.protocol === 'https:' && !url.username && !url.password ? url.href : ''
      }
      if (page.participants) participants = page.participants
      return page
    }),
    avatar: (sender: ChatMessage['sender']) => participants?.[sender]?.avatar,
    send: (draft: ChatSend) => result(() => api<ChatMessage>('/messages', draft)),
    read: (readThrough: string) => result(async () => {
      if (!pendingRead || pendingRead < readThrough) pendingRead = readThrough
      const scope = session
      const data = await api<ChatRead>('/ack', { readThrough })
      if (scope === session) {
        if (pendingRead === readThrough) pendingRead = undefined
        options.onUnread(data.unread)
      }
      return data
    }),
  }
}
