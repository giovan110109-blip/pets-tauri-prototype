
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const source=fs.readFileSync(path.join(__dirname,'../ui/game-draw.js'),'utf8')
const wait=()=>new Promise(r=>setImmediate(r))

test('group room shows ready count and separate champion section; closing sends no next-round write',async()=>{
  class E{
    constructor(tag){this.tag=tag;this.dataset={};this.children=[];this.isConnected=true;this.classList={toggle(){},contains(){return false}};this.textContent=''}
    append(...children){for(const n of children){n.parentNode=this;this.children.push(n)}}
    replaceChildren(...children){this.children=[];this.append(...children)}
    setAttribute(){}
    removeAttribute(){}
    hasAttribute(){return false}
    querySelectorAll(){return []}
    querySelector(){return null}
    addEventListener(k,f){this[k]=f}
    get childElementCount(){return this.children.length}
  }
  const window={},root=new E('main')
  const visibility=new EventTarget(),listeners=new Set()
  const document={createElement:t=>new E(t),visibilityState:'visible',hidden:false,
    addEventListener(type,fn){visibility.addEventListener(type,fn);listeners.add(fn)},
    removeEventListener(type,fn){visibility.removeEventListener(type,fn);listeners.delete(fn)}}
  vm.runInNewContext(source,{window,document,performance:{now:()=>1000},setInterval:()=>0,clearInterval(){},setTimeout(){}})
  const calls=[]
  let game={id:'round-id',version:2,status:'lobby',competition:{id:'series',phase:'ready',limit:3,isOrganizer:true,readyCount:2,ready:false,standings:[]}}
  let notice
  const stop=window.PetDrawGame.mount({root,target:{groupId:'pet-group:fake',label:'周末画室'},owner:'me',
    onNotice:cb=>notice=cb,api:async(route,body)=>{calls.push({route,body});return {game,groupOrganizer:true}}})
  await wait()
  const flat=n=>[n,...n.children.flatMap(flat)]
  assert.ok(flat(root).some(e=>/2 人已准备/.test(e.textContent)))
  assert.ok(flat(root).some(e=>e.textContent==='开始比赛'&&!e.disabled))
  game={...game,version:3,competition:{...game.competition,phase:'finished',champions:[{userId:'me',points:3,nickname:'小A'},{userId:'you',points:3,nickname:'小B'}],standings:[{userId:'me',rank:1,points:3,tied:true},{userId:'you',rank:1,points:3,tied:true}]}}
  notice({gameId:game.id,version:game.version});await wait()
  assert.ok(flat(root).some(e=>e.textContent==='并列冠军 · 小A、小B'))
  assert.ok(flat(root).some(e=>e.textContent==='查看总榜'))
  assert.equal(listeners.size,1)
  stop();assert.equal(listeners.size,0)
  visibility.dispatchEvent(new Event('visibilitychange'))
  notice({gameId:'other',version:10});await wait()
  assert.equal(calls.length,2)
  assert.ok(calls.every(c=>c.body===undefined&&c.route.startsWith('draw?')))
})
