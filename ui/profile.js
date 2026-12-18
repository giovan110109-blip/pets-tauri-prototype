const api = window.petProfile
const byId = (id) => document.getElementById(id)
const nickname = byId('nickname')
const saveName = byId('save-nickname')
const bio = byId('bio')
const saveBio = byId('save-bio')
let savedBio = ''
byId('bio-form').hidden = typeof api.bio !== 'function'
const controls = ['avatar', 'nickname', 'bio', 'old-password', 'new-password', 'confirm-password', 'save-password'].map(byId)
let ready = false
let running = false
let savedName = ''

function disable(isBusy) {
  running = isBusy
  for (const control of controls) control.disabled = running || !ready
  const bioLength = [...bio.value.trim()].length
  byId('bio-length').textContent = bioLength + ' / 120'
  saveBio.disabled = running || !ready || bio.value.trim() === savedBio || bioLength > 120
  saveName.disabled = running || !ready || !nickname.value.trim() || nickname.value.trim() === savedName
}
function announce(id, text, error = false) {
  const box = byId(id)
  box.textContent = text
  box.toggleAttribute('data-error', error)
  box.hidden = !text
}
function display(reply, keepDraft = false) {
  byId('username').textContent = reply.username
  byId('username').title = reply.username
  const dirty = nickname.value !== savedName
  const dirtyBio = bio.value !== savedBio
  savedBio = typeof reply.bio === 'string' ? reply.bio : ''
  if (!keepDraft || !dirtyBio) bio.value = savedBio
  savedName = typeof reply.nickname === 'string' ? reply.nickname : ''
  byId('display-name').textContent = savedName || reply.username
  if (!keepDraft || !dirty) nickname.value = savedName
  byId('initial').textContent = [...(savedName || reply.username)][0] ?? '·'
  const img = byId('avatar-image')
  img.hidden = true
  img.onerror = () => { img.hidden = true; img.removeAttribute('src') }
  if (typeof reply.avatarSrc === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(reply.avatarSrc)) {
    img.src = reply.avatarSrc
    img.hidden = false
  } else img.removeAttribute('src')
}
async function submit(work, status, message, done) {
  if (running || !ready) return
  disable(true)
  announce(status, '')
  try {
    const result = await work()
    if (result?.canceled) return
    if (!result?.ok) return petFeedback.toast(result?.message || '暂时无法保存，请稍后重试。', 'danger')
    done?.(result)
    if (message) petFeedback.toast(message)
  } catch {
    petFeedback.toast('暂时无法保存，请稍后重试。', 'danger')
  } finally {
    disable(false)
  }
}
const close = () => api.close()
byId('close').onclick = close
byId('avatar').onclick = () => void submit(() => api.avatar(), 'status', '头像已更新。', (reply) => display(reply, true))
nickname.addEventListener('input', () => disable(running))
byId('nickname-form').onsubmit = (event) => {
  event.preventDefault()
  const value = nickname.value.trim()
  if (value === savedName) return
  if (!value || [...value].length > 30) { announce('status', '昵称须为 1 到 30 个字符。', true); return }
  void submit(() => api.nickname(value), 'status', '昵称已保存。', (reply) => { nickname.value = savedName = reply.nickname ?? value; display(reply, true) })
}
bio.addEventListener('input', () => disable(running))
byId('bio-form').onsubmit = (event) => {
  event.preventDefault()
  const value = bio.value.trim()
  if (saveBio.disabled) return
  void submit(() => api.bio(value), 'bio-status', '简介已保存。', (reply) => {
    bio.value = savedBio = reply.bio ?? value
    display(reply, true)
  })
}
byId('password-form').onsubmit = (event) => {
  event.preventDefault()
  if (running || !ready) return
  const old = byId('old-password'), next = byId('new-password'), repeat = byId('confirm-password')
  if (next.value !== repeat.value) {
    announce('password-status', '两次输入的新密码不一样。', true)
    repeat.focus()
    return
  }
  if ([...next.value].length < 8 || new TextEncoder().encode(next.value).length > 72 || next.value === old.value) {
    announce('password-status', '新密码至少 8 个字符、不超过 72 字节，并且不能与原密码相同。', true)
    next.focus()
    return
  }
  const secret = old.value, updated = next.value
  old.value = next.value = repeat.value = ''
  void submit(() => api.password(secret, updated), 'password-status')
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
  event.preventDefault()
  const details=byId('password-panel')
  if(details.open&&details.contains(event.target)){
    details.open=false;details.querySelector('summary')?.focus()
  }else close()
})
api.get().then((reply) => {
  if (!reply?.ok) { byId('username').textContent = '不可用'; byId('display-name').textContent = '无法读取资料'; announce('status', reply?.message ?? '暂时无法读取个人资料。', true); return }
  display(reply)
  ready = true
  disable(false)
}).catch(() => { byId('username').textContent = '不可用'; byId('display-name').textContent = '无法读取资料'; announce('status', '暂时无法读取个人资料。', true) })
