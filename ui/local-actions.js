'use strict'

const $ = (id) => document.getElementById(id)
const ui = Object.fromEntries(['roles','pick','open-ai-preview','download-reference','download-skill','close','status','stage','preview','preview-label','placeholder','replay','editor','name','speed','frames','cancel','save','list','empty','community-list','community-note','community-more','community-refresh'].map((id) => [id,$(id)]))
const api = window.petActions
const query = new URLSearchParams(location.search)
const context = ui.preview.getContext('2d')
const categories = [...document.querySelectorAll('.segments button')]
const definitions = [
  ['wave','挥手','interaction'], ['loveYou','比心','interaction'], ['jump','跳一跳','interaction'], ['typing','打字','interaction'],
  ['water','喝水','reminder'], ['stretch','伸展','reminder'], ['lunch','吃饭','reminder'], ['look-away','休息眼睛','reminder'], ['end-of-day','下班','reminder'],
  ['missYou','想你','interaction'], ['hug','拥抱','interaction'], ['cheer','加油','interaction'], ['shy','害羞','interaction'],
  ['think','思考','interaction'], ['lookAround','四处看看','interaction'], ['idle','待机','interaction'], ['runLeft','向左跑','interaction'], ['runRight','向右跑','interaction'],
]
const legacy = globalThis.petMotionData
let role, draft, current, previewHandle, cloudNext
let locked = false, cloudLoading = false
let category = 'all', selected = '', cached = []
let selectedExtra, assembly, friendDraft, friendDirty = false, assemblyEpoch = 0
const roleActionsUI = Object.fromEntries(['assembly','assembly-note','assembly-form','assembly-friends','assembly-timer',
  'assembly-save','assembly-remove','assembly-try','assembly-publish','friend-settings','friend-settings-note',
  'friend-settings-list','friend-settings-save','friend-settings-reload'].map((id)=>[id.replaceAll('-', '_'),$(id)]))

