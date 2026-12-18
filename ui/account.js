const login = document.getElementById('login')
const register = document.getElementById('register')
const heading = document.getElementById('heading')
const loginSubmit = document.getElementById('submit')
const loginError = document.getElementById('result')
const loginNotice = document.getElementById('login-notice')
const openRegister = document.getElementById('open-register')
const backLogin = document.getElementById('back-login')
const registerSubmit = document.getElementById('register-submit')
const registerError = document.getElementById('registration-error')
const avatarButton = document.getElementById('registration-avatar')
const preview = document.getElementById('registration-preview')
const avatarInitial = document.getElementById('avatar-initial')
const fileLabel = document.getElementById('registration-file')
let avatarSelected = false
let closed = false
const accountParams = new URLSearchParams(location.search)
if (accountParams.get('passwordChanged') === '1') {
  login.elements.username.value = accountParams.get('username') || ''
  petFeedback.callout(loginNotice, '密码已修改，请用新密码登录桌宠。', 'success')
  login.elements.password.focus()
}

function show(target, message = '') {
  target.textContent = message
  target.hidden = !message
}

function resetAvatar() {
  avatarSelected = false
  preview.removeAttribute('src')
  preview.hidden = true
  avatarInitial.hidden = false
  fileLabel.textContent = '未选择'
  avatarButton.textContent = '选择头像'
}

function clearAvatar() {
  resetAvatar()
  void Promise.resolve(window.pet.clearRegistrationAvatar()).catch(() => {})
}

function showLogin({ username, notice } = {}) {
  register.reset()
  show(registerError)
  clearAvatar()
  login.elements.password.value = ''
  if (username) login.elements.username.value = username
  register.hidden = true
  backLogin.hidden = true
  login.hidden = false
  heading.textContent = '登录桌宠'
  document.title = '登录 · 醒酒器桌宠'
  window.pet.setAccountMode?.('login')
  show(loginError)
  show(loginNotice, notice)
  const focusField = username ? login.elements.password : login.elements.username
  focusField.focus()
}

function close() {
  if (closed) return
  closed = true
  login.elements.password.value = ''
  register.reset()
  if (!register.hidden) clearAvatar()
  window.pet.closeAccount()
}

document.getElementById('close').onclick = close
document.getElementById('cancel').onclick = close
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
  if(!register.hidden && backLogin.disabled)return
  event.preventDefault()
  if(!register.hidden)showLogin()
  else close()
})
openRegister.onclick = () => {
  if (loginSubmit.disabled) return
  login.elements.password.value = ''
  register.elements.username.value = login.elements.username.value.trim()
  login.hidden = true
  register.hidden = false
  backLogin.hidden = false
  heading.textContent = '注册账号'
  document.title = '注册 · 醒酒器桌宠'
  window.pet.setAccountMode?.('register')
  show(registerError)
  avatarButton.focus()
}
backLogin.onclick = () => showLogin()

login.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (loginSubmit.disabled || login.hidden) return
  const fields = new FormData(login)
  login.elements.password.value = ''
  loginSubmit.disabled = openRegister.disabled = true
  show(loginError)
  show(loginNotice)
  try {
    const reply = await window.pet.login(fields.get('username'), fields.get('password'))
    if (closed) return
    if (reply.ok) { close(); return }
    show(loginError, reply.message || '登录失败，请稍后重试。')
  } catch {
    if (!closed) show(loginError, '登录失败，请稍后重试。')
  } finally {
    loginSubmit.disabled = openRegister.disabled = false
  }
})

avatarButton.onclick = async () => {
  if (avatarButton.disabled || register.hidden) return
  avatarButton.disabled = backLogin.disabled = registerSubmit.disabled = true
  show(registerError)
  try {
    const reply = await window.pet.pickRegistrationAvatar()
    if (closed || register.hidden) return
    if (!reply.ok) { if (reply.message) show(registerError, reply.message); return }
    avatarSelected = true
    fileLabel.textContent = reply.name || '已选择'
    avatarButton.textContent = '更换头像'
    const safe = typeof reply.preview === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(reply.preview)
    if (safe) preview.src = reply.preview
    else preview.removeAttribute('src')
    preview.hidden = !safe
    avatarInitial.hidden = safe
  } catch {
    if (!closed) show(registerError, '无法读取头像，请重新选择。')
  } finally {
    avatarButton.disabled = backLogin.disabled = registerSubmit.disabled = false
  }
}

register.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (registerSubmit.disabled || register.hidden) return
  if (!avatarSelected) {
    show(registerError, '请先选择头像。')
    avatarButton.focus()
    return
  }
  const username = register.elements.username.value.trim()
  const nickname = register.elements.nickname.value.trim()
  const password = register.elements.password.value
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(username)) {
    show(registerError, '账号需为 3–32 位字母、数字、点、下划线或连字符，并以字母或数字开头。')
    return
  }
  if ([...nickname].length < 1 || [...nickname].length > 30) {
    show(registerError, '昵称需为 1–30 个字符。')
    return
  }
  if ([...password].length < 8 || new TextEncoder().encode(password).length > 72) {
    show(registerError, '密码至少 8 个字符，且不超过 72 个 UTF-8 字节。')
    return
  }
  register.elements.password.value = ''
  registerSubmit.disabled = backLogin.disabled = avatarButton.disabled = true
  show(registerError)
  try {
    const reply = await window.pet.register(username, nickname, password)
    if (closed) return
    if (reply.ok) {
      showLogin({ username: username.toLowerCase() })
      petFeedback.toast('注册成功，可以直接登录桌宠。')
      return
    }
    show(registerError, reply.message || '注册失败，请稍后再试。')
  } catch {
    if (!closed) show(registerError, '注册失败，请稍后再试。')
  } finally {
    registerSubmit.disabled = backLogin.disabled = avatarButton.disabled = false
  }
})
