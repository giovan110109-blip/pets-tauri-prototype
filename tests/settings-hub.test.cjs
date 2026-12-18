const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {filtered,bytes,draftBytes,resumeKey,readGate}=require('../ui/settings-hub.js');
const file=n=>fs.readFileSync(require('node:path').join(__dirname,'..',n),'utf8');
const owned='a'.repeat(24),other='b'.repeat(24);
function hubFixture(initialHash=''){
 const calls=[],ids=new Map(),events={},windowEvents={},confirmations=[];let health;const flush=()=>new Promise(r=>setImmediate(r));
 const owner='a'.repeat(24),tabStore=new Map();const state={owner,name:'测试',permissions:{platform:'macOS',keyboard:false,systemLink:true},audioState:'idle',audioSupported:true,controls:true,startup:false,recover:null,economy:false,music:false,keyboard:true,version:'1',mcp:'ready',canUpdate:true};
 class Node{
 constructor(tag){this.tag=tag;this.children=[];this.value='';this.dataset={};this.style={};this.attributes={}}
 append(...items){this.children.push(...items)} replaceChildren(...items){this.children=items} setAttribute(k,v){this.attributes[k]=v}
 get childElementCount(){return this.children.length} focus(){document.activeElement=this}
 querySelector(s){const id=/data-group="([^"]+)"/.exec(s)?.[1];const key=/data-setting="([^"]+)"/.exec(s)?.[1];
 return this.children.flatMap(flat).find(x=>id&&x.dataset.group===id || key&&x.dataset.setting===key&&!x.disabled)}
 }
 const document={getElementById:id=>{if(!ids.has(id))ids.set(id,new Node('div'));return ids.get(id)},createElement:t=>new Node(t),createElementNS:(_,t)=>new Node(t),
 querySelector:q=>document.getElementById('groups').querySelector(q),addEventListener:(s,f)=>{events[s]=f},hidden:false};
 const command=async(action,input)=>{calls.push({action,input});switch(action){case 'state':return {...state};case 'login-start':state.startup=input.on;return;case 'usage':return {avatarBytes:64,avatarCount:1,historyBytes:80,historyCount:2,preview:'avatar-version',online:false,last:1234};
 case 'history-list':return [{id:'legacy',name:'桌宠聊天',count:2,preview:'conv-version'}];}}
 const location={hash:initialHash,pathname:'/ui/settings-hub.html',search:''};const window={location,history:{replaceState:()=>{location.hash=''}},hub:{command,subscribe:fn=>{health=fn;return ()=>{}}},addEventListener:(s,f)=>{windowEvents[s]=f}};
 const petFeedback={confirming:()=>false,confirm:options=>new Promise(resolve=>{
   confirmations.push({options,resolve})
   options.signal.addEventListener('abort',()=>resolve(false),{once:true})
 })};
 vm.runInNewContext(file('ui/settings-hub.js'),{document,window,petFeedback,AbortController,localStorage:{length:0,getItem:k=>tabStore.get(k),setItem:(k,v)=>tabStore.set(k,v)},requestAnimationFrame:fn=>fn(),setTimeout:()=>1,clearTimeout(){},TextEncoder});
 const el=id=>document.getElementById(id),flat=n=>[n,...n.children.flatMap(flat)];
 const btn=text=>flat(el('detail')).find(n=>n.tag==='button'&&n.textContent===text);
 return {flush,calls,confirmations,state,all:()=>flat(el('detail')),health:()=>health(),navigateUpdates(){location.hash='#updates';windowEvents.hashchange()},el,document,go:id=>el('groups').children.find(n=>n.dataset.group===id).onclick(),btn,
 text:()=>flat(el('detail')).map(n=>n.textContent||'').join(' ')}
}
test('settings navigation restores the searched group; only explicit confirmation clears a previewed account/cache',async()=>{
 const f=hubFixture();await f.flush();f.el('search').value='清理';f.el('search').oninput();assert.equal(f.el('groups').children.length,1);
 f.go('data');await f.flush();assert.match(f.text(),/离线/);
 let attempt=f.btn('清理').onclick();assert.equal(f.calls.filter(x=>x.action==='clear-avatars').length,0);
 assert.equal(f.confirmations[0].options.trigger,f.btn('清理'));assert.equal(f.confirmations[0].options.destructive,true);
 f.confirmations[0].resolve(false);await attempt;
 attempt=f.btn('清理').onclick();f.confirmations[1].resolve(true);await attempt;
 assert.equal(f.calls.find(x=>x.action==='clear-avatars').input.preview,'avatar-version');
 await f.btn('管理').onclick();await f.flush();assert.equal(f.el('title').textContent,'本机聊天记录');
 attempt=f.btn('清理').onclick();assert.match(f.confirmations[2].options.detail,/服务器记录/);
 f.confirmations[2].resolve(true);await attempt;
 const call=f.calls.find(x=>x.action==='clear-local-history');assert.equal(call.input.preview,'conv-version');assert.equal(call.input.owner,'a'.repeat(24));
 f.el('back').onclick();await f.flush();assert.equal(f.el('title').textContent,'数据与同步');f.el('back').onclick();await f.flush();assert.equal(f.el('search').value,'清理');assert.equal(f.document.activeElement?.dataset.group,'data');
});
test('privacy never exposes a token and preserves recheck and return; hidden health events do not poll',async()=>{
 const f=hubFixture();await f.flush();f.go('privacy');await f.flush();assert.match(f.text(),/未获输入监控权限/);assert.match(f.text(),/MCP.*已就绪/);assert.doesNotMatch(f.text(),/token|secret|Bearer|\/Users/);
 const before=f.calls.length;f.document.hidden=true;f.health();await f.flush();assert.equal(f.calls.length,before);f.document.hidden=false;
 await f.btn('重新检测').onclick();assert.match(f.el('notice').textContent,/已重新检测/);
});
test('20 concurrent reads coalesce; stale completion cannot remove a newer flight; reject can retry',async()=>{
 const gate=readGate();let releaseA,releaseB,calls=0;
 const read=()=>{calls++;return new Promise(r=>{releaseA=r})};
 const first=Array.from({length:20},()=>gate.read('usage:a',read));await Promise.resolve();assert.equal(calls,1);
 gate.clear();const after=gate.read('usage:a',()=>new Promise(r=>{releaseB=r}));await Promise.resolve();releaseA('a');await Promise.all(first);
 assert.equal(gate.read('usage:a',()=>{throw Error('duplicate')}),after);releaseB('b');assert.equal(await after,'b');
 await assert.rejects(gate.read('usage:a',()=>Promise.reject(Error('offline'))));assert.equal(await gate.read('usage:a',()=>7),7);
});
test('search original settings groups',()=>{
 assert.equal(filtered('').length,6);assert.deepEqual(filtered(' 清理 ').map(x=>x[0]),['data']);assert.deepEqual(filtered('输入监控').map(x=>x[0]),['privacy']);assert.deepEqual(filtered('不存在'),[]);assert.equal(bytes(1048576),'1.0 MB');
});
test('draft metrics use current owner only and count UTF8, not private actions',()=>{
 const values=new Map([['pet.chat.workspace.v1:'+owned,JSON.stringify({drafts:{dm:'杯'},deliveries:{id:'a'}})],['draw.v1.'+owned+'.id','d'],['draw.v1.'+other+'.id','other'],['private-action','never-read']]);
 const storage={getItem:k=>values.get(k),length:values.size,key:i=>[...values.keys()][i]};
 assert.equal(draftBytes(storage,owned),7);assert.equal(draftBytes(storage,''),0);assert.equal(draftBytes(storage,other),5);assert.notEqual(resumeKey(owned),resumeKey(other));
});
test('disabling resume preserves drafts and explicit notification target',async()=>{
 const conv='pet-group:'+other,msg='c'.repeat(24),ws='pet.chat.workspace.v1:'+owned;
 const values=new Map([[ws,JSON.stringify({view:conv,drafts:{[conv]:'保留'}})],[resumeKey(owned),'off']]);let notify;const seen=[];
 const window={__TAURI__:{core:{invoke:async(name,{op}={})=>name==='initial_chat_mode'?'resume':op==='workspaceOwner'?{ok:true,owner:owned}:null},event:{listen:async(_,cb)=>{notify=cb}}}};
 vm.runInNewContext(file('tauri-prototype/chat-bridge.js'),{window,localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},console,performance});
 window.pet.onChatMode((mode,anchor)=>seen.push([mode,anchor?.id]));await new Promise(r=>setImmediate(r));assert.deepEqual(seen,[['directory',undefined]]);
 notify({payload:'message/'+conv+'/'+msg});await new Promise(r=>setImmediate(r));assert.deepEqual(seen[1],[conv,msg]);assert.equal(window.pet.chatDraft(conv),'保留');
});

