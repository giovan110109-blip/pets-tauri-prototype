const title = document.querySelector('#title')
const body = document.querySelector('#body')
const time = document.querySelector('#time')
const category = document.querySelector('#reminder-category')
const categories = new Map([
  ['daily', '日常提醒'], ['scheduled', '定时提醒'], ['friend', '好友提醒'], ['game', '游戏提醒'], ['friend-invite','好友申请'], ['group-invite','群聊邀请'], ['message','新消息'], ['summary','免打扰'],
])
const bubble = document.querySelector('.bubble')
const confirm = document.querySelector('#confirm-reminder')
const decline = document.querySelector('#decline')
const quickReply=document.querySelector('#quick-reply')
quickReply?.addEventListener('click',async()=>{
  if(quickReply.disabled)return
  const serial=noticeSerial;quickReply.disabled=true
  try{const r=await window.pet.openQuickReply();if(r?.ok||serial!==noticeSerial)return;throw Error()}
  catch{if(serial===noticeSerial){status.textContent='暂时无法打开回复。';status.hidden=false;size()}}
  finally{if(serial===noticeSerial)quickReply.disabled=false}
})
const openChat = document.querySelector('#open-chat')
openChat?.addEventListener('click', async () => {
  if (openChat.disabled) return
  openChat.disabled = true
  try {
    const result = await window.pet.openChatMessage()
    if (!result?.ok) {status.textContent='暂时无法打开原消息。';status.hidden=false;size()}
  } finally {openChat.disabled=false}
})
const snooze = document.querySelector('#snooze')
const snoozePanel=document.querySelector('#timer-snooze-options')
const defaultSnooze=document.querySelector('#snooze-default')
const customMinutes=document.querySelector('#timer-minutes')
const timerDone=document.querySelector('#timer-done'),timerClose=document.querySelector('#timer-close')
const firstDelay=document.querySelector('#tile-5')
let timerBusy=false,timerSettled=false,timerNotice=0
const timerControls=[snooze,defaultSnooze,timerDone,timerClose,customMinutes, ...[5,10,30].map(n=>document.querySelector('#tile-'+n)),document.querySelector('#timer-custom')].filter(Boolean)
function syncTimerControls(){
  for(const control of timerControls)control.disabled=timerBusy||timerSettled
}
function showSnooze(expanded){
  snoozePanel.hidden=!expanded
  snooze.setAttribute('aria-expanded',String(expanded))
  if(expanded)(defaultSnooze?.hidden?firstDelay:defaultSnooze)?.focus?.()
  size()
}
async function timerAction(action,minutes){
  if(timerBusy||timerSettled||kindOfNotice!=='scheduled')return
  const ticket=timerNotice
  if(action==='snooze'&&minutes!==undefined&&(!Number.isInteger(minutes)||minutes<1||minutes>1440)){
    status.textContent='请输入 1–1440 分钟。';status.hidden=false;size();return
  }
  timerBusy=true;syncTimerControls()
  try{
    const result=await (action==='snooze'?window.pet.snooze(minutes):window.pet.finishTimer())
    if(ticket!==timerNotice)return
    if(result?.ok){timerSettled=true;return}
    throw new Error(result?.message || '提醒已关闭或操作未保存。')
  }catch(error){
    if(ticket===timerNotice){status.textContent=error.message;status.hidden=false;size()}
  }finally{
    if(ticket===timerNotice){timerBusy=false;syncTimerControls()}
  }
}
snooze.addEventListener('click',()=>{if(snoozePanel&&!timerBusy&&!timerSettled)showSnooze(snoozePanel.hidden)})
defaultSnooze?.addEventListener('click',()=>void timerAction('snooze'))
timerDone?.addEventListener('click',()=>void timerAction('done'))
for(const m of [5,10,30])document.querySelector('#tile-'+m)?.addEventListener('click',()=>void timerAction('snooze',m))
document.querySelector('#timer-custom')?.addEventListener('click',()=>void timerAction('snooze',customMinutes.valueAsNumber))
customMinutes?.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||event.isComposing||event.keyCode===229||event.repeat||event.defaultPrevented)return
  event.preventDefault()
  void timerAction('snooze',customMinutes.valueAsNumber)
})
const dismiss = document.querySelector('#dismiss-reminder')
const status = document.querySelector('#receipt-status')
let game
let kindOfNotice
let inviteKind
let noticeSerial=0
let confirmId
function size() { window.pet.resizeBubble(Math.ceil(bubble.getBoundingClientRect().bottom + 10)) }

