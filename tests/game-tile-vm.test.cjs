const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs')
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const peerId='b'.repeat(24),id='a'.repeat(40),friend={peerId,label:'小明'}
const game={id:'four-in-a-row',name:'四连棋',version:'1.0.0',hostApi:1}
function element(){
  return {children:[],dataset:{},classList:{add(){}},setAttribute(){},focus(){},querySelector(){return null},
    get childElementCount(){return this.children.length},append(...nodes){this.children.push(...nodes)},
    replaceChildren(...nodes){this.children=nodes},click(){this.onclick({currentTarget:this})}}
}
async function lobby(target=null,players=[friend],options={}){
  const nodes={},get=k=>nodes[k]??=element(),calls=[]
  const env={document:{createElement:element,getElementById:get,querySelector:get,addEventListener(){},removeEventListener(){}},
    setInterval(){},clearInterval(){},performance,TextEncoder,crypto:require('node:crypto').webcrypto}
  env.window=env
  const room={id,peerId,gameId:game.id,gameVersion:game.version,assetTransport:'bundle',status:options.status||'invited',selfSeat:options.existing?1:0,revision:1,turnSeat:0,gameState:{}}
  env.gameRoom={subscribe:async route=>{env.resume=route;await route()},control:async op=>op==='route'?{target,owner:'me',players}:null,
    request:async()=>({scopes:[]}),plugin:async(op,args)=>{
      calls.push({op,args})
      if(op==='invite'&&options.fail)throw Error('timeout')
      if(op==='invite'&&options.delay)await options.delay
      if(op==='rooms'&&options.existing)return {rooms:[{...room,status:options.previous||room.status}]}
      if(op==='catalog'&&options.missing)return {games:[]}
      if(op==='invite'||op==='room')return vm.runInContext('('+JSON.stringify({room})+')',env)
      return {enabled:true,availability:{reason:'local-mac',playable:true},transport:'local-mac',
        browse:{games:[game],assetTransport:'bundle'},catalog:{games:[game],assetTransport:'bundle'},rooms:{rooms:[]}}[op]
    }}
  vm.createContext(env)
  for(const file of ['game-plugins','games'])vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'),env)
  await tick()
  return {get,calls,resume:next=>{target=next;return env.resume()},tile:get('games').children.at(-1),body:()=>get('round').children[0].children[1]}
}
test('四连棋直接选好友，直接邀请一次，逐级返回',async()=>{
  const {get,calls,tile,body}=await lobby()
  tile.click()
  assert.equal(get('pageTitle').textContent,game.name)
  get('players').children[0].click()
  assert.match(get('round').children[0].children[0].textContent,/加载/)
  await tick()
  assert.match(get('round').children[0].children[0].textContent,/四连棋.*等好友加入/)
  assert.equal(body().children.length,0)
  assert.deepEqual(calls.filter(c=>c.op==='invite').map(c=>[c.args.gameId,c.args.peerId]),[[game.id,peerId]])
  get('home').click();assert.equal(get('available').hidden,false)
  get('home').click();assert.equal(get('games').hidden,false)
})
test('好友点击直邀，快速重复点击和请求期间重挂载共用一次邀请',async()=>{
  let resolve
  const {get,tile,calls}=await lobby(friend,[friend],{delay:new Promise(r=>{resolve=r})})
  tile.click();tile.click();await tick()
  get('home').click();tile.click();await tick()
  resolve();await tick()
  assert.equal(calls.filter(c=>c.op==='invite').length,1)
  assert.match(get('round').children[0].children[0].textContent,/四连棋.*等好友加入/)
})
test('被动路由、无效或不在列表的好友不发邀请',async()=>{
  for(const target of [{kind:'plugin',pluginId:game.id,pluginName:game.name,peerId},{peerId:'bad'},{peerId:'c'.repeat(24)}]){
    const {tile,calls}=await lobby(target)
    if(!target.kind)tile.click()
    await tick()
    assert.ok(!calls.some(c=>c.op==='invite'))
  }
})
test('已结束的对局不阻止新邀请，失败重试复用请求号',async()=>{
  const options={existing:true,previous:'finished',fail:true}
  const {tile,body,calls}=await lobby(friend,[friend],options)
  tile.click();await tick()
  assert.equal(body().children[0].textContent,'重试')
  options.fail=false
  body().children[0].click();await tick()
  const sends=calls.filter(c=>c.op==='invite')
  assert.equal(sends.length,2)
  assert.equal(sends[0].args.requestId,sends[1].args.requestId)
})
test('匹配的已有邀请与直接房间路由都只显示加入',async()=>{
  for(const target of [friend,{kind:'plugin',peerId,roomId:id}]){
    const {tile,body,calls}=await lobby(target,[friend],{existing:true})
    if(!target.roomId)tile.click()
    await tick()
    assert.equal(body().children[0].textContent,'加入对局')
    assert.ok(!calls.some(c=>['invite','accept'].includes(c.op)))
    assert.equal(calls.find(c=>c.op==='room').args.id,id)
  }
})
test('只有群聊时四连棋提示无好友，内置你画我猜仍可选群',async()=>{
  const {tile,get,calls}=await lobby(null,[{groupId:'g',label:'群'}])
  tile.click()
  assert.match(get('players').children[0].textContent,/暂无可玩的好友/)
  get('home').click()
  get('games').children[1].click()
  assert.equal(get('pageTitle').textContent,'你画我猜')
  assert.equal(typeof get('players').children[0].onclick,'function')
  assert.ok(!calls.some(c=>c.op==='invite'))
})
test('进行中的四连棋保留手动开窗，不重复邀请',async()=>{
  const {tile,body,calls}=await lobby(friend,[friend],{existing:true,status:'active'})
  tile.click();await tick()
  assert.equal(body().children[0].textContent,'打开本机游戏窗口')
  assert.ok(!calls.some(c=>['invite','open-local'].includes(c.op)))
})

test('被动恢复只读取已经发出的邀请',async()=>{
  const {tile,get,calls,resume}=await lobby(friend)
  tile.click();await tick()
  await resume({kind:'plugin',peerId,pluginId:game.id,pluginName:game.name})
  await tick()
  assert.equal(calls.filter(c=>c.op==='invite').length,1)
  assert.match(get('round').children[0].children[0].textContent,/四连棋.*等好友加入/)
})
test('目录恢复后点击重试沿用原本的直邀选择',async()=>{
  const options={missing:true}
  const {tile,body,calls}=await lobby(friend,[friend],options)
  tile.click();await tick()
  assert.equal(body().children[0].textContent,'重试')
  options.missing=false
  body().children[0].click();await tick()
  assert.equal(calls.filter(c=>c.op==='invite').length,1)
})
