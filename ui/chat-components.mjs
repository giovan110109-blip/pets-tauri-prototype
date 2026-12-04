import '@awesome.me/webawesome/dist/styles/themes/default.css'
import '@awesome.me/webawesome/dist/translations/zh-cn.js'
import '@awesome.me/webawesome/dist/components/button/button.js'
import '@awesome.me/webawesome/dist/components/option/option.js'
import '@awesome.me/webawesome/dist/components/select/select.js'
import '@awesome.me/webawesome/dist/components/textarea/textarea.js'
import '@awesome.me/webawesome/dist/components/dialog/dialog.js'
import '@awesome.me/webawesome/dist/components/callout/callout.js'
import '@awesome.me/webawesome/dist/components/toast/toast.js'
import './feedback.js'

import QUICK_REMINDER_PRESETS from './quick-reminder-defaults.json'

for (const entry of QUICK_REMINDER_PRESETS) Object.freeze(entry)
Object.freeze(QUICK_REMINDER_PRESETS)

globalThis.petQuickReminderPresets = QUICK_REMINDER_PRESETS
