import { createHash } from 'node:crypto'
import { ROLE_ID, SHEET_NAME } from './roles'

export type AssetKind = 'role' | 'action'
export type PublicSummary = {
  id: string; kind: AssetKind; name: string; roleId: string
  frameWidth: number; frameHeight: number; frameCount?: number; frameMs?: number; version?: string
}
type PublicFile = { name: string; path: string; bytes: number; sha256: string }
type PublicDetail = PublicSummary & { files: PublicFile[]; manifest?: unknown }
const MIB = 1024 * 1024
const ID = /^[a-f0-9]{24}$/
const SHA = /^[a-f0-9]{64}$/
const int = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max
const summary = (v: unknown, kind?: AssetKind): v is PublicSummary => {
  if (!v || typeof v !== 'object') return false
  const a = v as PublicSummary
  return typeof a.id === 'string' && ID.test(a.id) && (a.kind === 'role' || a.kind === 'action') &&
    (!kind || a.kind === kind) && typeof a.name === 'string' && a.name.length > 0 && a.name.length <= 30 &&
    typeof a.roleId === 'string' && ROLE_ID.test(a.roleId) && int(a.frameWidth, 1, 512) &&
    int(a.frameHeight, 1, 512) && (a.version === undefined || (typeof a.version === 'string' && SHA.test(a.version))) && (a.kind !== 'action' || (int(a.frameCount, 1, 60) && int(a.frameMs, 40, 1000)))
}
function detail(value: unknown): PublicDetail {
  if (!summary(value)) throw new Error('公开素材记录无效')
  const row = value as PublicDetail
  let bytes = 0
  const names = new Set()
  if (!Array.isArray(row.files) || !row.files.length || row.files.length > 18 ||
      (row.kind === 'action' && (row.files.length !== 1 || row.files[0]?.name !== 'sheet.webp'))) throw new Error('公开素材文件列表无效')
  for (const f of row.files) {
    if (!f || typeof f.name !== 'string' || !SHEET_NAME.test(f.name) || names.has(f.name) ||
        typeof f.path !== 'string' || !f.path.startsWith('/') || f.path.startsWith('//') ||
        typeof f.sha256 !== 'string' || !SHA.test(f.sha256) || !int(f.bytes, 1, 8 * MIB)) throw new Error('公开素材文件信息无效')
    names.add(f.name)
    bytes += f.bytes
  }
  if (bytes > 16 * MIB) throw new Error('公开素材包过大')
  return row
}

async function readBounded(response: Response, max: number) {
  if (!response.body || Number(response.headers.get('Content-Length')) > max) {
    await response.body?.cancel()
    throw new Error('素材文件超过大小限制')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > max) { await reader.cancel(); throw new Error('素材文件超过大小限制') }
      chunks.push(Buffer.from(next.value))
    }
    return Buffer.concat(chunks, bytes)
  } finally { reader.releaseLock() }
}

export function createPublicAssets(origin: string, request: typeof fetch = (...args) => fetch(...args)) {
  async function api(path: string, options: RequestInit = {}) {
    const response = await request(origin + path, {
      ...options, cache: 'no-store', redirect: 'error', credentials: 'omit',
      signal: AbortSignal.timeout(options.method ? 90_000 : 8_000),
      headers: { 'x-request-timestamp': String(Date.now()), ...options.headers },
    })
    const data = JSON.parse((await readBounded(response, 256 * 1024)).toString()) as { success?: boolean; data?: unknown; message?: string }
    if (!response.ok || data.success !== true) {
      throw Object.assign(new Error(response.status === 404 && path === '/api/upload'
        ? '当前后端尚未支持公开素材上传。' : typeof data.message === 'string' ? data.message.slice(0, 200) : '无法连接公开素材库。'),
      { status: response.status })
    }
    return data.data
  }

  return {
    async list(kind: AssetKind, before?: string) {
      if (before !== undefined && !ID.test(before)) throw new Error('列表页码无效')
      const data = await api('/api/pets/assets?kind=' + kind + (before ? '&before=' + before : '')) as { items?: unknown; next?: unknown } | undefined
      if (!Array.isArray(data?.items) || data.items.length > 24 || !data.items.every((item) => summary(item, kind)) ||
          (data.next !== undefined && (typeof data.next !== 'string' || !ID.test(data.next)))) throw new Error('公开素材列表无效')
      return { items: data.items as PublicSummary[], next: data.next as string | undefined }
    },
    async roleThumbnail(id: string) {
      if (!ID.test(id)) throw new Error('素材 ID 无效')
      const response = await request(origin + '/api/pets/assets/' + id + '/thumbnail', {
        redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8_000),
        headers: { 'x-request-timestamp': String(Date.now()) },
      })
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'image/webp') {
        await response.body?.cancel()
        return undefined
      }
      const bytes = await readBounded(response, 64 * 1024)
      if (bytes.subarray(0, 4).toString() !== 'RIFF' || bytes.subarray(8, 12).toString() !== 'WEBP') return undefined
      return 'data:image/webp;base64,' + bytes.toString('base64')
    },
    async manifest(id: string, kind: AssetKind) {
      if (!ID.test(id)) throw new Error('素材 ID 无效')
      const result = detail(await api('/api/pets/assets/' + id))
      if (result.kind !== kind || result.id !== id) throw new Error('公开素材记录不匹配')
      return result
    },
    async publish(token: string, metadata: { kind: AssetKind }, parts: Map<string, Buffer>) {
      // An older /api/upload would interpret the first file as an ordinary upload.
      // Probe the catalog before sending any bytes to avoid uploading to an old backend.
      await this.list(metadata.kind)
      const body = new FormData()
      body.append('metadata', JSON.stringify(metadata))
      for (const [name, bytes] of parts) body.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/webp' }), name)
      const result = detail(await api('/api/upload', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'x-pets-public-asset': '1' }, body,
      }))
      if (result.kind !== metadata.kind) throw new Error('服务器返回了不同类型的素材')
      return result
    },
    async download(entry: PublicDetail, cached?: ReadonlyMap<string, Buffer>) {
      const data = new Map<string, Buffer>()
      for (const file of entry.files) {
        const url = new URL(file.path, origin)
        const name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
        if (url.origin !== origin || url.username || url.password || url.search || url.hash ||
            !new RegExp('^pet-community-' + entry.id + '-[0-9]{1,2}\\.webp$').test(name)) throw new Error('素材下载地址无效')
        const existing = cached?.get(file.name)
        if (existing?.length === file.bytes && createHash('sha256').update(existing).digest('hex') === file.sha256) {
          data.set(file.name, existing)
          continue
        }
        const res = await request(url, { cache: 'no-store', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25_000) })
        if (!res.ok) throw new Error('素材下载失败或已下架')
        const bytes = await readBounded(res, file.bytes)
        if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
          throw new Error('素材下载不完整或校验不通过')
        }
        data.set(file.name, bytes)
      }
      return data
    },
  }
}

export function publicActionLocalId(id: string) {
  if (!ID.test(id)) throw new Error('动作 ID 无效')
  const hex = createHash('sha256').update('public-action:' + id).digest('hex')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-')
}
