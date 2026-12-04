const list = document.querySelector('#roles')
const status = document.querySelector('#status')
const statusText = document.querySelector('#status-text')
const importButton = document.querySelector('#import')
const heroCanvas = document.querySelector('#selected-sprite')
const heroTag = document.querySelector('#current-tag')
const heroName = document.querySelector('#current-name')
const heroNote = document.querySelector('#preview-note')
const selectedActions = document.querySelector('#selected-actions')
const cloud = document.querySelector('#cloud-roles')
const cloudNote = document.querySelector('#cloud-note')
const cloudMore = document.querySelector('#cloud-more')
const removeDialog = document.querySelector('#remove-dialog')
const removeNote = document.querySelector('#remove-note')
const removeCancel = document.querySelector('#remove-cancel')
let removeTarget
// 只取滚动区域附近的预览，不为展示列表下载角色图集。
const cloudPreviews = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue
    cloudPreviews.unobserve(target)
    void (async () => {
      try {
        const src = await window.pet.publicRoleThumbnail(target.dataset.assetId)
        if (!src || !target.isConnected) return
        const image = new Image()
        image.alt = ''
        image.src = src
        await image.decode()
        target.replaceChildren(image)
      } catch { /* 缺图保留名称占位，不影响下载 */ }
    })()
  }
}, { root: cloud.closest('main'), rootMargin: '72px 0px' })
let cloudNext
let cloudLoading = false
let currentRoles = new Set()
let selectedRoleId, roleSyncRetry
let busy = false
let importing = false
let generation = 0
const expectedErrors = /^Error invoking remote method '[^']+': (?:Error: )?/
function say(text, state = 'info') {
  if (text) status.dataset.state = state
  else delete status.dataset.state
  statusText.textContent = text
}
function setBusy(next) {
  busy = next
  importButton.disabled = next
  selectedActions.disabled = next
  list.setAttribute('aria-busy', String(next))
  for (const button of [...list.querySelectorAll('button'), ...cloud.querySelectorAll('button')]) button.disabled = next || button.dataset.cached === 'true' || button.dataset.locked === 'true'
}

function referenceButton(source, id, name) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'reference-button'
  button.textContent = '参考图'
  button.title = '下载角色参考图'
  button.setAttribute('aria-label', '下载「' + name + '」的角色参考图')
  button.disabled = busy
  button.addEventListener('click', async () => {
    if (busy) return
    setBusy(true)
    say('正在生成「' + name + '」的原尺寸参考图…', 'pending')
    try {
      const result = await window.pet.downloadRoleReference(source, id)
      if (result?.canceled === false) say('已保存「' + name + '」的透明 PNG 参考图。', 'success')
      else say('已取消保存参考图。')
    } catch (error) { say(String(error.message ?? error).replace(expectedErrors, ''), 'error') }
    finally { setBusy(false); if (button.isConnected) button.focus({ preventScroll: true }) }
  })
  return button
}

