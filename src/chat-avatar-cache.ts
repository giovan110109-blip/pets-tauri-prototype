import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_BYTES = 1024 * 1024
const MAX_ENTRY = Math.ceil(MAX_BYTES / 3) * 4 + 256
const ID = /^[a-f0-9]{24}$/
type Side = 'admin' | 'pet'

function imageMime(bytes: Buffer) {
  if (bytes.length < 12) return
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
}

export function createChatAvatarCache(root: string, backendOrigin: string) {
  const allowed = new Set([backendOrigin, 'https://serve.giovan.cn', 'https://file.giovan.cn'])
  const pending = new Map<string, Promise<string | undefined>>()
  const latest = new Map<string, string>()

  function get(account: string, side: Side, value?: string, conversationId?: string) {
    if (!ID.test(account) || !value || value.length > 2048) return
    const url = URL.parse(value)
    // 主进程只缓存已知站点的上传图片。第三方头像保留原来的浏览器加载方式。
    if (!url || (url.protocol !== 'https:' && url.origin !== backendOrigin) || url.username || url.password ||
      !allowed.has(url.origin) || !/^\/uploads?\//.test(url.pathname)) return
    const key = createHash('sha256').update(url.href).digest('hex')
    const dir = join(root, account)
    const scope = conversationId ? createHash('sha256').update(conversationId).digest('hex').slice(0, 20) + '-' : ''
    const file = join(dir, scope + side + '.json')
    const requestId = file + ':' + key
    if (!latest.has(file) && latest.size >= 100) latest.delete(latest.keys().next().value!)
    latest.set(file, key)
    const existing = pending.get(requestId)
    if (existing) return existing
    const task = (async () => {
      try {
        if ((await stat(file)).size <= MAX_ENTRY) {
          const saved = JSON.parse(await readFile(file, 'utf8'))
          if (saved.key === key && typeof saved.src === 'string' &&
              /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(saved.src)) return saved.src as string
        }
      } catch { /* 首次下载或缓存损坏，正常回源。 */ }

      const res = await fetch(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(3500) })
      if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_BYTES) {
        await res.body?.cancel()
        return
      }
      const reader = res.body.getReader()
      const chunks: Buffer[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value: chunk } = await reader.read()
          if (done) break
          size += chunk.byteLength
          if (size > MAX_BYTES) { await reader.cancel(); return }
          chunks.push(Buffer.from(chunk))
        }
      } finally { reader.releaseLock() }
      const bytes = Buffer.concat(chunks, size)
      const mime = imageMime(bytes)
      if (!mime) return
      const src = 'data:' + mime + ';base64,' + bytes.toString('base64')
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        await writeFile(temp, JSON.stringify({ key, src }), { flag: 'wx', mode: 0o600 })
        if (latest.get(file) === key) await rename(temp, file)
      } catch { /* 写盘失败不影响本次显示。 */ }
      finally { await rm(temp, { force: true }).catch(() => {}) }
      return src
    })().catch(() => undefined).finally(() => pending.delete(requestId))
    pending.set(requestId, task)
    return task
  }

  return { get }
}
