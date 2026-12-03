import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export type RoleMotion = { sheet: string; row: number; frames: number[]; delayMs: number | number[]; loop?: boolean; effectFrames?: number[] }
export type RoleVisual = { id: string; displayName: string; cellWidth?: number; cellHeight?: number; effects?: boolean; motions?: Record<string,RoleMotion> }
const ID = /^[a-z0-9-]{1,50}$/
const SHEET = /^[a-z0-9-]+\.webp$/
const MOTIONS = ['idle','runRight','runLeft','wave','jump','think','lookAround','typing','lunch','end-of-day','water','stretch','look-away','missYou','loveYou','hug','cheer','shy']
const REQUIRED = ['idle', 'runRight', 'runLeft']
const DEFAULT = { id: 'chibi-glasses', displayName: '小眼镜' }
const GUEST_ROLE = 'xingjiuqi'
function int(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}
export function resolveRole(root: string, id?: string | null): RoleVisual {
  if (!id || id === DEFAULT.id || !ID.test(id)) return DEFAULT
  try {
    const dir = join(root, 'assets', 'roles', id)
    const a = JSON.parse(readFileSync(join(dir, 'pet.json'), 'utf8')) as RoleVisual
    if (a.id !== id || typeof a.displayName !== 'string' || !a.displayName || a.displayName.length > 30 ||
        !int(a.cellWidth, 1, 512) || !int(a.cellHeight, 1, 512) || !a.motions) return DEFAULT
    const known = {} as Record<string,RoleMotion>
    for (const key of MOTIONS) {
      const m = a.motions[key]
      if (!m && !REQUIRED.includes(key)) continue
      if (!m || typeof m.sheet !== 'string' || !SHEET.test(m.sheet) || !int(m.row,0,31) ||
        !Array.isArray(m.frames) || !m.frames.length || m.frames.length > 32 || !m.frames.every((f)=>int(f,0,31)) ||
        !(int(m.delayMs,20,5000) || (Array.isArray(m.delayMs) && m.delayMs.length === m.frames.length && m.delayMs.every((x)=>int(x,20,5000))))) return DEFAULT
      if (m.effectFrames !== undefined && (a.effects !== true || !Array.isArray(m.effectFrames) ||
          m.effectFrames.length !== m.frames.length || !m.effectFrames.every((f) => int(f, -1, 10)))) return DEFAULT
      known[key] = { ...m, loop: m.loop === true }
    }
    return { id, displayName: a.displayName, cellWidth: a.cellWidth, cellHeight: a.cellHeight, effects: a.effects === true, motions: known }
  } catch { return DEFAULT }
}


export function resolveAccountRole(root: string, account?: { roleId?: string | null }): RoleVisual {
  return resolveRole(root, account ? account.roleId : GUEST_ROLE)
}
