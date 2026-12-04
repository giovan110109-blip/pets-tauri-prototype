import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BUILTIN_ROLE_IDS, DEFAULT_ROLE, ROLE_ID, SHEET_NAME, parseRole, resolveAccountRole, resolveRole, type RoleVisual } from './roles'
type Account = { id: string; roleId?: string | null }
type ListedRole = { id: string; displayName: string; imported: boolean; selected: boolean; publicCache?: boolean; cacheBytes?: number; cacheRemovable?: boolean }
const PUBLIC_ROLE = /^public-[a-f0-9]{32}$/
const PUBLIC_ID = /^[a-f0-9]{24}$/
const VERSION = /^[a-f0-9]{64}$/
const CACHE_MARKER = '.public-cache.json'
type CacheIdentity = { id: string; version?: string; downloaded?: boolean }
const MIB = 1024 * 1024
const MAX_SHEET = 8 * MIB
const MAX_ROLE = 16 * MIB
const MAX_PIXELS = 4096 * 4096
const MAX_TOTAL_PIXELS = MAX_PIXELS * 2
type Asset = { bytes: Buffer; width: number; height: number }
function readRegular(file: string, limit: number) {
  const before = lstatSync(file)
  if (!before.isFile() || before.size > limit) throw new Error('不是普通文件或大小超限')
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit || stat.dev !== before.dev || stat.ino !== before.ino) throw new Error('文件已换或大小超限')
    const data = Buffer.alloc(stat.size)
    for (let offset = 0; offset < data.length;) {
      const count = readSync(fd, data, offset, data.length - offset, offset)
      if (!count) throw new Error('文件读取不完整')
      offset += count
    }
    if (fstatSync(fd).size !== data.length) throw new Error('文件在读取时发生变化')
    return data
  } finally { closeSync(fd) }
}
// Inspect RIFF structure and actual image header, not the declared grid in pet.json.
export function readWebpDimensions(bytes: Buffer): { width: number; height: number } {
  const tag = (i: number) => bytes.toString('latin1', i, i + 4)
  const invalid = () => new Error('不是有效的静态 WebP，或素材损坏')
  if (bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid()
  let canvas: { width: number; height: number } | undefined
  let frame: { width: number; height: number } | undefined
  for (let i = 12; i < bytes.length;) {
    if (i + 8 > bytes.length) throw invalid()
    const size = bytes.readUInt32LE(i + 4), start = i + 8, end = start + size + (size & 1)
    if (end > bytes.length) throw invalid()
    const type = tag(i)
    if (type === 'ANIM' || type === 'ANMF') throw invalid()
    if (type === 'VP8X') {
      if (i !== 12 || size !== 10 || bytes[start] & 2) throw invalid()
      canvas = { width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1 }
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (frame) throw invalid()
      if (type === 'VP8 ') {
        if (size <= 10 || bytes[start] & 1 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a) throw invalid()
        frame = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff }
      } else {
        if (size <= 5 || bytes[start] !== 0x2f) throw invalid()
        const bits = bytes.readUInt32LE(start + 1)
        if (bits >>> 29) throw invalid()
        frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
      }
    }
    i = end
  }
  if (!frame || !frame.width || !frame.height || frame.width > 8192 || frame.height > 8192 ||
      frame.width * frame.height > MAX_PIXELS || (canvas && (canvas.width !== frame.width || canvas.height !== frame.height))) throw invalid()
  return frame
}
function readPackage(dir: string, expected?: string) {
  if (!lstatSync(dir).isDirectory()) throw new Error('请选择普通角色文件夹')
  let raw: unknown
  try { raw = JSON.parse(readRegular(join(dir,'pet.json'), 64 * 1024).toString('utf8')) }
  catch { throw new Error('pet.json 缺失、过大或不是有效 JSON') }
  const role = parseRole(raw, true)
  if (expected && role.id !== expected) throw new Error('角色 ID 与目录不一致')
  const assets = new Map<string, Asset>()
  let size = 0, pixels = 0
  for (const [key, motion] of Object.entries(role.motions ?? {})) {
    let asset = assets.get(motion.sheet)
    if (!asset) {
      try {
        const bytes = readRegular(join(dir,motion.sheet), MAX_SHEET)
        asset = { bytes, ...readWebpDimensions(bytes) }
      } catch { throw new Error('图集丢失、损坏或超出限制：' + motion.sheet) }
      size += asset.bytes.length
      pixels += asset.width * asset.height
      if (size > MAX_ROLE || pixels > MAX_TOTAL_PIXELS) throw new Error('角色图集占用过大')
      assets.set(motion.sheet, asset)
    }
    const w = role.cellWidth!, h = role.cellHeight!
    if (asset.width % w || asset.height % h || (motion.row + 1) * h > asset.height ||
        motion.frames.some((frame) => (frame + 1) * w > asset!.width)) throw new Error('动作帧超出图集范围：' + key)
  }
  return { role, assets }
}
function withAssets(role: RoleVisual, assets: Map<string, Asset>): RoleVisual {
  return { ...role, assetUrls: Object.fromEntries([...assets].map(([name, asset]) => [name, 'data:image/webp;base64,' + asset.bytes.toString('base64')])) }
}
export class RoleLibrary {
  private readonly dir: string
  private readonly prefs: string
  private selections: Record<string, string> = Object.create(null)
  constructor(private readonly userData: string, private readonly root: string) {
    this.dir = join(userData,'imported-roles')
    this.prefs = join(userData,'role-selections.json')
    try {
      const saved = JSON.parse(readRegular(this.prefs, 256 * 1024).toString('utf8')) as Record<string, unknown>
      for (const [k,v] of Object.entries(saved)) if (/^(guest|account-[0-9a-f]{64})$/.test(k) && typeof v === 'string' && ROLE_ID.test(v)) this.selections[k] = v
    } catch { /* no saved preference */ }
  }
  private key(account?: Account) {
    return account ? 'account-' + createHash('sha256').update(account.id).digest('hex') : 'guest'
  }
  current(account?: Account): RoleVisual {
    const id = this.selections[this.key(account)]
    if (id) { try { return this.candidate(id) } catch { /* missing local role */ } }
    return this.fallback(account)
  }
  fallback(account?: Account): RoleVisual {
    return resolveAccountRole(this.root, account)
  }
  list(account?: Account, selected = this.current(account).id): ListedRole[] {
    const result: ListedRole[] = []
    for (const id of BUILTIN_ROLE_IDS) {
      const role = resolveRole(this.root,id)
      if (role.id === id) result.push({ id, displayName: role.displayName, imported:false, selected:id === selected })
    }
    let ids: string[] = []
    try { ids = readdirSync(this.dir).sort() } catch { /* newly installed */ }
    for (const id of ids) {
      if (!ROLE_ID.test(id) || BUILTIN_ROLE_IDS.includes(id)) continue
      // The registered role's preview/selection performs full image validation.
      try {
        const folder = join(this.dir,id)
        if (!lstatSync(folder).isDirectory()) continue
        const role = parseRole(JSON.parse(readRegular(join(folder,'pet.json'),64*1024).toString('utf8')),true)
        if (role.id === id) {
          const publicCache = PUBLIC_ROLE.test(id)
          const cacheBytes = publicCache ? [...new Set(Object.values(role.motions ?? {}).map(motion => motion.sheet)), 'pet.json']
            .reduce((total, name) => {
              try { const stat = lstatSync(join(folder,name)); return total + (stat.isFile() ? stat.size : 0) }
              catch { return total }
            }, 0) : undefined
          result.push({ id, displayName:role.displayName, imported:true, selected:id === selected, publicCache, cacheBytes, cacheRemovable:publicCache && this.publicIdentity(folder)?.downloaded === true })
        }
      } catch { /* invalid imported metadata */ }
    }
    return result
  }
  candidate(id: string): RoleVisual {
    if (typeof id !== 'string' || !ROLE_ID.test(id)) throw new Error('角色 ID 无效')
    if (BUILTIN_ROLE_IDS.includes(id)) {
      const role = resolveRole(this.root,id)
      if (role.id !== id) throw new Error('内置角色素材不可用')
      return role
    }
    let pkg: ReturnType<typeof readPackage>
    try { pkg = readPackage(join(this.dir,id),id) }
    catch (error) { if (!existsSync(join(this.dir,id))) throw new Error('找不到此角色'); throw error }
    return withAssets(pkg.role,pkg.assets)
  }
  select(id: string, account?: Account, verified?: RoleVisual): RoleVisual {
    const role = verified?.id === id ? verified : this.candidate(id)
    const key = this.key(account)
    this.saveSelections({ ...this.selections, [key]: id })
    return role
  }
  private saveSelections(next: Record<string,string>) {
    const tmp = join(this.userData,'.role-selections-' + randomUUID())
    try {
      mkdirSync(this.userData,{recursive:true})
      writeFileSync(tmp,JSON.stringify(next),{flag:'wx',mode:0o600})
      renameSync(tmp,this.prefs)
      this.selections = next
    } finally { rmSync(tmp,{force:true}) }
  }
  removeLocal(id: string, protectedIds: readonly string[]) {
    if (typeof id !== 'string' || !ROLE_ID.test(id)) throw new Error('角色 ID 无效。')
    if (BUILTIN_ROLE_IDS.includes(id)) throw new Error('内置角色不能移除。')
    if (protectedIds.includes(id)) throw new Error('该角色正在使用，请先切换。')
    const destination = join(this.dir,id)
    try {
      if (!lstatSync(this.dir).isDirectory() || !lstatSync(destination).isDirectory()) throw new Error('角色库目录无效。')
      const role = parseRole(JSON.parse(readRegular(join(destination,'pet.json'),64*1024).toString('utf8')),true)
      if (role.id !== id) throw new Error('角色 ID 与目录不一致。')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('找不到该角色的本机素材。')
      throw error
    }
    // Move out of the library before updating selections. A failed preference
    // write can restore the whole directory without partially deleting assets.
    const staged = mkdtempSync(join(this.dir,'.removed-'))
    const moved = join(staged,'role')
    const next = Object.fromEntries(Object.entries(this.selections).filter(([,value])=>value !== id))
    try { renameSync(destination,moved) }
    catch (error) { rmSync(staged,{force:true,recursive:true}); throw error }
    try {
      if (Object.keys(next).length !== Object.keys(this.selections).length) this.saveSelections(next)
    } catch {
      try { renameSync(moved,destination) } catch { throw new Error('未能保存设置，本机角色的素材保留在角色库中。') }
      rmSync(staged,{force:true,recursive:true})
      throw new Error('未能清理角色设置，角色未移除。')
    }
    try { rmSync(staged,{force:true,recursive:true,maxRetries:2}); return { cleanupPending:false } }
    catch { return { cleanupPending:true } }
  }

