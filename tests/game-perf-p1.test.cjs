const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const read=path=>fs.readFileSync(require('node:path').join(__dirname,'..',path),'utf8')
const turn=()=>new Promise(r=>setImmediate(r))
function bridge(){
 const calls=[],watch=new Map(),off=[]
 const window={__TAURI__:{core:{invoke:(name,args)=>{
   if(name==='pet_game_notices')return Promise.resolve(['initial'])
   return new Promise(resolve=>calls.push({name,args,resolve}))
 }},event:{listen:async(name,cb)=>{watch.set(name,cb);return ()=>{off.push(name);watch.delete(name)}}}}}
 vm.runInNewContext(read('tauri-prototype/games-bridge.js'),{window})
 return {r:window.gameRoom,calls,watch,off}
}
test('20 concurrent reads share one request; mutations are not merged and invalidate older reads',async()=>{
 const f=bridge(),uri='draw?groupId=one';
 const first=Array.from({length:20},()=>f.r.request(uri));
 assert.equal(f.calls.length,1)
 const a=f.r.request('draw/reveal',{gameId:'id'}),b=f.r.request('draw/reveal',{gameId:'id'});
 assert.equal(f.calls.length,3)
 const x=f.r.request(uri);assert.equal(f.calls.length,4)
 f.calls[0].resolve({ok:true,data:1});await Promise.all(first);
 assert.equal(f.r.request(uri),x)
 for(const c of f.calls.slice(1))c.resolve({ok:true,data:2})
 await Promise.all([a,b,x]);
 const later=f.r.request(uri);f.calls.at(-1).resolve({ok:false,message:'离线'});await assert.rejects(later,/离线/)
 const retry=f.r.request(uri);f.calls.at(-1).resolve({ok:true,data:'fresh'});assert.equal(await retry,'fresh')
})
test('game push unsubscribes exactly once and ignores delayed callbacks after close',async()=>{
 const f=bridge(),p=[];let routes=0
 const stop=await f.r.subscribe(()=>routes++,items=>p.push(items))
 const rr=f.watch.get('game-route'),n=f.watch.get('prototype-game-notices')
 await rr();n({payload:['immediate']});stop();stop();await rr();n({payload:['late']})
 assert.equal(routes,2);assert.equal(f.off.length,2);assert.equal(p.length,2)
})
test('hidden lobby does not poll; visibility return immediately restores it; teardown removes listeners',async()=>{
 const handlers={},win={},ticks=new Map(),calls=[];let id=0
 class N{
    constructor(){this.children=[];this.dataset={};this.value='';this.textContent=''}
    append(...n){this.children.push(...n)} replaceChildren(...n){this.children=n}
    setAttribute(k,v){this[k]=v} get childElementCount(){return this.children.length}
 }
 const nodes=new Map(),node=id=>nodes.get(id)||nodes.set(id,new N()).get(id)
 const document={hidden:false,getElementById:node,querySelector:()=>node('main'),querySelectorAll:()=>[],
    createElement:()=>new N(),addEventListener:(ev,cb)=>{handlers[ev]=cb},removeEventListener:ev=>{delete handlers[ev]}}
 let unlisten=0
 const window={addEventListener:(s,f)=>{win[s]=f},PetGomoku:{},PetDrawGame:{},gameRoom:{
    control:async cmd=>cmd==='route'?{owner:'a',players:[]}:null,
    request:async path=>{calls.push(path);return{scopes:[]}},
    subscribe:async route=>{await route();return ()=>unlisten++},
 }}
 vm.runInNewContext(read('ui/games.js'),{window,document,setInterval:fn=>{ticks.set(++id,fn);return id},clearInterval:n=>ticks.delete(n)})
 await turn();assert.equal(calls.length,2);document.hidden=true;
 for(const fn of ticks.values())fn();handlers.visibilitychange();await turn();assert.equal(calls.length,2)
 document.hidden=false;handlers.visibilitychange();await turn();assert.equal(calls.length,4)
 win.pagehide();await turn();assert.equal(unlisten,1);assert.equal(ticks.size,0);assert.equal(handlers.visibilitychange,undefined)
})

for(const [file,exportName] of [['game-gomoku','PetGomoku'],['game-draw','PetDrawGame']]){
 test(exportName+' keeps only the most recent of 20 mounts and immediately refreshes the foreground round',async()=>{
  const ticks=new Map(),events=new Set(),reads=[];let serial=0
  class Node{
   constructor(){this.children=[];this.dataset={};this.style={};this.isConnected=true;this.classList={add(){},toggle(){}}}
   append(...items){for(const child of items)if(typeof child==='object')child.parentNode=this;this.children.push(...items)}
   replaceChildren(...items){for(const child of this.children)if(typeof child==='object')child.parentNode=null;this.children=[];this.append(...items)}
   querySelector(){return null} querySelectorAll(){return []} setAttribute(){} removeAttribute(){} addEventListener(){}
   get childElementCount(){return this.children.length}
  }
  const root=new Node(),document={hidden:false,visibilityState:'visible',createElement:()=>new Node(),
    addEventListener:(_,fn)=>events.add(fn),removeEventListener:(_,fn)=>events.delete(fn)}
  const window={}
  vm.runInNewContext(read('ui/'+file+'.js'),{window,document,performance:{now:()=>0},setInterval:fn=>{ticks.set(++serial,fn);return serial},clearInterval:id=>ticks.delete(id)})
  let stop
  for(let i=0;i<20;i++){stop?.();stop=window[exportName].mount({root,target:{peerId:'a',label:'好友'},
    api:path=>new Promise(resolve=>reads.push({path,resolve}))})}
  assert.equal(ticks.size,1);assert.equal(events.size,1);assert.equal(reads.length,20)
  for(const r of reads)r.resolve({game:null})
  await turn()
  document.hidden=true;document.visibilityState='hidden';for(const t of ticks.values())t();for(const emit of events)emit()
  await turn();assert.equal(reads.length,20)
  document.hidden=false;document.visibilityState='visible';for(const emit of events)emit()
  assert.equal(reads.length,21);reads.at(-1).resolve({game:null});await turn()
  stop();assert.equal(ticks.size,0);assert.equal(events.size,0)
 })
}
