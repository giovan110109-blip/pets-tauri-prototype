const form = document.querySelector('form')
const submit = document.getElementById('submit')
const result = document.getElementById('result')
const close = () => window.pet.closeAccount()
document.getElementById('close').onclick = close
document.getElementById('cancel').onclick = close
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.repeat) return
  event.preventDefault()
  close()
})
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (submit.disabled) return
  const fields = new FormData(form)
  submit.disabled = true
  result.hidden = true
  try {
    const reply = await window.pet.login(fields.get('username'), fields.get('password'))
    if (reply.ok) { close(); return }
    result.textContent = reply.message
    result.hidden = false
  } catch {
    result.textContent = '登录失败，请稍后重试。'
    result.hidden = false
  } finally {
    form.elements.password.value = ''
    submit.disabled = false
  }
})
