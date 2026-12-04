'use strict'

const $ = (id) => document.getElementById(id)
const ui = Object.fromEntries(['roles','pick','open-ai-preview','download-reference','download-skill','close','status','stage','preview','preview-label','placeholder','replay','editor','name','speed','frames','cancel','save','list','empty','community-list','community-note','community-more','community-refresh'].map((id) => [id,$(id)]))
const api = window.petActions
const query = new URLSearchParams(location.search)
const context = ui.preview.getContext('2d')
const search = $('motion-search')
const categories = [...document.querySelectorAll('.segments button')]
const definitions = [
  ['wave','挥手','interaction'], ['loveYou','比心','interaction'], ['jump','跳一跳','interaction'], ['typing','打字','interaction'],
  ['water','喝水','reminder'], ['stretch','伸展','reminder'], ['lunch','吃饭','reminder'], ['look-away','休息眼睛','reminder'], ['end-of-day','下班','reminder'],
  ['missYou','想你','interaction'], ['hug','拥抱','interaction'], ['cheer','加油','interaction'], ['shy','害羞','interaction'],
  ['think','思考','interaction'], ['lookAround','四处看看','interaction'], ['idle','待机','interaction'], ['runLeft','向左跑','interaction'], ['runRight','向右跑','interaction'],
]
const legacy = globalThis.petMotionData
// Keep in step with the system-only slots in the desktop player.
const reservedRandomMotions = new Set(['idle','runLeft','runRight','typing'])
let selectedAction
const purpose = Object.fromEntries(['random','photo','friend'].map(key => [key,$('purpose-' + key)]))
let role, draft, current, previewHandle, cloudNext
let locked = false, cloudLoading = false
let category = 'all', selected = '', cached = []
let selectedExtra, assembly, friendDraft, friendDirty = false, assemblyEpoch = 0
let friendNames = new Map(), friendDownloadable = new Set(), friendNamesPending = new Set(), friendNamesLoading = false
let friendNamesMissing = new Set(), friendNamesTried = new Set(), friendNamesFollowup = false
const roleActionsUI = Object.fromEntries(['assembly','assembly-note','assembly-friends','assembly-timer',
  'assembly-remove','assembly-try','assembly-publish','friend-settings','friend-settings-note',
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
  selectedExtra = selectedAction = undefined
  renderPurpose()
  if (roleActionsUI.assembly.open) roleActionsUI.assembly.close()
  roleActionsUI.assembly.hidden = true
  $('open-assembly').hidden = true
  ui.stage.hidden = ui.replay.hidden = ui['preview-label'].hidden = true
  ui.placeholder.hidden = false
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
  selectedAction = action
  selectedExtra = action.group === 'custom' ? cached.find((item) => item.id === action.id) ?? action : undefined
  display(preview,autoplay)
  const meta = $('preview-meta')
  meta.textContent = (action.motion ? '内置动作' : '自定义动作') + ' · ' + preview.frames.length + ' 帧'
  meta.hidden = false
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
function renderPurpose() {
  const action = selectedExtra || selectedAction
  $('action-purpose').hidden = !action || Boolean(draft)
  if (!action || draft) return
  const set = (key, value, available) => {
    purpose[key].textContent = value
    purpose[key].dataset.state = available ? 'available' : 'off'
  }
  const extra = Boolean(selectedExtra)
  const random = extra || !reservedRandomMotions.has(action.id)
  set('random', random ? '可随机播放' : '系统专用', random)
  set('photo', '合照可用', true)
  const pref = assembly?.preferences
  const standardId = !extra && action.group === 'reminder' ? 'motion-' + action.id : ''
  const id = extra && action.publicAssetId ? 'public-action-' + action.publicAssetId : standardId
  if (!id) { set('friend', extra ? '未公开 · 不可触发' : '非提醒动作', false); return }
  if (!pref?.ok) { set('friend', assembly ? '当前不可用' : '尚未确认', false); return }
  const row = pref.data.items.find(item => item.id === id)
  const allowed = extra ? Boolean(row && !row.hidden) :
    Boolean(pref.data.defaults?.some(item => item.id === id) && !row?.hidden)
  set('friend', allowed ? (assembly.active ? '可由好友触发' : '已授权 · 角色启用后生效') : '未开启', allowed)
}

function updateAssemblyControls() {
  const form = roleActionsUI
  const pref = assembly?.preferences
  const local = selectedExtra && assembly?.local.some((item) => item.id === selectedExtra.id)
  form.assembly_timer.disabled = locked || !assembly || !selectedExtra
  form.assembly_publish.hidden=Boolean(selectedExtra?.publicAssetId)||!selectedExtra||typeof api.publishLocalAction!=='function';
  form.assembly_publish.disabled=locked||!pref?.ok;
  form.assembly_friends.disabled = locked || !selectedExtra?.publicAssetId || !pref?.ok
  form.assembly_remove.disabled = locked || !assembly || !selectedExtra
  form.assembly_remove.hidden = !local && !readExtraAllowed()
  form.assembly_try.disabled = locked || !assembly?.active || !selectedExtra
  $('open-assembly').disabled = locked || !selectedExtra || Boolean(draft)
  form.friend_settings_reload.disabled = locked
  form.friend_settings_list.inert = locked
  form.friend_settings_save.disabled = locked || !pref?.ok || !friendDirty
}
function renderAssembly() {
  renderPurpose()
  const form = roleActionsUI
  const unavailable = !selectedExtra || Boolean(draft)
  if (unavailable && form.assembly.open) form.assembly.close()
  form.assembly.hidden = $('open-assembly').hidden = unavailable
  if (unavailable) return
  $('assembly-action-name').textContent = selectedExtra.name ?? ''
  const local = assembly?.local.find((item) => item.id === selectedExtra.id)
  const allowed = readExtraAllowed()
  form.assembly_timer.checked = local?.forTimer ?? false
  form.assembly_friends.checked = allowed
  form.assembly_note.textContent = !assembly ? '装配设置暂不可用。'
    : !assembly.preferences?.ok ? (assembly.preferences?.message || '这个角色只支持本机装配。')
    : !selectedExtra.publicAssetId ? '公开后才可以允许好友发送。'
    : ''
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
    : !friendDraft.length ? '这个角色没有可用的提醒动作。' : '勾选后，好友可用对应动作提醒你。'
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
    const isPublic = /^public-action-[a-f0-9]{24}$/.test(row.id)
    const title = defaults.get(row.id) ?? friendNames.get(row.id) ?? extras.get(row.id) ??
      (isPublic ? unresolvedFriendName(row.id) : '旧提醒')
    line.dataset.actionKey = row.id
    if (isPublic) line.title = '动作编号：' + row.id.slice(14)
    const originalName = document.createElement('span')
    originalName.className = 'friend-original-name'
    originalName.textContent = title
    const name = document.createElement('label')
    name.className = 'friend-setting-name'
    const input = Object.assign(document.createElement('input'), { value: row.label ?? '', placeholder: title, maxLength: 24 })
    input.addEventListener('input', () => {
      row.label = input.value.trim() || undefined
      friendDirty = true
      updateAssemblyControls()
    })
    name.append(originalName, input)
    const controls = document.createElement('span')
    controls.className = 'friend-setting-buttons'
    const check = document.createElement('label')
    check.className = 'friend-setting-check'
    const shown = Object.assign(document.createElement('input'), {type: 'checkbox', checked: !row.hidden})
    shown.setAttribute('aria-label', '允许好友发送' + title)
    shown.addEventListener('change', () => { row.hidden = !shown.checked; friendDirty = true; updateAssemblyControls() })
    check.append(shown, '允许')
    const step = (label, offset) => {
      const b = Object.assign(document.createElement('button'), {type:'button', textContent: label,
        disabled: index + offset < 0 || index + offset >= friendDraft.length})
      b.setAttribute('aria-label', label + '「' + title + '」')
      b.addEventListener('click', () => moveRow(index, offset))
      return b
    }
    const media = document.createElement('span')
    media.className = 'friend-setting-media'
    controls.append(media)
    renderFriendMedia(media, row.id, title)
    controls.append(check, step('上移',-1), step('下移',1))
    line.append(name,controls)
    return line
  }))
  updateAssemblyControls()
}
function renderFriendMedia(slot, key, title) {
  const assetId = /^public-action-[a-f0-9]{24}$/.test(key) ? key.slice(14) : ''
  const local = assetId ? cached.find(item => item.publicAssetId === assetId) : undefined
  const motion = !assetId && builtIns().find(item => 'motion-' + item.id === key)
  const command = local || motion ? 'play' : assetId && friendDownloadable.has(key) && api.installPublic ? 'download' : ''
  if (slot.dataset.command === command && slot.dataset.title === title) return
  slot.dataset.command = command
  slot.dataset.title = title
  slot.replaceChildren()
  if (!command) return
  const download = command === 'download'
  const label = download ? '下载' : '试播'
  const button = Object.assign(document.createElement('button'), { type:'button', textContent:label })
  button.className = 'friend-preview-button'
  button.setAttribute('aria-label', (download ? '下载' : '在桌面试播') + '「' + title + '」')
  button.addEventListener('click', async () => {
    if (locked || draft || !role) return
    const target = role
    if (download) {
      button.setAttribute('aria-busy', 'true')
      button.textContent = '…'
    }
    busy(true)
    let downloaded = false
    try {
      if (download) {
        await api.installPublic(assetId)
        if (role !== target) return
        downloaded = true
        await refresh()
        petFeedback.toast('动作已下载，可离线使用。')
      } else {
        await api.tryOut(target.id, local?.id ?? key)
      }
    } catch (error) {
      if (downloaded) roleActionsUI.friend_settings_note.textContent = '动作已下载，但列表暂未刷新，请重新打开设置。'
      else petFeedback.toast(message(error, download ? '下载失败，请重试。' : '未能在桌面试播。'), 'danger')
    } finally {
      button.removeAttribute('aria-busy')
      button.textContent = label
      busy(false)
      if ($('standard-assembly').open) slot.querySelector('button')?.focus({preventScroll:true})
    }
  })
  slot.append(button)
}

