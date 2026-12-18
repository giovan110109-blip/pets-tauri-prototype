'use strict'

const $ = id => document.getElementById(id)
const list = $('roles'), cloud = $('cloud-roles'), scroll = $('role-scroll')
const importButton = $('import'), selectedActions = $('selected-actions')
const reference = $('focused-reference'), remove = $('focused-remove'), use = $('focused-use'), install = $('focused-install')
const search = $('role-search'), cloudNote = $('cloud-note'), cloudMore = $('cloud-more')
const tabs = [...document.querySelectorAll('[data-library]')]
const expectedErrors = /^Error invoking remote method '[^']+': (?:Error: )?/
let localRoles = [], publicRoles = []
let activeRoleId, localFocusId, publicFocusId, roleSyncRetry
let library = 'local', cloudNext, cloudLoading = false, cloudLoaded = false, cloudError = false
let generation = 0, busy = false, importing = false
const queries = {local:'', public:''}
const previews = new Map()
const deferred = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    deferred.unobserve(entry.target)
    void entry.target.renderArt?.()
  }
}, {root:scroll, rootMargin:'60px 0px'})

function say(text = '', state = 'info') {
  if (text) $('status').dataset.state = state
  else delete $('status').dataset.state
  $('status-text').textContent = text
}
function errorText(error) { return String(error?.message ?? error).replace(expectedErrors, '') }
function failure(error) { say(); petFeedback.toast(errorText(error), 'danger') }
function changed() {
  drawSelection()
  drawFooter()
}
function setBusy(value) {
  busy = value
  importButton.disabled = value
  for (const node of [...list.querySelectorAll('button'), ...cloud.querySelectorAll('button'), ...tabs, search, $('cloud-refresh')]) node.disabled = value
  cloudMore.disabled = value || cloudLoading
  list.setAttribute('aria-busy', String(value))
  changed()
}
function filter() {
  const term = search.value.trim().toLocaleLowerCase()
  return role => !term || (role.displayName ?? role.name).toLocaleLowerCase().includes(term)
}
function currentLocal() { return localRoles.find(role => role.id === localFocusId) }
function currentPublic() { return publicRoles.find(role => role.id === publicFocusId) }
function cachedPublicRole(role) { return localRoles.find(local => local.id === role?.roleId) }
function cacheState(role) {
  if (!cachedPublicRole(role)) return 'missing'
  if (role.cacheState === 'outdated') return 'outdated'
  return 'offline'
}
function sourceLabel(role) { return role.publicCache ? '已下载' : role.imported ? '本地导入' : '内置角色' }
function formatCacheSize(bytes) {
  if (!(bytes > 0)) return '未知'
  return bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
function buttonState(button, visible, disabled = false) {
  button.hidden = !visible
  button.disabled = disabled || busy
}
function drawFooter() {
  const isPublic = library === 'public'
  const role = isPublic ? currentPublic() : currentLocal()
  const local = !isPublic ? role : cachedPublicRole(role)
  const state = isPublic && role ? cacheState(role) : ''
  const name = role?.displayName ?? role?.name ?? ''
  const isActive = Boolean(local && local.id === activeRoleId)
  const retry = isActive && roleSyncRetry === local.id
  $('focused-name').textContent = name
  $('focused-caption').textContent = !role ? '' : isPublic
    ? state === 'offline' ? '已下载' : state === 'outdated' ? '有新版' : '公开角色'
    : (isActive ? '当前使用 · ' : '') + sourceLabel(role)
  buttonState(reference, Boolean(role && window.pet.downloadRoleReference))
  reference.setAttribute('aria-label', '下载「' + name + '」的角色参考图')
  buttonState(remove, Boolean(!isPublic && role?.imported && window.pet.removeLocalRole), isActive)
  remove.textContent = local?.cacheRemovable ? '清理缓存' : '移除'
  remove.title = isActive ? '请先切换角色，再清理本机副本' : '仅移除本机副本'
  remove.setAttribute('aria-label', '从本机移除「' + name + '」')
  buttonState(selectedActions, Boolean(local && window.pet.openActions))
  buttonState(use, Boolean(local && (isPublic || !isActive || retry)), isActive && !retry)
  use.textContent = retry ? '重试同步' : isPublic && isActive ? '使用中' : '使用'
  use.classList.toggle('primary', !isActive || retry)
  buttonState(install, Boolean(isPublic && role && state !== 'offline'))
  install.classList.toggle('primary', !local || (isActive && !retry))
  install.textContent = state === 'outdated' ? '更新角色' : '下载角色'
}
function drawSelection() {
  for (const tile of list.querySelectorAll('[data-role-id]')) tile.setAttribute('aria-pressed', String(tile.dataset.roleId === localFocusId))
  for (const tile of cloud.querySelectorAll('[data-asset-id].role-choice')) tile.setAttribute('aria-pressed', String(tile.dataset.assetId === publicFocusId))
}
function pick(role, source) {
  if (busy) return
  if (source === 'local') localFocusId = role.id
  else publicFocusId = role.id
  changed()
}
function focusCard(id, target = list) {
  const select = [...target.querySelectorAll('.role-choice')].find(node => (node.dataset.roleId ?? node.dataset.assetId) === id)
  select?.focus({preventScroll:true})
}
function artFor(role, source, slot) {
  const key = source + ':' + role.id
  let promise = previews.get(key)
  if (!promise) {
    promise = (async () => {
      const image = new Image()
      image.alt = ''
      if (source === 'public') {
        const src = await window.pet.publicRoleThumbnail(role.id)
        if (!src) return
        image.src = src
        await image.decode()
        return image
      }
      const visual = await window.pet.previewRole(role.id)
      const { cellWidth = 192, cellHeight = 208, motions } = visual
      const idle = motions?.idle
      image.src = idle ? visual.assetUrls?.[idle.sheet] ?? '../assets/roles/' + visual.id + '/' + idle.sheet : '../assets/spritesheet.webp'
      await image.decode()
      const frame = document.createElement('canvas')
      frame.width = 100
      frame.height = 108
      frame.setAttribute('aria-hidden','true')
      const scale = Math.min(frame.width / cellWidth, frame.height / cellHeight)
      const w = cellWidth * scale, h = cellHeight * scale
      frame.getContext('2d').drawImage(image, (idle?.frames[0] ?? 0) * cellWidth, (idle?.row ?? 0) * cellHeight,
        cellWidth, cellHeight, (frame.width-w)/2, frame.height-h, w, h)
      return frame
    })().catch(() => undefined)
    if (previews.size >= 90) previews.delete(previews.keys().next().value)
    previews.set(key, promise)
  }
  void promise.then(image => { if (slot.isConnected && image) slot.replaceChildren(image.nodeName === 'CANVAS' ? copyCanvas(image) : image.cloneNode()) })
}
function copyCanvas(source) {
  const canvas = source.cloneNode()
  canvas.getContext('2d').drawImage(source,0,0)
  return canvas
}
function card(role, source) {
  const item = document.createElement('li'), button = document.createElement('button')
  const shownName = role.displayName ?? role.name
  button.type = 'button'
  button.className = 'role-choice'
  button.disabled = busy
  button.dataset[source === 'local' ? 'roleId' : 'assetId'] = role.id
  button.addEventListener('click', () => pick(role, source))
  const picture = document.createElement('span')
  picture.className = 'role-art'
  picture.textContent = Array.from(shownName.trim())[0] ?? '宠'
  picture.setAttribute('aria-hidden','true')
  picture.renderArt = () => artFor(role,source,picture)
  const name = document.createElement('strong'), meta = document.createElement('small')
  name.className = 'name'
  name.textContent = shownName
  meta.textContent = source === 'local' ? sourceLabel(role) : ({missing:'公开角色',offline:'已下载',outdated:'有新版'})[cacheState(role)]
  button.append(picture,name,meta)
  if (source === 'local' && role.id === activeRoleId) {
    const badge = document.createElement('span')
    badge.className = 'usage-badge'
    badge.textContent = '使用中'
    button.append(badge)
  }
  item.append(button)
  return {item,picture}
}
function renderGrid() {
  deferred.disconnect()
  const local = library === 'local'
  const roles = (local ? localRoles : publicRoles).filter(filter())
  const id = local ? localFocusId : publicFocusId
  if (!roles.some(role=>role.id === id)) {
    const next = local ? roles.find(role=>role.id === activeRoleId) ?? roles[0] : roles[0]
    if (local) localFocusId = next?.id
    else publicFocusId = next?.id
  }
  const cards = roles.map(role => card(role, library))
  const target = local ? list : cloud
  target.replaceChildren(...cards.map(({item})=>item))
  for (const {picture} of cards) deferred.observe(picture)
  $('local-note').textContent = local && !roles.length ? '没有找到匹配的角色。' : ''
  cloudNote.textContent = local ? '' : cloudLoading ? '正在加载…' : cloudError ? '公开角色暂不可用，请刷新。'
    : !roles.length ? cloudNext && search.value.trim() ? '已加载的角色中没有匹配项。' : '没有找到角色。' : ''
  cloudMore.hidden = !cloudNext || local
  changed()
}

async function render() {
  const run = ++generation
  const roles = await window.pet.listRoles()
  if (run !== generation) return
  localRoles = roles
  const active = localRoles.find(role=>role.selected)
  activeRoleId = active?.id
  if (!localFocusId || !currentLocal()) localFocusId = activeRoleId
  renderGrid()
  return active
}
async function loadPublic(append = false) {
  if (cloudLoading || (append && !cloudNext)) return
  cloudLoading = true
  cloudError = false
  cloudMore.disabled = true
  if (library === 'public') cloudNote.textContent = '正在加载…'
  try {
    const before = append ? cloudNext : undefined
    const page = await window.pet.listPublicRoles(before)
    const merged = new Map((append ? publicRoles : []).map(role=>[role.id,role]))
    for (const role of page.items) merged.set(role.id,role)
    publicRoles = [...merged.values()]
    cloudNext = page.next !== before ? page.next : undefined
    cloudLoaded = true
  } catch {
    cloudError = true
  } finally {
    cloudLoading = false
    cloudMore.disabled = busy
    if (library === 'public') renderGrid()
  }
}
function changeLibrary(next) {
  queries[library] = search.value
  library = next
  search.value = queries[next]
  const local = next === 'local'
  const prompt = '搜索' + (local ? '我的角色' : '公开角色')
  search.placeholder = prompt
  search.setAttribute('aria-label',prompt)
  $('local-library').hidden = !local
  $('cloud-library').hidden = $('cloud-refresh').hidden = local
  for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.library === next))
  scroll.scrollTop = 0
  renderGrid()
  if (!local && !cloudLoaded) void loadPublic()
}
for (const tab of tabs) tab.addEventListener('click',()=>{ if (!busy) changeLibrary(tab.dataset.library) })
search.addEventListener('input',()=>{ scroll.scrollTop=0; renderGrid() })
$('cloud-refresh').addEventListener('click',()=>void loadPublic())
cloudMore.addEventListener('click',()=>void loadPublic(true))

