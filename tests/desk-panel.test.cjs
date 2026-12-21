const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const source=fs.readFileSync(path.join(__dirname,'../ui/desk-panel.js'),'utf8')
const flush=()=>new Promise(r=>setImmediate(r))
function fixture(initial,error,avatar){
  const calls=[]
  const dom=new Map(),events={}
  let emit,latest=initial
  class Node {
    constructor(tag,dataset={}){this.tag=tag;this.dataset=dataset;this.children=[];this.attributes={};this.hidden=false;this.isConnected=true}
    getBoundingClientRect(){return {height:this.hidden?0:46}}
    get scrollHeight(){return this.hidden?0:this.children.reduce((height,section)=>height+Math.max(36,section.children.length*45),0)}
    append(...children){this.children.push(...children)}
    replaceChildren(...children){this.children=children}
    setAttribute(k,v){this.attributes[k]=v}
  }
  const nav=['quick','center','prefs'].map(x=>new Node('button',{page:x}))
  const shortcuts=['chat','games','actions','timers'].map(x=>new Node('button',{quick:x}))
  const document={
    createElement:tag=>new Node(tag),body:new Node('body'),
    querySelector:label=>{if(!dom.has(label))dom.set(label,new Node('div'));return dom.get(label)},
    querySelectorAll:sel=>sel==='[data-quick]'?shortcuts:nav,
    addEventListener:(name,fn)=>{events[name]=fn},
  }
  let finish
  const bridge={
    avatar,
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
      if(action==='quick'||action==='fit')return {ok:true}
      return latest
    },
  }
  let focused
  vm.runInNewContext(source,{document,window:{deskPanel:bridge,addEventListener:(_,fn)=>{focused=fn},requestAnimationFrame:fn=>setImmediate(fn),getComputedStyle:()=>({marginTop:'7px'})},
    setTimeout:()=>0,clearTimeout(){},crypto:{randomUUID:()=>'idempotent-id'}})
  const body=()=>document.querySelector('#desk-main')
  const flatten=node=>[node,...node.children.flatMap(flatten)]
  const nodes=()=>flatten(body())
  return {nodes,nav,calls,dom,focused,events,emit:()=>emit(),finish:()=>finish(),setOffline:value=>{error=value},
    setLatest:value=>{latest=value},body,click:label=>{const n=nodes().find(n=>n.tag==='button'&&n.textContent===label);assert.ok(n,label);return n.onclick()},
    text:()=>nodes().map(n=>n.textContent??'').join(' ')}
}
const invited={key:'group/i',category:'pending',status:'pending',title:'周末画室',detail:'好友邀请你',at:Date.now(),read:false,target:{id:'i'}}
const stale={...invited,key:'group/old',title:'旧邀请',status:'expired',at:Date.now()-86400000}
test('quick mode shows one attention shortcut without listing private details',async()=>{
  const f=fixture({ok:true,data:{items:[invited,stale],pending:1,unread:2},friends:[],targets:[]})
  await flush()
  assert.equal(f.body().hidden,false)
  assert.match(f.text(),/桌面提醒 · 1/)
  assert.equal(f.dom.get('#desk-shortcuts').hidden,false)
  assert.equal(f.dom.get('#desk-empty-contacts').hidden,false)
  assert.match(f.dom.get('#desk-history').textContent,/通知中心 · 2/)
  assert.doesNotMatch(f.text(),/周末画室|旧邀请|等你处理/)
  f.dom.get('#desk-history').onclick()
  assert.equal(f.dom.get('#desk-page-title').textContent,'通知中心')
  const join=f.nodes().find(n=>n.textContent==='加入')
  void join.onclick();void join.onclick();await flush()
  assert.equal(f.calls.filter(x=>x.action==='respond').length,1)
  f.finish();await flush()
  assert.match(f.text(),/今天.*已同意.*昨天.*已过期/)
  assert.equal(f.nodes().filter(n=>n.textContent==='加入').length,0)
  assert.equal(f.dom.get('#desk-unread').textContent,1)
  await f.click('全部已读')
  assert.equal(f.dom.get('#desk-unread').hidden,true)
})
test('multi-item badge expands once to only current destinations; history can return and quick mode shrinks',async()=>{
  const response={ok:true,open:{serial:2,page:'attention'},unreadConversations:[{conversation:'conv:a',title:'阿强'},{conversation:'conv:b',title:'群聊 B'}],
    data:{items:[invited,stale],attention:[invited.key],pending:1,unread:2,unreadChats:2},friends:[],targets:[]}
  const f=fixture(response)
  await flush();await flush()
  assert.equal(f.dom.get('#desk-page-title').textContent,'桌面提醒')
  assert.equal(f.dom.get('#desk-shortcuts').hidden,true)
  assert.match(f.text(),/阿强.*群聊 B.*周末画室/);assert.doesNotMatch(f.text(),/旧邀请/)
  await f.click('查看')
  assert.ok(f.calls.some(c=>c.action==='quick'&&c.input.op==='unread'&&c.input.conversation==='conv:a'))
  f.dom.get('#desk-history').onclick()
  assert.equal(f.dom.get('#desk-page-title').textContent,'通知中心');assert.match(f.text(),/旧邀请/)
  f.nav[0].onclick()
  assert.equal(f.dom.get('#desk-page-title').textContent,'桌面提醒')
  f.setLatest({...response,open:{serial:3,page:'quick'}});f.emit();await flush();await flush()
  assert.equal(f.dom.get('#desk-page-title').textContent,'快捷面板')
  assert.equal(f.body().hidden,false)
  assert.match(f.text(),/桌面提醒 · 3/)
  const heights=f.calls.filter(c=>c.action==='fit')
  assert.ok(heights.some(c=>c.input.view==='attention'))
  assert.equal(heights.at(-1).input.view,'quick')
  assert.ok(heights.at(-1).input.height<heights.find(c=>c.input.view==='attention').input.height)
})
test('more than five contacts still form one row; empty attention does not go to history automatically',async()=>{
  const friends=Array.from({length:8},(_,id)=>({id,name:'好友'+id,conversation:'c'+id}))
  const f=fixture({ok:true,open:{serial:4,page:'quick'},data:{},friends})
  await flush()
  assert.equal(f.nodes().filter(n=>n.className==='peer').length,5)
  f.setLatest({ok:true,open:{serial:5,page:'attention'},data:{},friends});f.emit();await flush()
  assert.match(f.text(),/没有新的提醒/)
  assert.equal(f.dom.get('#desk-history').hidden,false)
})
test('marking read does not remove pending actions; failed refresh preserves last list',async()=>{
  const f=fixture({ok:true,data:{items:[invited],pending:1,unread:1},friends:[],targets:[]},true)
  await flush();f.nav[1].onclick()
  assert.equal(f.dom.get('#desk-note').textContent,'离线')
  assert.match(f.text(),/周末画室/)
  await f.click('全部已读');await flush()
  f.nav[0].onclick();assert.doesNotMatch(f.text(),/周末画室/);f.dom.get('#desk-history').onclick();assert.match(f.text(),/周末画室.*加入/)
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

test('ordinary messages offer viewing, never a quick-reply panel even with a stale compose intent',async()=>{
  const m={...invited,key:'message/one',category:'messages',status:'notice',target:{mode:'message/direct/one',canReply:true}}
  const f=fixture({ok:true,open:{serial:4,page:'center'},compose:{key:m.key,serial:4},data:{items:[m],unread:1},friends:[],targets:[]})
  await flush()
  assert.equal(f.nodes().some(n=>n.tag==='input'),false)
  assert.ok(!f.nodes().some(n=>n.textContent==='回复'))
  await f.click('查看')
  assert.equal(f.calls.find(x=>x.action==='activate')?.input.key,m.key)
})
test('a delayed reply intent cannot replace a newer explicit opening',async()=>{
  const m={...invited,key:'message/one',category:'messages',status:'notice',target:{canReply:true}}
  const f=fixture({ok:true,open:{serial:9,page:'quick'},compose:{key:m.key,serial:8},data:{items:[m]},friends:[]})
  await flush()
  assert.equal(f.dom.get('#desk-page-title').textContent,'快捷面板')
  assert.equal(f.calls.some(x=>x.action==='compose-seen'),false)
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
  assert.doesNotMatch(f.text(),/私聊消息|群聊消息/);const labels=['游戏邀请与回合','游戏结果']
  const ids=['gameTurn','gameResult']
  for(const [i,label] of labels.entries()){
    const row=f.nodes().find(n=>n.className==='row pref-check'&&n.children[0].children[0].textContent===label)
    assert.ok(row,label)
    const input=row.children[1]
    assert.equal(input.checked,i<1)
    input.checked=!input.checked
    await input.onchange()
  }
  assert.deepEqual(f.calls.filter(x=>x.action==='settings').map(x=>[x.input.setting,x.input.category,x.input.value]),
    ids.map((id,i)=>['desktop',id,i===1]))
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

test('recent friends and selected friend reuse secure inline avatars and show initials until decode',async()=>{
  const reads=[]
  const avatar='https://serve.giovan.cn/uploads/a.webp'
  const friends=[{id:'a',conversation:'private',name:'婧婧',avatar},{id:'b',conversation:'other',name:'阿强'}]
  const f=fixture({ok:true,data:{items:[]},friends,targets:[]},false,async url=>{
    reads.push(url);return 'data:image/webp;base64,UklGRg=='
  })
  await flush()
  const button=f.nodes().find(n=>n.className==='peer')
  const [letter,img]=button.children[0].children
  assert.equal(letter.textContent,'婧');assert.equal(letter.hidden,false);assert.equal(img.hidden,true)
  img.onload();assert.equal(letter.hidden,true);assert.equal(img.hidden,false)
  button.onclick()
  await flush()
  const selected=f.nodes().find(n=>n.className==='friend-selection')
  assert.equal(selected.children[0].children[1].src,img.src)
  assert.deepEqual(reads,[avatar])
  const missing=f.nodes().filter(n=>n.className==='peer')[1].children[0]
  assert.equal(missing.children.length,1);assert.equal(missing.children[0].textContent,'阿')
})
test('blocked, failed or broken avatar loads leave the friend initial intact',async()=>{
  const friends=['external','failed','broken'].map((avatar,i)=>({id:i,conversation:String(i),name:'朋友'+i,avatar}))
  const f=fixture({ok:true,data:{items:[]},friends,targets:[]},false,async url=>{
    if(url==='external')return 'https://untrusted.invalid/user.png'
    if(url==='failed')throw new Error('offline')
    return 'data:image/png;base64,iVBORw=='
  })
  await flush()
  const [external,failed,broken]=f.nodes().filter(n=>n.className==='peer').map(n=>n.children[0])
  assert.equal(external.children.length,1);assert.equal(failed.children.length,1)
  broken.children[1].onerror()
  assert.equal(broken.children[1].hidden,true)
  for(const node of [external,failed,broken])assert.deepEqual([node.children[0].textContent,node.children[0].hidden],['朋',false])
})

test('Escape closes the inner settings editor, returns to its origin, then dismisses only the root',async()=>{
  const f=fixture({ok:true,data:{items:[],policy:{scheduled:true,start:1320,end:480}},friends:[],targets:[]})
  await flush()
  const key=extra=>f.events.keydown({key:'Escape',preventDefault(){},...extra})
  f.nav[2].onclick()
  assert.equal(f.dom.get('#desk-page-title').textContent,'消息与通知')
  assert.equal(f.nav[0].hidden,false);assert.equal(f.nav[1].hidden,true)
  await f.click('每天 22:00 至次日 08:00')
  assert.equal(f.nodes().find(n=>n.className==='schedule-fields').hidden,false)
  key({keyCode:229});key({isComposing:true});key({repeat:true});key({defaultPrevented:true})
  assert.equal(f.nodes().find(n=>n.className==='schedule-fields').hidden,false)
  key();assert.equal(f.nodes().find(n=>n.className==='schedule-fields').hidden,true)
  key();assert.equal(f.dom.get('#desk-page-title').textContent,'快捷面板')
  f.nav[1].onclick();f.nav[2].onclick()
  assert.equal(f.nav[0].hidden,true);assert.equal(f.nav[1].hidden,false)
  key();assert.equal(f.dom.get('#desk-page-title').textContent,'通知中心')
  key();assert.equal(f.dom.get('#desk-page-title').textContent,'快捷面板')
  assert.equal(f.calls.filter(x=>x.action==='dismiss-window').length,0)
  key();assert.equal(f.calls.filter(x=>x.action==='dismiss-window').length,1)
})

test('unread icon state is based on explicit flags and disappears on read and history refresh',async()=>{
  const fresh={key:'message/new',category:'messages',status:'notice',read:false,title:'新消息',detail:'发来消息',at:Date.now(),target:{mode:'message/conv/new'}}
  const old={...fresh,key:'message/old',title:'旧消息',read:true,at:Date.now()-86400000}
  const unseen={...old,key:'message/unknown',title:'旧版本消息',target:{mode:'message/other/unknown'},read:undefined}
  const payload=(items)=>({ok:true,data:{items,pending:0,unread:items.filter(i=>i.read===false).length},friends:[]})
  const f=fixture(payload([fresh,old,unseen]))
  const row=key=>f.nodes().find(n=>n.dataset.noticeKey===key)
  await flush()
  f.dom.get('#desk-history').onclick()
  assert.equal(row(fresh.key).className,'row unread')
  assert.match(row(fresh.key).attributes['aria-label'],/未读通知/)
  assert.equal(row(fresh.key).children[0].className,'tile-icon')
  assert.equal(row(old.key).className,'row')
  assert.equal(row(unseen.key).className,'row')
  // Opening a single item retains the existing action. A read snapshot removes its dot.
  f.setLatest(payload([{...fresh,read:true},{...old,read:false},unseen]))
  await f.click('查看')
  await flush()
  assert.equal(row(fresh.key).className,'row')
  assert.equal(row(old.key).className,'row unread')
  await f.click('全部已读')
  assert.equal(row(old.key).className,'row')
  f.setLatest(payload([{...old,read:false},fresh]))
  f.emit();await flush()
  assert.equal(row(old.key).className,'row unread')
  assert.equal(row(fresh.key).className,'row unread')
})
test('quick panel paints only one shared rounded shell, not the root canvas',()=>{
  const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8')
  const markup=read('ui/desk-panel.html')
  const shell=markup.match(/<body class="pet-ui">\s*<div class="desk-shell pet-window">([\s\S]*?)\s*<\/div>\s*<\/body>/)
  assert.ok(shell,'the translucent page wraps all panel chrome in exactly one opaque shell')
  assert.equal((markup.match(/class="desk-shell pet-window"/g)||[]).length,1)
  for(const child of ['data-window-titlebar','id="desk-main"','id="desk-shortcuts"','data-pet-close'])assert.ok(shell[1].includes(child))
  const css=read('ui/desk-panel.css')
  assert.match(css,/html, body \{[^}]*background: transparent[^}]*overflow: hidden/)
  assert.doesNotMatch(css,/(?:^|\n)(?:html|body)(?:\.pet-ui)?\s*\{[^}]*background:[^;}]*(?:var\(|#|rgb)/)
  const shared=read('ui/theme.css').match(/\.pet-window \{([^}]+)\}/)[1]
  assert.match(shared,/background: var\(--pet-surface\)/)
  assert.match(shared,/border: 1px solid var\(--pet-outline\)/)
  assert.match(shared,/border-radius: var\(--pet-radius-window\)/)
  assert.match(shared,/overflow: hidden/)
  const build=read('tauri-prototype/src/notifications.rs').match(/build_business_window\(WebviewWindowBuilder::new\(app,"desk-panel"[\s\S]+?\), "desk-panel"\)\?/)[0]
  assert.match(build,/\.transparent\(true\)\.background_color\(tauri::window::Color\(0,0,0,0\)\)\.shadow\(false\)/)
})

test('quick attention, merged history and filtered read use the right conversation and scope',async()=>{
  const messages=['new','old'].map(id=>({...invited,key:'message/'+id,category:'messages',status:'notice',
    target:{mode:'message/direct/'+id,canReply:true}}))
  const f=fixture({ok:true,data:{items:[...messages,invited],unread:3,unreadChats:1,attention:[invited.key]},
    unreadConversations:[{conversation:'direct',title:'好友',count:2,mentioned:true}]})
  await flush();f.click('桌面提醒 · 2  ›')
  assert.match(f.text(),/有人 @ 你 · 2 条未读/)
  assert.equal(f.nav[0].hidden,false)
  f.events.keydown({key:'Escape'})
  assert.equal(f.dom.get('#desk-page-title').textContent,'快捷面板')
  f.click('桌面提醒 · 2  ›')
  f.dom.get('#desk-history').onclick()
  f.click('消息')
  assert.equal(f.nodes().filter(n=>n.dataset.noticeKey).length,1)
  assert.match(f.text(),/2 条消息/)
  await f.click('查看')
  assert.ok(f.calls.some(c=>c.input?.conversation==='direct'&&c.input.op==='unread'))
  await f.click('本类已读')
  assert.equal(f.calls.find(c=>c.action==='read-all').input.filter,'messages')
})
test('direct preferences preserve expansion across changes and the switch saves edited times',async()=>{
  const initial={ok:true,open:{page:'prefs',serial:1},data:{items:[],policy:{scheduled:false,start:1320,end:480}}}
  const f=fixture(initial)
  await flush()
  assert.equal(f.dom.get('#desk-page-title').textContent,'消息与通知')
  const details=()=>f.nodes().find(n=>n.tag==='details')
  details().open=true;details().ontoggle()
  f.setLatest({...initial,data:{...initial.data,unread:3}});f.emit();await flush()
  assert.equal(details().open,true)
  f.click('每天 22:00 至次日 08:00')
  const time=f.nodes().find(n=>n.type==='time')
  time.value='21:15';time.oninput()
  await f.nodes().find(n=>n.className==='row pref-check schedule-switch').children[1].onchange({target:{checked:true}})
  assert.equal(f.calls.find(c=>c.action==='settings').input.start,'21:15')
})

test('friend reminders offer only acknowledgment and never open the original message',async()=>{
  const m={...invited,key:'message/friend-reminder',category:'reminders',status:'notice',read:false,target:{mode:'message/direct/one'}}
  const f=fixture({ok:true,open:{serial:4,page:'center'},data:{items:[m],unread:1},friends:[],targets:[]})
  await flush()
  assert.ok(!f.nodes().some(n=>n.textContent==='查看'||n.textContent==='看原消息'))
  await f.click('收到了')
  assert.equal(f.calls.find(x=>x.action==='confirm-friend-reminder')?.input.key,m.key)
})

test('both friend acknowledgment buttons use a single exact read, gated on verified receipt and read success',()=>{
  const rust=fs.readFileSync(path.join(__dirname,'../tauri-prototype/src/notifications.rs'),'utf8')
  const bubble=fs.readFileSync(path.join(__dirname,'../tauri-prototype/src/bubble.rs'),'utf8')
  const helper=rust.split('pub(crate) async fn confirm_received')[1].split('pub fn football_sent')[0]
  assert.match(rust,/"confirm-friend-reminder"=>\{[\s\S]*?confirm_received\(app,/)
  assert.match(bubble,/notifications::confirm_received\([\s\S]*?if result\["ok"\]==true\{state.active=None;\}/)
  assert.match(helper,/if receipt\["ok"\]!=true\{return receipt;\}/)
  assert.match(helper,/let ids=\[json!\(id\)\];[\s\S]*?"readIds":ids/)
  assert.doesNotMatch(helper,/readThrough/)
  assert.match(helper,/if read\["ok"\]!=true\{return fail[\s\S]*?Some\(&ids\)[\s\S]*?snapshot\.note_read/)
})

test('pending mirrors desktop games and unread chats and clears on chat read',async()=>{
  const game={...invited,key:'game/draw/g/1',title:'你画我猜',category:'games',target:{kind:'draw'}}
  const reminder={...invited,key:'message/reminder',title:'好友提醒',category:'reminders',status:'notice',read:true}
  const data={items:[game,invited,reminder],attention:[game.key],unreadChats:1,unread:2}
  const res={ok:true,open:{serial:7,page:'center'},data,unreadConversations:[{conversation:'direct',title:'小林',count:1}]}
  const f=fixture(res)
  await flush()
  await f.click('待处理')
  assert.match(f.text(),/小林.*你画我猜/)
  assert.doesNotMatch(f.text(),/好友提醒|周末画室|收到了/)
  f.setLatest({...res,data:{...data,unreadChats:0,unread:1},unreadConversations:[]})
  f.emit();await flush()
  assert.doesNotMatch(f.text(),/小林/)
  assert.match(f.text(),/你画我猜/)
  await f.click('全部')
  assert.match(f.text(),/周末画室.*好友提醒/)
})