function removeButton(role) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'remove-button'
  button.textContent = '移除'
  button.dataset.locked = String(role.selected)
  button.disabled = busy || role.selected
  button.title = role.selected ? '正在使用，请先切换角色' : '从本机移除'
  button.setAttribute('aria-label', '从本机移除「' + role.displayName + '」')
  button.addEventListener('click', () => {
    if (busy || role.selected || removeDialog.open) return
    removeTarget = { role, button }
    removeNote.textContent = '将移除「' + role.displayName + '」在这台电脑上的角色素材，不会删除线上角色或独立导入的动作。' +
      (role.publicCache ? '如果该角色仍在线，可从公开角色库重新下载。' : '以后想用，请先确认你保留了原始角色包。')
    removeDialog.showModal()
    removeCancel.focus()
  })
  return button
}
removeCancel.addEventListener('click', () => removeDialog.close())
removeDialog.addEventListener('close', () => {
  const target = removeTarget
  removeTarget = undefined
  if (target?.button.isConnected) target.button.focus({preventScroll:true})
})
document.querySelector('#remove-confirm').addEventListener('click', async () => {
  const target = removeTarget
  if (busy || !target || !removeDialog.open) return
  const {role,button} = target
  const fallback = button.closest('li')?.nextElementSibling?.querySelector('[data-role-id]')?.dataset.roleId ?? selectedRoleId
  removeTarget = undefined
  removeDialog.close()
  setBusy(true)
  say('正在移除本机角色…','pending')
  let removed = false
  try {
    const result = await window.pet.removeLocalRole(role.id)
    removed = true
    await render()
    say(result?.cleanupPending ? '角色已移除，但部分本机文件暂未清理。' : '已从本机移除「' + role.displayName + '」。',
      result?.cleanupPending ? 'info' : 'success')
  } catch (error) {
    if (removed) {
      currentRoles.delete(role.id)
      button.closest('li')?.remove()
      for (const item of cloud.querySelectorAll('button[data-install-role]')) markCached(item)
    }
    say(removed ? '角色已移除，列表暂未能刷新。' : String(error.message ?? error).replace(expectedErrors, ''),removed?'success':'error')
  } finally {
    setBusy(false)
    if (!removed && button.isConnected) button.focus({preventScroll:true})
    else if (fallback && currentRoles.has(fallback)) focusRole(fallback)
    else importButton.focus({preventScroll:true})
  }
})
async function preview(canvas, id, currentGeneration, isSelected) {
  try {
    const visual = await window.pet.previewRole(id)
    if (currentGeneration !== generation) return
    const { cellWidth = 192, cellHeight = 208, motions } = visual
    const idle = motions?.idle
    const image = new Image()
    image.src = idle
      ? visual.assetUrls?.[idle.sheet] ?? `../assets/roles/${visual.id}/${idle.sheet}`
      : '../assets/spritesheet.webp'
    await image.decode()
    if (currentGeneration !== generation) return
    function draw(target) {
      const scale = Math.min(target.width / cellWidth, target.height / cellHeight)
      const width = cellWidth * scale, height = cellHeight * scale
      const ctx = target.getContext('2d')
      ctx.clearRect(0, 0, target.width, target.height)
      ctx.drawImage(image, (idle?.frames[0] ?? 0) * cellWidth, (idle?.row ?? 0) * cellHeight,
        cellWidth, cellHeight, (target.width - width) / 2, target.height - height, width, height)
    }
    draw(canvas)
    if (isSelected) draw(heroCanvas)
  } catch {
    if (currentGeneration !== generation) return
    if (isSelected) heroNote.hidden = false
    else canvas.parentElement.querySelector('.badge').textContent = '预览不可用'
  }
}
async function render() {
  const run = ++generation
  const roles = await window.pet.listRoles()
  if (run !== generation) return
  currentRoles = new Set(roles.map((role) => role.id))
  const selected = roles.find((role) => role.selected)
  if (selectedRoleId !== selected?.id) {
    heroCanvas.getContext('2d').clearRect(0, 0, heroCanvas.width, heroCanvas.height)
  }
  selectedRoleId = selected?.id
  heroTag.hidden = !selected
  heroName.textContent = selected?.displayName ?? ''
  heroNote.hidden = Boolean(selected)
  selectedActions.hidden = !selected || !window.pet.openActions
  selectedActions.disabled = busy
  for (const button of cloud.querySelectorAll('button[data-install-role]')) markCached(button)
  const previews = []
  const items = roles.map((role) => {
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'role-choice'
    button.dataset.roleId = role.id
    button.setAttribute('aria-pressed', String(role.selected))
    button.disabled = busy
    const canvas = document.createElement('canvas')
    canvas.width = 160; canvas.height = 180
    canvas.setAttribute('aria-hidden', 'true')
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = role.displayName
    const badge = document.createElement('span')
    badge.className = 'badge'
    const retrySync = role.selected && roleSyncRetry === role.id
    badge.textContent = retrySync ? '点此重试同步' : role.selected ? '当前使用' : role.publicCache ? '公开缓存' : role.imported ? '本地导入' : '内置角色'
    button.append(canvas, name, badge)
    const operations = document.createElement('div')
    operations.className = 'role-card-actions'
    operations.append(referenceButton('local', role.id, role.displayName))
    if (role.imported && window.pet.removeLocalRole) operations.append(removeButton(role))
    li.append(button, operations)
    button.addEventListener('click', async () => {
      if (busy || (role.selected && !retrySync)) return
      setBusy(true)
      say(retrySync ? '正在同步好友会看到的角色…' : '正在切换为「' + role.displayName + '」…', 'pending')
      try {
        await window.pet.selectRole(role.id)
        roleSyncRetry = undefined
        const selected = await render()
        if (selected?.id !== role.id) throw new Error('未能确认角色已切换，请重试。')
        say(retrySync ? '已同步好友会看到的角色。' : '已切换为「' + selected.displayName + '」，桌面已更新。', 'success')
      } catch (error) {
        const message = String(error.message ?? error).replace(expectedErrors, '')
        if (message.includes('好友看到的角色未更新')) roleSyncRetry = role.id
        await render().catch(() => {})
        say(message, 'error')
      } finally {
        setBusy(false)
        focusRole(role.id)
      }
    })
    previews.push({ canvas, id: role.id, selected: role.selected })
    return li
  })
  list.replaceChildren(...items)
  // Load one preview at a time rather than decoding every imported role's atlas concurrently.
  void (async () => {
    previews.sort((a, b) => Number(b.selected) - Number(a.selected))
    for (const { canvas, id, selected } of previews) {
      if (run !== generation) return
      await preview(canvas, id, run, selected)
    }
  })()
  return selected
}
function focusRole(id) {
  ;[...list.querySelectorAll('button')].find((button) => button.dataset.roleId === id)?.focus({ preventScroll: true })
}
function markCached(button) {
  const has = currentRoles.has(button.dataset.roleId)
  button.dataset.cached = String(has)
  button.disabled = has || busy
  button.textContent = has ? '已缓存' : '下载'
}

