import { localActionId } from './role-action-assembly'

export type LocalReminderAction = { roleId: string; id: string }
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
export const REMINDER_MOTIONS = [
  'wave', 'water', 'stretch', 'look-away', 'lunch', 'end-of-day',
  'missYou', 'loveYou', 'hug', 'cheer', 'shy', 'think', 'jump', 'lookAround', 'typing',
] as const

export type ReminderMotion = typeof REMINDER_MOTIONS[number]
type Schedule = { kind: 'default' }
  | { kind: 'once'; at: string }
  | { kind: 'fixed'; days: number[]; times: string[] }
  | { kind: 'interval'; days: number[]; start: string; end: string; every: number }

export type ReminderRule = {
  id: string
  enabled: boolean
  title: string
  body: string
  motion: ReminderMotion | null
  localAction?: LocalReminderAction
  schedule: Schedule
}
export type ReminderConfig = { revision: number; rules: ReminderRule[] }

export const MAX_LOCAL_REMINDER_RULES = 27

export function readReminderConfig(value: unknown): ReminderConfig | undefined {
  const config = value as Partial<ReminderConfig> | null
  if (!config || typeof config.revision !== 'number' || !Number.isSafeInteger(config.revision) || config.revision < 0) return
  const rules = readReminderRules(config.rules)
  if (!rules || rules.some((rule) => rule.localAction || rule.motion === null) || rules.length > 24 || (config.revision === 0 && rules.length)) return
  return { revision: config.revision, rules }
}

export function readReminderRules(value: unknown): ReminderRule[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_LOCAL_REMINDER_RULES) return
  const rules = value as ReminderRule[]
  const ids = new Set<string>()
  for (const rule of rules) {
    if (!rule || typeof rule.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(rule.id) || ids.has(rule.id) ||
      typeof rule.enabled !== 'boolean' || (rule.motion !== null && !REMINDER_MOTIONS.includes(rule.motion)) ||
      (rule.localAction !== undefined && (!rule.localAction || rule.motion !== null || !localActionId(rule.localAction.id) ||
        typeof rule.localAction.roleId !== 'string' || !/^[a-z0-9-]{1,50}$/.test(rule.localAction.roleId))) ||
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
  // 不保存或转发渲染器额外提交的字段。
  return rules.map(({ id, title, body, enabled, motion, localAction, schedule }) => ({
    id, title: title.trim(), body: body.trim(), enabled, motion,
    ...(localAction ? { localAction: {roleId: localAction.roleId, id: localAction.id} } : {}),
    schedule: schedule.kind === 'default' ? { kind: 'default' } :
      schedule.kind === 'once' ? { kind: 'once', at: schedule.at } :
      schedule.kind === 'fixed' ? { kind: 'fixed', days: [...new Set(schedule.days)], times: [...new Set(schedule.times)].sort() } :
      { kind: 'interval', days: [...new Set(schedule.days)], start: schedule.start, end: schedule.end, every: schedule.every },
  }))
}
