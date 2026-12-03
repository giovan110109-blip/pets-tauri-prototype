import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'

import { PRODUCTION_ORIGIN } from './backend-config'
export type Account = { id: string; username: string; nickname?: string; roleId?: string | null; relationshipId?: string | null }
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
    roleId: a.roleId, relationshipId: typeof a.relationshipId === 'string' ? a.relationshipId : undefined }
}
async function request<T>(origin: string, path: 'login' | 'session' | 'logout', token?: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${origin}/api/pets/auth/${path}`, {
    method: path === 'session' ? 'GET' : 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'x-request-timestamp': String(Date.now()), ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: T; message?: string } | null
  if (!response.ok || payload?.success !== true) throw new AuthError(response.status,
    typeof payload?.message === 'string' && payload.message ? payload.message.slice(0, 160) : '无法验证桌宠账号，请稍后重试。')
  return payload.data as T
}
export function createAccountSession(file: string, changed: () => void, origin = PRODUCTION_ORIGIN) {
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
  function set(value: Session | undefined) {
    scope.abort()
    scope = new AbortController()
    verifying = false
    session = value
    save()
    changed()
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
      if (JSON.stringify(account) !== JSON.stringify(value.account)) set({ ...value, account })
    } catch (error) {
      if (scope === current && error instanceof AuthError && (error.status === 401 || error.status === 403)) set(undefined)
    } finally {
      if (scope === current) verifying = false
    }
  }
  return {
    getToken: () => session?.token,
    getAccount: () => session?.account,
    verify,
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
