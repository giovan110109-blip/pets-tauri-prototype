
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const {test}=require('node:test'),assert=require('node:assert/strict')
const source=fs.readFileSync(path.join(__dirname,'../ui/games.js'),'utf8')
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function scene(records,replay,plugin){
  class N{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.value='';this.textContent=''}
    async decode(){}
    focus(){}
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
  const room={plugin,
    control:async action=>action==='route'?{players:[a,b],owner:'x'}:null,
    request:async(path,body)=>{
      calls.push({path,body})
      if(path==='gomoku/overview')return {scopes:[{...a,active:game,history:[h]},{...b,active:{...game,id:'second',turn:'waiting'},history:[]}]}
      if(path.startsWith('draw/records')&&records)return records(path,{h,a,b,date})
      if(path==='draw/records')return {history:[{...h,...a,kind:'gomoku'}],nextCursor:null}
      if(path==='draw/overview')return {scopes:[]}
      if(path.includes('gameId=older'))return {game:{id:'older',...(replay||{moves:[{x:2,y:2,player:'black'}],winningLine:[]})}}
      if(path.startsWith('gomoku/history'))return {history:[h]}
      if(path.startsWith('draw/history'))return {history:[]}
      throw Error(path)
    },
    subscribe:async(route,notify)=>{await route();notify([])}
  }
  const win={PetGamePlugins:globalThis.PetGamePlugins,gameRoom:room,PetGomoku:{mount(){throw Error('history must not mount a live board')}},PetDrawGame:{}}
  vm.runInNewContext(source,{window:win,document:dom,setInterval(){},performance:{now:()=>0}})
  const flat=n=>[n,...n.children.flatMap(flat)]
  return {nodes,tabs,flat,calls}
}
test('lobby prioritizes ready rounds over waiting; old chess records open a read-only board',async()=>{
  const f=scene();await tick();await tick()
  const children=f.flat(f.nodes('pending'))
  assert.ok(children.some(n=>n.textContent==='轮到你'));assert.ok(children.some(n=>n.textContent==='等待对方'))
  assert.equal(f.nodes('available').hidden,true)
  f.nodes('showRecords').onclick();assert.equal(f.nodes('records').hidden,false)
  const controls=f.flat(f.nodes('records'));assert.ok(controls.some(n=>n['aria-label']==='全部玩法'))
  controls.find(n=>n.title==='查看棋谱').onclick();await tick()
  assert.ok(f.flat(f.nodes('round')).some(n=>n['aria-label']==='已结算棋谱'))
  assert.ok(f.calls.some(c=>c.path==='gomoku/history?peerId=a&gameId=older'))
  assert.ok(f.calls.every(c=>c.body===undefined))
})
test('history uses explicit black/white styles and does not guess legacy unknown player IDs',async()=>{
 const line=Array.from({length:5},(_,x)=>({x,y:1,player:'b'}))
 const inspect=async replay=>{const f=scene(null,replay);await tick();f.nodes('showRecords').onclick();await tick()
   f.flat(f.nodes('records')).find(n=>n.title==='查看棋谱').onclick();await tick();return f.flat(f.nodes('round'))}
 const nodes=await inspect({blackId:'a',whiteId:'b',winner:'b',moves:[{x:2,y:2,player:'black'},...line],winningLine:line})
 assert.ok(nodes.some(n=>n.textContent==='历史对局 · 只读'))
 assert.equal(nodes.filter(n=>n.dataset.stone==='black').length,1)
 assert.equal(nodes.filter(n=>n.dataset.stone==='white').length,5)
 assert.equal(nodes.filter(n=>n.dataset.stone==='white'&&n.dataset.line).length,5)
 assert.equal(nodes.filter(n=>n.dataset.stone==='white'&&n.dataset.last).length,1)
 const unknown=await inspect({moves:[{x:4,y:4,player:'legacy-unmapped'}]})
 assert.ok(unknown.some(n=>n.textContent==='棋谱资料不完整，仅显示结算。'))
 assert.ok(!unknown.some(n=>n.className==='archive-board'))
 const css=fs.readFileSync(path.join(__dirname,'../ui/games.css'),'utf8')
 assert.match(css,/data-stone='white'[^\n]*background:#fffdf6/)
 assert.match(css,/data-stone='black'[^\n]*background:#362b25/)
 assert.doesNotMatch(css,/data-stone\]:not\(/)
})
test('game rows use separate item titles and lighter metadata so names do not inherit summary styling',async()=>{
 const f=scene();await tick();await tick();
 const pending=f.flat(f.nodes('pending'));
 const group=pending.find(n=>n.textContent==='进行中');assert.equal(group.tag,'h2');assert.equal(group.className,'pet-section-heading')
 assert.deepEqual(pending.filter(n=>n.tag==='button').map(n=>n.dataset.turn),['mine','waiting'])
 assert.ok(!pending.some(n=>n.textContent==='最近对局'))
 const theme=fs.readFileSync(path.join(__dirname,'../ui/theme.css'),'utf8')
 assert.match(theme,/\.pet-section-bar \{[^}]*flex-wrap:wrap/)
 assert.match(theme,/\.pet-section-heading \{[^}]*min-inline-size:0;[^}]*font:700 16px[^}]*overflow-wrap:anywhere/)
 assert.match(theme,/\.pet-section-heading::before \{[^}]*inline-size:3px;[^}]*var\(--pet-accent\)/)
 assert.match(theme,/border-block-end:1px solid var\(--pet-control-line\)/)
 assert.match(theme,/\.pet-section-heading:not\(\.pet-section-bar > \*\) \{ --pet-section-heading-pad-before:5px;/)
 assert.match(theme,/inset-block-start:calc\(var\(--pet-section-heading-pad-before,0px\) \+ 0\.5lh\);\s*transform:translateY\(-50%\)/)
 const row=pending.find(n=>n.className==='game-row-copy');
 assert.equal(row.children[0].className,'game-row-name')
 assert.equal(row.children[1].className,'game-row-detail')
 assert.equal(row.children[0].children.length,0)
 assert.equal(row.children[0].tag,'strong')
 assert.equal(row.children[1].tag,'span')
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
  await tick();await tick();f.nodes('showRecords').onclick();await tick()
  const el=()=>f.flat(f.nodes('records'))
  el().find(n=>n.textContent==='加载更早的战绩').onclick();await tick()
  assert.ok(deferred)
  const target=el().find(n=>n['aria-label']==='所有好友和群');target.value='a';target.onchange();await tick()
  assert.ok(el().find(n=>n.textContent==='战绩读取失败'))
  el().find(n=>n.textContent==='重新读取').onclick();await tick()
  deferred();await tick()
  assert.equal(el().filter(n=>n.title==='查看棋谱').length,1)
  el().find(n=>n.title==='查看棋谱').onclick();await tick()
  assert.ok(f.calls.some(c=>c.path==='gomoku/history?peerId=a&gameId=filtered'))
  assert.ok(f.calls.every(c=>c.body===undefined))
})

