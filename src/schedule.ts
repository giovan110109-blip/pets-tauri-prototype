import { createHash } from 'node:crypto'
import type { LocalReminderAction, ReminderMotion, ReminderRule } from './reminder-config'

export type Reminder = { id: string; motion: ReminderMotion | null; localAction?: LocalReminderAction; time: string; title: string; body: string }
type ScheduledReminder = Reminder & { deduplicationId?: string }
export type Notice = { reminder: Reminder; key?: string; extra?: boolean; expiresAt?: number }

export const REMINDERS: readonly Reminder[] = [
  { id: 'good-morning', motion: 'wave', time: '09:30', title: '早上好', body: '新的一天开始啦，祝你今天顺顺利利。' },
  { id: 'lunch', motion: 'lunch', time: '11:30', title: '该吃饭了', body: '放下手头的工作，去吃个午饭吧。' },
  { id: 'end-of-day', motion: 'end-of-day', time: '17:00', title: '准备下班了', body: '保存工作，把今天的事情收个尾。' },
]

const WATER_REMINDER: Omit<Reminder, 'time'> = {
  id: 'water', motion: 'water', title: '该喝水了', body: '喝几口水，顺便让手歇一会儿。',
}
const WATER_REMINDER_TIMES = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00']

export const ACTIVITY_REMINDERS: readonly Omit<Reminder, 'time'>[] = [
  WATER_REMINDER,
  { id: 'stretch', motion: 'stretch', title: '起来动一动', body: '起身走几步，活动一下肩膀。' },
  { id: 'look-away', motion: 'look-away', title: '让眼睛休息一下', body: '看看远处，歇一会儿再继续。' },
]

// 每个时段最多一条，与午饭和下班提醒至少隔开 40 分钟。
const ACTIVITY_WINDOWS = [
  [10 * 60, 10 * 60 + 50],
  [14 * 60, 14 * 60 + 50],
  [15 * 60 + 30, 16 * 60 + 20],
]

const MINUTE = 60_000
const CATCH_UP = 15 * MINUTE

export function formatTime(hours: number, minutes: number) {
  return [hours, minutes].map((part) => String(part).padStart(2, '0')).join(':')
}

function activitiesForDay(day: string, weekday: number): readonly ScheduledReminder[] {
  if (weekday === 0 || weekday === 6) return []

  // 以本地日期决定当天顺序和时间，重启后仍按同一天的安排补提醒。
  const random = createHash('sha256').update(day).digest()
  const choices = [...ACTIVITY_REMINDERS]
  const activities = ACTIVITY_WINDOWS.map(([start, end], index) => {
    const minute = start + random[index * 2] % (end - start + 1)
    const [reminder] = choices.splice(random[index * 2 + 1] % choices.length, 1)
    return { ...reminder, time: formatTime(Math.floor(minute / 60), minute % 60) }
  })
  const previousWaterTime = activities.find((reminder) => reminder.id === WATER_REMINDER.id)?.time
  const waterReminders = WATER_REMINDER_TIMES.map((time) => ({
    ...WATER_REMINDER,
    time,
    // 如果旧版随机喝水提醒刚好也在这个整点，沿用它的已提醒记录。
    deduplicationId: time === previousWaterTime ? WATER_REMINDER.id : `${WATER_REMINDER.id}/${time}`,
  }))
  return [...waterReminders, ...activities.filter((reminder) => reminder.id !== WATER_REMINDER.id)]
}

// 迁移旧版缓存时保留原账户的额外规则，同时让以前硬编码的晨间／午餐／下班提醒也能编辑。
export function initialPersonalReminderRules(legacy?: readonly ReminderRule[]): ReminderRule[] {
  // 旧配置允许自定义 ID；发生冲突时另给原内置规则一个 ID，不覆盖用户的时间表。
  const used = new Set(legacy?.map((row) => row.id))
  const baseline = REMINDERS.map(({ id, time, ...reminder }): ReminderRule => {
    while (used.has(id)) id = 'base-' + id
    used.add(id)
    return { id, ...reminder, enabled: true, schedule: { kind: 'fixed', days: [0, 1, 2, 3, 4, 5, 6], times: [time] } }
  })
  return [...baseline, ...(legacy ?? ACTIVITY_REMINDERS.map((row) => ({
    ...row, enabled: true, schedule: { kind: 'default' } as const,
  })))]
}