window.pet.onReminder((reminder, id) => {
  const kind = categories.has(reminder.kind) ? reminder.kind : id ? 'friend' : 'daily'
  ++noticeSerial
  inviteKind=['group-invite','friend-invite'].includes(kind)?kind:null
  bubble.dataset.kind = kind
  if(quickReply){quickReply.hidden=kind!=='message'||!id||!window.pet.openQuickReply;quickReply.disabled=false}
  if(openChat) openChat.hidden = !['friend','message'].includes(kind) || !id || !window.pet.openChatMessage
  kindOfNotice=kind;timerNotice++;timerBusy=timerSettled=false
  syncTimerControls()
  snooze.hidden = kind !== 'scheduled'
  if(timerDone)timerDone.hidden=snooze.hidden
  if(snoozePanel)snoozePanel.hidden=true
  snooze.setAttribute('aria-expanded','false')
  const minutes=reminder.snoozeMinutes
  if(defaultSnooze){defaultSnooze.hidden=kind!=='scheduled'||!Number.isInteger(minutes);defaultSnooze.textContent='默认 '+minutes+' 分钟'}
  if(customMinutes)customMinutes.value=''
  category.textContent = categories.get(kind)
  title.textContent = reminder.title
  body.textContent = reminder.body
  time.textContent = reminder.time
  time.dateTime = reminder.time
  confirmId = id
  game = reminder.game
  decline.hidden = kind==='scheduled' || !inviteKind && (game?.kind !== 'gomoku' || game.version !== 1)
  decline.disabled = false
  confirm.hidden = ['message','scheduled'].includes(kind) || (!inviteKind && !id && !game)
  confirm.textContent = inviteKind ? (kind==='group-invite'?'加入':'同意') : !game ? '收到啦' : game.kind === 'draw' ? '去猜画' : game.event === 'invite' || game.version === 1 ? '查看邀请' : '继续下棋'
  confirm.disabled = false
  const dismissAtTitle=kind==='scheduled'||kind==='message'||Boolean(inviteKind||id||game)
  if(timerClose){
    const label=kind==='scheduled'?'关闭定时提醒':inviteKind||game?'稍后处理':'关闭提醒'
    timerClose.hidden=!dismissAtTitle
    timerClose.title=label
    timerClose.setAttribute('aria-label',label)
  }
  dismiss.hidden = dismissAtTitle
  dismiss.toggleAttribute('data-secondary', Boolean(id || game))
  dismiss.textContent = inviteKind ? '稍后' : game ? '稍后' : id ? '关闭' : '知道了'
  dismiss.setAttribute('aria-label', game ? '稍后处理' : id ? '关闭提醒' : '知道了')
  dismiss.title = id ? '关闭提醒' : ''
  status.hidden = true
  status.textContent = ''
  size()
})

async function respondInvite(decision){
  if(!inviteKind || confirm.disabled || decline.disabled)return
  const serial=noticeSerial; decline.disabled=confirm.disabled=true
  let result;try{result=await window.pet.respondInvite(decision)}catch{}
  if(serial!==noticeSerial || result?.ok)return
  decline.disabled=confirm.disabled=false; status.textContent=result?.message||'暂未确认，请刷新通知中心。';status.hidden=false;size()
}
decline.addEventListener('click', async () => {
  if(inviteKind)return respondInvite('reject')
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
  if(inviteKind)return respondInvite('accept')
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
function dismissNotice(){
  if(kindOfNotice==='scheduled'){
    if(timerBusy||timerSettled)return
    timerSettled=true
    syncTimerControls()
  }
  window.pet.dismiss()
}
timerClose?.addEventListener('click',dismissNotice)
dismiss.addEventListener('click',dismissNotice)
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return
  event.preventDefault?.()
  if(timerBusy||timerSettled)return
  if(snoozePanel?.hidden===false){showSnooze(false);snooze.focus?.()}
  else dismissNotice()
})
