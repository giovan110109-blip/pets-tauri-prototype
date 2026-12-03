const list = document.querySelector('#roles')
const status = document.querySelector('#status')
const importButton = document.querySelector('#import')
const heroCanvas = document.querySelector('#selected-sprite')
const heroTag = document.querySelector('#current-tag')
const heroName = document.querySelector('#current-name')
const heroNote = document.querySelector('#preview-note')
const selectedActions = document.querySelector('#selected-actions')
const cloud = document.querySelector('#cloud-roles')
const cloudNote = document.querySelector('#cloud-note')
const cloudMore = document.querySelector('#cloud-more')
let cloudNext
let cloudLoading = false
let currentRoles = new Set()
let selectedRoleId
let busy = false
let generation = 0
const expectedErrors = /^Error invoking remote method '[^']+': (?:Error: )?/
function say(text, error = false) {
  status.dataset.error = String(error)
  status.textContent = text
}
function setBusy(next) {
  busy = next
  importButton.disabled = next
  selectedActions.disabled = next
  for (const button of [...list.querySelectorAll('button'), ...cloud.querySelectorAll('button')]) button.disabled = next || button.dataset.cached === 'true'
}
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
async function render(focusedRole) {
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
  for (const button of cloud.querySelectorAll('button')) markCached(button)
  const previews = []
  const items = roles.map((role) => {
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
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
    badge.textContent = role.selected ? '当前使用' : role.imported ? '本地导入' : '内置角色'
    button.append(canvas, name, badge)
    li.append(button)
    button.addEventListener('click', async () => {
      if (busy || role.selected) return
      setBusy(true)
      say('正在切换角色…')
      try {
        await window.pet.selectRole(role.id)
        setBusy(false)
        await render(role.id)
        say('已切换为' + role.displayName)
      } catch (error) {
        await render(role.id).catch(() => {})
        say(String(error.message ?? error).replace(expectedErrors, ''), true)
      }
      finally { setBusy(false) }
    })
    previews.push({ canvas, id: role.id, selected: role.selected })
    return li
  })
  list.replaceChildren(...items)
  if (focusedRole) items.find((item) => item.firstElementChild.dataset.roleId === focusedRole)?.firstElementChild.focus()
  // Load one preview at a time rather than decoding every imported role's atlas concurrently.
  void (async () => {
    previews.sort((a, b) => Number(b.selected) - Number(a.selected))
    for (const { canvas, id, selected } of previews) {
      if (run !== generation) return
      await preview(canvas, id, run, selected)
    }
  })()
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
    if (!append) cloud.replaceChildren()
    for (const role of page.items) {
      const item = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = role.name
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.roleId = role.roleId
      markCached(button)
      button.addEventListener('click', async () => {
        if (busy) return
        setBusy(true)
        cloudNote.textContent = '正在下载「' + role.name + '」…'
        try {
          const id = await window.pet.installPublicRole(role.id)
          await render(id)
          cloudNote.textContent = '已缓存，可在「我的角色」中使用。'
        } catch (error) { cloudNote.textContent = String(error.message ?? error).replace(expectedErrors, '') }
        finally { setBusy(false) }
      })
      item.append(name, button)
      cloud.append(item)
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

importButton.addEventListener('click', async () => {
  if (busy) return
  setBusy(true)
  say('')
  try {
    const id = await window.pet.importRole()
    if (id) {
      setBusy(false)
      await render(id)
      say('已公开并缓存。点击「我的角色」中的角色即可使用。')
      void loadPublic()
    } else {
      await render()
    }
  } catch (error) { say(String(error.message ?? error).replace(expectedErrors, ''), true) }
  finally { setBusy(false) }
})
selectedActions.addEventListener('click', async () => {
  if (!busy && selectedRoleId) {
    try { await window.pet.openActions(selectedRoleId) }
    catch (error) { say(String(error.message ?? error).replace(expectedErrors, ''), true) }
  }
})
document.querySelector('#close').addEventListener('click', () => window.pet.closeRolePicker())
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.pet.closeRolePicker()
})
render().catch((error) => say(String(error.message ?? error).replace(expectedErrors, ''), true))

void loadPublic()

window.pet.onCurrentRoleChanged?.(() => {
  if (!busy) void render().catch(() => {})
})
