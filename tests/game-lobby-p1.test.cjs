
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const {test}=require('node:test'),assert=require('node:assert/strict')
const source=fs.readFileSync(path.join(__dirname,'../ui/games.js'),'utf8')
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function scene(records){
  class N{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.value='';this.textContent=''}
    append(...n){this.children.push(...n)}
    replaceChildren(...n){this.children=n}
    setAttribute(k,v){this[k]=v}
    get childElementCount(){return this.children.length}
  }
  const map=new Map(),nodes=id=>map.get(id)||map.set(id,new N(id)).get(id)
  const tabs=['ongoing','play','records','scores'].map(tab=>{const n=new N('button');n.dataset.tab=tab;return n})
  const a={peerId:'a',label:'晴天'},b={peerId:'b',label:'雨天'},date=new Date().toISOString(),calls=[]
  const game={id:'new',version:4,turn:'mine',updatedAt:date,steps:9}
  const h={id:'older',updatedAt:date,status:'won',you:'black',winner:'black',steps:12}
  const dom={getElementById:nodes,createElement:t=>new N(t),querySelector:()=>nodes('main'),querySelectorAll:()=>tabs,addEventListener(){}}
  const room={
    control:async action=>action==='route'?{players:[a,b],owner:'x'}:null,
    request:async(path,body)=>{
      calls.push({path,body})
      if(path==='gomoku/overview')return {scopes:[{...a,active:game,history:[h]},{...b,active:{...game,id:'second',turn:'waiting'},history:[]}]}
      if(path.startsWith('draw/records')&&records)return records(path,{h,a,b,date})
      if(path==='draw/records')return {history:[{...h,...a,kind:'gomoku'}],nextCursor:null}
      if(path==='draw/overview')return {scopes:[]}
      if(path.includes('gameId=older'))return {game:{id:'older',moves:[{x:2,y:2,player:'black'}],winningLine:[{x:2,y:2}]}}
      if(path.startsWith('gomoku/history'))return {history:[h]}
      if(path.startsWith('draw/history'))return {history:[]}
      throw Error(path)
    },
    subscribe:async(route,notify)=>{await route();notify([])}
  }
  const win={gameRoom:room,PetGomoku:{mount(){throw Error('history must not mount a live board')}},PetDrawGame:{}}
  vm.runInNewContext(source,{window:win,document:dom,setInterval(){},performance:{now:()=>0}})
  const flat=n=>[n,...n.children.flatMap(flat)]
  return {nodes,tabs,flat,calls}
}
test('original lobby tabs partition ready and waiting; old chess records open a read-only board',async()=>{
  const f=scene();await tick();await tick()
  const children=f.flat(f.nodes('pending'))
  assert.ok(children.some(n=>n.textContent==='轮到你了'));assert.ok(children.some(n=>n.textContent==='等待对方'))
  assert.equal(f.nodes('available').hidden,true)
  f.tabs[2].onclick();assert.equal(f.nodes('records').hidden,false)
  const controls=f.flat(f.nodes('records'));assert.ok(controls.some(n=>n['aria-label']==='全部玩法'))
  controls.find(n=>n.textContent==='棋谱').onclick();await tick()
  assert.ok(f.flat(f.nodes('round')).some(n=>n['aria-label']==='已结算棋谱'))
  assert.ok(f.calls.some(c=>c.path==='gomoku/history?peerId=a&gameId=older'))
  assert.ok(f.calls.every(c=>c.body===undefined))
})
test('history entry pages older results without resending actions; changing filter discards delayed previous pages',async()=>{
  let deferred,hasFailed=false
  const make=(h,p,id)=>({...h,...p,id,kind:'gomoku'})
  const f=scene((path,{h,a,b})=>{
    if(path==='draw/records')return {history:[make(h,a,'first')],nextCursor:'cursor'}
    if(path.includes('cursor='))return new Promise(r=>{deferred=()=>r({history:[make(h,b,'stale')],nextCursor:null})})
    if(path.includes('peerId=a')){
      if(!hasFailed){hasFailed=true;throw Error('offline')}
      return {history:[make(h,a,'filtered')],nextCursor:null}
    }
    throw Error(path)
  })
  await tick();await tick();f.tabs[2].onclick();await tick()
  const el=()=>f.flat(f.nodes('records'))
  el().find(n=>n.textContent==='加载更早的战绩').onclick();await tick()
  assert.ok(deferred)
  const target=el().find(n=>n['aria-label']==='所有好友和群');target.value='a';target.onchange();await tick()
  assert.ok(el().find(n=>n.textContent==='战绩读取失败'))
  el().find(n=>n.textContent==='重新读取').onclick();await tick()
  deferred();await tick()
  assert.equal(el().filter(n=>n.textContent==='棋谱').length,1)
  el().find(n=>n.textContent==='棋谱').onclick();await tick()
  assert.ok(f.calls.some(c=>c.path==='gomoku/history?peerId=a&gameId=filtered'))
  assert.ok(f.calls.every(c=>c.body===undefined))
})