async function loadPublic(append = false) {
  if (cloudLoading || (append && !cloudNext)) return
  cloudLoading = true
  cloudMore.disabled = true
  cloudNote.textContent = '正在获取公开角色…'
  try {
    const page = await window.pet.listPublicRoles(append ? cloudNext : undefined)
    if (!append) {
      cloudPreviews.disconnect()
      cloud.replaceChildren()
    }
    for (const role of page.items) {
      const item = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = role.name
      const thumbnail = document.createElement('span')
      thumbnail.className = 'cloud-thumbnail'
      thumbnail.dataset.assetId = role.id
      thumbnail.setAttribute('aria-hidden', 'true')
      thumbnail.textContent = Array.from(role.name.trim())[0] ?? '宠'
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.roleId = role.roleId
      button.dataset.installRole = ''
      markCached(button)
      button.addEventListener('click', async () => {
        if (busy) return
        setBusy(true)
        cloudNote.textContent = '正在下载「' + role.name + '」…'
        try {
          await window.pet.installPublicRole(role.id)
          await render()
          cloudNote.textContent = '已缓存，可在「我的角色」中使用。'
        } catch (error) { cloudNote.textContent = String(error.message ?? error).replace(expectedErrors, '') }
        finally { setBusy(false) }
      })
      const operations = document.createElement('div')
      operations.className = 'cloud-operations'
      operations.append(referenceButton('public', role.id, role.name), button)
      item.append(thumbnail, name, operations)
      cloud.append(item)
      cloudPreviews.observe(thumbnail)
    }
    cloudNext = page.next
    cloudNote.textContent = cloud.children.length ? '' : '还没有公开角色。'
  } catch {
    cloudNext = undefined
    cloudNote.textContent = '公开角色库暂不可用，已缓存的角色仍可使用。'
  } finally {
    cloudMore.hidden = !cloudNext
    cloudMore.disabled = false
    cloudLoading = false
  }
}
document.querySelector('#cloud-refresh').addEventListener('click', () => void loadPublic())
cloudMore.addEventListener('click', () => void loadPublic(true))

const importStages = {
  validating: '正在检查角色素材…',
  publishing: '正在上传并公开角色…',
  caching: '角色已公开，正在保存到本机…',
}
window.pet.onRoleImportProgress?.((stage) => {
  if (importing && Object.hasOwn(importStages, stage)) say(importStages[stage], 'pending')
})
importButton.addEventListener('click', async () => {
  if (busy) return
  importing = true
  setBusy(true)
  say('请选择要导入并公开的角色文件夹…', 'pending')
  try {
    const id = await window.pet.importRole()
    if (!id) {
      say('已取消导入，未上传文件。')
      return
    }
    try { await render() }
    catch {
      say('角色已公开并缓存，角色列表暂未刷新。请重新打开本页。', 'success')
      return
    }
    say('已公开并缓存。点击「我的角色」中的新角色即可使用。', 'success')
    void loadPublic()
  } catch (error) {
    say(String(error.message ?? error).replace(expectedErrors, ''), 'error')
  } finally {
    importing = false
    setBusy(false)
    importButton.focus({ preventScroll: true })
  }
})
selectedActions.addEventListener('click', async () => {
  if (!busy && selectedRoleId) {
    try { await window.pet.openActions(selectedRoleId) }
    catch (error) { say(String(error.message ?? error).replace(expectedErrors, ''), 'error') }
  }
})
document.querySelector('#download-role-skill').addEventListener('click', async () => {
  try { await window.pet.downloadRoleSkill() }
  catch { say('无法打开角色 Skill 下载链接，请重试。', 'error') }
})
document.querySelector('#close').addEventListener('click', () => window.pet.closeRolePicker())
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (removeDialog.open) {
    event.preventDefault()
    removeDialog.close()
    return
  }
  window.pet.closeRolePicker()
})
render().catch((error) => say(String(error.message ?? error).replace(expectedErrors, ''), 'error'))

void loadPublic()

window.pet.onCurrentRoleChanged?.(() => {
  if (!busy) void render().catch(() => {})
})