test('update notice opens the existing About page, in a fresh or open window, without checking or installing',async()=>{
 for(const initial of ['#updates','']){
   const f=hubFixture(initial);await f.flush();if(!initial){f.navigateUpdates();await f.flush();}
   assert.equal(f.el('title').textContent,'关于与更新');assert.ok(f.btn('检查更新'));
   assert.ok(f.calls.every(c=>c.action==='state'));
   f.el('back').onclick();await f.flush();f.navigateUpdates();await f.flush();assert.equal(f.el('title').textContent,'关于与更新');
   assert.ok(f.calls.every(c=>c.action==='state'));
 }
});

test('settings switches distinguish on, off and unavailable without losing keyboard focus',async()=>{
 const f=hubFixture();await f.flush();f.go('general');await f.flush();
 const controls=()=>f.all().filter(n=>n.attributes.role==='switch');
 const initial=controls();
 assert.deepEqual(initial.map(n=>[n.attributes['aria-label'],n.attributes['aria-checked'],n.disabled]),
   [['显示底部按钮','true',false],['开机启动','false',false],['崩溃后自动恢复','false',true]]);
 assert.match(f.text(),/开启.*关闭.*不可用/);
 initial[1].focus();await initial[1].onclick();
 assert.equal(f.calls.find(x=>x.action==='login-start').input.on,true);
 assert.equal(controls()[1].attributes['aria-checked'],'true');assert.equal(f.document.activeElement?.dataset.setting,'startup');
 for(const id of ['actions','notifications','privacy','data','updates']){
  f.el('back').onclick();f.go(id);await f.flush();
  assert.ok(f.all().filter(n=>n.tag==='button').every(n=>n.className==='pet-button'||n.className==='pet-setting-switch'),id)
 }
});
test('confirmation never leaks its cleanup request to a new account or a different page',async()=>{
 const f=hubFixture();await f.flush();f.go('data');await f.flush();
 let attempt=f.btn('清理').onclick();f.el('back').onclick();f.confirmations[0].resolve(true);await attempt;
 assert.equal(f.calls.filter(x=>x.action==='clear-avatars').length,0);
 f.go('data');await f.flush();attempt=f.btn('清理').onclick();f.state.owner=other;f.health();await f.flush();
 assert.equal(f.confirmations[1].options.signal.aborted,true);f.confirmations[1].resolve(true);await attempt;
 assert.equal(f.calls.filter(x=>x.action==='clear-avatars').length,0);
});
test('settings and update windows use shared native chrome and retain the frameless fallback',()=>{
 const settings=file('tauri-prototype/src/settings_hub.rs'), updates=file('tauri-prototype/src/updates.rs');
 for(const [native, label] of [[settings,'醒酒器 · 设置'],[updates,'醒酒器 · 桌宠更新']]){
  const row=native.split('\n').find(line=>line.includes('.title("'+label+'")'));
  assert.match(native,/crate::placement::build_business_window/);
  assert.ok(row);for(const nativeStyle of ['.decorations(false)','.transparent(true)','.shadow(false)'])assert.ok(row.includes(nativeStyle));
 }
 for(const page of ['settings-hub','update-prompt']){
  assert.match(file('ui/'+page+'.html'),/class="pet-ui pet-window"/);
  assert.match(file('ui/'+page+'.css'),/html \{[^}]+background: transparent/);
  assert.doesNotMatch(file('ui/'+page+'.css'),/border-radius:\s*0/);
 }
 for(const page of ['settings-hub','mcp-settings','desk-panel','personal-reminders'])assert.match(file('ui/'+page+'.html'),/href="settings-controls.css"/);
});
