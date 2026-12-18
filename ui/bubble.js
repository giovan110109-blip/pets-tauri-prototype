const title = document.querySelector('#title')
const body = document.querySelector('#body')
const time = document.querySelector('#time')
const category = document.querySelector('#reminder-category')
const categories = new Map([
  ['daily', '日常提醒'], ['scheduled', '定时提醒'], ['friend', '好友提醒'], ['game', '游戏提醒'],
])
const bubble = document.querySelector('.bubble')
const confirm = document.querySelector('#confirm-reminder')
const decline = document.querySelector('#decline')
const snooze = document.querySelector('#snooze')
snooze.addEventListener('click', () => window.pet.snooze())
const dismiss = document.querySelector('#dismiss-reminder')
const status = document.querySelector('#receipt-status')
let game
let confirmId
function size() { window.pet.resizeBubble(Math.ceil(bubble.getBoundingClientRect().bottom + 10)) }

window.pet.onReminder((reminder, id) => {
  const kind = categories.has(reminder.kind) ? reminder.kind : id ? 'friend' : 'daily'
  bubble.dataset.kind = kind
  snooze.hidden = kind !== 'scheduled'
  category.textContent = categories.get(kind)
  title.textContent = reminder.title
  body.textContent = reminder.body
  time.textContent = reminder.time
  time.dateTime = reminder.time
  confirmId = id
  game = reminder.game
  decline.hidden = game?.kind !== 'gomoku' || game.version !== 1
  decline.disabled = false
  confirm.hidden = !id && !game
  confirm.textContent = !game ? '收到啦' : game.kind === 'draw' ? '去猜画' : game.event === 'invite' || game.version === 1 ? '查看邀请' : '继续下棋'
  confirm.disabled = false
  dismiss.toggleAttribute('data-secondary', Boolean(id || game))
  dismiss.textContent = game ? '稍后' : id ? '关闭' : '知道了'
  dismiss.setAttribute('aria-label', game ? '稍后处理' : id ? '关闭提醒' : '知道了')
  dismiss.title = id ? '关闭提醒' : ''
  status.hidden = true
  status.textContent = ''
  size()
})

decline.addEventListener('click', async () => {
  if (decline.disabled || decline.hidden) return
  const target = game
  decline.disabled = confirm.disabled = true
  let result
  try { result = await window.pet.decline() } catch {}
  if (game !== target || result?.ok) return
  decline.disabled = confirm.disabled = false
  status.textContent = result?.message || '邀请已更新，请重新查看。'
  status.hidden = false
  size()
})

confirm.addEventListener('click', async () => {
  if (game && !confirm.disabled) {
    const target = game
    decline.disabled = confirm.disabled = true
    try { await window.pet.openGame(target) } catch {
      if (target !== game) return
      decline.disabled = confirm.disabled = false
      status.textContent = '未能打开游戏，请重试。'
      status.hidden = false
      size()
    }
    return
  }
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
