const later = document.querySelector('#later')
const download = document.querySelector('#download')
const detail = document.querySelector('#detail')
const notesSection = document.querySelector('#notes-section')

window.pet.onUpdatePrompt((prompt) => {
  document.body.dataset.type = prompt.type
  document.querySelector('#heading').textContent = prompt.title
  document.querySelector('#message').textContent = prompt.message
  detail.textContent = prompt.detail ?? ''
  detail.hidden = !prompt.detail
  document.querySelector('#notes').textContent = prompt.notes ?? ''
  notesSection.hidden = !prompt.notes
  download.textContent = prompt.confirmLabel ?? '下载更新'
  download.hidden = prompt.type !== 'question'
  later.textContent = prompt.type === 'question' ? '稍后' : '知道了'
  later.focus()
})
const dismiss = () => window.pet.resolveUpdatePrompt(false)
later.addEventListener('click', dismiss)
document.querySelector('#close').addEventListener('click', dismiss)
download.addEventListener('click', () => window.pet.resolveUpdatePrompt(true))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') dismiss()
})
