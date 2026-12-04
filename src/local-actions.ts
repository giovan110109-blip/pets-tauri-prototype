import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { publicActionLocalId } from './public-assets'

export type LocalActionRole = { id: string; frameWidth: number; frameHeight: number }
export type LocalActionSummary = { id: string; roleId: string; name: string; frameWidth: number; frameHeight: number; frameCount: number; frameMs: number; publicAssetId?: string; sourceRoleId?: string; cacheVersion?: string; cacheBytes?: number; cacheDownloaded?: true }
export type LocalActionVisual = LocalActionSummary & { imageUrl: string }
export type LocalActionDraft = Omit<LocalActionVisual, 'name'|'id'|'publicAssetId'> & { draftId: string }
const SIZE_LIMIT = 8 * 1024 * 1024
const MAX_ACTIONS_PER_ROLE = 24
const ROLE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/
const ACTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function checkRole(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !ROLE_ID.test(id) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) throw new Error('角色 ID 无效')
}
const frameSize = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 1024
const frameInterval = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 40 && n <= 1000
function actionName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 24 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('请输入 1–24 个字符的动作名称')
  return value.trim()
}
const dataUrl = (bytes: Buffer) => 'data:image/webp;base64,' + bytes.toString('base64')

async function readRegular(file: string, limit: number) {
  const before = await lstat(file)
  if (!before.isFile() || before.size > limit) throw new Error('文件格式不正确或大小超出限制')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limit || stat.dev !== before.dev || stat.ino !== before.ino) throw new Error('文件已变化或大小超出限制')
    const bytes = Buffer.alloc(stat.size)
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error('文件读取不完整')
      offset += bytesRead
    }
    if ((await handle.stat()).size !== bytes.length) throw new Error('文件在读取时发生变化')
    return bytes
  } finally { await handle.close() }
}

