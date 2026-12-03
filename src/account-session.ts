import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'

import { PRODUCTION_ORIGIN } from './backend-config'
export type Account = { id: string; username: string; nickname?: string; bio?: string; avatar?: string; roleId?: string | null; relationshipId?: string | null }
type Session = { token: string; account: Account }
const ID = /^[a-f0-9]{24}$/i
const TOKEN = /^[A-Za-z0-9_.~-]{16,1024}$/
export class AuthError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
function accountOf(value: unknown): Account | undefined {
  if (!value || typeof value !== 'object') return
  const a = value as Partial<Account>
  if (typeof a.id !== 'string' || !ID.test(a.id) || typeof a.username !== 'string' || !a.username ||
    (a.roleId != null && (typeof a.roleId !== 'string' || !/^[a-z0-9-]{1,50}$/.test(a.roleId)))) return
  return { id: a.id.toLowerCase(), username: a.username, nickname: typeof a.nickname === 'string' ? a.nickname : undefined,
    bio: typeof a.bio === 'string' && [...a.bio].length <= 120 ? a.bio : undefined,
    avatar: typeof a.avatar === 'string' && a.avatar.length <= 2048 ? a.avatar : undefined, roleId: a.roleId, relationshipId: typeof a.relationshipId === 'string' ? a.relationshipId : undefined }
}
async function request<T>(origin: string, path: 'login' | 'register' | 'session' | 'logout' | 'profile' | 'profile/avatar' | 'profile/password' | 'profile/bio', token?: string, body?: object, signal?: AbortSignal, image?: { bytes: Uint8Array<ArrayBuffer>; mime: string }): Promise<T> {
  const endpoint = image ? '/api/upload' : path === 'register' ? '/api/admin/register' :
    path === 'profile' || path === 'profile/password' ? '/api/admin/profile' : '/api/pets/auth/' + path
  const file = image ? new FormData() : undefined
  if (file && image) file.append('file', new Blob([image.bytes], { type: image.mime }), 'avatar')
  const response = await fetch(origin + endpoint, {
    method: path === 'session' ? 'GET' : path === 'profile' || path === 'profile/password' ? 'PUT' : 'POST',
    redirect: 'error', cache: 'no-store',
    headers: { 'x-request-timestamp': String(Date.now()), ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(file ? { 'x-pets-avatar': '1' } : body ? { 'Content-Type': 'application/json' } : {}),
      ...(path === 'register' ? { 'x-pets-registration': '1' } : {}) },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    ...(file ? { body: file } : body ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: T; message?: string } | null
  if (!response.ok || payload?.success !== true) throw new AuthError(response.status,
    typeof payload?.message === 'string' && payload.message ? payload.message.slice(0, 160) : '无法验证桌宠账号，请稍后重试。')
  return payload.data as T
}
export function createAccountSession(file: string, changed: () => void, origin = PRODUCTION_ORIGIN, profileChanged: () => void = changed) {
  let session: Session | undefined
  let scope = new AbortController()
  let verifying = false
  const secure = () => safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  try {
    if (secure()) {
      const raw = JSON.parse(safeStorage.decryptString(readFileSync(file))) as Partial<Session>
      const account = accountOf(raw.account)
      if (account && typeof raw.token === 'string' && TOKEN.test(raw.token)) session = { account, token: raw.token }
    }
  } catch { /* 损坏或系统无法读取会话时保持离线。 */ }
  function save() {
    try {
      // 先移除上一个账号的会话，即使本次安全存储不可用也不会在重启后回到旧账号。
      rmSync(file, { force: true })
      if (!session || !secure()) return
      mkdirSync(dirname(file), { recursive: true })
      const temp = file + '.tmp'
      try {
        writeFileSync(temp, safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600 })
        renameSync(temp, file)
      } finally { rmSync(temp, { force: true }) }
    } catch { console.warn('无法持久保存桌宠会话，本次操作仅影响当前运行。') }
  }
  function set(value: Session | undefined, metadataOnly = false) {
    scope.abort()
    scope = new AbortController()
    verifying = false
    session = value
    save()
    if (metadataOnly) profileChanged()
    else changed()
  }
  async function verify() {
    const value = session
    if (!value || verifying) return
    verifying = true
    const current = scope
    try {
      const result = await request<{ account: unknown }>(origin, 'session', value.token, undefined, current.signal)
      if (scope !== current) return
      const account = accountOf(result?.account)
      if (!account || account.id !== value.account.id) { set(undefined); return }
      if (JSON.stringify(account) !== JSON.stringify(value.account)) updateAccount(value, account)
    } catch (error) {
      if (scope === current && error instanceof AuthError && (error.status === 401 || error.status === 403)) set(undefined)
    } finally {
      if (scope === current) verifying = false
    }
  }
  function updateAccount(value: Session, account: Account) {
    const before = session?.account
    const metadata = before?.id === account.id && before.roleId === account.roleId && before.relationshipId === account.relationshipId
    if (JSON.stringify(before) !== JSON.stringify(account)) set({ ...value, account }, metadata)
  }
  async function mutate(path: 'profile' | 'profile/avatar' | 'profile/password' | 'profile/bio', body?: object, signal?: AbortSignal,
    image?: { bytes: Uint8Array<ArrayBuffer>; mime: string }) {
    const value = session
    if (!value) throw new AuthError(401, '请登录桌宠账号')
    try {
      const result = await request<{ account?: unknown; signedOut?: boolean }>(origin, path, value.token, body, signal, image)
      if (path === 'profile/password') {
        if (result?.signedOut !== true) throw new Error('无效的改密响应')
        if (session?.token === value.token) set(undefined)
        return
      }
      if (session?.token !== value.token) throw new AuthError(409, '账号已切换，请重试。')
      const account = accountOf(result?.account)
      if (!account || account.id !== value.account.id) throw new Error('无效的个人资料响应')
      // 旧的后台昵称/上传接口可能没有回传新增字段；不要用缺失字段覆盖简介。
      if (path !== 'profile/bio' && account.bio === undefined) account.bio = session?.account.bio
      updateAccount(value, account)
      return account
    } catch (error) {
      if (session?.token === value.token && error instanceof AuthError && (error.status === 401 || error.status === 403)) set(undefined)
      throw error
    }
  }
  return {
    saveBio: (bio: string, signal?: AbortSignal) => mutate('profile/bio', { bio }, signal),
    saveNickname: (nickname: string, signal?: AbortSignal) => mutate('profile', { nickname }, signal),
    saveAvatar: (image: { bytes: Uint8Array<ArrayBuffer>; mime: string }, signal?: AbortSignal) => mutate('profile/avatar', undefined, signal, image),
    changePassword: (oldPassword: string, newPassword: string) => mutate('profile/password', { oldPassword, newPassword }),
    getToken: () => session?.token,
    getAccount: () => session?.account,
    verify,
    async register(username: string, nickname: string, password: string, image: { bytes: Uint8Array<ArrayBuffer>; mime: string },
      signal: AbortSignal) {
      const avatar = { mime: image.mime, base64: Buffer.from(image.bytes).toString('base64') }
      const result = await request<{ account: unknown }>(origin, 'register', undefined, { username, nickname, password, avatar }, signal)
      const account = accountOf(result?.account)
      if (!account || account.username !== username) throw new Error('无效的注册响应')
      return account
    },
    async login(username: string, password: string, signal: AbortSignal) {
      const current = scope
      const raw = await request<{ token: unknown; account: unknown }>(origin, 'login', undefined, { username, password }, signal)
      const account = accountOf(raw?.account)
      if (!account || typeof raw?.token !== 'string' || !TOKEN.test(raw.token)) throw new Error('服务返回了无效的桌宠会话。')
      if (scope !== current || signal.aborted) {
        void request(origin, 'logout', raw.token).catch(() => {})
        return false
      }
      const old = session
      set({ token: raw.token, account })
      if (old && old.token !== raw.token) void request(origin, 'logout', old.token).catch(() => {})
      return true
    },
    logout() {
      const old = session
      set(undefined)
      if (old) void request(origin, 'logout', old.token).catch(() => {})
    },
    dispose() { scope.abort() },
  }
}
