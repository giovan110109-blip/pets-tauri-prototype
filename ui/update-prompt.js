const later = document.querySelector('#later')
const reveal = document.querySelector('#reveal-installer')
const download = document.querySelector('#download')
const detail = document.querySelector('#detail')
const notesSection = document.querySelector('#notes-section')
const notesToggle = document.querySelector('#notes-toggle')
const notesText = document.querySelector('#notes')
let displayedNotes = ''
let expanded = false
function updateNotes() {
  const long = displayedNotes.length > 140 || displayedNotes.split('\n').length > 4
  notesSection.hidden = !displayedNotes
  notesText.textContent = long && !expanded ? [...displayedNotes].slice(0, 140).join('').split('\n').slice(0, 4).join('\n').trimEnd() + '…' : displayedNotes
  notesToggle.hidden = !long
  notesToggle.textContent = expanded ? '收起更新日志' : '查看完整更新日志'
  notesToggle.setAttribute('aria-expanded', String(expanded))
}
notesToggle.addEventListener('click', () => { expanded = !expanded; updateNotes() })
const close = document.querySelector('#close')
const actionBar = document.querySelector('#update-actions')
let type, promptId, submitted, awaiting
function syncUpdateControls() {
  const busy = Boolean(awaiting || submitted)
  actionBar.setAttribute('aria-busy', String(busy))
  for (const control of [later, reveal, download, close]) control.disabled = busy
}
function runUpdateAction(action, consume = false) {
  if (!type || awaiting || submitted) return
  const token = {}
  awaiting = token
  if (consume) submitted = token
  syncUpdateControls()
  let reply
  try { reply = action() } catch (error) { reply = Promise.reject(error) }
  Promise.resolve(reply).catch(() => {
    if (awaiting === token) {
      submitted = undefined
      detail.textContent = '操作暂未完成，请重试。'
      detail.hidden = false
    }
  }).finally(() => {
    if (awaiting !== token) return
    awaiting = undefined
    syncUpdateControls()
  })
}

window.pet.onUpdatePrompt((prompt, id = prompt.type) => {
  const typeChanged = type !== prompt.type
  const newPrompt = promptId !== id
  if (newPrompt) {
    promptId = id
    awaiting = submitted = undefined
  }
  type = prompt.type
  document.body.dataset.type = type
  document.querySelector('#heading').textContent = prompt.title
  document.querySelector('#message').textContent = prompt.message
  detail.textContent = prompt.detail ?? ''
  detail.hidden = !prompt.detail
  const notes = prompt.notes ?? ''
  if (displayedNotes !== notes || typeChanged) expanded = false
  displayedNotes = notes
  updateNotes()
  const progress = type === 'progress'
  const ready = type === 'ready'
  const signedReady = type === 'signed-ready'
  const fallback = type === 'fallback'
  const hasInstaller = (ready || fallback) && prompt.installerAvailable === true
  reveal.hidden = !hasInstaller
  reveal.dataset.tone = hasInstaller ? 'primary' : 'outline'
  download.textContent = progress ? '取消下载' : prompt.confirmLabel || '下载更新'
  download.hidden = type !== 'question' && !progress && !ready && !signedReady && (!fallback || hasInstaller)
  download.dataset.tone = progress ? 'danger' : 'primary'
  later.textContent = progress ? '后台下载' : type === 'question' || ready || signedReady || fallback ? '稍后' : '知道了'
  later.dataset.tone = progress ? 'primary' : 'outline'
  close.setAttribute('aria-label', progress ? '转后台下载' : '关闭更新窗口')
  close.title = progress ? '转后台下载' : '关闭更新窗口'
  syncUpdateControls()
  if ((newPrompt || typeChanged) && !later.disabled) later.focus()
})
const dismiss = () => type === 'progress'
  ? runUpdateAction(() => window.pet.backgroundUpdatePrompt())
  : runUpdateAction(() => window.pet.resolveUpdatePrompt(false), true)
later.addEventListener('click', dismiss)
close.addEventListener('click', dismiss)
reveal.addEventListener('click', () => {
  if (!reveal.hidden) runUpdateAction(() => window.pet.revealUpdateInstaller())
})
download.addEventListener('click', () => {
  if (download.hidden || download.disabled) return
  const choice = type !== 'progress'
  runUpdateAction(() => window.pet.resolveUpdatePrompt(choice), true)
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
  event.preventDefault?.();dismiss()
})
