const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')

test('看串门 replays the received record in its private conversation, without sending a flower', async () => {
  const conversationId = 'pet-friends:' + 'a'.repeat(24) + ':' + 'b'.repeat(24)
  const item = {id:'c'.repeat(24), type:'visit', canReplay:true, mine:false, senderName:'好友', createdAt:'2026-12-07T00:00:00Z'}
  const calls = []
  const doc = { activeElement: null }
  function element(tag) {
    const attrs = new Map(), events = new Map(), classes = new Set()
    const node = {
      tag, dataset:{}, childNodes:[], isConnected:true,
      classList:{add:value=>classes.add(value),toggle:(value,on)=>on ? classes.add(value) : classes.delete(value)},
      setAttribute:(key,value)=>attrs.set(key,value),
      addEventListener:(key,fn)=>events.set(key,fn),
      append(...nodes){ this.childNodes.push(...nodes) },
      replaceChildren(...nodes){ this.childNodes=nodes },
      showModal(){ this.open=true },
      scrollIntoView(){},
      focus(){ doc.activeElement=this },
      closest(){ return this.dataset.socialId ? this : null },
      querySelectorAll(selector) {
        return this.childNodes.flatMap(n=>[
          ...((selector==='[data-social-id]' && n.dataset?.socialId) ||
            (selector.startsWith('.') && n.className===selector.slice(1)) ||
            (selector==='button' && n.tag==='button') ? [n] : []),
          ...(n.querySelectorAll?.(selector) || []),
        ])
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] },
      click(){ return events.get('click')?.() },
    }
    return node
  }
  Object.assign(doc,{body:element('body'),createElement:element,createElementNS:(_,tag)=>element(tag),querySelector:()=>null})
  const window = {__TAURI__:{
    core:{invoke:async (name, payload) => {
      if (name==='pet_game_notices') return []
      calls.push([name,payload])
      return payload.op==='list'
        ? {ok:true,data:{items:[item],more:false,canInteract:true}}
        : {ok:true}
    }},
    event:{listen:async()=>{}},
  }}
  const ctx=vm.createContext({document:doc,window,console})
  for (const path of ['../tauri-prototype/chat-bridge.js','../ui/pet-social.js']){
    vm.runInContext(fs.readFileSync(require.resolve(path),'utf8'),ctx)
  }
  ctx.petSocial.openRecord(conversationId,item.id,'好友',2)
  await new Promise(setImmediate)
  const replay = doc.body.querySelectorAll('button').find(b=>b.textContent==='看串门')
  assert.ok(replay)
  await replay.click()
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    ['social_request',{op:'list',input:{conversationId}}],
    ['social_request',{op:'replay',input:{conversationId,id:item.id}}],
  ])
  assert.equal(doc.body.querySelector('.pet-social-note').textContent,'串门正在播放')
})