  async readForPublish(source: string, verify: (visual: RoleVisual) => Promise<boolean>) {
    const { role, assets } = readPackage(source)
    if (!await verify(withAssets(role, assets))) throw new Error('角色图集无法解码')
    return { manifest: role, parts: new Map([...assets].map(([name, asset]) => [name, asset.bytes])) }
  }

  private publicIdentity(directory: string): CacheIdentity | undefined {
    try {
      const marker = JSON.parse(readRegular(join(directory, CACHE_MARKER),1024).toString('utf8')) as Partial<CacheIdentity>
      if (typeof marker.id === 'string' && PUBLIC_ID.test(marker.id) &&
          (marker.version === undefined || (typeof marker.version === 'string' && VERSION.test(marker.version)))) {
        return { id: marker.id, version: marker.version, downloaded:marker.downloaded === true }
      }
    } catch { /* legacy cache or invalid marker */ }
  }

  publicStatus(roleId: string, asset: CacheIdentity): 'missing' | 'offline' | 'outdated' {
    if (!PUBLIC_ROLE.test(roleId) || !PUBLIC_ID.test(asset.id)) return 'missing'
    try {
      const dir = join(this.dir, roleId)
      if (!lstatSync(this.dir).isDirectory() || !lstatSync(dir).isDirectory()) return 'missing'
      const meta = parseRole(JSON.parse(readRegular(join(dir,'pet.json'),64*1024).toString('utf8')),true)
      if (meta.id !== roleId || Object.values(meta.motions ?? {}).some(({ sheet }) => !lstatSync(join(dir,sheet)).isFile())) return 'missing'
      const installed = this.publicIdentity(dir)
      if (installed && installed.id !== asset.id) return 'missing'
      return asset.version && installed?.version !== asset.version ? 'outdated' : 'offline'
    } catch { return 'missing' }
  }

