const HANDSHAKE_MS = 8_000
const SILENCE_MS = 70_000

export function createPetChatPush(options: {
  origin: string
  getToken: () => string | undefined
  onReady: () => void
  onChange: (revision?: number) => void
  onDisconnect: (wasReady: boolean) => void
}) {
  let enabled = false
  let ready = false
  let socket: WebSocket | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  function dispose() {
    clearTimeout(timeout)
    const current = socket
    socket = undefined
    ready = false
    try { current?.close() } catch { /* 已经关闭 */ }
  }

  function failed(current: WebSocket) {
    if (socket !== current) return
    const wasReady = ready
    dispose()
    if (!enabled || !options.getToken()) return
    options.onDisconnect(wasReady)
    const base = Math.min(45_000, 1_000 * 2 ** Math.min(failures++, 6))
    retry = setTimeout(connect, base + Math.floor(Math.random() * Math.min(1_000, base / 2)))
  }

  function arm(current: WebSocket, delay: number) {
    clearTimeout(timeout)
    timeout = setTimeout(() => failed(current), delay)
  }

  function connect() {
    clearTimeout(retry)
    if (!enabled || socket || typeof WebSocket !== 'function') return
    const token = options.getToken()
    if (!token) return
    const origin = new URL(options.origin)
    const local = origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
    if (origin.protocol !== 'https:' && !local) return
    const url = new URL('/api/pets/chat/push', origin)
    url.protocol = local ? 'ws:' : 'wss:'
    const current = new WebSocket(url)
    socket = current
    arm(current, HANDSHAKE_MS)
    current.addEventListener('open', () => {
      if (socket !== current || token !== options.getToken()) { failed(current); return }
      try { current.send(JSON.stringify({ type: 'auth', token })) } catch { failed(current) }
    })
    current.addEventListener('message', ({ data }) => {
      if (socket !== current || token !== options.getToken() || typeof data !== 'string' || data.length > 512) return
      let message: { type?: string; revision?: number }
      try { message = JSON.parse(data) } catch { return }
      if (!message || typeof message !== 'object') return
      if (message.type === 'ready' && !ready) {
        ready = true
        arm(current, SILENCE_MS)
        options.onReady()
      } else if (ready && message.type === 'changed') {
        arm(current, SILENCE_MS)
        options.onChange()
      } else if (ready && message.type === 'revision' && Number.isSafeInteger(message.revision) && message.revision! >= 0) {
        failures = 0
        arm(current, SILENCE_MS)
        options.onChange(message.revision)
      }
    })
    current.addEventListener('error', () => failed(current))
    current.addEventListener('close', () => failed(current))
  }

  return {
    start() {
      if (enabled) return
      enabled = true
      failures = 0
      connect()
    },
    stop() {
      enabled = false
      clearTimeout(retry)
      dispose()
    },
    get ready() { return ready },
  }
}
