import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export type RoleMotion = { sheet: string; row: number; frames: number[]; delayMs: number | number[]; loop?: boolean; effectFrames?: number[] }
export type RoleVisual = {
  id: string; displayName: string; cellWidth?: number; cellHeight?: number; effects?: boolean
  motions?: Record<string, RoleMotion>; assetUrls?: Record<string, string>
}
export const ROLE_ID = /^[a-z0-9-]{1,50}$/
export const SHEET_NAME = /^[a-z0-9-]{1,80}\.webp$/
export const ROLE_MOTIONS = ['idle','runRight','runLeft','wave','jump','think','lookAround','typing','lunch','end-of-day','water','stretch','look-away','missYou','loveYou','hug','cheer','shy']
const REQUIRED = ['idle', 'runRight', 'runLeft']
export const BUILTIN_ROLE_IDS = ['chibi-glasses', 'jingjing', 'xingjiuqi']
export const DEFAULT_ROLE: RoleVisual = { id: 'chibi-glasses', displayName: '阿强' }
export const GUEST_ROLE = 'xingjiuqi'
export function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function parseRole(value: unknown, imported = false): RoleVisual {
  if (!record(value) || typeof value.id !== 'string' || !ROLE_ID.test(value.id)) throw new Error('pet.json 的角色 ID 无效')
  const { id, displayName, cellWidth, cellHeight, motions } = value
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 30 || /[\x00-\x1f\x7f]/.test(displayName))
    throw new Error('角色名称需为 1–30 个字符')
  if (!inRange(cellWidth, 1, 512) || !inRange(cellHeight, 1, 512)) throw new Error('单帧宽和高需为 1–512 像素')
  if (!record(motions)) throw new Error('pet.json 缺少动作配置')
  if (imported && value.effects === true) throw new Error('导入角色不支持 SVG 道具，请把道具合成到 WebP 图集中')
  const keys = imported ? Object.keys(motions) : ROLE_MOTIONS
  for (const k of REQUIRED) if (!motions[k]) throw new Error('缺少必要动作：' + k)
  const known: Record<string, RoleMotion> = {}
  for (const key of keys) {
    if (!ROLE_MOTIONS.includes(key)) throw new Error('不支持的动作：' + key)
    const m = motions[key]
    if (m === undefined && !REQUIRED.includes(key)) continue
    if (!record(m)) throw new Error('动作配置无效：' + key)
    const { sheet, row, frames, delayMs, loop, effectFrames } = m
    if (typeof sheet !== 'string' || !SHEET_NAME.test(sheet)) throw new Error('动作的 WebP 文件名无效：' + key)
    if (!inRange(row, 0, 31) || !Array.isArray(frames) || !frames.length || frames.length > 32 || !frames.every((f) => inRange(f,0,31)))
      throw new Error('动作的行号或帧序号无效：' + key)
    if (!(inRange(delayMs,20,5000) || (Array.isArray(delayMs) && delayMs.length === frames.length && delayMs.every((x) => inRange(x,20,5000)))))
      throw new Error('动作的帧间隔无效：' + key)
    if (effectFrames !== undefined && (imported || value.effects !== true || !Array.isArray(effectFrames) ||
        effectFrames.length !== frames.length || !effectFrames.every((f) => inRange(f,-1,10))))
      throw new Error('动作的道具帧无效：' + key)
    known[key] = { sheet, row, frames, delayMs, loop: loop === true || key === 'idle' || key === 'runRight' || key === 'runLeft',
      ...(effectFrames ? { effectFrames: effectFrames as number[] } : {}) }
  }
  return { id, displayName: displayName.trim(), cellWidth, cellHeight, effects: value.effects === true, motions: known }
}
export function resolveRole(root: string, id?: string | null): RoleVisual {
  if (!id || id === DEFAULT_ROLE.id || !ROLE_ID.test(id) || !BUILTIN_ROLE_IDS.includes(id)) return DEFAULT_ROLE
  try {
    const role = parseRole(JSON.parse(readFileSync(join(root, 'assets', 'roles', id, 'pet.json'), 'utf8')))
    return role.id === id ? role : DEFAULT_ROLE
  } catch { return DEFAULT_ROLE }
}
export function resolveAccountRole(root: string, account?: { roleId?: string | null }): RoleVisual {
  return resolveRole(root, account ? account.roleId : GUEST_ROLE)
}