  readCachedPublicFiles(roleId: string, assetId: string): Map<string, Buffer> {
    if (!PUBLIC_ROLE.test(roleId) || !PUBLIC_ID.test(assetId)) return new Map()
    try {
      const dir = join(this.dir, roleId)
      if (!lstatSync(this.dir).isDirectory()) return new Map()
      const identity = this.publicIdentity(dir)
      if (identity && identity.id !== assetId) return new Map()
      const { assets } = readPackage(dir,roleId)
      return new Map([...assets].map(([name, data]) => [name, data.bytes]))
    } catch { return new Map() }
  }

  async installPublic(manifest: unknown, files: Map<string, Buffer>, verify: (visual: RoleVisual) => Promise<boolean>, identity?: CacheIdentity) {
    const role = parseRole(manifest, true)
    if (!PUBLIC_ROLE.test(role.id)) throw new Error('公开角色 ID 无效')
    mkdirSync(this.dir, { recursive: true })
    if (!lstatSync(this.dir).isDirectory()) throw new Error('角色库目录无效')
    const dest = join(this.dir, role.id)
    const tmp = mkdtempSync(join(this.dir, '.public-'))
    try {
      writeFileSync(join(tmp, 'pet.json'), JSON.stringify(role), { flag: 'wx' })
      for (const [key, bytes] of files) {
        if (!SHEET_NAME.test(key)) throw new Error('公开图集文件名无效')
        writeFileSync(join(tmp, key), bytes, { flag: 'wx' })
      }
      const checked = readPackage(tmp, role.id)
      if (checked.assets.size !== files.size) throw new Error('公开角色包含多余文件')
      if (identity && (!PUBLIC_ID.test(identity.id) || (identity.version !== undefined && !VERSION.test(identity.version)))) {
        throw new Error('公开角色版本无效')
      }
      const existed = existsSync(dest)
      const installed = existed ? this.publicIdentity(dest) : undefined
      if (identity) writeFileSync(join(tmp,CACHE_MARKER),JSON.stringify({
        id:identity.id, version:identity.version,
        downloaded:identity.downloaded === true && (!existed || installed?.downloaded === true),
      }),{ flag:'wx' })
      if (existed && !(identity && installed?.id === identity.id && installed.downloaded === true && lstatSync(dest).isDirectory())) {
        // Pre-marker caches and locally imported objects can share a reserved-looking ID.
        // Adopt a legacy cache only after proving the referenced sheets are identical.
        const local = readPackage(dest, role.id)
        const same = local.assets.size === checked.assets.size &&
          [...checked.assets].every(([key,a]) => local.assets.get(key)?.bytes.equals(a.bytes))
        if (!same || (installed && identity && installed.id !== identity.id) ||
            (!identity && JSON.stringify(local.role) !== JSON.stringify(checked.role))) {
          throw new Error('本机已有同 ID 的不同角色，旧素材已保留')
        }
        if (!identity) return role.id
      }
      if (!await verify(withAssets(role, checked.assets))) throw new Error('公开角色图集无法解码')
      const previous = existed ? mkdtempSync(join(this.dir,'.public-previous-')) : undefined
      try {
        if (previous) renameSync(dest, join(previous,'role'))
        try { renameSync(tmp, dest) }
        catch (error) {
          if (previous) renameSync(join(previous,'role'),dest)
          throw error
        }
        if (previous) { try { rmSync(previous,{recursive:true,force:true}) } catch { /* replacement is valid; retain old directory */ } }
      } catch (error) {
        // If restoring a directory fails (e.g. volume ejected), keep the staged
        // previous package rather than risking the user's last offline copy.
        throw error
      }
      return role.id
    } finally { rmSync(tmp,{recursive:true,force:true}) }
  }

