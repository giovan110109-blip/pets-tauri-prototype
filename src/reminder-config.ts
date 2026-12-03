import { PRODUCTION_ORIGIN } from './backend-config'
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const MOTIONS = [
  'wave', 'water', 'stretch', 'look-away', 'lunch', 'end-of-day',
  'missYou', 'loveYou', 'hug', 'cheer', 'shy', 'think', 'jump', 'lookAround', 'typing',
] as const

export type ReminderMotion = typeof MOTIONS[number]
type Schedule = { kind: 'default' }
  | { kind: 'once'; at: string }
  | { kind: 'fixed'; days: number[]; times: string[] }
  | { kind: 'interval'; days: number[]; start: string; end: string; every: number }

export type ReminderRule = {
  id: string
  enabled: boolean
  title: string
  body: string
  motion: ReminderMotion
  schedule: Schedule
}
export type ReminderConfig = { revision: number; rules: ReminderRule[] }

export function readReminderConfig(value: unknown): ReminderConfig | undefined {
  const config = value as Partial<ReminderConfig> | null
  if (!config || typeof config.revision !== 'number' || !Number.isSafeInteger(config.revision) || config.revision < 0 ||
    !Array.isArray(config.rules) || config.rules.length > 24 || (config.revision === 0 && config.rules.length)) return

  const ids = new Set<string>()
  for (const rule of config.rules) {
    if (!rule || typeof rule.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(rule.id) || ids.has(rule.id) ||
      typeof rule.enabled !== 'boolean' || !MOTIONS.includes(rule.motion) ||
      typeof rule.title !== 'string' || !rule.title.trim() || rule.title.length > 24 ||
      typeof rule.body !== 'string' || !rule.body.trim() || rule.body.length > 100) return
    ids.add(rule.id)

    const schedule = rule.schedule
    if (schedule?.kind === 'default') {
      if (!['water', 'stretch', 'look-away'].includes(rule.id)) return
    } else if (schedule?.kind === 'once') {
      if (typeof schedule.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(schedule.at)) return
      const at = new Date(schedule.at)
      if (!Number.isFinite(at.getTime()) || at.toISOString() !== schedule.at) return
    } else if (schedule?.kind === 'fixed' || schedule?.kind === 'interval') {
      if (!Array.isArray(schedule.days) || !schedule.days.length || schedule.days.length > 7 ||
        schedule.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return
      if (schedule.kind === 'fixed') {
        if (!Array.isArray(schedule.times) || !schedule.times.length || schedule.times.length > 12 ||
          schedule.times.some((time) => typeof time !== 'string' || !TIME.test(time))) return
      } else if (typeof schedule.start !== 'string' || typeof schedule.end !== 'string' ||
        !TIME.test(schedule.start) || !TIME.test(schedule.end) || schedule.start >= schedule.end ||
        !Number.isInteger(schedule.every) || schedule.every < 15 || schedule.every > 720) return
    } else return
  }
  return { revision: config.revision, rules: config.rules }
}

export class ReminderAccessError extends Error {}

export async function fetchReminderConfig(token: string, signal: AbortSignal, origin = PRODUCTION_ORIGIN) {
  const response = await fetch(`${origin}/api/pets/reminders?motionVersion=3`, {
    redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    headers: { Authorization: `Bearer ${token}`, 'x-request-timestamp': String(Date.now()) },
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403) throw new ReminderAccessError('提醒同步权限已失效')
    throw new Error(`提醒配置请求失败（${response.status}）`)
  }
  const result = await response.json()
  const config = result?.success === true && readReminderConfig(result.data)
  if (!config) throw new Error('提醒配置响应无效')
  return config
}
