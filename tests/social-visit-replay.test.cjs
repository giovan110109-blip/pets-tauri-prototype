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

test('chat bubble 看串门 directly replays both sent and received visits, not the record dialog', async () => {
  const source=fs.readFileSync(require.resolve('../ui/chat.js'),'utf8')
  const helper=source.slice(source.indexOf('async function replayVisit('),source.indexOf('function isFootball('))
  const handler=source.slice(source.indexOf("    if (!group && (message.social === 'visit' || message.social === 'photo'))"),source.indexOf('    const gameAction = gameReminderAction(message)'))
  const selected={conversationId:'pet-friends:'+'a'.repeat(24)+':'+'b'.repeat(24)}
  const calls=[],opened=[],status=[],buttons=[]
  const ctx=vm.createContext({selected,group:false,message:null,isGroup:()=>false,
    window:{pet:{socialPlayVisit:async (...args)=>{calls.push(args);return {ok:true}}}},
    showStatus:s=>status.push(s),openSocialRecord:id=>opened.push(id),
    document:{createElement:()=>({disabled:false,addEventListener(type,fn){this.click=fn}})},
    bubble:{append:b=>buttons.push(b)}})
  vm.runInContext(helper,ctx)
  for(const sender of ['pet','admin']){
    ctx.message={id:sender==='pet'?'c'.repeat(24):'d'.repeat(24),sender,social:'visit'}
    vm.runInContext(handler,ctx)
    assert.equal(buttons.at(-1).textContent,'看串门')
    ctx.selected={...selected} // directory refresh can replace the entry without changing the conversation
    buttons.at(-1).click()
    await new Promise(setImmediate)
  }
  assert.deepEqual(calls,[[selected.conversationId,'c'.repeat(24)],[selected.conversationId,'d'.repeat(24)]])
  assert.deepEqual(opened,[])
  assert.deepEqual(status,[])
  ctx.message={id:'e'.repeat(24),social:'photo'}
  vm.runInContext(handler,ctx)
  buttons.at(-1).click()
  assert.deepEqual(opened,['e'.repeat(24)])
  ctx.window.pet.socialPlayVisit=async()=>({ok:false,message:'暂时不可重播'})
  await ctx.replayVisit(selected,'c'.repeat(24),buttons[0])
  assert.equal(buttons[0].disabled,false)
  assert.deepEqual(status,['暂时不可重播'])
})
