const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { runInNewContext } = require('node:vm')
const tick = () => new Promise(r => setImmediate(r))
test('route target alone never mutes; only last confirmed view of the still-mounted round is reported', async () => {
  const controls=[], mounts=[], nodes=new Map(), events={}
  const node=id=>nodes.get(id)||nodes.set(id,{replaceChildren(){},children:[],dataset:{}}).get(id)
  const document={getElementById:node,querySelector:()=>node('main'),querySelectorAll:()=>[],addEventListener(){},removeEventListener(){}}
  const a='a'.repeat(24),b='b'.repeat(24),c='c'.repeat(24)
  let route, next={kind:'draw',peerId:'partner',gameId:a}, resolveEntered
  const room={
    control(action,data){
      controls.push({action,data})
      if(action==='route')return Promise.resolve({players:[],owner:'fixture',target:next})
      if(action==='playing')return new Promise(r=>resolveEntered=r)
      return Promise.resolve(null)
    },
    request:async()=>({game:{id:c,version:1}}),
    async subscribe(fn){route=fn;await fn();return ()=>{}},
  }
  const mount=opts=>{mounts.push(opts);return ()=>{}}
  const window={gameRoom:room,PetGomoku:{mount},PetDrawGame:{mount},addEventListener:(k,f)=>events[k]=f}
  runInNewContext(readFileSync(join(__dirname,'../ui/games.js'),'utf8'),{window,document,setInterval(){},clearInterval(){}})
  await tick()
  const viewed=()=>controls.filter(c=>c.action==='viewed').map(c=>c.data)
  assert.equal(viewed().length,0)
  await assert.rejects(mounts[0].api('draw?peerId=partner'),/换局/)
  assert.equal(viewed().length,0)
  const old=mounts[0],oldEnter=resolveEntered
  next={kind:'draw',peerId:'partner'};await route()
  old.onRoundVisible(a);oldEnter()
  const active=mounts[1];active.onRoundVisible(b);active.onRoundVisible(c);resolveEntered()
  await tick()
  assert.deepEqual(viewed().map(v=>v.gameId),[c])
  active.onRoundVisible(c);await tick();assert.equal(viewed().length,1)
  active.onRoundVisible(null);await tick();assert.deepEqual(viewed().map(v=>v.gameId),[c,null])
  events.pagehide();active.onRoundVisible(a);await tick();assert.equal(viewed().length,2)
})