const minutesOfDay = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

export function getDueReminders(now: number, lastCheck: number, shown: readonly string[], extras: {
  rules: readonly ReminderRule[] | null; lastCheck: number; effectiveAt: number
  replaceBuiltins?: boolean; onceEffectiveAt?: number
} | null) {
  const floorToMinute = (time: number) => Math.floor(Math.min(time, now) / MINUTE) * MINUTE
  const localStart = floorToMinute(lastCheck)
  const extraStart = extras ? Math.max(floorToMinute(extras.lastCheck), Math.ceil(extras.effectiveAt / MINUTE) * MINUTE) : Infinity
  const start = Math.max(Math.min(localStart, extraStart), Math.ceil((now - CATCH_UP) / MINUTE) * MINUTE)
  const pending = new Set(shown)
  const due: (Notice & { at: number })[] = []
  const rules = extras?.rules?.filter((rule) => rule.enabled)
  function add(reminder: Reminder, key: string, at: number, extra = false, expiresAt?: number) {
    if (pending.has(key)) return
    pending.add(key)
    due.push({ key, reminder, at, extra, expiresAt })
  }

  let cachedDay = ''
  let activities: readonly ScheduledReminder[] = []

  for (let minute = start; minute <= now; minute += MINUTE) {
    const local = new Date(minute)
    const day = [local.getFullYear(), local.getMonth() + 1, local.getDate()].join('-')
    const time = formatTime(local.getHours(), local.getMinutes())
    if (minute >= localStart && !extras?.replaceBuiltins) {
      for (const reminder of REMINDERS) {
        if (reminder.time === time) add(reminder, `${day}/${reminder.id}`, minute)
      }
    }
    if (minute < extraStart) continue

    if (!rules || rules.some((rule) => rule.schedule.kind === 'default')) {
      if (day !== cachedDay) {
        cachedDay = day
        activities = activitiesForDay(day, local.getDay())
      }
      for (const activity of activities) {
        if (activity.time !== time) continue
        const rule = rules?.find((item) => item.id === activity.id && item.schedule.kind === 'default')
        // 默认时段保留原触发键，首次发布配置后已经展示过的提醒不会再弹。
        if (!rules || rule) add(rule ? { ...activity, title: rule.title, body: rule.body, motion: rule.motion, localAction: rule.localAction } : activity,
          `${day}/${activity.deduplicationId ?? activity.id}`, minute, true)
      }
    }

    for (const rule of rules ?? []) {
      const schedule = rule.schedule
      if (schedule.kind === 'default' || schedule.kind === 'once' || !schedule.days.includes(local.getDay())) continue
      const matches = schedule.kind === 'fixed'
        ? schedule.times.includes(time)
        : time >= schedule.start && time <= schedule.end &&
          (minutesOfDay(time) - minutesOfDay(schedule.start)) % schedule.every === 0
      if (matches) {
        const baseline = extras?.replaceBuiltins && REMINDERS.find((reminder) => reminder.time === time &&
          rule.id.replace(/^(base-)+/, '') === reminder.id)
        // 与旧版原始时间一致的内置提醒沿用已展示标记，避免升级后同一分钟重复提醒。
        const key = baseline ? `${day}/${baseline.id}` : `${day}/remote/${rule.id}/${time}`
        add({ id: rule.id, motion: rule.motion, title: rule.title, body: rule.body, time, localAction: rule.localAction }, key, minute, true)
      }
    }
  }

  // 单次提醒按绝对时间计算，启动或同步后也能补最近 15 分钟内未展示的事项。
  for (const rule of rules ?? []) {
    if (rule.schedule.kind !== 'once') continue
    const at = new Date(rule.schedule.at)
    const expiresAt = at.getTime() + CATCH_UP
    if (now < at.getTime() || now >= expiresAt || at.getTime() < (extras?.onceEffectiveAt ?? 0)) continue
    const time = formatTime(at.getHours(), at.getMinutes())
    add({ id: rule.id, motion: rule.motion, title: rule.title, body: rule.body, time, localAction: rule.localAction },
      `once/${rule.id}/${rule.schedule.at}`, at.getTime(), true, expiresAt)
  }
  return due.sort((first, second) => first.at - second.at)
}
