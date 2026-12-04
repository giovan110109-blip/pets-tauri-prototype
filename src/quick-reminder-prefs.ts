import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const QUICK_REMINDER_LIMIT = 24
const FILE_LIMIT = 48 * 1024
export type QuickReminderPref = { id: string; title: string; text: string; enabled: boolean }
const defaults = [
  ['water', '喝水', '喝水啦'],
  ['stretch', '伸展', '起来动一动啦'],
  ['look-away', '休息眼睛', '休息一下眼睛'],
  ['lunch', '吃饭', '去吃饭啦'],
  ['end-of-day', '下班', '准备下班啦'],
]
const builtinIds = new Set(defaults.map(([id]) => id))
const customId = /^custom-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const plainText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
export const isPersonalReminderText = (value: unknown): value is string => plainText(value, 100)

export function defaultQuickReminders(): QuickReminderPref[] {
  return defaults.map(([id, title, text]) => ({ id, title, text, enabled: true }))
}

export function validateQuickReminders(input: unknown): QuickReminderPref[] | undefined {
  if (!Array.isArray(input) || input.length > QUICK_REMINDER_LIMIT) return
  const items: QuickReminderPref[] = []
  const seen = new Set<string>()
  for (const { id, title, text, enabled } of input.map((row) => row ?? {})) {
    if (typeof id !== 'string' || (!builtinIds.has(id) && !customId.test(id)) || seen.has(id) ||
        !plainText(title, 24) || !isPersonalReminderText(text) || typeof enabled !== 'boolean') return
    seen.add(id)
    items.push({ id, title: title.trim(), text: text.trim(), enabled })
  }
  return items
}

export function createQuickReminderPrefs(dataDir: string) {
  const dir = join(dataDir, 'chat-quick-reminders')
  function fileFor(accountId: string) {
    if (!/^[a-f0-9]{24}$/.test(accountId)) throw new Error('桌宠账号无效')
    return join(dir, createHash('sha256').update(accountId).digest('hex') + '.json')
  }
  return {
    read(accountId: string) {
      try {
        const path = fileFor(accountId)
        const stat = lstatSync(path)
        if (stat.isFile() && stat.size <= FILE_LIMIT) {
          const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
          // 只去掉实验版的角色项，保留原来本机自定义的提醒文本。
          const legacy = Array.isArray(raw) ? raw.filter((item) => !(
            typeof item?.id === 'string' && /^(motion-|public-action-|official-reminder-)/.test(item.id))) : raw
          const items = validateQuickReminders(legacy)
          if (items) return items
        }
      } catch { /* 旧客户端没有可确认归属账号的设置，从本机默认值开始。 */ }
      return defaultQuickReminders()
    },
    save(accountId: string, value: unknown) {
      const items = validateQuickReminders(value)
      if (!items) throw new Error('检查提醒名称和内容后再保存')
      const path = fileFor(accountId)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const temp = join(dir, '.pending-' + randomUUID())
      try {
        writeFileSync(temp, JSON.stringify(items), { flag: 'wx', mode: 0o600 })
        renameSync(temp, path)
      } finally { rmSync(temp, { force: true }) }
      return items
    },
  }
}
