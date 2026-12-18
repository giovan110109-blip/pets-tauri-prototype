const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const src=fs.readFileSync(path.join(__dirname,'../tauri-prototype/chat-bridge.js'),'utf8')
const owner='a'.repeat(24),other='b'.repeat(24),conv='pet-group:'+other,msg='c'.repeat(24)
const tick=()=>new Promise(r=>setImmediate(r))
function windowFor(store,who,mode='resume'){
  let notify;const routes=[]
  const window={__TAURI__:{core:{invoke:async(name,{op}={})=>name==='initial_chat_mode'?mode:op==='workspaceOwner'?{ok:true,owner:who}:null},
    event:{listen:async(_,cb)=>{notify=cb}}}}
  vm.runInNewContext(src,{window,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},console,performance})
  window.pet.onChatMode((v,anchor)=>routes.push([v,anchor?.id]))
  return {pet:window.pet,routes,notice:v=>notify({payload:v})}
}
test('normal reopen restores account-specific tab, searches, drafts and anchor; a second account sees none',async()=>{
  const store=new Map();const a=windowFor(store,owner);await tick()
  a.pet.rememberChatView(conv);a.pet.rememberChatDraft(conv,'写了一半');a.pet.rememberChatSearch('groups','家人');a.pet.rememberChatPosition(conv,{id:msg,offset:-8})
  const b=windowFor(store,other);await tick()
  assert.deepEqual(b.routes,[['directory',undefined]]);assert.equal(b.pet.chatDraft(conv),undefined);assert.equal(b.pet.chatSearch('groups'),undefined)
  const back=windowFor(store,owner);await tick()
  assert.deepEqual(back.routes,[[conv,undefined]]);assert.equal(back.pet.chatDraft(conv),'写了一半');assert.equal(back.pet.chatSearch('groups'),'家人')
  assert.equal(back.pet.chatPosition(conv).offset,-8)
  back.pet.rememberChatDraft(conv,'');back.pet.rememberChatPosition(conv)
  const done=windowFor(store,owner);await tick();assert.equal(done.pet.chatDraft(conv),undefined);assert.equal(done.pet.chatPosition(conv),undefined)
})
test('explicit notification beats saved view and races with initial mode without overwriting it',async()=>{
  const store=new Map();const a=windowFor(store,owner);await tick()
  a.pet.rememberChatView('contacts')
  const reopened=windowFor(store,owner);reopened.notice('message/'+conv+'/'+msg);await tick()
  assert.deepEqual(reopened.routes,[[conv,msg]])
  reopened.notice('message/'+conv+'/invalid');await tick();assert.equal(reopened.routes.length,1)
})
test('unauthenticated window does not load or write a workspace',async()=>{
  const store=new Map([['pet.chat.workspace.v1:'+owner,'{}']]);const x=windowFor(store,'');await tick()
  x.pet.rememberChatView('contacts');x.pet.rememberChatDraft(conv,'private');assert.equal(store.size,1);assert.equal(x.pet.chatDraft(conv),undefined)
})
test('old messages are loaded and notification scroll is aligned to the requested row, not the newest page',async()=>{
  const ui=fs.readFileSync(path.join(__dirname,'../ui/chat.js'),'utf8')
  const pick=(a,b)=>ui.slice(ui.indexOf(a),ui.indexOf(b,ui.indexOf(a)))
  const added=[],requested=[],anchor={id:msg,key:conv,offset:-8,explicit:true}
  const ctx=vm.createContext({pendingAnchor:anchor,mode:undefined,selected:{conversationId:conv},workspaceKey:()=>conv,
    messages:new Map(),conversation:{scrollTop:300,getBoundingClientRect:()=>({top:20})},selection:1,loading:false,
    previous:{},reload:{},showError(){},markRead(){},setTimeout(){},cachedOnly:new Set(),isGroup:()=>false,friends:{},
    lastGroupSeq:()=>0,historyBefore:undefined,compareMessages:()=>-1,showStatus(){},addMessages(rows){for(const r of rows)ctx.messages.set(r.id,{message:r,row:{getBoundingClientRect:()=>({top:44}),classList:{add:x=>added.push(x)}}})},
    window:{pet:{chatHistory:async(before)=>{requested.push(before);return {ok:true,data:before?{messages:[{id:msg}],more:false}:{messages:[{id:'newest'}],more:true}}}}}})
  vm.runInContext(pick('function restoreAnchor()', 'let rememberedView')+pick('async function loadHistory(', 'function canSend()'),ctx)
  await ctx.loadHistory(undefined,true)
  assert.deepEqual(requested,[undefined,'newest']);assert.equal(ctx.conversation.scrollTop,332);assert.equal(ctx.pendingAnchor,undefined);assert.deepEqual(added,['notification-target'])
})