function unresolvedFriendName(key) {
  if (friendNamesMissing.has(key)) return '原动作已不可用'
  if (friendNamesPending.has(key) || (!friendNamesTried.has(key) && api.reminderActionNames)) return '正在查找动作…'
  return '暂未读到原名'
}
async function loadFriendNames() {
  const panel = $('standard-assembly')
  if (!role || !panel.open || !api.reminderActionNames) return
  if (friendNamesLoading) { friendNamesFollowup = true; return }
  const target = role
  const known = new Set(cached.map(item => 'public-action-' + item.publicAssetId))
  let keys = [...new Set((friendDraft || []).map(row => row.id))].filter(id =>
    /^public-action-[a-f0-9]{24}$/.test(id) && !known.has(id) && !friendNames.has(id) && !friendNamesMissing.has(id))
  if (!keys.length) return
  friendNamesLoading = true
  friendNamesPending = new Set(keys)
  updateFriendNameLabels()
  const fetchNames = async () => {
    try {
      const items = await api.reminderActionNames(target.id, keys.map(id => id.slice(14)))
      if (role !== target) return
      for (const item of items || []) {
        const key = 'public-action-' + item.id
        if (!friendNamesPending.has(key)) continue
        if (typeof item.name === 'string' && item.name.trim()) {
          friendNames.set(key, item.name)
          if (item.downloadable === true) friendDownloadable.add(key)
        } else if (item.unavailable === true) {
          friendNamesMissing.add(key)
        }
      }
    } catch { /* A transport error does not mean any of the actions were deleted. */ }
  }
  try {
    await fetchNames()
    if (role !== target || !panel.open) return
    keys = keys.filter(key => !friendNames.has(key) && !friendNamesMissing.has(key))
    friendNamesPending = new Set(keys)
    updateFriendNameLabels()
    if (keys.length) {
      await new Promise(resolve => setTimeout(resolve, 500))
      if (role === target && panel.open) await fetchNames()
    }
  } finally {
    if (role === target) {
      for (const key of friendNamesPending) friendNamesTried.add(key)
      friendNamesLoading = false
      friendNamesPending.clear()
      if (panel.open) updateFriendNameLabels()
      if (friendNamesFollowup) { friendNamesFollowup = false; void loadFriendNames() }
    }
  }
}
function updateFriendNameLabels() {
  for (const line of roleActionsUI.friend_settings_list.querySelectorAll('[data-action-key]')) {
    const key = line.dataset.actionKey
    if (!/^public-action-[a-f0-9]{24}$/.test(key)) continue
    const local = cached.find(item => 'public-action-' + item.publicAssetId === key)
    const title = friendNames.get(key) ?? local?.name ?? unresolvedFriendName(key)
    line.querySelector('.friend-original-name').textContent = title
    line.querySelector('.friend-setting-name input').placeholder = title
    renderFriendMedia(line.querySelector('.friend-setting-media'), key, title)
    const labels = ['在桌面试播','允许好友发送','上移','下移']
    for (const control of line.querySelectorAll('[aria-label]')) {
      const prefix = labels.find(value => control.getAttribute('aria-label').startsWith(value))
      if (prefix) control.setAttribute('aria-label', prefix + '「' + title + '」')
    }
  }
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
  if ($('standard-assembly').open) void loadFriendNames()
}
async function saveExtraFriend(target, item, enabled) {
  const pref = assembly?.preferences
  if (!item.publicAssetId || !pref?.ok) throw new Error('当前动作不能作为好友提醒。')
  const id = 'public-action-' + item.publicAssetId
  const rows = prefItems(pref.data)
  const existing = rows.find((row) => row.id === id)
  if (existing) existing.hidden = !enabled
  else if (enabled) rows.push({id})
  const outcome = await api.saveFriendSettings(target, rows, pref.data.revision)
  if (!outcome?.ok) throw new Error(outcome?.message || '好友提醒未保存，请刷新后重试。')
  assembly.preferences = outcome
  // Only commit this toggle. Keep unrelated unsaved captions/order in the advanced form.
  if (friendDirty) {
    const edited = friendDraft.find((row) => row.id === id)
    if (edited) edited.hidden = !enabled
    else if (enabled) friendDraft.push({id})
  }
  renderFriendSettings(!friendDirty)
}

