const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('message target marker has no red outline, while invitation targets retain theirs', () => {
  const css = fs.readFileSync(join(__dirname,'../ui/chat.css'),'utf8')
  const rules = css.match(/[^{}]*\.notification-target[^{}]*\{[^{}]*outline:[^{}]*\}/g) || []
  assert.equal(rules.length, 1)
  assert.match(rules[0], /^\s*\[data-request-id\]\.notification-target\s*\{/)
})

for (const [football, title] of [
  [false, 'unread entry reads only visible messages, then an exact notification jumps within the same chat'],
  ['mixed', 'cached first pass jumps to the incoming return without reading offscreen text'],
  ['returned', 'first unread pass targets the latest football card and clears incoming passes after a return']
]) test(title, {skip: !fs.existsSync(chrome)}, () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pets-unread-'))
  try {
    const page = join(dir, 'index.html')
    const base = pathToFileURL(join(__dirname, '../ui/')).href
    const html = fs.readFileSync(join(__dirname,'../ui/chat.html'),'utf8')
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
      .replace(/^.*build\/chat-controls.*$/gm, '')
      .replace('<head>', `<head><base href="${base}"><script>(${fixture.toString()})(${JSON.stringify(football)})</script>
        <script src="../tauri-prototype/chat-bridge.js"></script>`)
    fs.writeFileSync(page, html)
    const result = spawnSync(chrome, ['--headless','--no-first-run','--disable-background-networking','--window-size=420,520',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=2200','--dump-dom',pathToFileURL(page).href], {encoding:'utf8',timeout:20000})
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.match(/data-check="([^"]*)"/)?.[1], 'PASS')
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

function fixture(football) {
  const self = 'a'.repeat(24), peer = 'b'.repeat(24)
  const conversationId = 'pet-friends:'+self+':'+peer
  const rows = Array.from({length:30}, (_,i) => ({
    conversationId, id:(i+1).toString(16).padStart(24,'0'), sender:'admin', kind:'text',
    text:'内容-'+(i+1)+'。', createdAt:new Date(Date.now()-(30-i)*1000).toISOString()
  }))
  if (football==='mixed') {
    rows[0].interaction=rows.at(-1).interaction='football'
    rows.at(-1).footballReplyTo=rows[0].id
  } else if (football) {
    rows.splice(4)
    rows.forEach((row,i)=>{
      row.interaction='football'
      if (i%2) row.sender='pet'
      if (i) row.footballReplyTo=rows[i-1].id
    })
  }
  const incoming = rows.filter(row=>row.sender==='admin')
  const directory = {selfId:self,requests:[],groups:[],friendships:[
    {id:self+':'+peer,conversationId,canSend:true,status:'active',peer:{id:peer,nickname:'好友'}}
  ],conversations:[{conversationId,unread:true,ordinaryUnreadCount:incoming.length,unreadCount:incoming.length}]}
  const exact = new Set()
  const reads = [], errors = [], listeners = {}
  document.hasFocus = () => true
  Object.defineProperty(document,'visibilityState',{get:()=> 'visible'})
  window.addEventListener('error',e=>errors.push(e.message))
  window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)))
  customElements.define('wa-textarea',class extends HTMLElement {value=''})
  window.petFeedback = {callout(){},toast(){}}
  window.__TAURI__ = {
    event:{listen:async(name,cb)=>{listeners[name]=cb}},
    core:{invoke:async(name,args={})=>{
      if(name==='initial_chat_mode') return 'unread/'+conversationId
      if(name==='quick_reminders') return {ok:true,data:[]}
      if(name!=='chat_request') return {ok:false}
      switch(args.op) {
        case 'workspaceOwner': return {ok:true,owner:self}
        case 'directoryCached':
        case 'directory': return {ok:true,data:directory}
        case 'historyCached': return football==='mixed' ? {ok:true,data:{messages:[rows[0]]}} : {ok:false}
        case 'history': return {ok:true,data:{more:football==='mixed',exactRead:true,
          firstUnread:incoming.find(r=>!exact.has(r.id))?.id,messages:football==='mixed'?rows.slice(1):rows}}
        case 'read': {
          if (!args.payload.readIds) errors.push('cumulative read')
          for (const id of args.payload.readIds||[]) exact.add(id)
          const remaining = incoming.length-exact.size
          reads.push(...(args.payload.readIds||[]))
          return {ok:true,data:{exactRead:true,unread:remaining>0,ordinaryUnreadCount:remaining,unreadCount:remaining}}
        }
        default: return {ok:false}
      }
    }}
  }
  window.addEventListener('DOMContentLoaded',()=>setTimeout(()=>{
    const highlighted = () => Array.from(document.querySelectorAll('.notification-target'),el=>el.textContent).join(',')
    const last = rows.at(-1)
    const first = highlighted()
    if (football==='mixed') {
      const ok = first.includes('好友把球踢回来了') && exact.has(rows[0].id) && exact.has(last.id) &&
        !exact.has(rows[1].id) && !document.querySelector('#first-unread').hidden
      document.body.dataset.check = ok && !errors.length ? 'PASS' : [first,reads,errors].join('|')
      return
    }
    if (football) {
      const ok = first.includes('你把球踢回去了') && incoming.every(row=>exact.has(row.id)) &&
        reads.length===incoming.length && document.querySelector('#first-unread').hidden &&
        !document.body.textContent.includes('未找到这条消息')
      document.body.dataset.check = ok && !errors.length ? 'PASS' : [first,reads,errors].join('|')
      return
    }
    const partial = reads.length>0 && !reads.includes(last.id)
    listeners['prototype-chat-mode']?.({payload:'message/'+conversationId+'/'+last.id})
    setTimeout(()=>{
      const ok = first.includes(rows[0].text) && partial && highlighted().includes(last.text) && exact.has(last.id) && !exact.has(rows[14].id)
      document.body.dataset.check = ok && !errors.length ? 'PASS' : [first,partial,highlighted(),reads,errors].join('|')
    },500)
  },500))
}
