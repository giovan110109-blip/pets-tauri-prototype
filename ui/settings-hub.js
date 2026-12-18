(() => {
'use strict';
const groups=[
 ['general','通用与外观','开机启动、桌宠显示','自启 恢复 底部按钮 崩溃'],
 ['actions','动作与声音','键盘反馈、音乐联动、节能','角色 动作库 落砖 电池'],
 ['notifications','消息与通知','免打扰、好友与群聊','提醒 专注 静默 通知中心'],
 ['privacy','隐私与权限','系统权限、本机 MCP 服务','输入监控 检测 系统音频'],
 ['data','数据与同步','聊天记录、头像、缓存','清理 本机占用 草稿 离线 恢复 阅读位置'],
 ['updates','关于与更新','检查更新、版本说明','下载 稍后 重试']
];
const icons={general:'M12 3l2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.8-5.4 2.8 1-6.1-4.4-4.3 6.1-.9z',actions:'M9 18V5l10-2v13 M9 8l10-2 M9 18a3 2 0 1 1-6 0 3 2 0 1 1 6 0 M19 16a3 2 0 1 1-6 0 3 2 0 1 1 6 0',notifications:'M5 16h14l-2-3V9a5 5 0 0 0-10 0v4z M10 19a2 2 0 0 0 4 0',privacy:'M3 20c0-3 3-5 9-5s9 2 9 5 M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0',data:'M4 4h16v6H4z M4 14h16v6H4z M7 7h3 M7 17h3',updates:'M4 11a8 8 0 1 1 3 7 M3 5v6h6 M12 7v5l3 2'};
const filtered=q=>groups.filter(g=>g.slice(1).join(' ').toLowerCase().includes(q.trim().toLowerCase()));
const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.round(n/1024)+' KB':n+' B';
const resumeKey=owner=>'pet.settings.resume:pet.chat.workspace.v1:'+owner;
const utf8=s=>new TextEncoder().encode(s).length;
function draftBytes(storage,owner){
 if(!owner)return 0;let size=0;
 try{const w=JSON.parse(storage.getItem('pet.chat.workspace.v1:'+owner)||'{}');for(const v of Object.values(w.drafts||{}))if(typeof v==='string')size+=utf8(v);
 for(const v of Object.values(w.deliveries||{}))size+=utf8(JSON.stringify(v));
 const prefix='draw.v1.'+owner+'.';for(let i=0;i<storage.length;i++){const k=storage.key(i);if(k?.startsWith(prefix))size+=utf8(storage.getItem(k)||'');}}
 catch{}return size;
}
function readGate(){const pending=new Map();return {
 read(key,work){if(pending.has(key))return pending.get(key);const p=Promise.resolve().then(work).finally(()=>{if(pending.get(key)===p)pending.delete(key)});pending.set(key,p);return p},
 clear(){pending.clear()}
};}
if(typeof module==='object'&&module.exports){module.exports={filtered,bytes,draftBytes,resumeKey,readGate};return;}
const $=id=>document.getElementById(id), hub=window.hub,gate=readGate();let view='home',snapshot,cache,confirmation,busy=false,seq=0,pollTimer,searchFocus='',lastOwner,histories=null;
const el=(tag,cls,t)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(t!==undefined)n.textContent=t;return n};
const note=t=>{$('notice').hidden=!t;$('notice').textContent=t||''};
function btn(title,run,disabled=false,tone='outline'){
 const b=el('button','pet-button',title);b.type='button';b.disabled=disabled;b.dataset.tone=tone;b.onclick=run;return b
}
function toggle(title,on,run,key){
 const state=on===true?'on':on===false?'off':'unavailable';
 const wrap=el('span','settings-switch'),label=el('span','settings-switch-state',{on:'开启',off:'关闭',unavailable:'不可用'}[state]);
 wrap.dataset.state=state;label.setAttribute('aria-hidden','true');
 const b=el('button','pet-setting-switch');b.type='button';b.disabled=state==='unavailable';b.onclick=run;b.dataset.setting=key;
 b.setAttribute('role','switch');b.setAttribute('aria-label',title);b.setAttribute('aria-checked',String(on===true));
 wrap.append(label,b);return wrap
}
function stopConfirmation(){confirmation?.abort();confirmation=undefined}
async function confirmCleanup(title,message,detail,trigger,action,params){
 if(confirmation||busy||!snapshot?.owner)return
 const scope=snapshot.owner,screen=view,controller=new AbortController();confirmation=controller
 let accepted=false
 try{
   accepted=await globalThis.petFeedback.confirm({title,message,detail,confirmLabel:'清理',destructive:true,trigger,signal:controller.signal})
 }catch{if(!controller.signal.aborted)note('未能打开确认窗口，请重试。')}
 finally{if(confirmation===controller)confirmation=undefined}
 if(accepted&&!controller.signal.aborted&&scope===snapshot?.owner&&screen===view)await run(action,params)
}
function row(parent,title,sub,control,first){const n=el('div','row');if(first)n.append(first);const c=el('div','copy');c.append(el('strong','',title));if(sub)c.append(el('small','',sub));n.append(c);if(control)n.append(control);parent.append(n);return n}
function chip(text,tone=''){return el('span','chip '+tone,text)}
function icon(key){const n=el('span','icon');n.setAttribute('aria-hidden','true');const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',icons[key]);svg.append(p);n.append(svg);return n}
function home(){
 const focusedGroup=document.activeElement?.dataset?.group;const p=$('profile');p.replaceChildren();const account=snapshot?.name;
 row(p,account||'尚未登录',account?'已登录 · 账号与资料':'账号与资料',btn(account?'管理':'登录',()=>run(account?'profile':'account')),el('span','account-avatar',Array.from(account||'宠')[0]));
 const q=$('search').value,list=$('groups');list.replaceChildren();
 for(const [id,label,hint] of filtered(q)){const b=el('button','group');b.type='button';b.dataset.group=id;const c=el('span','copy');c.append(el('strong','',label),el('small','',hint));b.append(icon(id),c,el('span','arrow','›'));b.onclick=()=>go(id);list.append(b)}
 if(q&&'账号 资料 登录 管理'.includes(q.trim()))list.append(btn('账号与资料',()=>run(account?'profile':'account')));
 if(!list.childElementCount)list.append(el('p','muted','没有匹配的设置'));if(focusedGroup)list.querySelector('[data-group="'+focusedGroup+'"]')?.focus();
}
function updatePoll(){clearTimeout(pollTimer);if(document.hidden)return;if(view==='data'||view==='updates')pollTimer=setTimeout(()=>refresh(false),view==='data'?30000:3000)}
function go(id){stopConfirmation();if(view==='home')searchFocus=id;view=id;note();render();void refresh(false);
 if(id==='home')requestAnimationFrame(()=>document.querySelector('[data-group="'+searchFocus+'"]')?.focus());}
function render(){
 const key=document.activeElement?.dataset?.setting
 $('home').hidden=view!=='home';$('detail').hidden=view==='home';$('back').hidden=view==='home';$('title').textContent=view==='history'?'本机聊天记录':groups.find(g=>g[0]===view)?.[1]||'设置';updatePoll();
 if(view==='home'){home();return}const d=$('detail');d.replaceChildren();if(!snapshot)return;
 const s=snapshot,perm=s.permissions||{},login=!s.owner;
 const open=(a,label='管理',off=false)=>btn(label,()=>run(a),off);
 const sw=(label,key,action,desc,disabled=false)=>row(d,label,desc,toggle(label,disabled?null:s[key],()=>run(action,{on:!s[key]}),key));
 if(view==='history'){
 if(login){d.append(el('p','muted','请先登录'));return}if(!histories){d.append(el('p','muted','读取中…'));return}
 if(!histories.length)d.append(el('p','muted','本机暂无聊天记录'));
 for(const r of histories){
  const clear=btn('清理',()=>confirmCleanup('清理本机聊天记录','清理「'+r.name+'」的本机记录？',
    '仅删除这台电脑上的离线副本，保留草稿和服务器记录。',clear,'clear-local-history',{conversation:r.id,preview:r.preview}),busy);
  row(d,r.name,'本机 '+r.count+' 条',clear);
 }
 }
 if(view==='general'){sw('显示底部按钮','controls','toggle-pet-controls');sw('开机启动','startup','login-start',s.startup==null?'当前安装方式不支持':null);sw('崩溃后自动恢复','recover','recover',s.recover==null?'当前安装方式不支持':null)}
 if(view==='actions'){sw('跨应用按键落砖','keyboard','cross-app-keycaps','键盘反馈');sw('音乐联动','music','music',s.audioSupported?'使用当前角色已分配的音乐动作':'当前系统不支持',!s.audioSupported);sw('省电模式','economy','economy','减少待机动画；电量偏低时自动启用');row(d,'动作库','角色动作与试播',open('actions','打开',login))}
 if(view==='notifications'){row(d,'通知中心','查看消息、互动和待处理事项',open('notifications','打开',login));row(d,'免打扰与桌面提示','按好友或群静默，设置专注时段',open('notification-settings','打开',login));row(d,'我的定时提醒','查看今天与规则',open('timers','打开',login))}
 if(view==='privacy'){
 row(d,'键盘反馈',perm.keyboard===true?'已获输入监控权限':perm.keyboard===false?'未获输入监控权限':'此平台不单独申请输入监控',perm.systemLink?open('keyboard-privacy','系统设置'):null);
 row(d,'系统声音',({failed:'检测失败，请检查系统权限或输出设备',active:'已检测到系统声音',listening:'正在检测系统声音',idle:'未在检测；仅在启用音乐动作时使用',unsupported:'当前平台不支持'}[s.audioState]||'检测状态未知')+' · 不使用麦克风',perm.platform==='macOS'?open('audio-privacy','系统设置'):null);
 row(d,'本机 MCP','仅本机授权工具可用 · '+({ready:'已就绪',starting:'启动中',error:'启动失败',off:'未启用'}[s.mcp]||'未知'),open('mcp-settings','管理',login));
 d.append(btn('重新检测',()=>refresh(true)));
 }
 if(view==='updates'){row(d,'醒酒器桌宠','当前版本 '+s.version+(s.availableVersion?' · 可用 '+s.availableVersion:''),open('check-update',s.updateLabel||'检查更新',!s.canUpdate));}
 if(view==='data'){
 if(login){row(d,'登录后查看当前账号数据','不会显示其他账号的数据',open('account','登录'));return}
 if(!cache){d.append(el('p','muted','读取本机数据…'));return}
 const drafts=draftBytes(localStorage,s.owner),sum=cache.avatarBytes+cache.historyBytes+drafts;
 const card=el('div','tile'),c=el('div','copy');c.append(el('strong','',cache.online===true?'消息已同步':cache.online===false?'同步暂不可用':'等待同步'),el('small','',cache.last?'上次同步　'+new Date(cache.last*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'尚无成功同步记录'));card.append(c,chip(cache.online===true?'在线':cache.online===false?'离线':'待同步',cache.online===true?'':'neutral'));d.append(card);
 const stats=el('div','stats pet-section-bar');stats.append(el('h2','pet-section-heading','当前账号 · 本机占用'),el('strong','',bytes(sum)));d.append(stats);const meter=el('div','meter');meter.setAttribute('aria-hidden','true');for(const n of [cache.avatarBytes,cache.historyBytes,drafts]){const bar=el('i');bar.style.width=(sum?n/sum*100:0)+'%';meter.append(bar)}d.append(meter);
 const clear=btn('清理',()=>{
   const usage=cache
   return confirmCleanup('清理头像缓存','仅清理 '+usage.avatarCount+' 张缓存头像',
     '预计释放 '+bytes(usage.avatarBytes)+'。聊天记录、草稿和私有动作保留。',clear,'clear-avatars',{preview:usage.preview})
 },!cache.avatarCount||busy);
 row(d,'头像与图片缓存','可重新下载 · '+bytes(cache.avatarBytes),clear);
 row(d,'聊天记录','离线记录 '+cache.historyCount+' 条 · '+bytes(cache.historyBytes),btn('管理',()=>{histories=null;go('history')}));
 row(d,'未发送的草稿','文字、待确认消息与画作 · '+bytes(drafts),chip('保留','keep'));
 d.append(el('h2','rule pet-section-heading','再次打开聊天'));let resume=true;try{resume=localStorage.getItem(resumeKey(s.owner))!=='off'}catch{}
 row(d,'恢复上次会话','从通知进入时优先定位原消息',toggle('恢复上次会话',resume,()=>{try{localStorage.setItem(resumeKey(s.owner),resume?'off':'on');render()}catch{note('无法保存偏好。')}},'resume'));
 }
 if(key)d.querySelector('[data-setting="'+key+'"]:not(:disabled)')?.focus({preventScroll:true});
}
async function refresh(show){
 const revision=++seq,screen=view;try{const s=await gate.read('state',()=>hub.command('state'));if(revision!==seq)return;
 if(lastOwner!==s.owner){stopConfirmation();cache=null;histories=null;lastOwner=s.owner;}snapshot=s;
 if(screen==='data'&&s.owner){const data=await gate.read('usage:'+s.owner,()=>hub.command('usage',{owner:s.owner}));if(revision!==seq||view!==screen)return;cache=data;}
 if(screen==='history'&&s.owner){const rows=await gate.read('history:'+s.owner,()=>hub.command('history-list',{owner:s.owner}));if(revision!==seq||view!==screen)return;histories=rows;}
 if(show)note('已重新检测。');if(confirmation)updatePoll();else render();
 }catch{if(revision!==seq)return;note('未能读取，请重试。');const b=btn('重试',()=>refresh(false));$('notice').append(b);updatePoll();}
}
async function run(action,params={}){
 if(busy||!snapshot)return;busy=true;note();const expected=snapshot.owner;try{await hub.command(action,{...params,owner:expected});gate.clear();if(action==='clear-avatars'||action==='clear-local-history'){note(action==='clear-avatars'?'缓存已清理。':'已清理本机会话记录。');}await refresh(false);}
 catch(err){note(String(err?.message||err||'操作失败。'));if(action==='clear-avatars'||action==='clear-local-history'){await refresh(false)}}
 finally{busy=false;if(view==='data')render();}
}
$('search').oninput=home;$('back').onclick=()=>go(view==='history'?'data':'home');$('close').onclick=()=>hub.command('close');
document.addEventListener('keydown',event=>{
 if(event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented||confirmation||globalThis.petFeedback?.confirming?.())return
 event.preventDefault?.()
 if(view!=='home')go(view==='history'?'data':'home')
 else hub.command('close')
});
// A local notice opens details only. Checking/downloading still requires its own button.
function openRequestedView(){if(window.location?.hash!=='#updates')return false;
 window.history?.replaceState(null,'',window.location.pathname+window.location.search);go('updates');return true;}
window.addEventListener('hashchange',openRequestedView);
const stop=hub.subscribe(()=>{if(!document.hidden)void refresh(false)});
window.addEventListener('pagehide',()=>{seq++;stopConfirmation();gate.clear();clearTimeout(pollTimer);Promise.resolve(stop).then(unlisten=>unlisten?.()).catch(()=>{})},{once:true});
window.addEventListener('focus',()=>refresh(false));document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh(false);else clearTimeout(pollTimer)});if(!openRequestedView())void refresh(false);
})();
