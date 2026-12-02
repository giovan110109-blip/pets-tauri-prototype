import { createHash } from 'node:crypto'

type ReminderId = 'lunch' | 'end-of-day' | 'water' | 'stretch' | 'look-away'
export type Reminder = { id: ReminderId; time: string; title: string; body: string }
type ScheduledReminder = Reminder & { deduplicationId?: string }

export const REMINDERS: readonly Reminder[] = [
  { id: 'lunch', time: '11:30', title: '该吃饭了', body: '放下手头的工作，去吃个午饭吧。' },
  { id: 'end-of-day', time: '17:00', title: '准备下班了', body: '保存工作，把今天的事情收个尾。' },
]

const WATER_REMINDER: Omit<Reminder, 'time'> = {
  id: 'water', title: '该喝水了', body: '喝几口水，顺便让手歇一会儿。',
}
const WATER_REMINDER_TIMES = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00']

export const ACTIVITY_REMINDERS: readonly Omit<Reminder, 'time'>[] = [
  WATER_REMINDER,
  { id: 'stretch', title: '起来动一动', body: '起身走几步，活动一下肩膀。' },
  { id: 'look-away', title: '让眼睛休息一下', body: '看看远处，歇一会儿再继续。' },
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

function remindersForDay(day: string, weekday: number): readonly ScheduledReminder[] {
  if (weekday === 0 || weekday === 6) return REMINDERS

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
  return [...REMINDERS, ...waterReminders, ...activities.filter((reminder) => reminder.id !== WATER_REMINDER.id)]
}

export function getDueReminders(now: number, lastCheck: number, shown: readonly string[]) {
  const start = Math.max(
    Math.floor(Math.min(lastCheck, now) / MINUTE),
    Math.ceil((now - CATCH_UP) / MINUTE),
  ) * MINUTE
  const due: { key: string; reminder: Reminder }[] = []
  let cachedDay = ''
  let reminders: readonly ScheduledReminder[] = REMINDERS

  for (let minute = start; minute <= now; minute += MINUTE) {
    const local = new Date(minute)
    const day = [local.getFullYear(), local.getMonth() + 1, local.getDate()].join('-')
    if (day !== cachedDay) {
      cachedDay = day
      reminders = remindersForDay(day, local.getDay())
    }
    const time = formatTime(local.getHours(), local.getMinutes())
    for (const reminder of reminders) {
      if (reminder.time !== time) continue

      const key = `${day}/${reminder.deduplicationId ?? reminder.id}`
      if (!shown.includes(key) && !due.some((item) => item.key === key)) {
        due.push({ key, reminder })
      }
    }
  }

  return due
}