export function inspectActionSheet(bytes: Buffer, frameWidth: number, frameHeight: number) {
  const invalid = () => new Error('不是有效的静态 WebP，或文件已损坏')
  const tag = (i: number) => bytes.toString('latin1', i, i + 4)
  if (bytes.length > SIZE_LIMIT || bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid()
  let width = 0, height = 0, canvasWidth = 0, canvasHeight = 0, extended = false
  let declaresAlpha = false, alphaChunk = false, lossless = false, losslessAlpha = false
  for (let i = 12; i < bytes.length;) {
    if (i + 8 > bytes.length) throw invalid()
    const size = bytes.readUInt32LE(i + 4), start = i + 8, end = start + size + (size & 1)
    if (end > bytes.length) throw invalid()
    switch (tag(i)) {
      case 'ANMF': case 'ANIM': throw new Error('请选择静态 WebP 图集，而不是动态 WebP')
      case 'VP8X':
        if (i !== 12 || size !== 10 || (bytes[start] & 0xc1) || bytes.readUIntBE(start+1,3)) throw invalid()
        if (bytes[start] & 2) throw new Error('请选择静态 WebP 图集，而不是动态 WebP')
        extended = true
        declaresAlpha = Boolean(bytes[start] & 16)
        canvasWidth = bytes.readUIntLE(start + 4, 3) + 1
        canvasHeight = bytes.readUIntLE(start + 7, 3) + 1
        break
      case 'ALPH':
        if (width || alphaChunk || !declaresAlpha || size < 2 || (bytes[start] & 0xc0) || (bytes[start] & 3) > 1) throw invalid()
        alphaChunk = true
        break
      case 'VP8 ':
        if (width || size <= 10 || bytes[start] & 1 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a) throw invalid()
        width = bytes.readUInt16LE(start + 6) & 0x3fff
        height = bytes.readUInt16LE(start + 8) & 0x3fff
        break
      case 'VP8L': {
        if (width || alphaChunk || size <= 5 || bytes[start] !== 0x2f) throw invalid()
        const bits = bytes.readUInt32LE(start+1)
        if (bits >>> 29) throw invalid()
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
        lossless = true
        losslessAlpha = Boolean(bits & (1 << 28))
        break
      }
    }
    i = end
  }
  if (!width || !height || (extended && (width !== canvasWidth || height !== canvasHeight))) throw invalid()
  if (!(lossless ? losslessAlpha : alphaChunk)) throw new Error('图集没有 Alpha 透明通道')
  if (!frameSize(frameWidth) || !frameSize(frameHeight) || height !== frameHeight || width % frameWidth !== 0) {
    throw new Error('图集尺寸 ' + width + '×' + height + ' 不匹配：每帧须为 ' + frameWidth + '×' + frameHeight + '，单行横排')
  }
  const frameCount = width / frameWidth
  if (frameCount > 60 || width * height > 12 * 1024 * 1024) throw new Error('图集超出 60 帧或像素总数限制')
  return frameCount
}

export class LocalActionLibrary {
  private readonly dir: string
  private pending?: { draftId: string; expires: number; roleId: string; frameWidth: number; frameHeight: number; frameCount: number; bytes: Buffer }
  private saveQueue: Promise<unknown> = Promise.resolve()
  constructor(userData: string, private readonly owner: () => string | undefined = () => undefined) { this.dir = join(userData, 'local-actions') }

  async stage(role: LocalActionRole, filePath: string): Promise<LocalActionDraft> {
    this.pending = undefined
    checkRole(role.id)
    if (extname(filePath).toLowerCase() !== '.webp') throw new Error('请选择 .webp 格式的图集')
    let bytes: Buffer
    try { bytes = await readRegular(filePath, SIZE_LIMIT) } catch { throw new Error('无法读取图集，或文件超过 8 MB') }
    const frameCount = inspectActionSheet(bytes, role.frameWidth, role.frameHeight)
    const draft = { draftId: randomUUID(), roleId: role.id, frameWidth: role.frameWidth, frameHeight: role.frameHeight, frameCount }
    this.pending = { ...draft, bytes, expires: Date.now() + 60 * 60 * 1000 }
    return { ...draft, frameMs: 90, imageUrl: dataUrl(bytes) }
  }

  save(roleId: string, draftId: string, name: string, frameMs: number): Promise<LocalActionSummary> {
    checkRole(roleId)
    const result = this.saveQueue.then(() => this.persist(roleId, draftId, name, frameMs))
    this.saveQueue = result.catch(() => {})
    return result
  }

  publicDraft(roleId: string, draftId: string, candidateName: string, frameMs: number) {
    const draft = this.pending
    if (!draft || draft.draftId !== draftId || draft.roleId !== roleId || draft.expires < Date.now()) throw new Error('预览已过期，请重新选择图集')
    if (!frameInterval(frameMs)) throw new Error('每帧间隔须为 40–1000 毫秒')
    return { name: actionName(candidateName), frameWidth: draft.frameWidth, frameHeight: draft.frameHeight, frameMs, bytes: draft.bytes }
  }

  installPublic(action: LocalActionSummary, bytes: Buffer) {
    checkRole(action.roleId)
    if (action.sourceRoleId !== undefined && action.sourceRoleId !== action.roleId) throw new Error('该动作属于其他角色')
    if (!ACTION_ID.test(action.id) || !frameInterval(action.frameMs) ||
        inspectActionSheet(bytes, action.frameWidth, action.frameHeight) !== action.frameCount) {
      throw new Error('公开动作帧数或配置不一致')
    }
    const result = this.saveQueue.then(async () => {
      let cached: LocalActionVisual | undefined
      try { cached = await this.load(action.roleId, action.id) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const safe = { ...action, name: actionName(action.name) }
      if (cached) {
        if (!cached.cacheDownloaded) delete safe.cacheDownloaded
        const same = cached.imageUrl === dataUrl(bytes) && cached.name === safe.name && cached.frameMs === safe.frameMs
        const knownCache = safe.publicAssetId && safe.publicAssetId === cached.publicAssetId &&
          safe.id === publicActionLocalId(safe.publicAssetId) && cached.sourceRoleId === safe.roleId
        if (!same) {
          if (!knownCache || !safe.cacheVersion || (!cached.cacheDownloaded && cached.imageUrl !== dataUrl(bytes))) throw new Error('本机已有同 ID 的不同动作，未覆盖')
          return this.storeAction(safe, bytes, undefined, undefined, true)
        }
        if (safe.publicAssetId && (!cached.publicAssetId || (safe.sourceRoleId && !cached.sourceRoleId) ||
            (knownCache && safe.cacheVersion !== cached.cacheVersion))) {
          const actionDir = join(this.dir, safe.roleId, safe.id)
          const temp = join(actionDir, '.meta-' + randomUUID())
          try {
            await writeFile(temp, JSON.stringify(safe), { flag: 'wx', mode: 0o600 })
            await rename(temp, join(actionDir, 'action.json'))
          } finally { await rm(temp, {force: true}) }
        }
        return safe
      }
      return this.storeAction(safe, bytes)
    })
    this.saveQueue = result.catch(() => {})
    return result
  }

  clearPublicCache(roleId: string, assetId: string, expectedBytes: number, authorized: () => boolean) {
    checkRole(roleId)
    const id = publicActionLocalId(assetId)
    const result = this.saveQueue.then(async () => {
      const cached = await this.metadata(roleId,id)
      if (cached.publicAssetId !== assetId || cached.sourceRoleId !== roleId || !cached.cacheDownloaded ||
          !cached.cacheBytes || cached.cacheBytes !== expectedBytes) throw new Error('不是可清理的下载缓存，已保留本机素材')
      const dir = join(this.dir,roleId)
      const staged = await mkdtemp(join(dir,'.remove-cache-'))
      try {
        if (!authorized()) throw new Error('角色或账号已切换，未清理')
        await rename(join(dir,id), join(staged,'action'))
      } catch (error) {
        await rm(staged,{recursive:true,force:true}).catch(() => {})
        throw error
      }
      try { await rm(staged,{recursive:true,force:true}); return { cleanupPending:false } }
      catch { return { cleanupPending:true } }
    })
    this.saveQueue = result.catch(() => {})
    return result
  }

  linkPublicAsset(roleId: string, id: string, publicAssetId: string, authorized: () => boolean) {
    if (!/^[a-f0-9]{24}$/.test(publicAssetId)) throw new Error('公开动作 ID 无效')
    const result = this.saveQueue.then(async () => {
      if (!authorized()) throw new Error('账号或窗口已切换')
      const current = await this.metadata(roleId,id)
      if (current.publicAssetId && current.publicAssetId !== publicAssetId) throw new Error('本机动作已绑定另一个公开素材')
      const dir=join(this.dir, roleId,id)
      const path=join(dir,'action.json')
      const raw=JSON.parse((await readRegular(path,8192)).toString('utf8')) as {ownerId?: string}
      const updated={...current,publicAssetId,sourceRoleId:roleId}
      const tmp=join(dir,'.meta-'+randomUUID())
      try {
        await writeFile(tmp,JSON.stringify({...updated,...(raw.ownerId ? {ownerId:raw.ownerId} : {})}),{flag:'wx',mode:0o600})
        if (!authorized() || (raw.ownerId && raw.ownerId !== this.owner())) throw new Error('账号或窗口已切换')
        await rename(tmp,path)
      } finally { await rm(tmp,{force:true}) }
      return updated
    })
    this.saveQueue=result.catch(()=>{})
    return result
  }

  private async persist(roleId: string, draftId: string, candidateName: string, frameMs: number): Promise<LocalActionSummary> {
    const draft = this.pending
    if (!draft || draft.draftId !== draftId || draft.roleId !== roleId || draft.expires < Date.now()) throw new Error('预览已过期，请重新选择图集')
    const name = actionName(candidateName)
    if (!frameInterval(frameMs)) throw new Error('每帧间隔须为 40–1000 毫秒')
    const action = { id: randomUUID(), roleId, name, frameWidth: draft.frameWidth, frameHeight: draft.frameHeight, frameCount: draft.frameCount, frameMs }
    await this.storeAction(action, draft.bytes)
    if (this.pending === draft) this.pending = undefined
    return action
  }

  saveGenerated(role: LocalActionRole, name: string, frameMs: number, bytes: Buffer, ownerId: string, authorized: () => boolean) {
    checkRole(role.id)
    if (!/^[a-f0-9]{24}$/.test(ownerId) || !frameInterval(frameMs)) throw new Error('动作或账号无效')
    const frameCount = inspectActionSheet(bytes, role.frameWidth, role.frameHeight)
    const action: LocalActionSummary = { id: randomUUID(), roleId: role.id, name: actionName(name),
      frameWidth: role.frameWidth, frameHeight: role.frameHeight, frameMs, frameCount }
    const result = this.saveQueue.then(async () => {
      if (!authorized()) throw new Error('账号或窗口已切换，未保存。')
      return this.storeAction(action, bytes, ownerId, authorized)
    })
    this.saveQueue = result.catch(() => {})
    return result
  }

  private async storeAction(action: LocalActionSummary, bytes: Buffer, ownerId?: string, authorized?: () => boolean, replaceCache = false) {
    const roleDir = join(this.dir, action.roleId)
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(this.dir)).isDirectory()) throw new Error('动作目录不可用')
    await mkdir(roleDir, { recursive: true, mode: 0o700 })
    if (!(await lstat(roleDir)).isDirectory()) throw new Error('动作目录不可用')
    if (!replaceCache && (await readdir(roleDir)).filter((entry) => ACTION_ID.test(entry)).length >= MAX_ACTIONS_PER_ROLE) throw new Error('每个角色最多缓存 24 个自定义动作')
    const tmp = await mkdtemp(join(roleDir, '.import-'))
    try {
      await writeFile(join(tmp, 'sheet.webp'), bytes, { flag: 'wx', mode: 0o600 })
      await writeFile(join(tmp, 'action.json'), JSON.stringify({ ...action, ...(ownerId ? { ownerId } : {}) }), { flag: 'wx', mode: 0o600 })
      if (authorized && !authorized()) throw new Error('账号或窗口已切换，未保存。')
      const dest = join(roleDir, action.id)
      if (replaceCache) {
        const backup = await mkdtemp(join(roleDir, '.previous-cache-'))
        const previous = join(backup,'action')
        await rename(dest, previous)
        try { await rename(tmp, dest) }
        catch (error) { await rename(previous,dest); throw error }
        await rm(backup,{recursive:true,force:true}).catch(() => {})
      } else await rename(tmp, dest)
    } finally { await rm(tmp, { recursive: true, force: true }) }
    return action
  }

  private async metadata(roleId: string, id: string): Promise<LocalActionSummary> {
    checkRole(roleId)
    if (typeof id !== 'string' || !ACTION_ID.test(id)) throw new Error('动作 ID 无效')
    const roleDir = join(this.dir, roleId)
    const actionDir = join(roleDir,id)
    for (const dir of [this.dir, roleDir, actionDir]) if (!(await lstat(dir)).isDirectory()) throw new Error('动作目录不可用')
    const data: (Partial<LocalActionSummary> & { ownerId?: unknown }) | null = JSON.parse((await readRegular(join(actionDir,'action.json'),8192)).toString('utf8'))
    if (data && data.ownerId !== undefined && (typeof data.ownerId !== 'string' || data.ownerId !== this.owner()))
      throw new Error('这个本机动作不属于当前账号')
    if (!data || data.id !== id || data.roleId !== roleId || !frameSize(data.frameWidth) || !frameSize(data.frameHeight) ||
        !frameInterval(data.frameMs) || typeof data.frameCount !== 'number' || !Number.isInteger(data.frameCount) ||
        data.frameCount < 1 || data.frameCount > 60) throw new Error('动作配置损坏')
    if (data.sourceRoleId !== undefined && data.sourceRoleId !== roleId) throw new Error('该动作属于其他角色')
    return { id, roleId, name: actionName(data.name), frameWidth: data.frameWidth, frameHeight: data.frameHeight, frameCount: data.frameCount, frameMs: data.frameMs,
      ...(typeof data.publicAssetId === 'string' && /^[a-f0-9]{24}$/.test(data.publicAssetId) ? { publicAssetId: data.publicAssetId } : {}),
      ...(data.sourceRoleId === roleId ? { sourceRoleId: roleId } : {}),
      ...(typeof data.cacheVersion === 'string' && /^[a-f0-9]{64}$/.test(data.cacheVersion) ? { cacheVersion: data.cacheVersion } : {}),
      ...(typeof data.cacheBytes === 'number' && Number.isSafeInteger(data.cacheBytes) && data.cacheBytes > 0 &&
        data.cacheBytes <= SIZE_LIMIT ? { cacheBytes: data.cacheBytes } : {}),
      ...(data.cacheDownloaded === true ? { cacheDownloaded:true } : {}) }
  }

  async list(roleId: string): Promise<LocalActionSummary[]> {
    checkRole(roleId)
    const dir = join(this.dir,roleId)
    let entries: string[]
    try {
      if (!(await lstat(this.dir)).isDirectory() || !(await lstat(dir)).isDirectory()) return []
      entries = await readdir(dir)
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    const results = await Promise.all(entries.filter((entry) => ACTION_ID.test(entry)).slice(0,MAX_ACTIONS_PER_ROLE).map(async (id) => {
      try { return await this.metadata(roleId,id) } catch { return undefined }
    }))
    return results.filter((item): item is LocalActionSummary => item !== undefined).sort((a,b) => a.name.localeCompare(b.name,'zh-CN'))
  }

  async load(roleId: string, id: string): Promise<LocalActionVisual> {
    const action = await this.metadata(roleId,id)
    const bytes = await readRegular(join(this.dir,roleId,id,'sheet.webp'), SIZE_LIMIT)
    if (inspectActionSheet(bytes,action.frameWidth,action.frameHeight) !== action.frameCount) throw new Error('图集帧数与已保存配置不一致')
    return { ...action, imageUrl: dataUrl(bytes) }
  }
}
