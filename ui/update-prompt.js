const later = document.querySelector('#later')
const download = document.querySelector('#download')
const detail = document.querySelector('#detail')
const notesSection = document.querySelector('#notes-section')
const close = document.querySelector('#close')
let type

window.pet.onUpdatePrompt((prompt) => {
  const typeChanged = type !== prompt.type
  type = prompt.type
  document.body.dataset.type = type
  document.querySelector('#heading').textContent = prompt.title
  document.querySelector('#message').textContent = prompt.message
  detail.textContent = prompt.detail ?? ''
  detail.hidden = !prompt.detail
  document.querySelector('#notes').textContent = prompt.notes ?? ''
  notesSection.hidden = !prompt.notes
  const progress = type === 'progress'
  download.textContent = progress ? '取消下载' : prompt.confirmLabel || '下载更新'
  download.hidden = type !== 'question' && !progress
  download.dataset.tone = progress ? 'outline' : 'primary'
  later.textContent = progress ? '后台下载' : type === 'question' ? '稍后' : '知道了'
  later.dataset.tone = progress ? 'primary' : 'outline'
  close.setAttribute('aria-label', progress ? '转后台下载' : '关闭更新窗口')
  close.title = progress ? '转后台下载' : '关闭更新窗口'
  if (typeChanged) later.focus()
})
const dismiss = () => type === 'progress' ? window.pet.backgroundUpdatePrompt() : window.pet.resolveUpdatePrompt(false)
later.addEventListener('click', dismiss)
close.addEventListener('click', dismiss)
download.addEventListener('click', () => window.pet.resolveUpdatePrompt(type !== 'progress'))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') dismiss()
})
