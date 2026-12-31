const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs')
const {join}=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),{spawnSync,spawn}=require('node:child_process')
require('../ui/game-plugins.js')
const api=globalThis.PetGamePlugins
const a='123e4567-e89b-42d3-a456-426614174000',origin='https://games.example.net'
const meta={id:'garden',version:'1.0.0',entryUrl:origin+'/game-plugins/v1/garden/1.0.0/index.html'}
const initial={status:'active',mode:'shared-care',selfSeat:1,turnSeat:null,revision:13,gameState:{growth:3,thirst:1},deadlineAt:null,serverNow:123,result:null}
test('动态游戏入口只允许受控独立域、具体房间锁定的游戏及版本',()=>{
  assert.equal(api.packageEntry(meta,origin),meta.entryUrl)
  for(const url of [meta.entryUrl.replace('/garden/','/other/'),meta.entryUrl+'?cred=1',meta.entryUrl.replace('index.html','../x.html'),meta.entryUrl.replace('index.html','a%2Findex.html')])assert.equal(api.packageEntry({...meta,entryUrl:url},origin),null)
  assert.equal(api.packageEntry(meta),null)
  for(const host of ['https://game.giovan.cn','https://game-plugins.invalid'])assert.equal(api.packageEntry({...meta,entryUrl:meta.entryUrl.replace(origin,host)},host),null)
})
test('共养、同时出招、非棋盘局面只投影本玩家数据，不要求轮次或胜者',()=>{
  const s=api.snapshot({...initial,userToken:'not-for-game',peerId:'private',internalState:{otherChoice:'paper'}})
  assert.deepEqual(s,initial)
  for(const [type,payload] of [['water',{amount:1}],['answer',{choice:'rock'}]]){
    const action={type,payload,expectedRevision:13,actionId:a}
    assert.deepEqual(api.cleanAction({...action,roomId:'other'},s),action)
  }
  assert.equal(api.cleanAction({type:'water',payload:{},actionId:a,expectedRevision:12},s),null)
  assert.equal(api.cleanAction({type:'water',payload:{text:'x'.repeat(33000)},actionId:a,expectedRevision:13},s),null)
  assert.equal(api.snapshot({...s,gameState:new Map()}),null)
  assert.equal(api.roomLabel(s),'共同养护')
})
const chrome=process.env.PET_TEST_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
test('真实大厅 DOM：不动内置游戏，好友选扩展、重入同一共养空间、只读进入、收到邀请后明确加入',{skip:!fs.existsSync(chrome)},()=>{
  runLobbyFixture(fixture)
})
test('已上架但未验收的 Bundle 仍显示在大厅，既不注册能力也不开局',{skip:!fs.existsSync(chrome)},()=>{
  runLobbyFixture(browseFixture)
})
test('本机 Mac bundle 房间走原生开启；Tauri 页面不执行上传包',{skip:!fs.existsSync(chrome)},()=>{
  runLobbyFixture(localBundleFixture)
})
function localBundleFixture(){
  const peer='b'.repeat(24),id='a'.repeat(40),calls=[]
  const game={id:'four-in-a-row',name:'四连棋',version:'1.0.0',hostApi:1,assetTransport:'bundle',entryUrl:null}
  const current={id,peerId:peer,name:game.name,gameId:game.id,gameVersion:game.version,assetTransport:'bundle',
    selfSeat:1,turnSeat:0,status:'invited',revision:2,gameState:{board:[]},result:null}
  window.gameRoom={async control(op){return op==='route'?{target:{kind:'plugin',peerId:peer,roomId:id},owner:'me',players:[{peerId:peer}]}:null},
    async request(){return{scopes:[]}},async plugin(op,args){
      calls.push(op)
      if(op==='enabled')return true
      if(op==='availability')return{playable:true,reason:'local-mac'}
      if(op==='browse')return{assetTransport:'bundle',games:[game]}
      if(op==='transport')return 'local-mac'
      if(op==='room')return{room:current}
      if(op==='accept'&&args.id===id&&args.expectedOwner==='me'){current.status='active';current.revision++;return{room:current}}
      if(op==='open-local'&&args.id===id&&args.expectedOwner==='me')return true
      throw Error('unexpected call '+op)
    },async subscribe(route){
      const wait=()=>new Promise(r=>setTimeout(r,50))
      try{
        await route();await wait()
        const round=document.querySelector('#round')
        const join=[...round.querySelectorAll('button')].find(b=>b.textContent==='加入对局')
        if(!join||calls.includes('accept'))throw Error('missing explicit acceptance')
        join.click();await wait()
        const open=[...round.querySelectorAll('button')].find(b=>b.textContent==='打开本机游戏窗口')
        if(!open||calls.includes('open-local')||round.querySelector('iframe'))throw Error('unsafe initial local state')
        open.click();await wait()
        if(calls.filter(x=>x==='open-local').length!==1||!round.textContent.includes('本机窗口已打开')||round.querySelector('iframe'))throw Error('wrong native route')
        document.body.dataset.result='PASS'
      }catch(e){document.body.dataset.result=e.message}
      return()=>{}
    }}
}
function runLobbyFixture(fn){
  const dir=fs.mkdtempSync(join(os.tmpdir(),'giovan-plugin-ui-'))
  try{
    const html=fs.readFileSync(join(__dirname,'../ui/games.html'),'utf8')
    const page=join(dir,'test.html')
    fs.writeFileSync(page,html.replace('<head>','<head><base href="'+pathToFileURL(join(__dirname,'../ui/')).href+'"><script>('+fn.toString()+')()</script>'))
    const out=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=9000','--dump-dom',pathToFileURL(page).href],{encoding:'utf8',timeout:30000})
    assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/data-result="PASS"/,out.stdout.slice(-3500))
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
function browseFixture(){
  const calls=[]
  window.gameRoom={async control(op){return op==='route'?{target:null,owner:'me',players:[]}:null},
    async request(){return {scopes:[]}},async plugin(op){
      calls.push(op)
      if(op==='availability')return{playable:false,reason:'platform'}
      if(op==='browse')return{assetTransport:'bundle',games:[{hostApi:1,id:'four-in-a-row',version:'1.0.0',name:'四连棋',coverUrl:null,entryUrl:null}]}
      throw Error('unready host made '+op)
    },async subscribe(route){
      try{
        await route();await new Promise(r=>setTimeout(r,50))
        const tiles=document.querySelectorAll('#games > .game-tile')
        const tile=tiles[2]
        if(document.querySelector('#extensions')||[...tiles].map(t=>t.textContent).join()!=='五子棋,你画我猜,四连棋 · 暂不可开局')throw Error('wrong grid')
        if(!tile.disabled||!tile.title.includes('暂不支持安全打开'))throw Error('missing reason')
        if(tile.dataset.initial!=='四'||tile.dataset.cover)throw Error('missing fallback')
        if(calls.join()!=='availability,browse,cover')throw Error('capability registered')
        document.body.dataset.result='PASS'
      }catch(e){document.body.dataset.result=String(e.message)}
      return ()=>{}
    }}
}
function fixture(){
  const peer='b'.repeat(24),id='a'.repeat(40),origin='https://games.example.net',calls=[]
  let target={peerId:peer,label:'小禾'},unlocked=false,seat=0
  const game={hostApi:1,id:'garden',version:'1.0.0',name:'一起种树',mode:'shared-care',entryUrl:origin+'/game-plugins/v1/garden/1.0.0/index.html'}
  const data=()=>({id,gameId:game.id,gameVersion:game.version,entryUrl:game.entryUrl,peerId:peer,name:game.name,mode:game.mode,
    selfSeat:seat,turnSeat:null,revision:unlocked?2:1,status:unlocked?'active':'invited',gameState:{growth:1},result:null})
  const wait=()=>new Promise(r=>setTimeout(r,50)),check=(v,t)=>{if(!v)throw Error(t)}
  const click=s=>{const el=[...document.querySelectorAll('button')].find(b=>b.offsetWidth&&b.textContent===s);check(el,'missing '+s);el.click()}
  window.gameRoom={async control(op){return op==='route'?{target,owner:'me',players:[{peerId:peer,label:'小禾'}]}:null},
    async request(){return {scopes:[]}},async plugin(op,args){
      if(op==='availability')return{playable:true,reason:'ready'}
      if(op==='browse')return{games:[game],assetTransport:'isolated-url'}
      if(op==='enabled')return true
      if(op==='sandbox')return false // no third-party site load in isolated test
      if(op==='transport')return 'isolated-url'
      if(op==='origin')return origin
      if(op==='catalog')return {games:[game]}
      if(op==='rooms'){check(args.peerId===peer,'wrong friend');return {rooms:[data()]}}
      if(op==='room'){check(args.id===id,'wrong room');return {room:data()}}
      calls.push(op);if(op==='accept'){unlocked=true;return {room:data()}}throw Error('unexpected write')
    },async subscribe(route){
      try{
        await route();await wait()
        check(document.querySelector('#games > .game-tile:nth-child(3)')?.dataset.initial==='一','missing fallback')
        click('一起种树');await wait();click('一起种树');await wait()
        check(calls.length===0,'opening existing shared space wrote an invite')
        target={kind:'plugin',peerId:peer,roomId:id};seat=1;await route();await wait()
        check(calls.length===0,'read auto-accepted invitation')
        click('加入对局');await wait()
        check(calls.join()==='accept','wrong writes')
        check(document.querySelector('#round').textContent.includes('共同养护'),'no care state')
        check(!document.querySelector('#round iframe'),'unverified runtime launched')
        document.body.dataset.result='PASS'
      }catch(e){document.body.dataset.result=String(e.message)}
      return ()=>{}
    }}
}
test('真实 SDK 与真实宿主通过隔离 iframe 的一次性端口提交非对战动作和关闭',{skip:!fs.existsSync(chrome)},async()=>{
  const dir=fs.mkdtempSync(join(os.tmpdir(),'giovan-plugin-channel-'))
  try{
    const host=fs.readFileSync(join(__dirname,'../ui/game-plugins.js'),'utf8'),
      sdk=fs.readFileSync(join(__dirname,'../docs/game-plugin-kit/examples/four-in-a-row/assets/sdk.js'),'utf8')
    const child='<script>'+sdk+';('+guest.toString()+')()</script>'
    const page=join(dir,'test.html')
    fs.writeFileSync(page,'<!doctype html><body><script>'+host+';('+replay.toString()+')('+JSON.stringify(child).replace(/</g,'\\u003c')+')</script></body>')
    await checkBrowserOutcome(page,join(dir,'profile'))
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
  async function guest(){
    const view=await GiovanGame.ready()
    if(view.gameState.growth!==1||view.peerId!==undefined||view.token!==undefined||view.result!==null)return
    const next=await GiovanGame.submitAction({type:'water',payload:{},actionId:'123e4567-e89b-42d3-a456-426614174000',expectedRevision:view.revision})
    if(next.revision===2 && next.gameState.growth===2)GiovanGame.exit()
  }
  function replay(child){
    const frame=document.createElement('iframe')
    let state=PetGamePlugins.snapshot({status:'active',mode:'shared-care',selfSeat:0,turnSeat:null,revision:1,gameState:{growth:1},result:null,token:'not-projected',peerId:'not-projected'})
    const entry=URL.createObjectURL(new Blob([child],{type:'text/html'}))
    const session=PetGamePlugins.connect({frame,entry,getState:()=>state,refresh:async()=>{},
      async submit(a){if(a.type!=='water'||Object.keys(a.payload).length)throw Error('wrong action');state={...state,revision:2,gameState:{growth:2}};session.state()},
      close(){document.body.dataset.outcome='PASS';session.release();URL.revokeObjectURL(entry);frame.remove()},
      onFail(){document.body.dataset.outcome='FAIL'}})
    document.body.append(frame)
  }
})

// Chromium's virtual-time dump may return before cross-frame port deliveries.
// Drive a real isolated profile via a private pipe and wait for the actual UI result.
async function checkBrowserOutcome(page,profile){
  const proc=spawn(chrome,['--headless','--no-first-run','--disable-background-networking','--user-data-dir='+profile,'--remote-debugging-pipe','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']})
  let id=0,buffer=''
  const pending=new Map()
  const done=new Promise(resolve=>proc.once('close',resolve))
  function stop(err){for(const p of pending.values())p.reject(err);pending.clear()}
  proc.on('error',stop);proc.on('close',()=>stop(Error('browser closed')))
  proc.stdio[4].on('data',chunk=>{
    buffer+=chunk.toString()
    for(let n;(n=buffer.indexOf('\0'))>=0;){
      const line=buffer.slice(0,n);buffer=buffer.slice(n+1)
      if(!line)continue
      const msg=JSON.parse(line),p=pending.get(msg.id)
      if(!p)continue
      pending.delete(msg.id);if(msg.error)p.reject(Error(msg.error.message));else p.resolve(msg.result)
    }
  })
  const timeout=setTimeout(()=>{stop(Error('browser handshake timed out'));proc.kill()},12000)
  function request(method,params,sessionId){return new Promise((resolve,reject)=>{
    pending.set(++id,{resolve,reject})
    proc.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0')
  })}
  try{
    const {targetId}=await request('Target.createTarget',{url:'about:blank'})
    const {sessionId}=await request('Target.attachToTarget',{targetId,flatten:true})
    await request('Page.navigate',{url:pathToFileURL(page).href},sessionId)
    const deadline=Date.now()+10000
    while(Date.now()<deadline){
      const result=await request('Runtime.evaluate',{expression:'document.body?.dataset.outcome',returnByValue:true},sessionId)
      if(result?.result?.value){assert.equal(result.result.value,'PASS');return}
      await new Promise(r=>setTimeout(r,30))
    }
    assert.fail('SDK did not finish the care-action round-trip')
  }finally{clearTimeout(timeout);proc.kill();await done}
}

test('独立窗口限定消息来源、单次就绪、双方轮次、结算与退出',()=>{
  const vm=require('node:vm')
  const source=fs.readFileSync(join(__dirname,'../tauri-prototype/local-plugin/host.js'),'utf8')
  function player(selfSeat){
    let ready,load,port
    const received=[]
    const frame={setAttribute(){},remove(){},addEventListener(_,fn){load=fn},
      contentWindow:{postMessage(m){received.push(m)}}}
    const env={PetGamePlugins:api,previewDocument:()=>'',setTimeout(){},
      document:{createElement:()=>frame,querySelector:()=>({replaceChildren(){}})},
      window:{addEventListener(_,fn){ready=fn}},
      MessageChannel:class{constructor(){this.port1=port={postMessage:m=>received.push(m),close(){}}}}}
    vm.runInNewContext(source,env)
    env.boot({},stage(selfSeat,0))
    load()
    const data={channel:'giovan.game.v1',type:'ready'}
    ready({source:{},origin:'null',data})
    ready({source:frame.contentWindow,origin:'https://invalid.test',data})
    assert.equal(env.nativeHost.take(),null)
    ready({source:frame.contentWindow,origin:'null',data})
    assert.equal(env.nativeHost.take().ready,true)
    assert.equal(env.nativeHost.take(),null)
    return {host:env.nativeHost,received,send:data=>port.onmessage({data})}
  }
  function stage(selfSeat,n){
    return {...initial,mode:'turn',selfSeat,turnSeat:n%2,revision:n,status:n===7?'finished':'active',
      gameState:{moves:n},result:n===7?{winnerSeat:0,reason:'four'}:null}
  }
  const players=[player(0),player(1)]
  for(let i=0;i<7;i++){
    const data={type:'action',id:String(i),action:{type:'drop',expectedRevision:i,actionId:a,payload:{column:i%2}}}
    const actor=players[i%2],other=players[1-i%2]
    other.send(data);assert.equal(other.host.take(),null)
    actor.send(data);assert.deepEqual(actor.host.take().action,data.action)
    assert.equal(actor.host.take(),null)
    players.forEach((p,seat)=>p.host.update({id:data.id,ok:true,room:stage(seat,i+1)}))
  }
  players.forEach((p,seat)=>{
    assert.equal(api.roomLabel(p.received.at(-1).room),seat?'好友赢了':'你赢了')
    p.send({type:'exit'});assert.equal(p.host.take().closed,true)
  })
})

test('惰性包在创建 DOM 前拒绝路径穿越、重复、超限与类型伪装',()=>{
  const vm=require('node:vm')
  const parse=vm.runInNewContext(fs.readFileSync(join(__dirname,'../tauri-prototype/local-plugin/bundle-document.js'),'utf8')+'\npreviewDocument')
  const file={path:'index.html',mime:'text/html',base64:'YQ=='}
  for(const files of [[file,file],[{...file,path:'../index.html'}],[{...file,mime:'image/png'}],Array(251).fill(file),
    [{...file,base64:'A'.repeat(12*1024*1024)}]]){
    assert.throws(()=>parse({entry:file.path,files}),/预览包/)
  }
})

test('Mac 源码目录只有顶层 bundle 标记时，邀请双方均需手动开窗',async t=>{
  const peer='b'.repeat(24),id='a'.repeat(40)
  const game={hostApi:1,id:'four-in-a-row',version:'1.0.0',name:'四连棋'}
  let status,opens=0
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  function element(tag){
    assert.notEqual(tag,'iframe')
    return {children:[],classList:{add(){}},setAttribute(){},append(...nodes){this.children.push(...nodes)},
      replaceChildren(...nodes){this.children=nodes},querySelector(){return null}}
  }
  async function player(selfSeat){
    const root=element('div')
    const document={createElement:element,addEventListener(){},removeEventListener(){}}
    const env={document,crypto:globalThis.crypto,TextEncoder,setInterval,clearInterval}
    require('node:vm').runInNewContext(fs.readFileSync(join(__dirname,'../ui/game-plugins.js'),'utf8'),env)
    const room=()=>({room:{id,peerId:peer,gameId:game.id,gameVersion:game.version,assetTransport:'bundle',
      selfSeat,status,revision:1,turnSeat:0,gameState:JSON.parse('{}')}})
    // Snapshot checks the prototype of same-realm JSON.
    const decode=require('node:vm').runInNewContext('JSON.parse',env)
    const plugin=async(op,args)=>{
      if(op==='transport')return 'local-mac'
      if(op==='catalog')return {games:[game],assetTransport:'bundle'}
      if(op==='rooms')return {rooms:[]}
      if(op==='invite'&&args.gameId===game.id&&args.peerId===peer)status='invited'
      else if(args.id!==id)throw Error('unexpected room')
      else if(op==='accept'&&selfSeat===1)status='active'
      else if(op==='open-local'&&status==='active'){opens++;return true}
      else if(op!=='room')throw Error(op)
      return decode(JSON.stringify(room()))
    }
    t.after(env.PetGamePlugins.mount({root,plugin,players:[{peerId:peer}],target:{peerId:peer,roomId:status?id:null}}))
    await tick()
    return async label=>{
      const button=root.children[0].children[1].children.find(n=>n.textContent===label)
      assert.ok(button,label)
      await button.onclick({currentTarget:button});await tick()
    }
  }
  const inviter=await player(0)
  await inviter('四连棋')
  assert.equal(status,'invited')
  const guest=await player(1)
  await guest('加入对局')
  assert.equal(status,'active')
  const reenter=await player(0)
  assert.equal(opens,0)
  await guest('打开本机游戏窗口');await reenter('打开本机游戏窗口')
  assert.equal(opens,2)
})
