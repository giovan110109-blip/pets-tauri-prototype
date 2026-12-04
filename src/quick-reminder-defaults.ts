/** Shared by the chat renderer, local preferences, and the legacy send protocol. */
export const QUICK_REMINDER_PRESETS = [
  ['water', '喝水', '喝水啦'],
  ['stretch', '伸展', '起来动一动啦'],
  ['look-away', '休息眼睛', '休息一下眼睛'],
  ['lunch', '吃饭', '去吃饭啦'],
  ['end-of-day', '下班', '准备下班啦'],
] as const

for (const entry of QUICK_REMINDER_PRESETS) Object.freeze(entry)
Object.freeze(QUICK_REMINDER_PRESETS)
export type QuickReminderPresetId = typeof QUICK_REMINDER_PRESETS[number][0]