async function saveExtraUse(which, enabled) {
  const form = roleActionsUI
  if (locked || !selectedExtra || !assembly || !role) {
    renderAssembly()
    return
  }
  const item = selectedExtra, target = role.id
  const control = which === 'friends' ? form.assembly_friends : form.assembly_timer
  busy(true)
  form.assembly_note.textContent = '正在保存…'
  try {
    if (which === 'friends') await saveExtraFriend(target, item, enabled)
    else assembly.local = await api.saveLocalAssembly(target, item.id, enabled)
    renderAssembly()
    petFeedback.toast(which === 'friends'
      ? enabled ? '已允许好友发送这个提醒。' : '好友已不能发送这个提醒。'
      : enabled ? '已加入我的定时提醒动作。' : '已移出我的定时提醒动作。')
  } catch (err) {
    renderAssembly()
    form.assembly_note.textContent = '没有保存：' + message(err)
  } finally {
    busy(false)
    if (document.activeElement === document.body && !control.disabled) control.focus({preventScroll:true})
  }
}

async function removeExtraAssembly() {
  if (locked || !selectedExtra || !assembly || !role) return
  const item = selectedExtra, target = role.id, form = roleActionsUI
  const revoke = readExtraAllowed()
  const accepted = await petFeedback.confirm({
    title: '移除动作装配', message: '移除「' + item.name + '」的装配？',
    detail: '使用此动作的定时提醒会保留文字。' + (revoke ? '好友也将无法再发送这个提醒。' : ''),
    confirmLabel: '移除装配', destructive: true,
  })
  if (!accepted || locked || role?.id !== target || selectedExtra !== item) return
  busy(true)
  form.assembly_note.textContent = '正在移除…'
  let localSaved = false
  try {
    assembly.local = await api.saveLocalAssembly(target, item.id, null)
    localSaved = true
    if (revoke) await saveExtraFriend(target, item, false)
    renderAssembly()
    petFeedback.toast('已移除装配。')
  } catch (err) {
    renderAssembly()
    form.assembly_note.textContent = (localSaved ? '已移除本机装配。好友提醒未修改：' : '没有移除：') + message(err)
  } finally { busy(false) }
}
const publishDialog=$('publish-action-confirm')
roleActionsUI.assembly_publish.addEventListener('click', async () => {
  if (locked || !role || !selectedExtra || selectedExtra.publicAssetId || !assembly?.preferences?.ok) return
  const item = selectedExtra, target = role.id
  const accepted = await petFeedback.confirm({
    title: '公开此动作',
    message: '公开「' + item.name + '」后，所有用户都能在公开动作库看到它。公开不会自动开放好友提醒。',
    confirmLabel: '确认公开', dialog: publishDialog,
  })
  if (!accepted || locked || role?.id !== target || selectedExtra !== item) return
  busy(true)
  roleActionsUI.assembly_note.textContent='正在上传并公开…'
  try{
    const saved=await api.publishLocalAction(target,item.id)
    if(!saved?.publicAssetId)throw new Error('未能确认公开结果，可重试。')
    selectedExtra=saved
    cached=cached.map(row=>row.id===saved.id?saved:row)
    renderActions()
    renderAssembly()
    petFeedback.toast('动作已公开入库。')
    void loadCommunity()
  }catch(error){roleActionsUI.assembly_note.textContent=message(error,'未能公开，可重试。')}
  finally{
    busy(false)
    const next=selectedExtra?.publicAssetId?roleActionsUI.assembly_friends:roleActionsUI.assembly_publish
    next.focus({preventScroll:true})
  }
})
roleActionsUI.assembly_friends.addEventListener('change', (event) => void saveExtraUse('friends', event.target.checked))
roleActionsUI.assembly_timer.addEventListener('change', (event) => void saveExtraUse('timer', event.target.checked))
roleActionsUI.assembly_remove.addEventListener('click', () => void removeExtraAssembly())
roleActionsUI.assembly_try.addEventListener('click', async () => {
  if (locked || !selectedExtra) return
  busy(true)
  try {
    await api.tryOut(role.id, selectedExtra.id)
  } catch (error) { petFeedback.toast(message(error, '未能在桌面试播。'), 'danger') }
  finally { busy(false) }
})
roleActionsUI.friend_settings_reload.addEventListener('click', async () => {
  if (locked) return
  friendNamesMissing.clear()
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
    roleActionsUI.friend_settings_note.textContent = ''
    petFeedback.toast('好友提醒设置已保存。')
  } catch (error) { roleActionsUI.friend_settings_note.textContent = message(error) }
  finally { busy(false) }
})
function renderActions() {
  const keyword = search.value.trim().toLocaleLowerCase()
  const entries = [...builtIns(), ...cached.map((item) => ({ ...item,group:'custom' }))].filter((item) =>
    (category === 'all' || item.group === category) && (!keyword || item.name.toLocaleLowerCase().includes(keyword)))
  $('motion-count').textContent = entries.length + ' 个动作'
  ui.empty.textContent = keyword ? '没有找到匹配的动作。' : '这一分类还没有动作。'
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
  const target = role
  const entries = await api.list(target.id)
  if (target !== role) return
  cached = entries
  renderActions()
  if ($('standard-assembly').open) updateFriendNameLabels()
}
api?.onLocalChanged((id) => {
  if (role?.id === id) void refresh().catch((error) => setStatus(message(error),true))
})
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
      const cacheState = () => entry.cacheState || (entry.cachedId ? 'offline' : 'missing')
      const cacheLabel = () => ({missing:'未下载',offline:'可离线',outdated:'有新版'})[cacheState()]
      const detail = !entry.compatible ? (entry.incompatibility || '尺寸不符') : cacheLabel()
      const describe = () => !entry.compatible ? entry.name + ' · ' + (entry.incompatibility || '尺寸不符')
        : (cacheState() === 'offline' ? '在桌面试播' : cacheState() === 'outdated' ? '更新' : '下载') + '「' + entry.name + '」'
      const {li,button,indicator,count} = tile(entry,cacheState() === 'offline' ? '▷' : '↓',detail)
      button.dataset.compatible = String(entry.compatible)
      button.disabled = locked || Boolean(draft) || !entry.compatible
      button.title = describe()
      button.setAttribute('aria-label', describe())
      button.addEventListener('click', async () => {
        if (locked || draft || !entry.compatible) return
        busy(true)
        setStatus()
        let downloaded = false
        try {
          if (cacheState() !== 'offline' || !entry.cachedId || !cached.find((item) => item.id === entry.cachedId)?.publicAssetId) {
            note.textContent = '正在下载「' + entry.name + '」…'
            const saved = await api.installPublic(entry.id)
            downloaded = true
            entry.cachedId = saved.id
            entry.cacheState = 'offline'
            entry.cacheBytes = saved.cacheBytes
            entry.cacheRemovable = saved.cacheDownloaded === true
            clear.hidden = !(entry.cacheRemovable && entry.cacheBytes > 0 && api.clearPublicCache)
            indicator.textContent = '▷'
            count.textContent = cacheLabel()
            button.title = describe()
            button.setAttribute('aria-label', describe())
            await refresh()
            note.textContent = ''
            petFeedback.toast('动作已下载，可离线使用。')
            return
          }
          await api.tryOut(target, entry.cachedId)
        } catch (error) {
          const reason = message(error, '无法下载或在桌面试播。')
          if (downloaded) { note.textContent = ''; petFeedback.toast('动作已下载，列表暂未刷新。', 'danger') }
          else if (cacheState() === 'outdated' && entry.cachedId) note.textContent = '仍可在自定义动作中使用旧版。' + reason
          else { note.textContent = ''; petFeedback.toast(reason, 'danger') }
        }
        finally {
          busy(false)
          if ($('community').open && button.isConnected) button.focus({preventScroll:true})
        }
      })
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'cache-clear-button'
      clear.textContent = '清理缓存'
      clear.hidden = !(entry.cacheRemovable && entry.cacheBytes > 0 && api.clearPublicCache)
      clear.disabled = locked || Boolean(draft)
      clear.addEventListener('click', async () => {
        if (locked || draft || !entry.cacheRemovable || !(entry.cacheBytes > 0)) return
        const prompt = $('clear-action-cache')
        const size = entry.cacheBytes < 1024 * 1024 ? Math.ceil(entry.cacheBytes / 1024) + ' KB' : (entry.cacheBytes / 1024 / 1024).toFixed(1) + ' MB'
        const accepted = await petFeedback.confirm({
          title: '清理下载缓存',
          message: '清理「' + entry.name + '」下载副本（约 ' + size +
            '）。此下载副本将不能离线预览，可以重新下载；已有提醒配置、公开素材和你自己导入的动作不变。',
          confirmLabel: '确认清理', destructive: true, dialog: prompt, trigger: clear,
        })
        if (!accepted || target !== role?.id || locked || draft || !clear.isConnected) return
        busy(true)
        try {
          const old = entry.cachedId
          const result = await api.clearPublicCache(entry.id,entry.cacheBytes)
          entry.cacheState = 'missing'
          entry.cachedId = undefined
          entry.cacheRemovable = false
          clear.hidden = true
          indicator.textContent = '↓'
          count.textContent = cacheLabel()
          button.title = describe()
          button.setAttribute('aria-label', describe())
          if (selectedExtra?.id === old) { selected = selectedAction = selectedExtra = undefined; clearPreview(); renderAssembly() }
          await refresh()
          if (result?.cleanupPending) note.textContent = '缓存已移除，但部分本机文件暂未回收。'
          else { note.textContent = ''; petFeedback.toast('下载缓存已清理。') }
          button.focus({preventScroll:true})
        } catch (error) { petFeedback.toast(message(error,'未能清理下载缓存。'), 'danger') }
        finally { busy(false) }
      })
      li.classList.add('community-asset-card')
      li.append(clear)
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
    friendNames = new Map()
    friendNamesMissing = new Set()
    friendNamesTried = new Set()
    friendNamesFollowup = false
    friendDownloadable = new Set()
    friendNamesPending = new Set()
    friendNamesLoading = false
    category = 'all'
    for (const item of categories) item.setAttribute('aria-pressed', String(item.dataset.category === 'all'))
    search.value = ''
    ui.list.parentElement.scrollTop = 0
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
  ui.list.parentElement.scrollTop = 0
  for (const item of categories) item.setAttribute('aria-pressed',String(item === button))
  renderActions()
})
search.addEventListener('input', () => {
  ui.list.parentElement.scrollTop = 0
  renderActions()
})
const assemblyPanel = $('assembly')
$('open-assembly').addEventListener('click', () => {
  if (!locked && !draft && selectedExtra && !assemblyPanel.open) assemblyPanel.showModal()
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
  if (!ui['community-list'].children.length) void loadCommunity()
})
for (const panel of [assemblyPanel, friendPanel, communityPanel]) {
  panel.querySelector('[data-close-panel]').addEventListener('click', () => panel.close())
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation() })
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
function replay() {
  if (current) display(draft ? {...current,delays:timing(frameSpeed(),current.frames)} : current)
}
ui.replay.addEventListener('click',replay)
ui.speed.addEventListener('change', () => { if (draft) replay() })
ui.editor.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (locked || !role || !draft || !ui.editor.reportValidity()) return
  const currentDraft = draft, target = role.id, name = ui.name.value, frameMs = Number(ui.speed.value)
  const accepted = await petFeedback.confirm({
    title: '导入并公开动作', message: '将「' + name.trim() + '」上传到公开动作库？',
    detail: '所有桌宠用户都可以查看和下载这个动作。', confirmLabel: '上传并公开',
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
    if (current) display({...current,name:saved.name,delays:timing(saved.frameMs,current.frames)},false)
    setStatus()
    await refresh()
    selectedExtra = saved
    selectedAction = undefined
    renderAssembly()
    void loadCommunity()
    petFeedback.toast('「' + saved.name + '」已导入并公开。')
  } catch (error) {
    const reason = message(error)
    if (saved) setStatus('动作已公开，列表暂未刷新，请重新打开本页。', true)
    else petFeedback.toast('导入失败。' + reason, 'danger')
  } finally { busy(false) }
})
ui.close.addEventListener('click', () => api?.close())
window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.defaultPrevented && !assemblyPanel.open && !friendPanel.open && !communityPanel.open && !petFeedback.confirming()) api?.close() })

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