test('unconfirmed outgoing request survives reopen only for the same account until reconciled',async()=>{
  const store=new Map(),a=windowFor(store,owner);await tick()
  const clientId='1652107a-c71c-45f7-9412-495da1d8219f'
  const draft={key:'x',item:{conversationId:conv,clientId,kind:'text',text:'private draft'},
    message:{id:'local:'+clientId,createdAt:new Date().toISOString()}}
  a.pet.saveChatDelivery(clientId,draft)
  const b=windowFor(store,other),back=windowFor(store,owner);await tick()
  assert.equal(b.pet.savedChatDeliveries().length,0)
  assert.equal(back.pet.savedChatDeliveries()[0].item.clientId,clientId)
  back.pet.saveChatDelivery(clientId)
  const again=windowFor(store,owner);await tick();assert.equal(again.pet.savedChatDeliveries().length,0)
})

test('far search and unread targets use the scoped exact-message context instead of paging',async()=>{
  const ui=fs.readFileSync(path.join(__dirname,'../ui/chat.js'),'utf8')
  const pick=(a,b)=>ui.slice(ui.indexOf(a),ui.indexOf(b,ui.indexOf(a)))
  const calls=[],pendingAnchor={id:msg,key:conv,offset:0,explicit:true}
  const ctx=vm.createContext({pendingAnchor,mode:undefined,selected:{conversationId:conv},workspaceKey:()=>conv,
    messages:new Map(),conversation:{scrollTop:0,getBoundingClientRect:()=>({top:0})},selection:1,loading:false,
    previous:{},reload:{},showError(){},markRead(){},setTimeout(){},cachedOnly:new Set(),isGroup:()=>false,friends:{},
    lastGroupSeq:()=>0,historyBefore:undefined,compareMessages:()=>-1,showStatus(){},addMessages(rows){for(const r of rows)ctx.messages.set(r.id,{message:r,row:{getBoundingClientRect:()=>({top:40}),classList:{add(){}}}})},
    window:{pet:{chatHistory:async(before)=>{calls.push(['page',before]);return {ok:true,data:{messages:[{id:'latest'}],more:true}}},
      chatMessageAround:async(id,key)=>{calls.push(['exact',id,key]);return {ok:true,data:{messages:[{id:msg}]}}}}}})
  vm.runInContext(pick('function restoreAnchor()', 'let rememberedView')+pick('async function loadHistory(', 'function canSend()'),ctx)
  await ctx.loadHistory(undefined,true)
  assert.deepEqual(calls,[['page',undefined],['exact',msg,conv]])
  assert.equal(ctx.conversation.scrollTop,40);assert.equal(ctx.pendingAnchor,undefined)
})

test('unread entry requests the first unread, concrete notifications keep exact message anchors',async()=>{
  const routes=[]
  let emit
  const window={__TAURI__:{core:{invoke:async(name)=>name==='initial_chat_mode'?'unread/'+conv:{ok:true,owner}},
    event:{listen:async(_,cb)=>{emit=cb}}}}
  vm.runInNewContext(src,{window,localStorage:{getItem:()=>null},console,performance})
  window.pet.onChatMode((v,a)=>routes.push([v,a?.firstUnread,a?.id,a?.request]))
  await tick()
  for(const target of ['message/'+conv+'/'+msg,'group/'+msg,'friend/'+msg,'unread/invalid']){
    emit({payload:target});await tick()
  }
  assert.deepEqual(routes,[[conv,true,undefined,undefined],[conv,undefined,msg,undefined],
    ['groups',undefined,undefined,msg],['contacts',undefined,undefined,msg]])
})

test('reading retries transient failure, honors focus and cancels old conversation retries',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../ui/chat.js'),'utf8')
  const calls=[],jobs=[]
  const row={getBoundingClientRect:()=>({top:10,bottom:45,height:35})}
  const message={id:msg,sender:'admin',seq:9}
  const ctx=vm.createContext({restoreConversation:null,pendingAnchor:null,firstUnreadOnOpen:false,searchBack:null,
    mode:null,groupDialog:{},profileDialog:{},readInFlight:null,lastRead:null,selection:1,selected:{conversationId:conv},
    document:{visibilityState:'visible',hasFocus:()=>true,querySelector:()=>null},conversation:{getBoundingClientRect:()=>({top:0,bottom:120})},
    messages:new Map([[msg,{row,message}]]),cachedOnly:new Set(),unread:new Map(),mentionedUnread:new Set(),
    setTimeout(fn,ms){jobs.push({fn,ms});return jobs.length},clearTimeout(){},renderList(){},compareMessages:(a,b)=>a.seq-b.seq,
    window:{pet:{readChat:async(...args)=>{calls.push(args);return calls.length===2?
      {ok:true,data:{unread:true,unreadCount:2,ordinaryUnreadCount:0}}:{ok:false,status:503}}}}})
  vm.runInContext(code.slice(code.indexOf('const visibleReads ='),code.indexOf('function scheduleMarkRead()')),ctx)
  ctx.document.visibilityState='hidden';await ctx.markRead();assert.equal(calls.length,0)
  ctx.document.visibilityState='visible';await ctx.markRead();assert.equal(jobs[0].ms,1000)
  jobs.shift().fn();await tick()
  assert.equal(ctx.unread.get(conv),0)
  assert.deepEqual(calls,[[msg,conv,9],[msg,conv,9]])
  ctx.lastRead=null;await ctx.markRead()
  ctx.selection++;jobs.shift().fn();await tick()
  assert.equal(calls.length,3)
})
