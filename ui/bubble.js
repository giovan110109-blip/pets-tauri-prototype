const title = document.querySelector('#title')
const body = document.querySelector('#body')
const time = document.querySelector('#time')
const bubble = document.querySelector('.bubble')
const confirm = document.querySelector('#confirm-reminder')
const dismiss = document.querySelector('#dismiss-reminder')
const status = document.querySelector('#receipt-status')
let confirmId
function size() { window.pet.resizeBubble(Math.ceil(bubble.getBoundingClientRect().bottom + 10)) }

window.pet.onReminder((reminder, id) => {
  title.textContent = reminder.title
  body.textContent = reminder.body
  time.textContent = reminder.time
  time.dateTime = reminder.time
  confirmId = id
  confirm.hidden = !id
  confirm.disabled = false
  dismiss.toggleAttribute('data-pet-close', Boolean(id))
  dismiss.textContent = id ? '' : '知道了'
  dismiss.setAttribute('aria-label', id ? '关闭提醒' : '知道了')
  dismiss.title = id ? '关闭提醒' : ''
  status.hidden = true
  status.textContent = ''
  size()
})

confirm.addEventListener('click', async () => {
  const id = confirmId
  if (!id || confirm.disabled) return
  confirm.disabled = true
  status.hidden = true
  let result
  try { result = await window.pet.confirmBubble(id) } catch {}
  if (confirmId !== id) return
  if (!result?.ok) {
    confirm.disabled = false
    status.textContent = result?.message || '未能确认，可在聊天里重试。'
    status.hidden = false
    size()
  }
})
dismiss.addEventListener('click', () => window.pet.dismiss())
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.pet.dismiss()
})
