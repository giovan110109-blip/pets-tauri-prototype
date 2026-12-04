import { createHash } from 'node:crypto'

type ActionRef = { id: string; roleKey: string; manifestPath: string }
export type OfficialActionVisual = {
  roleId: string; imageUrl: string; frameWidth: number; frameHeight: number
  frameCount: number; frameMs: number; row: number; frames: number[]; delays: number[]; official: true
}

const BASE = '/api/pets/quick-reminders'
const BUILTIN = new Set(['chibi-glasses', 'jingjing', 'xingjiuqi'])
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const integer = (n: unknown, lo: number, hi: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi

async function bounded(res: Response, max: number) {
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel()
    throw new Error('动作素材不可用')
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) { await reader.cancel(); throw new Error('动作素材过大') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks, size)
}

export function createOfficialActions(origin: string, dimensions: (bytes: Buffer) => { width: number; height: number }) {
  const cache = new Map<string, OfficialActionVisual>()
  let last: { token: string; roleKey: string } | undefined
  let reports = Promise.resolve()

  function request(path: string, token: string, signal?: AbortSignal, role?: { roleKey: string; source: 'bootstrap' | 'selection' }) {
    return fetch(origin + path, {
      method: role ? 'PUT' : 'GET', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
      headers: {
        Authorization: 'Bearer ' + token, 'x-request-timestamp': String(Date.now()),
        ...(role ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(role ? { body: JSON.stringify(role) } : {}),
    })
  }

  function reportRole(token: string, roleId: string, signal?: AbortSignal, source: 'bootstrap' | 'selection' = 'bootstrap') {
    const roleKey = BUILTIN.has(roleId) || /^public-[a-f0-9]{32}$/.test(roleId) ? roleId : 'local-custom'
    const report = reports.then(async () => {
      if (signal?.aborted) return false
      if (source === 'bootstrap' && last?.token === token && last.roleKey === roleKey) return true
      const res = await request(BASE + '/active-role', token, signal, { roleKey, source })
      const ok = res.ok && !signal?.aborted
      if (ok) last = { token, roleKey }
      await res.body?.cancel()
      return ok
    }).catch(() => false)
    reports = report.then(() => {})
    return report
  }

  async function load(ref: ActionRef, roleId: string, token: string, signal?: AbortSignal) {
    if (!ref || ref.roleKey !== roleId || !BUILTIN.has(roleId) || !ACTION_ID.test(ref.id)) return
    const path = BASE + '/actions/' + ref.id
    if (ref.manifestPath !== path + '/manifest') return
    const key = roleId + ':' + ref.id
    const cached = cache.get(key)
    if (cached) return cached
    try {
      // 加载动画不会改变账号对外使用的角色。
      const raw = JSON.parse((await bounded(await request(path + '/manifest', token, signal), 16384)).toString('utf8'))
      const m = raw?.success ? raw.data : null
      const motion = m?.motion
      if (!m || m.id !== ref.id || m.roleKey !== roleId || m.sheetPath !== path + '/sheet.webp' ||
          typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(m.sha256) ||
          !integer(m.cellWidth, 1, 512) || !integer(m.cellHeight, 1, 512) || !integer(m.columns, 1, 32) ||
          !motion || !integer(motion.row, 0, 31) || !Array.isArray(motion.frames) || !integer(motion.frames.length, 1, 32) ||
          !motion.frames.every((n: unknown) => integer(n, 0, m.columns - 1))) return
      const delays = Array.isArray(motion.delayMs) ? motion.delayMs : motion.frames.map(() => motion.delayMs)
      if (delays.length !== motion.frames.length || !delays.every((n: unknown) => integer(n, 20, 5000)) ||
          delays.reduce((a: number, b: number) => a + b, 0) > 12_000) return
      const bytes = await bounded(await request(path + '/sheet.webp', token, signal), 8 * 1024 * 1024)
      if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) return
      const { width, height } = dimensions(bytes)
      if (width !== m.columns * m.cellWidth || height % m.cellHeight !== 0 ||
          (motion.row + 1) * m.cellHeight > height || width * height > 12 * 1024 * 1024) return
      const visual: OfficialActionVisual = { roleId, official: true, imageUrl: 'data:image/webp;base64,' + bytes.toString('base64'),
        frameWidth: m.cellWidth, frameHeight: m.cellHeight, frameCount: motion.frames.length,
        frameMs: delays[0], row: motion.row, frames: motion.frames as number[], delays: delays as number[] }
      if (signal?.aborted) return
      // 限制解码前的内存占用，较大的图集不在进程内长期缓存。
      if (bytes.length <= 512 * 1024) {
        if (cache.size >= 8) cache.delete(cache.keys().next().value!)
        cache.set(key, visual)
      }
      return visual
    } catch { return undefined }
  }

  return { reportRole, load, clear() { last = undefined; cache.clear() } }
}
