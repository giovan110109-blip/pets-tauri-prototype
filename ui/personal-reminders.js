'use strict'
const $ = (id) => document.getElementById(id)
const closeButton = $('close'), add = $('add'), retry = $('retry'), status = $('status')
const overview = $('overview'), editor = $('editor'), editorStatus = $('editor-status'), rulesNode = $('rules'), empty = $('empty'), kind = $('kind')
const title = $('title'), body = $('body'), motion = $('motion')
const weekdays = [...$('weekdays').querySelectorAll('input')]
const motionNames = { wave: '挥手', water: '喝水', stretch: '伸懒腰', 'look-away': '远眺',
  lunch: '吃饭', 'end-of-day': '下班', missYou: '想你', loveYou: '比心', hug: '拥抱', cheer: '加油',
  shy: '害羞', think: '思考', jump: '跳跃', lookAround: '看一看', typing: '打字' }
let rules = [], actionChoices = [], baseMotions = [], limit = 0, edited, editorKey, focusId, busy = false
const contextPanel = $('context-reminders')
let contextUntil = null, contextBusy = false
function focusButton() {
  const active = Number.isFinite(contextUntil) && contextUntil > Date.now()
  $('context-focus').textContent = active ? '结束专注 · 剩 ' + Math.ceil((contextUntil - Date.now())/60000) + ' 分钟' : '开始 25 分钟专注'
  $('context-save').disabled = $('context-focus').disabled = contextBusy
}
function showContext(answer) {
  if (!contextPanel || answer.contextSupported !== true || !answer.context) return
  contextPanel.hidden = false
  $('context-day').checked = answer.context.daytime
  $('context-evening').checked = answer.context.evening
  $('context-welcome').checked = answer.context.welcome
  $('context-wind').value = answer.context.windDown
  contextUntil = answer.focusUntil ?? null
  focusButton()
}
async function contextCommand(save) {
  if (contextBusy) return
  contextBusy = true
  focusButton()
  try {
    const value = save ? await window.pet.saveContextReminders({
      daytime: $('context-day').checked, evening: $('context-evening').checked,
      welcome: $('context-welcome').checked, windDown: $('context-wind').value,
    }) : await window.pet.setContextFocus(!(contextUntil > Date.now()))
    if (!value?.ok) throw new Error(value?.message || '操作没有保存。')
    if (!save) contextUntil = value.focusUntil ?? null
    $('context-status').textContent = save ? '已保存到本机。' : (contextUntil ? '开始专注。到时间再提醒你。' : '已结束专注。')
  } catch (error) { $('context-status').textContent = error.message }
  finally { contextBusy = false; focusButton() }
}
if (contextPanel) {
  $('context-save').addEventListener('click',()=>void contextCommand(true))
  $('context-focus').addEventListener('click',()=>void contextCommand(false))
  setInterval(()=>{ if (!contextPanel.hidden && contextUntil) focusButton() },1000)
}
const timeShape = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function say(text = '', error = false) {
  const feedback = editor.hidden ? status : editorStatus
  petFeedback.callout(feedback, text, error ? 'danger' : 'brand')
  petFeedback.callout(editor.hidden ? editorStatus : status)
}
function controls() {
  add.disabled = busy || rules.length >= limit
  retry.disabled = busy
  editor.querySelectorAll('button, input, select, textarea').forEach((control) => { control.disabled = busy })
}
function labelSchedule(s) {
  if (s.kind === 'default') return '内置时段'
  if (s.kind === 'once') return new Date(s.at).toLocaleString('zh-CN') + ' · 一次'
  const days = s.days.length === 7 ? '每天' : weekdays.filter((w) => s.days.includes(+w.value))
    .map((w) => w.parentElement.textContent.trim()).join('、')
  return s.kind === 'fixed' ? days + ' · ' + s.times.join('、') :
    days + ' · ' + s.start + '–' + s.end + ' 每 ' + s.every + ' 分钟'
}
function createButton(text, click, tone = 'outline') {
  const node = document.createElement('button')
  node.type = 'button'
  node.className = 'pet-button'
  node.dataset.tone = tone
  node.textContent = text
  node.disabled = busy
  node.addEventListener('click', click)
  return node
}
function renderRules(aim) {
  rulesNode.replaceChildren()
  empty.hidden = rules.length > 0 || limit === 0
  for (const rule of rules) {
    const li = document.createElement('li')
    li.className = 'rule'
    const heading = document.createElement('h2')
    heading.textContent = rule.title
    const detail = document.createElement('p')
    detail.className = 'muted'
    detail.textContent = labelSchedule(rule.schedule) + (rule.enabled ? '' : ' · 已停用')
    const wrapper = document.createElement('div')
    wrapper.className = 'rule-controls'
    const toggle = createButton(rule.enabled ? '停用' : '启用', () => {
      void save(rules.map((row) => row.id === rule.id ? { ...row, enabled: !row.enabled } : row), rule.id)
    }, 'soft')
    toggle.setAttribute('aria-label', toggle.textContent + '「' + rule.title + '」')
    const edit = createButton('编辑', () => openEditor(rule))
    edit.setAttribute('aria-label', '编辑「' + rule.title + '」')
    wrapper.append(toggle, edit)
    li.append(heading, detail, wrapper)
    rulesNode.append(li)
    if (aim === rule.id) edit.focus()
  }
}
async function read() {
  busy = true
  controls()
  say('正在读取本机提醒…')
  try {
    const answer = await window.pet.listPersonalReminders()
    if (!answer?.ok) throw new Error(answer?.message || '无法读取本机提醒。')
    rules = answer.rules
    limit = answer.limit
    retry.hidden = true
    baseMotions = answer.motions
    actionChoices = answer.actions || []
    showContext(answer)
    say()
  } catch (error) {
    retry.hidden = false
    say(error.message, true)
  } finally {
    busy = false
    renderRules()
    controls()
  }
}
function utcAsLocal(iso) {
  const d = new Date(iso)
  const offset = d.getTimezoneOffset() * 60000
  return new Date(d.getTime() - offset).toISOString().slice(0, 16)
}
function showSchedule() {
  const selected = kind.value
  $('weekdays').hidden = selected !== 'fixed' && selected !== 'interval'
  $('fixed-fields').hidden = selected !== 'fixed'
  $('interval-fields').hidden = selected !== 'interval'
  $('once-fields').hidden = selected !== 'once'
  // 隐藏字段不参与表单有效性验证。
  $('every').required = $('start').required = $('end').required = selected === 'interval'
  $('at').required = selected === 'once'
  $('times').required = selected === 'fixed'
}
function openEditor(rule) {
  if (busy || (!rule && rules.length >= limit)) return
  edited = rule
  editorKey = rule?.id ?? crypto.randomUUID()
  const schedule = rule?.schedule ?? { kind: 'fixed', days: [0, 1, 2, 3, 4, 5, 6], times: ['09:30'] }
  $('editor-title').textContent = rule ? '编辑提醒' : '新增提醒'
  title.value = rule?.title ?? ''
  body.value = rule?.body ?? ''
  const motionKey = rule?.localAction ? 'local:' + rule.localAction.roleId + ':' + rule.localAction.id
    : rule?.motion || (rule && rule.motion === null ? 'text-only' : 'wave')
  const options = [new Option('只显示文字', 'text-only'),
    ...baseMotions.map((key) => new Option(motionNames[key] || key, key)),
    ...actionChoices.map((item) => new Option(item.name + '（装配动作）', 'local:' + item.roleId + ':' + item.id))]
  if (rule?.localAction && !options.some((option) => option.value === motionKey))
    options.push(new Option('原动作不可用 · 暂只显示文字', motionKey))
  motion.replaceChildren(...options)
  motion.value = motionKey
  kind.querySelector('[value="default"]').hidden = schedule.kind !== 'default'
  kind.value = schedule.kind
  weekdays.forEach((node) => { node.checked = (schedule.days ?? [0, 1, 2, 3, 4, 5, 6]).includes(+node.value) })
  $('times').value = schedule.kind === 'fixed' ? schedule.times.join('，') : '09:30'
  $('start').value = schedule.kind === 'interval' ? schedule.start : '09:00'
  $('end').value = schedule.kind === 'interval' ? schedule.end : '17:00'
  $('every').value = schedule.kind === 'interval' ? schedule.every : 60
  $('at').value = schedule.kind === 'once' ? utcAsLocal(schedule.at) : ''
  $('delete').hidden = !rule
  overview.hidden = true
  editor.hidden = false
  say()
  showSchedule()
  title.focus()
}
function showList(id) {
  editor.hidden = true
  editorStatus.textContent = ''
  overview.hidden = false
  renderRules(id)
  if (!id || !rules.some((r) => r.id === id)) {
    if (add.disabled) closeButton.focus()
    else add.focus()
  }
}
function extractSchedule() {
  if (kind.value === 'default' && edited?.schedule.kind === 'default') return { kind: 'default' }
  if (kind.value === 'once') {
    const at = new Date($('at').value)
    if (!Number.isFinite(at.getTime()) || (at.getTime() <= Date.now() && edited?.schedule.at !== at.toISOString())) throw new Error('请选择未来的本机日期和时间。')
    return { kind: 'once', at: at.toISOString() }
  }
  const days = weekdays.filter((day) => day.checked).map((day) => +day.value)
  if (!days.length) throw new Error('请选择至少一天。')
  if (kind.value === 'interval') {
    const start = $('start').value, end = $('end').value, every = Number($('every').value)
    if (!timeShape.test(start) || !timeShape.test(end) || start >= end || !Number.isInteger(every) || every < 15 || every > 720) {
      throw new Error('结束时间必须晚于开始时间，间隔为 15–720 分钟。')
    }
    return { kind: 'interval', days, start, end, every }
  }
  const times = [...new Set($('times').value.split(/[，,\s]+/).filter(Boolean))].sort()
  if (!times.length || times.length > 12 || times.some((time) => !timeShape.test(time))) throw new Error('请输入 1–12 个时间，例如 09:30，15:00。')
  return { kind: 'fixed', days, times }
}
async function save(next, id, message = '已保存到这台电脑。') {
  if (busy) return
  busy = true
  focusId = id
  controls()
  rulesNode.querySelectorAll('button').forEach((node) => { node.disabled = true })
  try {
    const answer = await window.pet.savePersonalReminders(next)
    if (!answer?.ok) throw new Error(answer?.message || '保存失败，请重试。')
    rules = answer.rules
    busy = false
    controls()
    showList(focusId)
    say()
    petFeedback.toast(message)
  } catch (error) {
    say(error.message, true)
    if (!overview.hidden) renderRules(focusId)
  } finally {
    busy = false
    controls()
    rulesNode.querySelectorAll('button').forEach((node) => { node.disabled = false })
  }
}
editor.addEventListener('submit', (event) => {
  event.preventDefault()
  if (busy) return
  try {
    const heading = title.value.trim(), text = body.value.trim()
    if (!heading || !text) throw new Error('请填写提醒标题和文字。')
    const [source, roleId, id] = motion.value.split(':')
    const result = { id: editorKey, title: heading, body: text, motion: source === 'local' || source === 'text-only' ? null : motion.value,
      ...(source === 'local' ? { localAction: { roleId, id } } : {}),
      schedule: extractSchedule(), enabled: edited?.enabled ?? true }
    void save(edited ? rules.map((row) => row.id === edited.id ? result : row) : [...rules, result], result.id)
  } catch (error) { say(error.message, true) }
})
kind.addEventListener('change', showSchedule)
add.addEventListener('click', () => openEditor())
retry.addEventListener('click', () => void read())
$('delete').addEventListener('click', async () => {
  const target = edited
  if (!target || busy) return
  const accepted = await petFeedback.confirm({
    title: '删除提醒', message: '删除「' + target.title + '」？',
    detail: '删除后，这台电脑不再弹出这条提醒。', confirmLabel: '删除提醒', destructive: true,
  })
  if (accepted && edited === target && !editor.hidden) {
    void save(rules.filter((row) => row.id !== target.id), undefined, '已删除这台电脑上的提醒。')
  }
})
$('cancel').addEventListener('click', () => { say(); showList(edited?.id) })
closeButton.addEventListener('click', () => window.pet.closePersonalReminders())
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || petFeedback.confirming()) return
  if (!busy && !editor.hidden) $('cancel').click()
  else if (!busy) window.pet.closePersonalReminders()
})
void read()
