'use strict'
const api = window.petMcp
const $ = id => document.getElementById(id)
const enabled = $('enabled'), status = $('service'), copy = $('copy'), feedback = $('feedback')
let current = { enabled:false, status:'loading' }, pending = false, revision = 0
const labels = { off:'MCP 已关闭', starting:'正在启动…', ready:'服务已就绪', error:'启动失败，请关闭后重试', loading:'正在读取设置…' }
function render() {
  enabled.checked = current.enabled
  enabled.disabled = pending || current.status === 'loading'
  status.dataset.status = current.status
  $('status-text').textContent = labels[current.status]
  $('setup').hidden = current.status !== 'ready'
  copy.disabled = pending
}
function update(next) { ++revision; current=next; render() }
function message(text='', error=false) { feedback.textContent=text; feedback.dataset.error=String(error) }
api.onState(update)
const initial = revision
api.get().then(next => { if (revision === initial) update(next) }, () => message('无法读取 MCP 设置。',true))
enabled.addEventListener('change',async () => {
  const requested=enabled.checked, before=revision
  pending=true; message(); render()
  try {
    const next=await api.set(requested)
    if (revision === before) update(next)
  } catch { message('未能保存设置，请重试。',true) }
  finally { pending=false; render() }
})
copy.addEventListener('click',async () => {
  if (pending || current.status !== 'ready') return
  pending=true; render()
  try { await api.copy(); message('命令已复制。') }
  catch { message('复制失败，请确认服务已就绪。',true) }
  finally { pending=false; render() }
})
$('close').addEventListener('click', () => api.close())
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); api.close() }
})
