const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const src=fs.readFileSync(path.join(__dirname,'../ui/chat.js'),'utf8')
const handler=src.slice(src.indexOf('async function sendCurrent('),src.indexOf('function defaultQuickPrefs'))
function fixture(status) {
  const calls=[],committed=[],saved=[]
  const value={kind:'text',text:'草稿'}, item={...value,clientId:'same-uuid',conversationId:'current'}
  const draft={value,item,key:'draft-key',message:{id:'local:same-uuid'},error:'连接断开'}
  const ctx=vm.createContext({mode:undefined,selection:1,selected:{conversationId:'current'},friends:{},
    sending:false,pendingReminders:new Map([[draft.message.id,draft]]),retryDrafts:new Map([['draft-key',item]]),messages:new Map(),
    canSend:()=>true,isGroup:()=>false,conversationLabel:()=> '好友',stageReminder:()=>{draft.error=undefined;return draft},
    enableSend(){},showError(){},showStatus(){},refreshFriends(){},field:{value:'草稿',focus(){}},rememberDraft(){},mentions:undefined,
    activeQuote:undefined,chooseQuote(){},addMessages(data){committed.push(...data)},window:{pet:{
      chatSendStatus:async p=>{calls.push(['GET',p.clientId]);return status},
      sendChat:async p=>{calls.push(['POST',p.clientId]);return {ok:true,data:{id:'new'}}},
      saveChatDelivery:(...args)=>saved.push(args),
    }}
  })
  vm.runInContext(handler,ctx)
  return {ctx,draft,calls,committed,saved}
}
test('lost acknowledgement reconciles the existing message without another write',async()=>{
  const f=fixture({ok:true,data:{message:{id:'existing'}}})
  await f.ctx.sendCurrent(f.draft.value,f.draft)
  assert.deepEqual(f.calls,[['GET','same-uuid']])
  assert.equal(f.committed[0].id,'existing')
  assert.deepEqual(f.saved,[['same-uuid']])
})
test('confirmed absent messages retry using their original UUID; switching prevents stale targets',async()=>{
  const f=fixture({ok:true,data:{message:null}})
  await f.ctx.sendCurrent(f.draft.value,f.draft)
  assert.deepEqual(f.calls,[['GET','same-uuid'],['POST','same-uuid']])
  f.draft.error='late'
  f.ctx.selected={conversationId:'other'}
  await f.ctx.sendCurrent(f.draft.value,f.draft)
  assert.equal(f.calls.length,2)
})
test('cannot read status while offline: no POST and the original draft stays in place',async()=>{
  const f=fixture({ok:false,message:'离线'})
  await f.ctx.sendCurrent(f.draft.value,f.draft)
  assert.deepEqual(f.calls,[['GET','same-uuid']]);assert.equal(f.committed.length,0)
  assert.equal(f.draft.error,'离线');assert.equal(f.saved[0][0],'same-uuid')
})
