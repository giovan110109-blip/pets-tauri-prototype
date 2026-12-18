'use strict'
const $ = (id) => document.getElementById(id)
const closeButton = $('close'), add = $('add'), retry = $('retry'), status = $('status')
const overview = $('overview'), editor = $('editor'), editorStatus = $('editor-status'), rulesNode = $('rules'), empty = $('empty'), kind = $('kind')
const title = $('title'), body = $('body'), motion = $('motion')
const snoozeChips=[...document.querySelectorAll('[name=snooze-default]')]
const weekdays = [...$('weekdays').querySelectorAll('input')]
const motionNames = { wave: '挥手', water: '喝水', stretch: '伸懒腰', 'look-away': '远眺',
  lunch: '吃饭', 'end-of-day': '下班', missYou: '想你', loveYou: '比心', hug: '拥抱', cheer: '加油',
  shy: '害羞', think: '思考', jump: '跳跃', lookAround: '看一看', typing: '打字' }
let reminderTab='today'
let requestedOccurrence,focusedOccurrence
function openOccurrenceFromHash(){
  if(!location.hash)return
  try{requestedOccurrence=decodeURIComponent(location.hash.slice(1))}catch{return}
  history.replaceState(null,'',location.pathname+location.search)
  selectReminderTab('today');renderToday()
}
window.addEventListener('hashchange',openOccurrenceFromHash)
let today=[],agendaStamp,agendaSequence=0,agendaBusy=false,previewTimer,previewRev=0
let rules = [], actionChoices = [], baseMotions = [], limit = 0, edited, duplicateOf, draftSchedule, editorEnabled, editorKey, focusId, busy = false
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

}
const timeShape = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function say(text = '', error = false) {
  const feedback = editor.hidden ? status : editorStatus
  petFeedback.callout(feedback, text, error ? 'danger' : 'brand')
  petFeedback.callout(editor.hidden ? editorStatus : status)
}
function controls() {
  add.disabled = busy || rules.length >= limit
  $('choose-template').disabled=add.disabled
  retry.disabled = busy
  $('editor-back').disabled = busy
  editor.querySelectorAll('button, input, select, textarea').forEach((control) => { control.disabled = busy })
}
function labelSchedule(s) {
  if (s.kind === 'default' || s.kind === 'preset') return '内置时段'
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
const timelineLabels={done:'已完成',snoozed:'已推迟',waiting:'待提醒',skipped:'已跳过',shown:'已提醒',quiet:'专注或免打扰时已静默',missed:'已错过'}
function renderToday(){
  const list=$('agenda-list')
  if(!list)return
  list.replaceChildren()
  if(!today.length){const row=document.createElement('li');row.className='agenda-empty';row.textContent='今天没有定时提醒。';list.append(row);return}
  const sorted=[...today].sort((a,b)=>new Date(a.at)-new Date(b.at))
  let lastPeriod=''
  for(const entry of sorted){
    const period=new Date(entry.at).getHours()<12?'上午':'下午'
    if(period!==lastPeriod){
      const label=document.createElement('li'),name=document.createElement('h2')
      label.className='agenda-period';name.textContent=period;label.append(name)
      const count=sorted.filter(e=>(new Date(e.at).getHours()<12?'上午':'下午')===period&&e.status==='done').length
      if(count){const n=document.createElement('small');n.textContent=count+' 项已完成';label.append(n)}
      list.append(label);lastPeriod=period
    }
    const row=document.createElement('li'),clock=document.createElement('time'),copy=document.createElement('div'),name=document.createElement('strong'),state=document.createElement('span')
    row.className='agenda-row';row.dataset.state=entry.status;clock.textContent=new Date(entry.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
    clock.dateTime=new Date(entry.at).toISOString()
    name.textContent=entry.title
    state.textContent=timelineLabels[entry.status]||'待提醒';state.dataset.state=entry.status
    copy.append(name,state);row.append(clock,copy)
    const skipToday=()=>{
      const skip=createButton('今天跳过',()=>void occurrence('skip',entry))
      skip.className+=' agenda-skip'
      skip.setAttribute('aria-label','今天跳过 '+entry.title)
      skip.disabled ||= agendaBusy
      return skip
    }
    if(entry.status==='snoozed'){
      const undo=createButton('撤销推迟',()=>void occurrence('undo',entry))
      undo.disabled ||= agendaBusy
      const done=createButton('完成',()=>void occurrence('done',entry),'primary');done.disabled ||= agendaBusy
      const actions=document.createElement('div');actions.className='agenda-actions';actions.append(undo,done);row.append(actions)
    } else if(entry.status==='shown'){
      const done=createButton('完成',()=>void occurrence('done',entry),'soft');done.disabled ||= agendaBusy
      const actions=document.createElement('div');actions.className='agenda-actions';actions.append(skipToday(),done);row.append(actions)
    } else if(entry.status==='waiting'){
      row.append(skipToday())
    }
    if(requestedOccurrence===entry.key){
      requestedOccurrence=undefined;focusedOccurrence=entry.key
      row.tabIndex=-1
      queueMicrotask(()=>{if(row.isConnected){row.scrollIntoView({block:'nearest'});row.focus({preventScroll:true})}})
    }
    if(focusedOccurrence===entry.key)row.dataset.highlighted='true'
    list.append(row)
  }
}
async function occurrence(op,entry){
  if(agendaBusy||busy)return
  agendaBusy=true
  renderToday()
  try{
    const res=await window.pet.reminderAction(op,entry.key)
    if(!res.ok) throw new Error(res.message||'无法更新这条提醒。')
    say()
  }catch(error){say(error.message,true)}
  finally{agendaBusy=false;await refreshToday();renderToday()}
}
async function refreshToday(){
  if(!window.pet.todayReminders||overview.hidden||document.visibilityState==='hidden')return
  const sequence=++agendaSequence
  try{
    const res=await window.pet.todayReminders()
    if(!res.ok||sequence!==agendaSequence)return
    const stamp=JSON.stringify(res.today)
    if(stamp!==agendaStamp){today=res.today;agendaStamp=stamp;renderToday()}
  } catch{/* Keep previous timeline when this local query fails. */}
}
function renderRules(aim) {
  rulesNode.replaceChildren()
  const visible=reminderTab==='paused'?rules.filter(rule=>!rule.enabled):rules
  empty.hidden = visible.length > 0 || limit === 0
  empty.textContent=reminderTab==='paused'?'没有已暂停的提醒。':'还没有提醒规则。'
  for (const rule of visible) {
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
    const copy=createButton('复制',()=>openEditor(rule,true))
    copy.disabled ||= rules.length>=limit
    copy.setAttribute('aria-label','复制「'+rule.title+'」')
    if(rules.length>=limit)copy.title='已达提醒规则上限'
    wrapper.append(toggle, edit, copy)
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
    today = answer.today || [];agendaStamp=JSON.stringify(today)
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
    renderToday()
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
function copyTitle(original){
  const existing=new Set(rules.map(rule=>rule.title))
  for(let count=1;count<=rules.length+1;count++){
    const suffix=count===1?'（副本）':'（副本 '+count+'）'
    let name=''
    for(const char of original){
      if(name.length+char.length+suffix.length>24)break
      name+=char
    }
    const candidate=name+suffix
    if(!existing.has(candidate))return candidate
  }
}
function openEditor(rule,copy=false) {
  if (busy || (!rule || copy) && rules.length >= limit) return
  let id=copy?undefined:rule?.id
  if(!id){
    for(let attempt=0;attempt<4&&!id;attempt++){
      const candidate=crypto.randomUUID()
      if(!rules.some(r=>r.id===candidate))id=candidate
    }
    if(!id){say('未能生成新的提醒编号，请重试。',true);return}
  }
  edited=copy?undefined:rule
  duplicateOf=copy?rule.id:undefined
  editorEnabled=rule?.enabled??true
  editorKey=id
  let schedule=rule?.schedule??{kind:'fixed',days:[0,1,2,3,4,5,6],times:['09:30']}
  if(copy&&schedule.kind==='default')schedule={kind:'preset',name:rule.id}
  draftSchedule=schedule
  $('editor-title').textContent=copy?'复制提醒':rule?'编辑提醒':'新增提醒'
  const minutes=rule?.snoozeMinutes??10
  const chip=[5,10,30].includes(minutes)?String(minutes):'custom'
  for(const input of snoozeChips)input.checked=input.value===chip
  $('snooze-custom').value=chip==='custom'?minutes:''
  $('remind-during-focus').checked=rule?.remindDuringFocus===true
  showSnoozeCustom()
  $('window-title').textContent=$('editor-title').textContent
  title.value=copy?copyTitle(rule.title):rule?.title??''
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
  const builtIn=schedule.kind==='default'||schedule.kind==='preset'
  kind.querySelector('[value="default"]').hidden=!builtIn
  kind.value=builtIn?'default':schedule.kind
  weekdays.forEach((node) => { node.checked = (schedule.days ?? [0, 1, 2, 3, 4, 5, 6]).includes(+node.value) })
  $('times').value = schedule.kind === 'fixed' ? schedule.times.join('，') : '09:30'
  $('start').value = schedule.kind === 'interval' ? schedule.start : '09:00'
  $('end').value = schedule.kind === 'interval' ? schedule.end : '17:00'
  $('every').value = schedule.kind === 'interval' ? schedule.every : 60
  $('at').value = schedule.kind === 'once' ? utcAsLocal(schedule.at) : ''
  $('delete').hidden = !edited
  overview.hidden = true
  editor.hidden = false
  $('editor-back').hidden=false
  say()
  showSchedule()
  title.focus()
  schedulePreview()
  if(copy&&schedule.kind==='once'&&new Date(schedule.at).getTime()<=Date.now()){
    say('原规则的时间已过，请重新选择日期和时间。',true)
  }
}
function showList(id) {
  editor.hidden = true
  $('editor-back').hidden=true
  $('window-title').textContent='定时提醒'
  editorStatus.textContent = ''
  overview.hidden = false
  renderRules(id)
  void refreshToday()
  if (!id || !rules.some((r) => r.id === id)) {
    if (add.disabled) closeButton.focus()
    else add.focus()
  }
}
function showSnoozeCustom(){
  const custom=snoozeChips.some(input=>input.checked&&input.value==='custom')
  $('snooze-custom-field').hidden=!custom
  $('snooze-custom').required=custom
}
for(const node of snoozeChips)node.addEventListener('change',showSnoozeCustom)
function extractSnooze(){
  const selected=snoozeChips.find(input=>input.checked)?.value??'10'
  const minutes=Number(selected==='custom'?$('snooze-custom').value:selected)
  if(!Number.isInteger(minutes)||minutes<1||minutes>1440)throw new Error('请输入 1–1440 分钟。')
  return minutes
}
function extractSchedule() {
  if (kind.value==='default'&&['default','preset'].includes(draftSchedule?.kind))return draftSchedule
  if (kind.value === 'once') {
    const at = new Date($('at').value)
    if (!Number.isFinite(at.getTime()) || (at.getTime() <= Date.now() && edited?.schedule.at !== at.toISOString())) throw new Error('请选择未来的本机日期和时间。')
    if(utcAsLocal(at.toISOString())!==$('at').value.slice(0,16))throw new Error('这个本机时间不存在，请换一个时间。')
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
  const parts=$('times').value.split(/[，,\s]+/).filter(Boolean)
  const times = [...new Set(parts)].sort()
  if(parts.length!==times.length)throw new Error('提醒时间有重复，请删除重复项。')
  if (!times.length || times.length > 12 || times.some((time) => !timeShape.test(time))) throw new Error('请输入 1–12 个时间，例如 09:30，15:00。')
  return { kind: 'fixed', days, times }
}
function schedulePreview(){
  if (!$('next-trigger')||!window.pet.previewReminder)return
  clearTimeout(previewTimer)
  const rev=++previewRev
  previewTimer=setTimeout(async()=>{
    const field=$('next-trigger')
    if(editor.hidden)return
    try{
      const draft={id:editorKey,title:title.value.trim()||'提醒',body:body.value.trim()||'预览',motion:null,
        enabled:editorEnabled,schedule:extractSchedule()}
      const res=await window.pet.previewReminder(draft)
      if(rev!==previewRev||editor.hidden)return
      field.textContent=!res?.ok?(res?.message||'暂时无法计算时间。'):
        Number.isFinite(res.next)?'下次提醒 · '+new Date(res.next).toLocaleString('zh-CN',{month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit'}):
        draft.enabled?'没有排定的下一次提醒':'此规则已停用'
    }catch(error){if(rev===previewRev&&!editor.hidden)field.textContent=error.message}
  },160)
}
editor.addEventListener('input',schedulePreview)
editor.addEventListener('change',schedulePreview)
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
    if(!overview.hidden)renderRules(focusId)
  }
}
editor.addEventListener('submit', (event) => {
  event.preventDefault()
  if (busy) return
  try {
    const heading = title.value.trim(), text = body.value.trim()
    if (!heading || !text) throw new Error('请填写提醒标题和文字。')
    if(!edited && rules.length>=limit)throw new Error('已达提醒规则上限。')
    if(!edited && rules.some(rule=>rule.id===editorKey))throw new Error('提醒编号已存在，请重新新建。')
    if(duplicateOf&&rules.some(rule=>rule.title===heading))throw new Error('这个提醒名称已存在，请给副本换一个名称。')
    const [source, roleId, id] = motion.value.split(':')
    const result = { id: editorKey, title: heading, body: text, motion: source === 'local' || source === 'text-only' ? null : motion.value,
      ...(source === 'local' ? { localAction: { roleId, id } } : {}),
      schedule: extractSchedule(), enabled:editorEnabled,
      snoozeMinutes:extractSnooze(),remindDuringFocus:$('remind-during-focus').checked }
    void save(edited ? rules.map((row) => row.id === edited.id ? result : row) : [...rules, result], result.id)
  } catch (error) { say(error.message, true) }
})
function selectReminderTab(tab){
  reminderTab=tab
  $('agenda').hidden=tab!=='today';$('rule-page').hidden=tab==='today'
  $('context-container').hidden=tab!=='rules'
  for(const node of document.querySelectorAll('[data-reminder-tab]'))node.setAttribute('aria-pressed',String(node.dataset.reminderTab===tab))
  renderRules()
}
for(const node of document.querySelectorAll('[data-reminder-tab]')) node.addEventListener('click',()=>selectReminderTab(node.dataset.reminderTab))
function showTemplates(show){
  $('templates').hidden=!show
  $('choose-template').setAttribute('aria-expanded',String(show))
}
$('choose-template').addEventListener('click',()=>showTemplates($('templates').hidden))
const templateDrafts={water:['喝水','起来喝杯水吧。','10:00'],stretch:['活动肩颈','站起来，让肩颈休息一下。','15:00'],'look-away':['远眺','离开屏幕，看看远处。','16:00']}
for(const node of document.querySelectorAll('[data-template]')) node.addEventListener('click',()=>{
  if(add.disabled)return
  const key=node.dataset.template,[name,text,time]=templateDrafts[key]
  showTemplates(false);openEditor()
  title.value=name;body.value=text;$('times').value=time
  if(baseMotions.includes(key))motion.value=key
  schedulePreview()
})
kind.addEventListener('change', showSchedule)
add.addEventListener('click', () => {showTemplates(false);openEditor()})
retry.addEventListener('click', () => void read())
let agendaTick,focusTick
function pauseReminderWindow(){
  ++agendaSequence;++previewRev
  clearTimeout(previewTimer);clearInterval(agendaTick);clearInterval(focusTick)
  agendaTick=focusTick=undefined
}
function resumeReminderWindow(){
  if(document.visibilityState==='hidden')return
  if(agendaTick===undefined)agendaTick=setInterval(()=>void refreshToday(),15_000)
  if(focusTick===undefined&&contextPanel)focusTick=setInterval(()=>{
    if(!contextPanel.hidden&&contextUntil)focusButton()
  },1000)
  if(!editor.hidden)schedulePreview()
  else void refreshToday()
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')pauseReminderWindow()
  else resumeReminderWindow()
})
window.addEventListener('focus',resumeReminderWindow)
window.addEventListener('pagehide',pauseReminderWindow)
resumeReminderWindow()
$('delete').addEventListener('click', async () => {
  const target = edited
  if (!target || busy) return
  const accepted = await petFeedback.confirm({
    title: '删除提醒', message: '删除「' + target.title + '」？',
    detail: '删除后，这台电脑不再弹出这条提醒。', confirmLabel: '删除提醒', destructive: true, trigger: $('delete'),
  })
  if (accepted && edited === target && !editor.hidden) {
    void save(rules.filter((row) => row.id !== target.id), undefined, '已删除这台电脑上的提醒。')
  }
})
const cancelEditor=()=>{if(!busy&&!editor.hidden){say();showList(edited?.id??duplicateOf)}}
$('cancel').addEventListener('click',cancelEditor)
$('editor-back').addEventListener('click',cancelEditor)
closeButton.addEventListener('click', () => window.pet.closePersonalReminders())
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented || busy || petFeedback.confirming()) return
  event.preventDefault?.()
  if(!editor.hidden)cancelEditor()
  else window.pet.closePersonalReminders()
})
void read()

openOccurrenceFromHash()
