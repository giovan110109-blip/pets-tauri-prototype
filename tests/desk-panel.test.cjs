const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const source=fs.readFileSync(path.join(__dirname,'../ui/desk-panel.js'),'utf8')
const flush=()=>new Promise(r=>setImmediate(r))
function fixture(initial,error){
  const calls=[]
  const dom=new Map()
  let emit,latest=initial
  class Node {
    constructor(tag,dataset={}){this.tag=tag;this.dataset=dataset;this.children=[];this.attributes={};this.hidden=false;this.isConnected=true}
    append(...children){this.children.push(...children)}
    replaceChildren(...children){this.children=children}
    setAttribute(k,v){this.attributes[k]=v}
  }
  const nav=['quick','center','prefs'].map(x=>new Node('button',{page:x}))
  const shortcuts=['chat','games','actions','timers'].map(x=>new Node('button',{quick:x}))
  const document={
    createElement:tag=>new Node(tag),
    querySelector:label=>{if(!dom.has(label))dom.set(label,new Node('div'));return dom.get(label)},
    querySelectorAll:sel=>sel==='[data-quick]'?shortcuts:nav,
  }
  let finish
  const bridge={
    subscribe:async callback=>{emit=callback},
    command:async(action,input)=>{
      calls.push({action,input})
      if(action==='refresh'&&error)return {ok:false,message:'离线'}
      if(action==='respond')return new Promise(resolve=>{
        finish=()=>{
          const items=latest.data.items.map(i=>i.key===input.key?{...i,status:'accepted',read:true}:i)
          latest={...latest,data:{...latest.data,items,pending:items.filter(i=>i.status==='pending').length,unread:items.filter(i=>!i.read).length}}
          resolve(latest)
        }
      })
      if(action==='read-all'){
        latest={...latest,data:{...latest.data,unread:0,items:latest.data.items.map(i=>({...i,read:true}))}}
      }
      if(action==='quick')return {ok:true}
      return latest
    },
  }
  let focused
  vm.runInNewContext(source,{document,window:{deskPanel:bridge,addEventListener:(_,fn)=>{focused=fn}},
    setTimeout:()=>0,clearTimeout(){},crypto:{randomUUID:()=>'idempotent-id'}})
  const body=()=>document.querySelector('#desk-main')
  const flatten=node=>[node,...node.children.flatMap(flatten)]
  const nodes=()=>flatten(body())
  return {nodes,nav,calls,dom,focused,emit:()=>emit(),finish:()=>finish(),setOffline:value=>{error=value},
    click:label=>{const n=nodes().find(n=>n.tag==='button'&&n.textContent===label);assert.ok(n,label);return n.onclick()},
    text:()=>nodes().map(n=>n.textContent??'').join(' ')}
}
const invited={key:'group/i',category:'pending',status:'pending',title:'周末画室',detail:'好友邀请你',at:Date.now(),read:false,target:{id:'i'}}
const stale={...invited,key:'group/old',title:'旧邀请',status:'expired',at:Date.now()-86400000}
test('initial quick panel accepts once; center and badge reflect the same action, expiry and unread state',async()=>{
  const f=fixture({ok:true,data:{items:[invited,stale],pending:1,unread:2},friends:[],targets:[]})
  await flush()
  assert.match(f.text(),/等你处理 · 1/)
  const join=f.nodes().find(n=>n.textContent==='加入')
  void join.onclick();void join.onclick();await flush()
  assert.equal(f.calls.filter(x=>x.action==='respond').length,1)
  f.finish();await flush()
  assert.doesNotMatch(f.text(),/等你处理/)
  f.nav[1].onclick()
  assert.match(f.text(),/今天.*已同意.*昨天.*已过期/)
  assert.equal(f.nodes().filter(n=>n.textContent==='加入').length,0)
  assert.equal(f.dom.get('#desk-unread').textContent,1)
  await f.click('全部已读')
  assert.equal(f.dom.get('#desk-unread').hidden,true)
})
test('marking read does not remove pending actions; failed refresh preserves last list',async()=>{
  const f=fixture({ok:true,data:{items:[invited],pending:1,unread:1},friends:[],targets:[]},true)
  await flush();f.nav[1].onclick()
  assert.equal(f.dom.get('#desk-note').textContent,'离线')
  assert.match(f.text(),/周末画室/)
  await f.click('全部已读');await flush()
  f.nav[0].onclick();assert.match(f.text(),/等你处理 · 1/)
})
test('a selected friend is retained when choosing a quick action and heart includes a retry identity',async()=>{
  const f=fixture({ok:true,data:{items:[],pending:0,unread:0},friends:[{name:'阿强',id:'a',conversation:'conv:a'}],targets:[]})
  await flush()
  const person=f.nodes().find(n=>n.className==='peer');person.onclick()
  await f.click('送花');await f.click('合照');await f.click('发爱心')
  const calls=f.calls.filter(x=>x.action==='quick')
  assert.deepEqual(calls.map(c=>[c.input.op,c.input.conversation]),[['visit','conv:a'],['photo','conv:a'],['heart','conv:a']])
  assert.equal(calls[2].input.clientId,'idempotent-id')
})