use.addEventListener('click', async () => {
  const source = library
  const publicRole = source === 'public' ? currentPublic() : undefined
  const role = source === 'local' ? currentLocal() : cachedPublicRole(publicRole)
  if (busy || !role) return
  const retry = role.id === activeRoleId && roleSyncRetry === role.id
  if (role.id === activeRoleId && !retry) return
  setBusy(true)
  say(retry ? '正在同步角色…' : '正在切换角色…','pending')
  try {
    await window.pet.selectRole(role.id)
    roleSyncRetry = undefined
    const active = await render()
    if (active?.id !== role.id) throw new Error('未能确认角色已切换，请重试。')
    say()
  } catch (error) {
    const text = errorText(error)
    if (text.includes('好友看到的角色未更新')) roleSyncRetry = role.id
    await render().catch(()=>{})
    failure(error)
  } finally {
    setBusy(false)
    if (source === 'public') focusCard(publicRole.id, cloud)
    else focusCard(role.id)
  }
})
reference.addEventListener('click', async () => {
  const source = library, role = source === 'local' ? currentLocal() : currentPublic()
  if (busy || !role) return
  setBusy(true)
  say('正在准备参考图…','pending')
  try {
    const result = await window.pet.downloadRoleReference(source,role.id)
    say()
    if (result?.canceled === false) petFeedback.toast('参考图已保存。')
  } catch (error) { failure(error) }
  finally { setBusy(false); reference.focus({preventScroll:true}) }
})
remove.addEventListener('click', async () => {
  const role = currentLocal()
  if (busy || library !== 'local' || !role?.imported || role.id === activeRoleId) return
  const accepted = await petFeedback.confirm({
    title: role.cacheRemovable ? '清理角色缓存' : '从本机移除角色',
    message:'将移除「' + role.displayName + '」的本机副本，不会删除线上角色或独立导入的动作。',
    detail:role.cacheRemovable ? '本机占用约 ' + formatCacheSize(role.cacheBytes) + '。清理后不可离线使用，可从公开角色库重新下载。'
      : '以后想用，请先确认你保留了原始角色包。',
    confirmLabel:role.cacheRemovable ? '清理缓存' : '从本机移除', destructive:true, dialog:$('remove-dialog'), trigger:remove,
  })
  if (!accepted) {
    requestAnimationFrame(() => {
      if (!busy && library === 'local' && currentLocal()?.id === role.id && !remove.disabled) remove.focus({preventScroll:true})
    })
    return
  }
  if (busy || currentLocal()?.id !== role.id || activeRoleId === role.id) return
  setBusy(true)
  say('正在清理本机角色…','pending')
  try {
    const result = await window.pet.removeLocalRole(role.id)
    previews.delete('local:' + role.id)
    localRoles = localRoles.filter(row=>row.id!==role.id)
    localFocusId = activeRoleId
    renderGrid()
    await render().catch(()=>{})
    say()
    petFeedback.toast(result?.cleanupPending ? '角色已移除，部分文件暂未清理。' : '已从本机移除「' + role.displayName + '」。')
  } catch (error) { failure(error) }
  finally { setBusy(false); focusCard(localFocusId) }
})
install.addEventListener('click', async () => {
  const role = currentPublic()
  if (busy || library !== 'public' || !role || cacheState(role) === 'offline') return
  setBusy(true)
  say('正在下载角色…','pending')
  try {
    await window.pet.installPublicRole(role.id)
    role.cacheState = 'offline'
    previews.delete('local:' + role.roleId)
    previews.delete('public:' + role.id)
    await render()
    say()
  } catch (error) { failure(error) }
  finally {
    setBusy(false)
    if (!use.hidden && !use.disabled) use.focus({preventScroll:true})
    else focusCard(role.id, cloud)
  }
})
selectedActions.addEventListener('click', async () => {
  const role = library === 'local' ? currentLocal() : cachedPublicRole(currentPublic())
  if (!busy && role) {
    try { await window.pet.openActions(role.id) }
    catch (error) { failure(error) }
  }
})
const importStages = {validating:'正在检查角色素材…', publishing:'正在上传并公开角色…', caching:'正在保存角色到本机…'}
window.pet.onRoleImportProgress?.(stage => { if (importing && Object.hasOwn(importStages,stage)) say(importStages[stage],'pending') })
let publicConfirmation
window.pet.onRolePublicConfirmation?.(async prompt => {
  const controller = new AbortController()
  publicConfirmation = {id:prompt.id, controller}
  const accepted = await petFeedback.confirm({...prompt, signal:controller.signal})
  if (publicConfirmation?.id !== prompt.id) return
  publicConfirmation = undefined
  window.pet.answerRolePublicConfirmation(prompt.id,accepted)
}, id => { if (publicConfirmation?.id === id) publicConfirmation.controller.abort() })
importButton.addEventListener('click', async () => {
  if (busy) return
  importing = true
  setBusy(true)
  say('请选择角色包…','pending')
  try {
    const result = await window.pet.importRole()
    say()
    if (!result) return
    if (result.publicCacheIncomplete) {
      petFeedback.toast('角色已公开，但下载未完成，可在公开角色中重新下载。','danger')
      void loadPublic()
      return
    }
    await render()
    petFeedback.toast('角色已导入并公开。')
    if (cloudLoaded) void loadPublic()
  } catch (error) { failure(error) }
  finally { importing = false; setBusy(false); importButton.focus({preventScroll:true}) }
})
$('download-role-skill').addEventListener('click', async () => {
  try { await window.pet.downloadRoleSkill() }
  catch (error) { failure(error) }
})
$('close').addEventListener('click',()=>window.pet.closeRolePicker())
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
  if ($('remove-dialog').open && petFeedback.confirming()) {
    event.preventDefault()
    petFeedback.dismiss($('remove-dialog'))
    return
  }
  if (!petFeedback.confirming()) {event.preventDefault();window.pet.closeRolePicker()}
}, {capture:true})
render().catch(failure)
window.pet.onCurrentRoleChanged?.(() => { if (!busy) void render().catch(failure) })
