'use strict'

const $ = (id) => document.getElementById(id)
const ui = Object.fromEntries(['roles','pick','open-ai-preview','download-reference','download-skill','close','status','stage','preview','preview-label','placeholder','replay','editor','name','speed','frames','cancel','save','list','empty','community-list','community-note','community-more','community-refresh'].map((id) => [id,$(id)]))
const api = window.petActions
const query = new URLSearchParams(location.search)
const player = createActionPreview(ui, api)
const { builtInPreview, straightPreview, display } = player
const search = $('motion-search')
const categories = [...document.querySelectorAll('.segments button')]
const definitions = [
  ['enjoyMusic','享受音乐','interaction'], ['wave','挥手','interaction'], ['loveYou','比心','interaction'], ['jump','跳一跳','interaction'], ['typing','打字','interaction'],
  ['water','喝水','reminder'], ['stretch','伸展','reminder'], ['lunch','吃饭','reminder'], ['look-away','休息眼睛','reminder'], ['end-of-day','下班','reminder'],
  ['missYou','想你','interaction'], ['hug','拥抱','interaction'], ['cheer','加油','interaction'], ['shy','害羞','interaction'],
  ['think','思考','interaction'], ['lookAround','四处看看','interaction'], ['idle','待机','interaction'], ['runLeft','向左跑','interaction'], ['runRight','向右跑','interaction'],
]
const legacy = globalThis.petMotionData
let selectedAction, selectedExtra
let role, draft
let locked = false
let category = 'all', selected = '', cached = []

