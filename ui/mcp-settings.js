'use strict'
const api = window.petMcp
const $ = id => document.getElementById(id)
const enabled = $('enabled'), status = $('service'), connect = $('connect'), copy = $('copy'), feedback = $('feedback')
let current = { enabled:false, status:'loading' }, pending = false, revision = 0, registering = false, manual = false
const labels = { off:'MCP 已关闭', starting:'正在启动…', ready:'服务已就绪', error:'启动失败，请关闭后重试', loading:'正在读取设置…' }
function render() {
  enabled.checked = current.enabled
  enabled.disabled = pending || current.status === 'loading'
  status.dataset.status = current.status
  $('status-text').textContent = labels[current.status]
  $('setup').hidden = current.status !== 'ready'
  connect.disabled = pending
  $('connect-label').textContent = registering ? '正在接入…' : '接入 Codex'
  $('setup-note').hidden = manual
  copy.hidden = !manual
  copy.disabled = pending
}
function update(next) { ++revision; current=next; if(next.status !== 'ready') manual=false; render() }
function message(text='', error=false) { petFeedback.callout(feedback, text, error ? 'danger' : 'brand') }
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
connect.addEventListener('click',async () => {
  if (pending || current.status !== 'ready') return
  pending=true; registering=true; manual=false; message(); render()
  try {
    const result=await api.connect()
    if (current.status !== 'ready') return
    if (result === 'registered' || result === 'already-configured') {
      message(result === 'registered' ? '已接入。请重开 Codex 会话。' : 'Codex 已配置，请新开会话。')
    } else if (result === 'conflict') {
      message('Codex 中已有不同的同名配置，未覆盖。',true)
    } else {
      const terminal=current.shell === 'PowerShell' ? 'PowerShell' : '终端'
      manual=true
      message(result === 'codex-not-found'
        ? '没找到 Codex CLI。可在已安装 Codex 的'+terminal+'手动接入。' : '自动接入未完成，可复制命令手动接入。',true)
    }
  } catch { manual=true; message('自动接入未完成，可复制命令手动接入。',true) }
  finally { pending=false; registering=false; render() }
})
copy.addEventListener('click',async () => {
  if (pending || current.status !== 'ready') return
  pending=true; render()
  try { await api.copy(); message(); petFeedback.toast('命令已复制。') }
  catch { petFeedback.toast('复制失败，请确认服务已就绪。','danger') }
  finally { pending=false; render() }
})
$('close').addEventListener('click', () => api.close())
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); api.close() }
})