function setStatus(message = '', error = false) {
  ui.status.textContent = message
  ui.status.hidden = !message
  ui.status.classList.toggle('error', error)
}
function message(error, fallback = '操作失败') {
  return String(error?.message || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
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
  for (const button of ui.list.querySelectorAll('button')) button.disabled = value || Boolean(draft)
  for (const button of ui['community-list'].querySelectorAll('button')) button.disabled = value || Boolean(draft) || button.dataset.compatible === 'false'
}
function clearPreview() {
  cancelAnimationFrame(previewHandle)
  current = undefined
  selected = ''
  selectedExtra = undefined
  roleActionsUI.assembly.hidden = true
  ui.stage.hidden = ui.replay.hidden = ui['preview-label'].hidden = true
  ui.placeholder.hidden = false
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
async function decode(url) {
  const image = new Image()
  image.src = url
  try { await image.decode() } catch { throw new Error('图集无法解码，请检查素材') }
  return image
}
const timing = (value, frames) => Array.isArray(value) ? value : frames.map(() => value)
async function builtInPreview(item) {
  const m = item.motion
  const width = role.cellWidth || 192, height = role.cellHeight || 208
  const url = role.motions
    ? (await api.motionAsset(role.id, item.id)) || '../assets/roles/' + role.id + '/' + m.sheet
    : '../assets/' + m.sheet
  const image = await decode(url)
  if ((m.row+1)*height > image.naturalHeight || m.frames.some((column) => (column+1)*width > image.naturalWidth)) throw new Error('动作帧超出图集')
  const effects = m.effectFrames && role.effects ? await decode('../assets/roles/' + role.id + '/effects.svg').catch(() => undefined) : undefined
  return { name: item.name, width, height, image, row: m.row, frames: m.frames, delays: timing(m.delayMs,m.frames), effects, effectFrames: m.effectFrames }
}
async function straightPreview(sheet,name) {
  const image = await decode(sheet.imageUrl)
  if (image.naturalWidth !== sheet.frameWidth * sheet.frameCount || image.naturalHeight !== sheet.frameHeight) throw new Error('图集尺寸与动作帧数不一致')
  const frames = Array.from({length:sheet.frameCount}, (_,i) => i)
  return { name, width: sheet.frameWidth, height: sheet.frameHeight, image, row:0, frames, delays:timing(sheet.frameMs,frames) }
}
function display(preview, autoplay = true) {
  cancelAnimationFrame(previewHandle)
  current = preview
  const { name,width,height,image,row,frames,delays,effects,effectFrames } = preview
  ui.stage.hidden = ui.replay.hidden = ui['preview-label'].hidden = false
  ui['preview-label'].textContent = name
  ui.placeholder.hidden = true
  ui.preview.width = width
  ui.preview.height = height
  const draw = (i) => {
    context.clearRect(0,0,width,height)
    context.drawImage(image,frames[i]*width,row*height,width,height,0,0,width,height)
    if (effects && effectFrames[i] >= 0 && (effectFrames[i]+1)*width <= effects.naturalWidth)
      context.drawImage(effects,effectFrames[i]*width,0,width,height,0,0,width,height)
  }
  draw(0)
  if (!autoplay || frames.length < 2) return
  let deadline = performance.now() + delays[0], index = 0
  const tick = (now) => {
    const previous = index
    while (now >= deadline && index < frames.length-1) deadline += delays[++index]
    if (index !== previous) draw(index)
    if (index < frames.length-1) previewHandle = requestAnimationFrame(tick)
  }
  previewHandle = requestAnimationFrame(tick)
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
  const preview = action.motion ? await builtInPreview(action) : await straightPreview(await api.load(role.id,action.id),action.name)
  selected = key
  selectedExtra = action.group === 'custom' ? cached.find((item) => item.id === action.id) ?? action : undefined
  display(preview,autoplay)
  renderAssembly()
  renderActions()
}
function prefItems(prefs = assembly?.preferences?.data) {
  // 先采用服务端保存的顺序，再接上还没有配置过的默认项。
  return prefs ? [...prefs.items.map((item) => ({...item})), ...(prefs.defaults || []).filter(({id}) => !prefs.items.some((row) => row.id === id))
    .map(({id}) => ({id}))] : []
}
function readExtraAllowed() {
  return selectedExtra?.publicAssetId && assembly?.preferences?.data?.items
    .some(({id, hidden}) => id === 'public-action-' + selectedExtra.publicAssetId && !hidden) || false
}
function updateAssemblyControls() {
  const form = roleActionsUI
  const pref = assembly?.preferences
  const local = selectedExtra && assembly?.local.some((item) => item.id === selectedExtra.id)
  form.assembly_timer.disabled = locked || !assembly || !selectedExtra
  form.assembly_publish.hidden=Boolean(selectedExtra?.publicAssetId)||!selectedExtra||typeof api.publishLocalAction!=='function';
  form.assembly_publish.disabled=locked||!pref?.ok;
  form.assembly_friends.disabled = locked || !selectedExtra?.publicAssetId || !pref?.ok
  form.assembly_save.disabled = locked || !assembly || !selectedExtra
  form.assembly_remove.disabled = locked || !assembly || !selectedExtra
  form.assembly_remove.hidden = !local && !readExtraAllowed()
  form.assembly_try.disabled = locked || !assembly?.active || !selectedExtra
  form.friend_settings_reload.disabled = locked
  form.friend_settings_list.inert = locked
  form.friend_settings_save.disabled = locked || !pref?.ok || !friendDirty
}
function renderAssembly() {
  const form = roleActionsUI
  form.assembly.hidden = !selectedExtra || Boolean(draft)
  if (!selectedExtra) return
  const local = assembly?.local.find((item) => item.id === selectedExtra.id)
  const allowed = readExtraAllowed()
  form.assembly_timer.checked = local?.forTimer ?? false
  form.assembly_friends.checked = allowed
  form.assembly_save.textContent = local || allowed ? '保存用途' : '装配到当前角色'
  form.assembly_note.textContent = !assembly ? '装配设置暂不可用。'
    : !assembly.preferences?.ok ? (assembly.preferences?.message || '这个角色只支持本机装配。')
    : !selectedExtra.publicAssetId ? '本机动作不会发给好友。先手动公开，再勾选「好友可以发给我」。'
    : '不勾选用途也可以收藏；试播不会向好友发消息。'
  updateAssemblyControls()
}
function renderFriendSettings(reset = false) {
  const form = roleActionsUI
  const result = assembly?.preferences
  if (reset) {
    friendDraft = prefItems(result?.data)
    friendDirty = false
  }
  const defaults = new Map(result?.data?.defaults?.map((item) => [item.id, item.label]))
  const extras = new Map(cached.filter((item) => item.publicAssetId)
    .map((item) => ['public-action-' + item.publicAssetId, item.name]))
  form.friend_settings_note.textContent = !assembly ? '无法读取角色设置。'
    : !result?.ok ? (result?.message || '此角色只支持本机装配。')
    : !friendDraft.length ? '这个角色没有可用的提醒动作。' : '修改显示名、顺序和可见性，不改变动画。'
  function moveRow(index, offset) {
    const target = index + offset
    if (locked || target < 0 || target >= friendDraft.length) return
    ;[friendDraft[index], friendDraft[target]] = [friendDraft[target], friendDraft[index]]
    friendDirty = true
    renderFriendSettings()
    form.friend_settings_list.children[target]?.querySelector('input')?.focus()
  }
  form.friend_settings_list.replaceChildren(...friendDraft.map((row, index) => {
    const line = document.createElement('div')
    line.className = 'friend-setting'
    const title = defaults.get(row.id) ?? extras.get(row.id) ?? (row.id.startsWith('public-action-') ? '额外动作' : '旧提醒')
    const name = document.createElement('label')
    name.className = 'friend-setting-name'
    const input = Object.assign(document.createElement('input'), { value: row.label ?? '', placeholder: title, maxLength: 24 })
    input.addEventListener('input', () => {
      row.label = input.value.trim() || undefined
      friendDirty = true
      updateAssemblyControls()
    })
    name.append(title, input)
    const controls = document.createElement('span')
    controls.className = 'friend-setting-buttons'
    const check = document.createElement('label')
    check.className = 'friend-setting-check'
    const shown = Object.assign(document.createElement('input'), {type: 'checkbox', checked: !row.hidden})
    shown.setAttribute('aria-label', '允许好友发送' + title)
    shown.addEventListener('change', () => { row.hidden = !shown.checked; friendDirty = true; updateAssemblyControls() })
    check.append(shown, '显示')
    const step = (label, offset) => {
      const b = Object.assign(document.createElement('button'), {type:'button', textContent: label,
        disabled: index + offset < 0 || index + offset >= friendDraft.length})
      b.setAttribute('aria-label', label + '「' + title + '」')
      b.addEventListener('click', () => moveRow(index, offset))
      return b
    }
    controls.append(check, step('上移',-1), step('下移',1))
    line.append(name,controls)
    return line
  }))
  updateAssemblyControls()
}
async function loadAssembly() {
  const target = role
  if (!target || typeof api.assembly !== 'function') return
  const epoch = ++assemblyEpoch
  roleActionsUI.friend_settings_note.textContent = '正在读取设置…'
  try {
    const next = await api.assembly(target.id)
    if (target !== role || epoch !== assemblyEpoch) return
    assembly = next
  } catch {
    if (target !== role || epoch !== assemblyEpoch) return
    assembly = undefined
  }
  renderAssembly()
  renderFriendSettings(true)
}
async function saveExtra(remove = false) {
  if (locked || !selectedExtra || !assembly) return
  const item = selectedExtra, target = role.id, form = roleActionsUI
  const existingAllowed = readExtraAllowed()
  const friends = !remove && form.assembly_friends.checked
  const timer = Boolean(form.assembly_timer.checked)
  const result = assembly.preferences
  if (friends !== existingAllowed && friendDirty) {
    form.assembly_note.textContent = '请先保存或刷新下面的好友提醒设置。'
    return
  }
  busy(true)
  let localSaved = false
  try {
    assembly.local = await api.saveLocalAssembly(target, item.id, remove ? null : timer)
    localSaved = true
    if (friends !== existingAllowed && result?.ok && item.publicAssetId) {
      const id = 'public-action-' + item.publicAssetId
      const rows = prefItems(result.data)
      const existing = rows.find((row) => row.id === id)
      if (existing) existing.hidden = !friends
      else if (friends) rows.push({id})
      const outcome = await api.saveFriendSettings(target, rows, result.data.revision)
      if (!outcome?.ok) throw new Error(outcome?.message || '好友权限未更新，请重试。')
      assembly.preferences = outcome
      renderFriendSettings(true)
    }
    renderAssembly()
    form.assembly_note.textContent = remove
      ? '已移除本机装配；现有定时仍保留，只显示文字。' + (result?.ok ? '' : '好友权限未更改。') :
      '已保存「' + item.name + '」的用途。'
  } catch (error) {
    if (friends !== existingAllowed) await loadAssembly()
    else renderAssembly()
    form.assembly_note.textContent = (localSaved ? '本机设置已保存。' : '') + message(error)
  } finally { busy(false) }
}
const publishDialog=$('publish-action-confirm')
roleActionsUI.assembly_publish.addEventListener('click',()=>{
  if(locked||!selectedExtra||selectedExtra.publicAssetId||!assembly?.preferences?.ok||publishDialog.open)return
  $('publish-action-detail').textContent='公开「'+selectedExtra.name+'」后，所有用户都能在公开动作库看到它。公开不会自动开放好友提醒。'
  publishDialog.returnValue='cancel'
  publishDialog.showModal()
})
publishDialog.addEventListener('close',async()=>{
  if(publishDialog.returnValue!=='publish'||locked||!role||!selectedExtra||selectedExtra.publicAssetId)return
  const item=selectedExtra,target=role.id
  busy(true)
  roleActionsUI.assembly_note.textContent='正在上传并公开…'
  try{
    const saved=await api.publishLocalAction(target,item.id)
    if(!saved?.publicAssetId)throw new Error('未能确认公开结果，可重试。')
    selectedExtra=saved
    cached=cached.map(row=>row.id===saved.id?saved:row)
    renderActions()
    renderAssembly()
    roleActionsUI.assembly_note.textContent='已公开入库。勾选「好友可以发给我」，再保存用途。'
    void loadCommunity()
  }catch(error){roleActionsUI.assembly_note.textContent=message(error,'未能公开，可重试。')}
  finally{
    busy(false)
    const next=selectedExtra?.publicAssetId?roleActionsUI.assembly_friends:roleActionsUI.assembly_publish
    next.focus({preventScroll:true})
  }
})
roleActionsUI.assembly_form.addEventListener('submit', (event) => { event.preventDefault(); void saveExtra() })
roleActionsUI.assembly_remove.addEventListener('click', () => void saveExtra(true))
roleActionsUI.assembly_try.addEventListener('click', async () => {
  if (locked || !selectedExtra) return
  busy(true)
  try {
    await api.tryOut(role.id, selectedExtra.id)
    roleActionsUI.assembly_note.textContent = '已在桌面试播，没有发送任何消息。'
  } catch (error) { roleActionsUI.assembly_note.textContent = message(error) }
  finally { busy(false) }
})
roleActionsUI.friend_settings_reload.addEventListener('click', async () => {
  if (locked) return
  busy(true)
  try { await loadAssembly() }
  finally { busy(false) }
})
roleActionsUI.friend_settings.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (locked || !friendDirty || !assembly?.preferences?.ok) return
  busy(true)
  try {
    const data = assembly.preferences.data
    const result = await api.saveFriendSettings(role.id, friendDraft, data.revision)
    if (!result?.ok) throw new Error(result?.message || '好友设置未保存。')
    assembly.preferences = result
    renderAssembly()
    renderFriendSettings(true)
    roleActionsUI.friend_settings_note.textContent = '好友提醒设置已保存。'
  } catch (error) { roleActionsUI.friend_settings_note.textContent = message(error) }
  finally { busy(false) }
})
function renderActions() {
  const entries = [...builtIns(), ...cached.map((item) => ({ ...item,group:'custom' }))].filter((item) => category === 'all' || item.group === category)
  ui.list.replaceChildren(...entries.map((action) => {
    const key = action.group + ':' + action.id
    const {li,button} = tile(action,'▷',action.frameCount + ' 帧',selected === key)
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
  cached = await api.list(role.id)
  renderActions()
}
async function loadCommunity(append = false) {
  if (!role || cloudLoading || (append && !cloudNext)) return
  const target = role.id
  const cloud = ui['community-list'], note = ui['community-note'], more = ui['community-more']
  cloudLoading = true
  more.disabled = true
  note.textContent = '正在获取公开动作…'
  try {
    const page = await api.listPublic(append ? cloudNext : undefined)
    if (target !== role.id) return
    if (!append) cloud.replaceChildren()
    for (const entry of page.items) {
      const detail = !entry.compatible ? (entry.incompatibility || '尺寸不符') : entry.cachedId ? entry.frameCount + ' 帧' : '下载'
      const {li,button,indicator,count} = tile(entry,entry.cachedId ? '▷' : '↓',detail)
      button.dataset.compatible = String(entry.compatible)
      button.disabled = locked || Boolean(draft) || !entry.compatible
      button.title = entry.name + ' · ' + (!entry.compatible ? detail : entry.frameWidth + ' × ' + entry.frameHeight + ' px / 帧')
      button.addEventListener('click', async () => {
        if (locked || draft || !entry.compatible) return
        busy(true)
        setStatus()
        try {
          if (!entry.cachedId || !cached.find((item) => item.id === entry.cachedId)?.publicAssetId) {
            note.textContent = '正在读取「' + entry.name + '」…'
            const saved = await api.installPublic(entry.id)
            entry.cachedId = saved.id
            indicator.textContent = '▷'
            count.textContent = entry.frameCount + ' 帧'
            await refresh()
            note.textContent = '已缓存。预览后可以为选中的角色装配。'
          }
          await selectAction({id:entry.cachedId,group:'custom',name:entry.name})
        } catch (error) { note.textContent = message(error,'无法下载或预览。') }
        finally { busy(false) }
      })
      cloud.append(li)
    }
    cloudNext = page.next
    note.textContent = cloud.children.length ? '' : '还没有公开动作。'
  } catch {
    if (target !== role.id) return
    cloudNext = undefined
    note.textContent = '公开动作库暂不可用，已缓存的动作仍可使用。'
  } finally {
    cloudLoading = false
    if (target !== role.id) void loadCommunity()
    else { more.hidden = !cloudNext; more.disabled = false }
  }
}
async function chooseRole(id) {
  busy(true)
  setStatus()
  try {
    const next = await api.role(id)
    hideDraft()
    clearPreview()
    role = next
    assembly = undefined
    friendDraft = []
    friendDirty = false
    renderFriendSettings()
    cached = []
    cloudNext = undefined
    ui['community-list'].replaceChildren()
    ui['community-more'].hidden = true
    ui.placeholder.textContent = '选择一个动作预览。'
    renderActions()
    void loadCommunity()
    await refresh()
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
  for (const item of categories) item.setAttribute('aria-pressed',String(item === button))
  renderActions()
})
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
    setStatus(result.canceled ? '' : '角色参考图已保存。')
  } catch (error) { setStatus(message(error, '无法保存角色参考图。'), true) }
  finally { busy(false) }
})
ui['download-skill'].addEventListener('click', async () => {
  if (locked || !role) return
  busy(true)
  setStatus()
  try { await api.downloadSkill(role.id); setStatus('已在浏览器打开表情 Skill 下载。') }
  catch (error) { setStatus(message(error, '无法打开表情 Skill 下载。'), true) }
  finally { busy(false) }
})
ui.pick.addEventListener('click', async () => {
  if (locked || !role) return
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
    setStatus(message(error),true)
  } finally { busy(false) }
})
ui.cancel.addEventListener('click', () => { hideDraft(); clearPreview(); setStatus(); busy(false) })
function replay() {
  if (current) display(draft ? {...current,delays:timing(frameSpeed(),current.frames)} : current)
}
ui.replay.addEventListener('click',replay)
ui.speed.addEventListener('change', () => { if (draft) replay() })
ui.editor.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (locked || !draft || !ui.editor.reportValidity()) return
  busy(true)
  try {
    const saved = await api.save(role.id,draft.draftId,ui.name.value,Number(ui.speed.value))
    hideDraft()
    selected = 'custom:' + saved.id
    if (current) display({...current,name:saved.name,delays:timing(saved.frameMs,current.frames)},false)
    setStatus('「' + saved.name + '」已公开并缓存，尚未装配。')
    await refresh()
    selectedExtra = saved
    renderAssembly()
    void loadCommunity()
  } catch (error) { setStatus(message(error),true) }
  finally { busy(false) }
})
ui.close.addEventListener('click', () => api?.close())
window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !publishDialog.open) api?.close() })

async function init() {
  busy(true)
  try {
    if (!api || !query.get('roleId')) throw new Error('请从角色选择进入动作库。')
    const roles = await api.listRoles()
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
    ui.roles.value = id
    await chooseRole(id)
  } catch (error) { setStatus(message(error),true); busy(false) }
}
void init()
