import { reusableActionBytes } from './public-action-cache'
import { actionRoleMatch, matchesActionFrames } from './action-compatibility'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectActionSheet, type LocalActionVisual } from './local-actions'
import { type createPublicAssets, type PublicSummary } from './public-assets'
import { ROLE_ID } from './roles'

type PublicSource = Pick<ReturnType<typeof createPublicAssets>, 'list' | 'manifest' | 'download'>
type Scope = { id: string; frameWidth: number; frameHeight: number }
type Cached = PublicSummary & { kind: 'action'; frameCount: number; frameMs: number; bytes: number; sha256: string; blob?: string }
type Index = { items: Cached[]; available?: string[] }
const ID = /^[a-f0-9]{24}$/
const MiB = 1024 * 1024
const MAX_ROLE_BYTES = 128 * MiB
const MAX_PAGES = 100
const isInt = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && min <= n && n <= max
const validSummary = (r: PublicSummary | undefined, role: Scope) => r?.kind === 'action' && typeof r.id === 'string' &&
  ID.test(r.id) && actionRoleMatch(r.roleId, role.id) === 'match' &&
  matchesActionFrames(r, { id: role.id, cellWidth: role.frameWidth, cellHeight: role.frameHeight }) &&
  typeof r.name === 'string' && r.name.length > 0 && r.name.length <= 30
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export class RandomPublicActions {
  private readonly damaged = new Set<string>()

  constructor(private readonly root: string, private readonly source: PublicSource) {}

  private directory(role: Scope) {
    if (!ROLE_ID.test(role.id)) throw new Error('无效角色')
    return join(this.root, role.id)
  }

  private async index(role: Scope): Promise<Index> {
    try {
      const dir = this.directory(role)
      const file = join(dir, 'index.json')
      const s = await lstat(file)
      if (!(await lstat(dir)).isDirectory() || !s.isFile() || s.size > 1024 * 1024) return { items: [] }
      const data = JSON.parse(await readFile(file,'utf8')) as Partial<Index> | null
      return { items: Array.isArray(data?.items) ? data.items.filter((r) => validSummary(r, role) &&
        isInt(r.bytes, 1, 8 * MiB) && typeof r.sha256 === 'string' && /^[a-f0-9]{64}$/.test(r.sha256) &&
        (r.blob === undefined || r.blob === r.id + '-' + r.sha256 + '.webp')) : [],
        ...(Array.isArray(data?.available) && { available: data.available.filter((id) => typeof id === 'string' && ID.test(id)) }) }
    } catch { return { items: [] } }
  }

  async choices(role: Scope) {
    const { items, available } = await this.index(role)
    const entries = items.filter((row) => !this.damaged.has(role.id + ':' + row.id))
      .map(({id,name}) => ({id,name}))
    return { entries, ids: entries.map(({id}) => id), available: available ? new Set(available) : undefined }
  }

  private async bytes(role: Scope, row: Cached) {
    const file = join(this.directory(role), row.blob ?? row.id + '.webp')
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size !== row.bytes) throw new Error('缓存素材不可用')
    const bytes = await readFile(file)
    if (digest(bytes) !== row.sha256 ||
        inspectActionSheet(bytes, role.frameWidth, role.frameHeight) !== row.frameCount) throw new Error('缓存素材校验失败')
    return bytes
  }

  async readCachedBytes(role: Scope, assetId: string, file: { bytes: number; sha256: string }) {
    const row = (await this.index(role)).items.find((item) =>
      item.id === assetId && item.bytes === file.bytes && item.sha256 === file.sha256)
    return row && this.bytes(role, row).catch(() => undefined)
  }

  async load(role: Scope, assetId: string): Promise<LocalActionVisual | undefined> {
    const row = (await this.index(role)).items.find((item) => item.id === assetId)
    if (!row) return
    const { id, roleId, name, frameWidth, frameHeight, frameCount, frameMs } = row
    const bytes = await this.bytes(role, row).catch(() => undefined)
    if (!bytes) {
      if (this.damaged.size >= 2048) this.damaged.clear()
      this.damaged.add(role.id + ':' + assetId)
      return
    }
    return { id: 'public:' + id, roleId, name, frameWidth, frameHeight, frameCount, frameMs,
      publicAssetId: id, sourceRoleId: roleId, imageUrl: 'data:image/webp;base64,' + bytes.toString('base64') }
  }

  async refresh(role: Scope, stillCurrent: () => boolean, readManual?: (assetId: string) => Promise<Buffer | undefined>) {
    const catalog = new Map<string, PublicSummary>()
    const seen = new Set<string>()
    let before: string | undefined
    do {
      if (!stillCurrent() || seen.size >= MAX_PAGES) return
      const { items, next } = await this.source.list('action', before)
      if (next && seen.has(next)) return
      for (const item of items) if (validSummary(item, role)) catalog.set(item.id, item)
      if (next) seen.add(next)
      before = next
    } while (before)
    if (!stillCurrent()) return
    const dir = this.directory(role)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(dir)).isDirectory()) return
    const old = new Map((await this.index(role)).items.map((item) => [item.id, item]))
    const cached: Cached[] = []
    let total = 0
    for (const [id, row] of catalog) {
      if (!stillCurrent()) return
      let entry = old.get(id)
      const state = entry && await lstat(join(dir,entry.blob ?? id + '.webp')).catch(() => undefined)
      const key = role.id + ':' + id
      const usable = entry && state?.isFile() && state.size === entry.bytes && !this.damaged.has(key)
      if (!usable || entry?.frameCount !== row.frameCount || (row.version && row.version !== entry?.version)) {
        try {
          const manifest = await this.source.manifest(id, 'action')
          if (!stillCurrent()) return
          const file = manifest.files[0]
          if (!validSummary(manifest,role) || manifest.id !== id || !file || total + file.bytes > MAX_ROLE_BYTES) throw new Error('缓存素材不可用')
          const localBytes = usable && entry && entry.sha256 === file.sha256 && entry.bytes === file.bytes
            ? await this.bytes(role,entry).catch(() => undefined) : undefined
          const sharedBytes = !localBytes && readManual
            ? await reusableActionBytes(file, () => readManual(id)) : undefined
          if (!stillCurrent()) return
          const bytes = localBytes ?? sharedBytes ?? (await this.source.download(manifest)).get('sheet.webp')
          if (!stillCurrent()) return
          if (!bytes || bytes.length !== file.bytes || digest(bytes) !== file.sha256 ||
              inspectActionSheet(bytes,role.frameWidth,role.frameHeight) !== manifest.frameCount) throw new Error('缓存素材未通过校验')
          const blob = localBytes && entry ? entry.blob : id + '-' + file.sha256 + '.webp'
          if (!localBytes) await this.replace(dir,blob!,bytes)
          entry = { ...manifest, kind:'action', frameCount:manifest.frameCount!, frameMs:manifest.frameMs!,
            bytes:file.bytes, sha256:file.sha256, blob }
          this.damaged.delete(key)
        } catch {
          // A bad or unavailable new version must not invalidate a known-good
          // offline copy, even when its geometry or playback timing differs.
          if (!usable) continue
          if (entry && !await this.bytes(role,entry).catch(() => undefined)) continue
        }
      } else if (entry && !row.version) {
        entry = { ...entry, name:row.name, frameMs:row.frameMs! }
      }
      if (!entry || total + entry.bytes > MAX_ROLE_BYTES) continue
      total += entry.bytes
      const { name, frameCount, frameMs, bytes, sha256, version, blob } = entry
      cached.push({ id, kind:'action', roleId:role.id, name, frameWidth:role.frameWidth, frameHeight:role.frameHeight,
        frameCount, frameMs, bytes, sha256, version, blob })
    }
    if (!stillCurrent()) return
    await this.replace(dir, 'index.json', JSON.stringify({ items: cached, available: [...catalog.keys()] }))
    const keep = new Set(cached.map((item) => item.blob ?? item.id + '.webp'))
    for (const file of await readdir(dir)) {
      if (/^[a-f0-9]{24}(?:-[a-f0-9]{64})?\.webp$/.test(file) && !keep.has(file)) await rm(join(dir,file), { force: true }).catch(() => {})
    }
  }

  private async replace(dir: string, name: string, content: Buffer | string) {
    const tmp = join(dir,'.pending-' + randomUUID())
    try { await writeFile(tmp, content, { flag: 'wx', mode: 0o600 }); await rename(tmp,join(dir,name)) }
    finally { await rm(tmp,{ force: true }).catch(() => {}) }
  }
}