  async importFolder(source: string, verify: (visual: RoleVisual) => Promise<boolean>, authorized = () => true): Promise<string> {
    const { role, assets } = readPackage(source)
    if (BUILTIN_ROLE_IDS.includes(role.id)) throw new Error('角色 ID 已被内置角色使用：' + role.id)
    if (PUBLIC_ROLE.test(role.id)) throw new Error('本机导入不能使用公开角色 ID')
    mkdirSync(this.dir,{recursive:true})
    if (!lstatSync(this.dir).isDirectory()) throw new Error('角色库目录无效')
    const dest = join(this.dir,role.id)
    const assertAvailable = () => {
      try { lstatSync(dest) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      throw new Error('角色 ID 已存在：' + role.id)
    }
    assertAvailable()
    if (!await verify(withAssets(role,assets))) throw new Error('角色图集无法解码')
    if (!authorized()) throw new Error('角色导入授权已失效。')
    assertAvailable()
    const staging = mkdtempSync(join(this.dir,'.import-'))
    try {
      writeFileSync(join(staging,'pet.json'),JSON.stringify(role),{flag:'wx'})
      for (const [name,asset] of assets) writeFileSync(join(staging,name),asset.bytes,{flag:'wx'})
      renameSync(staging,dest)
    } finally { rmSync(staging,{recursive:true,force:true}) }
    return role.id
  }
}
