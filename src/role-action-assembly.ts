import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const localActionId = (id: unknown): id is string => typeof id === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)
export const roleAssemblyKey = (id: string) =>
  /^(chibi-glasses|jingjing|xingjiuqi|public-[a-f0-9]{32})$/.test(id) ? id : 'local-custom'

export type RolePreferenceItem = { id: string; label?: string; hidden?: boolean }
export type RoleReminderOption = { id: string; label: string; text: string; order: number }
export type RolePreferences = { roleKey: string; items: RolePreferenceItem[]; revision: number; defaults?: RoleReminderOption[] }
type LocalAssembly = { id: string; forTimer: boolean }

export const STANDARD_REMINDER_IDS = new Set(['motion-water', 'motion-stretch', 'motion-look-away', 'motion-lunch', 'motion-end-of-day'])
export function isRoleReminderId(value: unknown): value is string {
  return typeof value === 'string' && (STANDARD_REMINDER_IDS.has(value) || /^(public-action-[a-f0-9]{24}|official-reminder-[a-z0-9][a-z0-9-]{0,45})$/.test(value))
}

export function validateRolePreferenceItems(input: unknown): RolePreferenceItem[] | undefined {
  if (!Array.isArray(input) || input.length > 53) return
  const seen = new Set<string>()
  const items: RolePreferenceItem[] = []
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') return
    const { id, label, hidden } = entry as RolePreferenceItem
    if (!isRoleReminderId(id) || seen.has(id) ||
        (label !== undefined && (typeof label !== 'string' || !label.trim() || [...label.trim()].length > 24 || /[\u0000-\u001f\u007f]/.test(label))) ||
        (hidden !== undefined && typeof hidden !== 'boolean')) return
    seen.add(id)
    items.push({ id, ...(label === undefined ? {} : { label: label.trim() }), ...(hidden === undefined ? {} : { hidden }) })
  }
  return items
}

export function readRoleOptions(input: unknown): RoleReminderOption[] | undefined {
  if (!Array.isArray(input) || input.length > 53) return
  const seen = new Set<string>()
  for (const row of input) {
    if (!row || !isRoleReminderId(row.id) || seen.has(row.id) ||
        typeof row.label !== 'string' || !row.label.trim() || [...row.label].length > 32 ||
        typeof row.text !== 'string' || !row.text.trim() || row.text.length > 150 ||
        !Number.isSafeInteger(row.order) || row.order < 0 || row.order > 1000) return
    seen.add(row.id)
  }
  return input.map(({id, label, text, order}) => ({id, label, text, order}))
}

export function createLocalAssemblies(dataDir: string) {
  const dir = join(dataDir, 'local-action-assemblies')
  function file(accountId: string, roleId: string) {
    if (!/^[a-f0-9]{24}$/.test(accountId) || !/^[a-z0-9-]{1,50}$/.test(roleId)) throw new Error('账号或角色无效')
    return join(dir, createHash('sha256').update(accountId + ':' + roleId).digest('hex') + '.json')
  }
  function read(accountId: string, roleId: string): LocalAssembly[] {
    const path = file(accountId, roleId)
    let stat
    try { stat = lstatSync(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    if (!stat.isFile() || stat.size > 4096) throw new Error('本机装配设置不可用')
    const input = JSON.parse(readFileSync(path, 'utf8')) as LocalAssembly[]
    if (!Array.isArray(input) || input.length > 24 || input.some((row) => !row || !localActionId(row.id) || typeof row.forTimer !== 'boolean') ||
        new Set(input.map((row) => row.id)).size !== input.length) throw new Error('本机装配设置不正确')
    return input.map(({id, forTimer}) => ({ id, forTimer }))
  }
  function set(accountId: string, roleId: string, id: string, forTimer: boolean | null) {
    if (!localActionId(id) || (forTimer !== null && typeof forTimer !== 'boolean')) throw new Error('动作装配参数无效')
    const items = read(accountId, roleId).filter((row) => row.id !== id)
    if (forTimer !== null) items.push({ id, forTimer })
    if (items.length > 24) throw new Error('每个角色最多装配 24 项动作')
    mkdirSync(dir, {recursive: true, mode: 0o700})
    const temporary = join(dir, '.pending-' + randomUUID())
    try {
      writeFileSync(temporary, JSON.stringify(items), {flag: 'wx', mode: 0o600})
      renameSync(temporary, file(accountId, roleId))
    } finally { rmSync(temporary, { force: true }) }
    return items
  }
  return { read, set, forTimer(accountId: string, roleId: string, id: string) {
    try { return read(accountId, roleId).some((row) => row.id === id && row.forTimer) } catch { return false }
  } }
}