function setStatus(message = '', error = false) {
  ui.status.textContent = message
  ui.status.hidden = !message
  ui.status.classList.toggle('error', error)
}
function message(error, fallback = '操作失败') {
  return String((typeof error === 'string' ? error : error?.message) || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
function busy(value) {
  locked = value
  ui.pick.disabled = value || !role
  ui['open-ai-preview'].disabled = value || !role
  ui['download-reference'].disabled = value || !role
  ui['download-skill'].disabled = value || !role
  ui.roles.disabled = value || ui.roles.options.length < 2
  ui.cancel.disabled = value
  ui.save.disabled = value || !draft
  updateAssemblyControls()
  $('open-receiving').disabled = value || Boolean(draft) || !role
  for (const button of ui.list.querySelectorAll('button')) button.disabled = value || Boolean(draft)
  community.updateControls()
}
function clearPreview() {
  player.clear()
  selected = ''
  selectedExtra = selectedAction = undefined
  $('edit-scene').hidden=true
  renderAssembly()
  $('preview-meta').hidden = true
}
function hideDraft() {
  draft = undefined
  ui.editor.hidden = true
  ui.save.disabled = true
}
function frameSpeed() {
  const value = Number(ui.speed.value)
  return Number.isInteger(value) && value >= 40 && value <= 1000 ? value : 90
}
function builtIns() {
  if (!role) return []
  return definitions.flatMap(([id,name,group]) => {
    let motion = role.motions?.[id]
    if (!role.motions && role.id === 'chibi-glasses' && legacy) {
      const refs = [['reminder-sprites.webp',legacy.reminderMotions[id]], ['reaction-sprites.webp',legacy.reactionMotions[id]], ['spritesheet.webp',legacy.motions[id]]]
      const [sheet,data] = id === 'typing' ? ['typing-sprites.webp',legacy.typingMotion] : refs.find(([,value]) => value) || []
      if (data) motion = { ...data,sheet,delayMs:data.delay }
    }
    return motion ? [{id,name,group,motion,frameCount:motion.frames.length}] : []
  })
}
function tile(entry,mark,detail,active) {
  const li = document.createElement('li'), button = document.createElement('button')
  const indicator = document.createElement('span'), name = document.createElement('span'), count = document.createElement('span')
  button.type = 'button'
  button.className = 'tile'
  indicator.className = 'mark'
  indicator.setAttribute('aria-hidden','true')
  indicator.textContent = mark
  name.className = 'label'
  name.textContent = entry.name
  count.className = 'count'
  count.textContent = detail
  button.title = entry.name + ' · ' + detail
  if (active !== undefined) button.setAttribute('aria-pressed',String(active))
  button.append(indicator,name,count)
  li.append(button)
  return {li,button,indicator,count}
}
async function selectAction(action, autoplay = true) {
  const key = action.group + ':' + action.id
  const target = role
  const preview = action.motion ? await builtInPreview(action, target) : await straightPreview(await api.load(target.id,action.id),action.name)
  if (role !== target) return
  if (selected !== key) document.querySelector('.action-info-pane').scrollTop = 0
  selected = key
  selectedAction = action
  selectedExtra = action.group === 'custom' ? cached.find((item) => item.id === action.id) ?? action : undefined
  $('edit-scene').hidden=!selectedExtra || !api.saveFlags
  display(preview,autoplay)
  const meta = $('preview-meta')
  meta.textContent = (action.motion ? '内置动作' : '自定义动作') + ' · ' + preview.frames.length + ' 帧'
  meta.hidden = false
  renderAssembly()
  renderActions()
}
function renderActions() {
  const keyword = search.value.trim().toLocaleLowerCase()
  const entries = [...builtIns(), ...cached.map((item) => ({ ...item,group:'custom' }))].filter((item) =>
    (category === 'all' || item.group === category || (category==='favorites' && item.favorite===true)) && (!keyword || item.name.toLocaleLowerCase().includes(keyword)))
  $('motion-count').textContent = entries.length + ' 个动作'
  ui.empty.textContent = keyword ? '没有找到匹配的动作。' : '这一分类还没有动作。'
  ui.list.replaceChildren(...entries.map((action) => {
    const key = action.group + ':' + action.id
    const {li,button} = tile(action,action.favorite?'★':'▷',action.frameCount + ' 帧',selected === key)
    button.disabled = locked || Boolean(draft)
    button.addEventListener('click', async () => {
      if (locked || draft) return
      busy(true)
      setStatus()
      try { await selectAction(action) }
      catch (error) { setStatus(message(error),true) }
      finally { busy(false); if (selected === key) ui.list.querySelector('[aria-pressed="true"]')?.focus() }
    })
    return li
  }))
  ui.empty.hidden = entries.length > 0
}
async function refresh() {
  const target = role
  const entries = await api.list(target.id)
  if (target !== role) return
  cached = entries
  if (selectedExtra) {
    selectedExtra = cached.find(item => item.id === selectedExtra.id)
    renderAssembly()
  }
  renderActions()
  receivePanel.render()
  if ($('standard-assembly').open) updateFriendNameLabels()
}
function showLoadRetry(text, reload) {
  setStatus(text, true)
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = '重试刷新'
  retry.addEventListener('click', async () => {
    if (locked) return
    if (reload) return reload()
    busy(true)
    retry.disabled = true
    retry.textContent = '刷新中…'
    try {
      await refresh()
      setStatus()
    } catch (error) {
      retry.disabled = false
      retry.textContent = '重试刷新'
      petFeedback.toast(message(error, '列表刷新失败。'), 'danger')
    } finally { busy(false) }
  })
  ui.status.append(retry)
}
api?.onLocalChanged((id) => {
  if (role?.id === id) void refresh().catch((error) => setStatus(message(error),true))
})
const community = createCommunityActions({
  $, ui, api, getRole: () => role,
  isBlocked: () => locked || Boolean(draft), busy, setStatus, message, refresh,
  onCacheRemoved: (id) => {
    if (selectedExtra?.id !== id) return
    clearPreview()
  },
})
const loadCommunity = community.load
const reminders = createActionReminders({
  $, api, busy, message, builtIns, renderActions, loadCommunity, refresh,
  ctx: {
    get role() { return role },
    get draft() { return draft },
    get locked() { return locked },
    get cached() { return cached },
    set cached(value) { cached = value },
    get selectedExtra() { return selectedExtra },
    set selectedExtra(value) { selectedExtra = value },
    get selectedAction() { return selectedAction },
  },
})
const { renderAssembly, loadAssembly, updateAssemblyControls, loadFriendNames, updateFriendNameLabels } = reminders

async function chooseRole(id) {
  busy(true)
  setStatus()
  try {
    let next
    try { next = await api.role(id) }
    catch (error) {
      if (role) ui.roles.value = role.id
      showLoadRetry(message(error, '角色资料读取失败。'), () => chooseRole(id))
      return
    }
    ui.roles.value = id
    hideDraft()
    clearPreview()
    role = next
    receivePanel.close()
    category = 'all'
    for (const item of categories) item.setAttribute('aria-pressed', String(item.dataset.category === 'all'))
    search.value = ''
    ui.list.parentElement.scrollTop = 0
    cached = []
    reminders.reset()
    community.reset()
    ui.placeholder.textContent = '选择一个动作预览。'
    renderActions()
    try { await refresh() }
    catch (error) { showLoadRetry(message(error, '动作列表读取失败。')) }
    void loadAssembly()
    const initial = builtIns()[0] || cached[0]
    if (initial) await selectAction(initial.motion ? initial : {...initial,group:'custom'},false)
  } catch (error) {
    setStatus(message(error),true)
    if (role) ui.roles.value = role.id
  } finally { busy(false) }
}
for (const button of categories) button.addEventListener('click', () => {
  category = button.dataset.category
  ui.list.parentElement.scrollTop = 0
  for (const item of categories) item.setAttribute('aria-pressed',String(item === button))
  renderActions()
})
search.addEventListener('input', () => {
  ui.list.parentElement.scrollTop = 0
  renderActions()
})
$('edit-scene').onclick=async()=>{
  if(!selectedExtra || locked || draft || !role)return
  try{await window.petActionScene.open(api,role,selectedExtra,async()=>{await refresh();await loadAssembly()})}
  catch(e){setStatus(message(e),true)}
}
const receivePanel = createReceivingActions({
  $, api, getRole:()=>role, builtIns, getCached:()=>cached,
  isBlocked:()=>locked||Boolean(draft), message,
})
const friendPanel = $('standard-assembly')
const communityPanel = $('community')
$('open-friend-settings').addEventListener('click', () => {
  if (!role || locked) return
  friendPanel.showModal()
  void loadFriendNames()
})
$('open-community').addEventListener('click', () => {
  if (!role || locked) return
  communityPanel.showModal()
  void loadCommunity()
})
for (const panel of [friendPanel, communityPanel]) {
  panel.querySelector('[data-close-panel]').addEventListener('click', () => panel.close())
  panel.addEventListener('keydown', event => {
    if(event.key==='Escape'){
      if(event.isComposing||event.keyCode===229||event.repeat)event.preventDefault()
      event.stopPropagation()
    }
  })
}
ui.roles.addEventListener('change', () => { if (!locked) void chooseRole(ui.roles.value) })
ui['community-refresh'].addEventListener('click', () => void loadCommunity())
ui['community-more'].addEventListener('click', () => void loadCommunity(true))
ui['open-ai-preview'].hidden = new URLSearchParams(location.search).get('aiStudio') !== '1'
ui['open-ai-preview'].addEventListener('click', () => {
  if (!locked && role) api.openAiPreview()
})
ui['download-reference'].addEventListener('click', async () => {
  if (locked || !role) return
  busy(true)
  setStatus('正在准备「' + role.displayName + '」的参考图…')
  try {
    const result = await api.downloadReference(role.id)
    setStatus()
    if (!result.canceled) petFeedback.toast('角色参考图已保存。')
  } catch (error) { setStatus(); petFeedback.toast(message(error, '无法保存角色参考图。'), 'danger') }
  finally { busy(false) }
})
ui['download-skill'].addEventListener('click', async () => {
  if (locked || !role) return
  busy(true)
  setStatus()
  try { await api.downloadSkill(role.id); petFeedback.toast('已在浏览器打开表情 Skill 下载。') }
  catch (error) { setStatus(message(error, '无法打开表情 Skill 下载。'), true) }
  finally { busy(false) }
})
ui.pick.addEventListener('click', async () => {
  if (locked || !role) return
  if (api.privateImport) {
    try { await window.petPrivateImport.open(api,role,ui.roles.options) }
    catch(error) { setStatus(message(error),true) }
    return
  }
  busy(true)
  setStatus()
  try {
    const sheet = await api.pick(role.id)
    if (!sheet) return
    const preview = await straightPreview(sheet,'导入预览')
    draft = sheet
    selectedExtra = undefined
    renderAssembly()
    selected = ''
    ui.name.value = ''
    ui.speed.value = String(sheet.frameMs)
    ui.frames.textContent = sheet.frameCount + ' 帧 · 每帧 ' + sheet.frameWidth + ' × ' + sheet.frameHeight + ' px'
    ui.editor.hidden = false
    display(preview)
    renderActions()
    ui.name.focus()
  } catch (error) {
    hideDraft()
    clearPreview()
    petFeedback.toast('导入失败。' + message(error), 'danger')
  } finally { busy(false) }
})
ui.cancel.addEventListener('click', () => { hideDraft(); clearPreview(); setStatus(); busy(false) })
function replay() { player.replay(draft ? frameSpeed() : undefined) }
ui.replay.addEventListener('click', () => {
  replay()
  // Preview in the pane, and in the active desktop pet when it owns this action.
  if (!locked && !draft && selectedExtra && reminders.configuration?.active && typeof api.tryOut === 'function') {
    void api.tryOut(role.id,selectedExtra.id).catch(() => {})
  }
})
ui.speed.addEventListener('change', () => { if (draft) replay() })
ui.editor.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (locked || !role || !draft || !ui.editor.reportValidity()) return
  const currentDraft = draft, target = role.id, name = ui.name.value, frameMs = Number(ui.speed.value)
  const accepted = await petFeedback.confirm({
    title: '导入并公开动作', message: '将「' + name.trim() + '」上传到公开动作库？',
    detail: '所有桌宠用户都可以查看和下载这个动作。', confirmLabel: '上传并公开', trigger: ui.save,
  })
  if (!accepted || locked || draft !== currentDraft || role?.id !== target) return
  busy(true)
  let saved
  try {
    saved = await api.save(target, currentDraft.draftId, name, frameMs)
    if (saved.publicCacheIncomplete) {
      hideDraft()
      clearPreview()
      setStatus('动作已公开，但本地缓存未完成。可以从公开动作库重新下载。', true)
      void loadCommunity()
      return
    }
    hideDraft()
    selected = 'custom:' + saved.id
    player.rename(saved.name, saved.frameMs)
    setStatus()
    selectedExtra = saved
    selectedAction = undefined
    renderAssembly()
    await refresh()
    void loadCommunity()
    petFeedback.toast('「' + saved.name + '」已导入并公开。')
  } catch (error) {
    const reason = message(error)
    if (saved) showLoadRetry('动作已公开，列表暂未刷新。')
    else petFeedback.toast('导入失败。' + reason, 'danger')
  } finally { busy(false) }
})
ui.close.addEventListener('click', () => api?.close())
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented || $('private-batch')?.open || $('action-scene')?.open || friendPanel.open || communityPanel.open || petFeedback.confirming()) return
  event.preventDefault()
  if (receivePanel.isOpen()) receivePanel.close()
  else api?.close()
})

async function init() {
  busy(true)
  setStatus()
  try {
    if (!api || !query.get('roleId')) throw new Error('请从角色选择进入动作库。')
    let roles
    try { roles = await api.listRoles() }
    catch (error) {
      showLoadRetry(message(error, '角色列表读取失败。'), init)
      busy(false)
      return
    }
    for (const item of roles) {
      const option = document.createElement('option')
      option.value = item.id
      option.textContent = item.displayName
      ui.roles.append(option)
    }
    const id = query.get('roleId')
    if (![...ui.roles.options].some((option) => option.value === id)) {
      const option = document.createElement('option')
      option.value = id
      option.textContent = query.get('roleName') || '当前角色'
      ui.roles.append(option)
    }
    await chooseRole(id)
  } catch (error) { setStatus(message(error),true); busy(false) }
}
void init()