test('bubble reply opens the real item; IME enter does not submit; one keyboard action submits once',async()=>{
  const m={...invited,key:'message/one',category:'messages',status:'notice',target:{mode:'message/direct/one',canReply:true}}
  const f=fixture({ok:true,compose:{key:m.key,serial:4},data:{items:[m],unread:1},friends:[],targets:[]})
  await flush();const field=f.nodes().find(n=>n.dataset.deskEditing==='reply');assert.ok(field)
  field.value='知道啦';field.oninput();field.onkeydown({key:'Enter',isComposing:true})
  assert.equal(f.calls.filter(x=>x.action==='reply').length,0)
  field.onkeydown({key:'Enter',isComposing:false,preventDefault(){}});await flush()
  assert.deepEqual(f.calls.filter(x=>x.action==='reply').map(x=>[x.input.key,x.input.text,x.input.clientId,x.input.retry]),[[m.key,'知道啦','idempotent-id',false]])
  assert.equal(f.calls.filter(x=>x.action==='compose-seen').length,1)
})
test('scheduled quiet accepts midnight crossing and rejects zero length without a request',async()=>{
  const f=fixture({ok:true,data:{items:[],policy:{scheduled:true,start:1320,end:480}},friends:[],targets:[]})
  await flush();f.nav[2].onclick()
  await f.click('每天 22:00 至次日 08:00')
  const inputs=f.nodes().filter(n=>n.type==='time');assert.deepEqual(inputs.map(x=>x.value),['22:00','08:00'])
  inputs[1].value='22:00';inputs[1].oninput();await f.click('保存时段')
  assert.equal(f.calls.filter(x=>x.action==='settings').length,0)
  inputs[1].value='06:30';inputs[1].oninput();await f.click('保存时段')
  assert.deepEqual(f.calls.filter(x=>x.action==='settings').map(x=>[x.input.start,x.input.end,x.input.value]),[['22:00','06:30',true]])
})

test('per-category desktop switches have independent defaults and do not touch unread or pending',async()=>{
  const f=fixture({ok:true,data:{items:[invited],unread:1,pending:1,policy:{desktop:{gameResult:false}}},friends:[],targets:[]})
  await flush();f.nav[2].onclick()
  const labels=['私聊消息','群聊消息','游戏邀请与回合','游戏结果']
  const ids=['private','group','gameTurn','gameResult']
  for(const [i,label] of labels.entries()){
    const row=f.nodes().find(n=>n.className==='row pref-check'&&n.children[0].children[0].textContent===label)
    assert.ok(row,label)
    const input=row.children[1]
    assert.equal(input.checked,i<3)
    input.checked=!input.checked
    await input.onchange()
  }
  assert.deepEqual(f.calls.filter(x=>x.action==='settings').map(x=>[x.input.setting,x.input.category,x.input.value]),
    ids.map((id,i)=>['desktop',id,i===3]))
  f.nav[1].onclick()
  assert.match(f.text(),/周末画室.*加入/)
  assert.equal(f.dom.get('#desk-unread').textContent,1)
})

test('update row offers view or later without any updater/network command from the panel',async()=>{
 const item={key:'update/9.0.0',category:'updates',status:'pending',title:'桌宠有新版本',detail:'版本 9.0.0',at:Date.now(),read:false};
 for(const [label,action] of [['查看','activate'],['稍后','update-later']]){
   const f=fixture({ok:true,data:{items:[item],pending:1,unread:1},friends:[],targets:[]});await flush();f.nav[1].onclick();await f.click(label);await flush();
   assert.ok(f.calls.some(c=>c.action===action&&c.input.key===item.key));assert.ok(f.calls.every(c=>!['check-update','download','install'].includes(c.action)));
 }
 const f=fixture({ok:true,data:{items:[{...item,status:'later',read:true}],pending:0,unread:0},friends:[],targets:[]});await flush();f.nav[1].onclick();
 assert.ok(f.nodes().some(n=>n.textContent==='查看'));assert.ok(!f.nodes().some(n=>n.textContent==='稍后'));
});
