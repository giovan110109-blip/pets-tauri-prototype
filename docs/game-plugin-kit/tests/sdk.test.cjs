const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const sdkSource=fs.readFileSync(path.join(__dirname,'../examples/four-in-a-row/assets/sdk.js'),'utf8')
function setup(){
 let events={},hello,posted,closed=false
 const p={postMessage(data){posted=data},close(){closed=true}}
 const w={parent:{postMessage(d){hello=d}},addEventListener(k,fn){events[k]=fn},removeEventListener(k){delete events[k]}}
 vm.runInNewContext(sdkSource,{window:w,setTimeout,clearTimeout,structuredClone,console})
 return {sdk:w.GiovanGame,w,p,get hello(){return hello},get posted(){return posted},get closed(){return closed},ready(source=w.parent,room={revision:1}){events.message?.({source,data:{channel:'giovan.game.v1',type:'connect',room},ports:[p]})}}
}
test('只接受父窗握手，使用专属端口，忽略倒退状态，退出释放',async()=>{
 const a=setup();assert.equal(a.hello.type,'ready');a.ready({});assert.equal(a.p.onmessage,undefined);a.ready();assert.equal((await a.sdk.ready()).revision,1)
 let seen=0;const off=a.sdk.onState(r=>seen=r.revision);a.p.onmessage({data:{type:'state',room:{revision:2}}});assert.equal(seen,2)
 a.p.onmessage({data:{type:'state',room:{revision:1}}});assert.equal((await a.sdk.ready()).revision,2)
 off();a.sdk.exit();assert.equal(a.posted.type,'exit');assert.equal(a.closed,true)
})
test('动作与回执一一对应，拒绝回执携带的最新局面继续可读',async()=>{
 const a=setup();a.ready();const action={expectedRevision:1,actionId:'id',type:'drop',payload:{column:1}}
 const pending=a.sdk.submitAction(action);await new Promise(r=>setImmediate(r));const id=a.posted.id
 assert.equal(a.posted.type,'action');assert.equal(a.posted.action,action)
 a.p.onmessage({data:{type:'reply',id,ok:false,message:'版本不符',room:{revision:3}}})
 await assert.rejects(pending,/版本不符/);assert.equal((await a.sdk.ready()).revision,3);a.sdk.exit()
})

test('非棋盘协议：双人同时选词，无当前轮次、无 board；端口传送独立业务动作和结算',async()=>{
  const a=setup()
  const base={revision:7,selfSeat:0,turnSeat:null,status:'active',gameState:{prompt:'一起挑个周末活动',options:['野餐','看展'],myChoice:null,peerReady:false},result:null}
  a.ready(a.w.parent,base)
  const initial=await a.sdk.ready();assert.equal(initial.turnSeat,null);assert.equal(initial.gameState.options[1],'看展');assert.ok(!('board' in initial))
  const msg={actionId:crypto.randomUUID(),expectedRevision:7,type:'choose',payload:{option:1}}
  const p=a.sdk.submitAction(msg);await new Promise(r=>setImmediate(r));assert.equal(a.posted.action.type,'choose')
  a.p.onmessage({data:{type:'reply',id:a.posted.id,ok:true,room:{...base,revision:8,gameState:{...base.gameState,myChoice:1,peerReady:true}}}})
  const room=await p;assert.equal(room.gameState.myChoice,1);assert.equal(room.turnSeat,null)
  a.p.onmessage({data:{type:'state',room:{...room,revision:9,status:'finished',result:{winnerSeat:null,reason:'matched'}}}})
  assert.equal((await a.sdk.ready()).result.reason,'matched');a.sdk.exit()
})
