/* Two isolated macOS test sessions against temporary real plugin routes. */
'use strict'
const assert=require('node:assert/strict'),cwd=process.cwd(), path=require('node:path'),os=require('node:os')
const fs=require('node:fs/promises'),{spawn,spawnSync}=require('node:child_process'),{once}=require('node:events')
const {createInterface}=require('node:readline'),net=require('node:net'),http=require('node:http')
const {randomUUID}=require('node:crypto'),{createRequire}=require('node:module')
const localRequire=createRequire(path.join(cwd,'../pets-backend/package.json'))
const Koa=localRequire('koa'),body=localRequire('koa-body'),{MongoClient}=localRequire('mongoose').mongo
const {makeStore}=localRequire('./src/services/gamePlugins/store'),{createRouter,PLAYER,ADMIN}=localRequire('./src/routes/modules/petGamePlugins')
const {HttpError}=localRequire('./src/utils/response')
require(path.join(cwd,'ui/game-plugins.js'))
const [mongod,archive,converter]=process.argv.slice(2)
if(!mongod||!archive||!converter||process.platform!=='darwin')throw Error('Usage: node run.cjs <local mongod> <game ZIP> <admin previewBundle.js>')
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port}
const close=s=>new Promise(r=>{s.close(r);s.closeAllConnections?.()})
const confined=f=>JSON.stringify(f).replaceAll('<','\\u003c')
const escape=s=>s.replace(/<\/script/gi,'<\\/script')
async function run(){
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'giovan-wk-player-fixture-')), uploads=path.join(d,'uploads')
 const child=[]
 let mongo,server
 try{
  const pool=net.createServer(),port=await listen(pool);await close(pool)
  await fs.mkdir(path.join(uploads,'.pet-game-plugins'),{recursive:true})
  const mp=spawn(mongod,['--dbpath',d,'--bind_ip','127.0.0.1','--port',String(port),'--nounixsocket','--logpath',path.join(d,'mongo.log')],{stdio:'ignore'});child.push(mp)
  mongo=new MongoClient('mongodb://127.0.0.1:'+port+'/plugin_wk_fixture',{serverSelectionTimeoutMS:12000})
  await mongo.connect()
  const ids=['a'.repeat(24),'b'.repeat(24)],admin='d'.repeat(24)
  const accounts=new Map([[randomUUID(),ids[0]],[randomUUID(),ids[1]],[randomUUID(),admin]])
  const tokens=[...accounts.keys()]
  const app=new Koa()
  app.use(async(ctx,next)=>{try{await next()}catch(e){ctx.status=e.status||500;ctx.body={message:e.message}}})
  app.use(body({multipart:false,urlencoded:false,text:false}))
  const user=async(raw)=>{
    const id=accounts.get(raw?.slice(7));if(!id)throw new HttpError('登录无效',401)
    return {_id:id,roles:id===admin?[{code:'admin-plus'}]:[]}
  }
  const store=makeStore({assetSite:'',archiveDir:path.join(uploads,'.pet-game-plugins'),db:()=>mongo.db(),friend:async(a,b)=>ids.includes(a)&&ids.includes(b)&&a!==b})
  app.use(createRouter({store,user,admin:user}).routes())
  server=http.createServer(app.callback());const endpoint='http://127.0.0.1:'+await listen(server)
  async function call(seat,url,data,expect=200) {
    const binary=Buffer.isBuffer(data)
    const res=await fetch(endpoint+url,{method:data===undefined?'GET':'POST',headers:{Authorization:'Bearer '+tokens[seat],...(data===undefined?{}:
      {'Content-Type':binary?'application/zip':'application/json'})},redirect:'error',body:data===undefined||binary?data:JSON.stringify(data)})
    const json=await res.json();assert.equal(res.status,expect,json?.message)
    return json.data||json
  }
  await call(2,ADMIN+'/imports',await fs.readFile(archive))
  const pkg=ADMIN+'/four-in-a-row/1.0.0',p=(await call(2,pkg+'/preview',{})).preview
  let revision=p.room.revision
  for(const column of [2,3,2,3,2,3,2])revision=(await call(2,pkg+'/preview/'+p.token+'/actions',{
    type:'drop',payload:{column},expectedRevision:revision,actionId:randomUUID()
  })).room.revision
  await call(2,pkg+'/publish',{})
  for(const seat of [0,1]){
    const cat=await call(seat,PLAYER+'/catalog?hostApi=1')
    assert.equal(cat.assetTransport,'bundle');assert.equal(cat.games.find(g=>g.id==='four-in-a-row').version,'1.0.0')
  }
  const invited=(await call(0,PLAYER+'/invites',{gameId:'four-in-a-row',peerId:ids[1],requestId:randomUUID()})).room
  assert.equal(invited.status,'invited')
  assert.equal((await call(1,PLAYER+'/rooms?peerId='+ids[0])).rooms[0].id,invited.id)
  await call(0,PLAYER+'/invites/'+invited.id+'/accept',{},403)
  const accepted=(await call(1,PLAYER+'/invites/'+invited.id+'/accept',{})).room
  assert.equal(accepted.status,'active')
  const roomPath=PLAYER+'/rooms/'+invited.id
  const docs=[]
  const sanitize=escape((await fs.readFile(converter,'utf8')).replace('export function previewDocument','function previewDocument'))
  const host=escape(await fs.readFile(path.join(__dirname,'host.js'),'utf8'))
  for(const seat of [0,1]){
    const inertBundle=await call(seat,roomPath+'/bundle')
    const shell=path.join(d,'seat'+seat+'.html')
    // The only per-user content visible to the external test view is its state projection.
    await fs.writeFile(shell,`<!doctype html><meta charset="utf-8"><body><script>${sanitize}\n${"("+host.trim()+")("+confined(inertBundle)+")"}<\/script></body>`)
    docs.push(shell)
  }
  const compiler=spawnSync('swiftc',[path.join(__dirname,'main.swift'),'-o',path.join(d,'wk-fixture')],{encoding:'utf8'})
  assert.equal(compiler.status,0,String(compiler.stderr))
  const wk=spawn(path.join(d,'wk-fixture'),[d,...docs],{stdio:['pipe','pipe','inherit']});child.push(wk)
  const rl=createInterface({input:wk.stdout});const it=rl[Symbol.asyncIterator]()
  async function read(){
    const timeout=AbortSignal.timeout(25000)
    const fail=once(timeout,'abort').then(()=>{throw Error('Mac test window response deadline')})
    const m=await Promise.race([it.next(),fail]);assert.ok(!m.done,'WK helper exited')
    const v=JSON.parse(m.value);assert.ok(!v.error,v.error);return v
  }
  async function talk(data){wk.stdin.write(JSON.stringify(data)+'\n');return read()}
  assert.equal((await read()).ready,true)
  const clean=globalThis.PetGamePlugins.snapshot
  async function refresh(replySeat){
    for(const seat of [0,1]){
      const v=(await call(seat,roomPath)).room,state=clean(v)
      assert.ok(state);assert.equal(state.selfSeat,seat)
      assert.equal((await talk({op:'state',seat,state,reply:seat===replySeat})).ok,true)
    }
  }
  await refresh()
  for(const seat of [0,1]){
    const {evidence:e}=await talk({op:'probe',seat})
    assert.deepEqual(e,{seat,parentBlocked:true,storageBlocked:true,networkBlocked:true,origin:'null',native:false})
  }
  for(const [i,column] of [2,3,2,3,2,3,2].entries()){
    const seat=i%2,{action}=await talk({op:'move',seat,column})
    assert.equal(action.payload.column,column)
    await call(seat,roomPath+'/actions',action)
    await refresh(seat)
    console.log('HTTP accepted move',i+1,'from independent Mac session',seat+1)
  }
  assert.equal((await talk({op:'result',seat:0,label:'你赢了'})).ok,true)
  assert.equal((await talk({op:'result',seat:1,label:'对手获胜'})).ok,true)
  assert.ok((await talk({op:'navigate',seat:0})).denied>0)
  assert.deepEqual((await call(1,roomPath)).room.result,{winnerSeat:0,reason:'line'})
  console.log('PASS: 2 isolated WK sessions, real local Bundle/invite/accept/room/actions HTTP, 7 moves, correct result, escaped navigation denied.')
 }finally{
  if(server)await close(server)
  await mongo?.close()
  await Promise.all(child.map(async p=>{if(p.exitCode===null&&p.signalCode===null){const ended=once(p,'exit');p.kill('SIGTERM');await ended}}))
  await fs.rm(d,{recursive:true,force:true})
 }
}
run().catch(e=>{console.error(e);process.exitCode=1})