test('listed bundle games follow built-ins in one grid with trusted art or initial',async()=>{
  require('../ui/game-plugins.js')
  const base={hostApi:1,version:'1.0.0'}
  const calls=[]
  const src='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'../docs/game-plugin-kit/examples/four-in-a-row/assets/cover.png')).toString('base64')
  const f=scene(null,null,async (op,args)=>op==='cover'?(calls.push(args),args.id==='other-game'?src:'https://example.org/image.png'):op==='availability'?{playable:false,reason:'platform'}:{
    assetTransport:'bundle',games:[
      {...base,id:'other-game',name:'四连棋',coverUrl:null},
      {...base,id:'garden',name:'花园',coverUrl:'https://example.org/image.png'}
    ]})
  await tick()
  const tiles=f.nodes('games').children
  assert.deepEqual(tiles.map(t=>t.textContent),['五子棋','你画我猜','四连棋 · 暂不可开局','花园 · 暂不可开局'])
  assert.ok(tiles.every(t=>t.className==='game-tile'))
  assert.equal(tiles[2].disabled,true)
  assert.equal(tiles[2].children[0].src,src)
  assert.deepEqual(calls.map(x=>[x.id,x.version,x.expectedOwner]),[['other-game','1.0.0','x'],['garden','1.0.0','x']])
  assert.equal(tiles[3].dataset.initial,'花')
  assert.equal(tiles[3].dataset.cover,undefined)
  const kit=path.join(__dirname,'../docs/game-plugin-kit/examples/four-in-a-row')
  const {cover}=require(path.join(kit,'manifest.json'))
  assert.equal(cover,'assets/cover.png')
  assert.ok(fs.existsSync(path.join(kit,cover)))
})

test('compact lobby grid leaves scrolling to main',()=>{
  const css=fs.readFileSync(path.join(__dirname,'../ui/games.css'),'utf8')
  const grid=css.match(/#games\s*\{([^}]+)\}/)[1]
  assert.match(grid,/repeat\(2,/)
  assert.doesNotMatch(grid,/overflow|max-height/)
  assert.match(css,/@media \(min-width:420px\)\s*\{\s*#games:has\([^{]+\{[^}]*repeat\(3,/)
  assert.match(css,/\.game-tile\s*\{[^}]*min-height:104px/)
  assert.match(css,/main\s*\{[^}]*overflow:\s*auto/)
})
