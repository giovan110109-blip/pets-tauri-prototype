(() => {
'use strict';
const $ = (q, r=document)=>r.querySelector(q);
const $$ = (q, r=document)=>Array.from(r.querySelectorAll(q));
const labels = {v1:'第一版 · 静态交互预览',v2:'第二版 · 静态交互预览',settings:'共用设置 · 静态交互预览'};
let active='v1', from='v1', noticeTimer, playTimer, selected=3, display=3, candidate='A', shown=false;
const notice=(msg)=>{
  const el=$('#notice');el.textContent=msg;el.hidden=false;clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{el.hidden=true;},3200);
};
function view(key, setFocus=true){
  if(!Object.hasOwn(labels,key))key='v1';
  stop();
  if(key==='settings'&&active!=='settings')from=active;
  active=key;
  $$('[data-view]').forEach(p=>{p.hidden=p.dataset.view!==key;});
  $('#demo-label').textContent=labels[key];window.scrollTo(0,0);
  if(setFocus)$('[data-view="'+key+'"] h2')?.focus({preventScroll:true});
}
$$('h2').forEach(node=>node.tabIndex=-1);
function showFrame(index, commit=false){
  display=index;
  $('#motion-preview').style.setProperty('--frame-x',((index-1)*100/7)+'%');
  $('#preview-caption').textContent='新动作 · 第 '+index+' 帧';
  if(commit){
    selected=index;
    $$('[data-frame]').forEach(btn=>{const yes=Number(btn.dataset.frame)===index;btn.classList.toggle('active',yes);btn.setAttribute('aria-pressed',String(yes));});
  }
}
function stop(){
  if(playTimer)clearInterval(playTimer);
  playTimer=undefined;
  const btn=$('[data-action=play]');
  if(btn){btn.setAttribute('aria-pressed','false');btn.lastChild.textContent='播放';}
  if($('#motion-preview'))showFrame(selected);
}
function play(){
  if(playTimer){stop();return;}
  const btn=$('[data-action=play]');
  btn.setAttribute('aria-pressed','true');btn.lastChild.textContent='暂停';showFrame(1);
  const ms=Math.min(1000,Math.max(40,Number($('#frame-delay').value)||130));
  playTimer=setInterval(()=>showFrame(display%8+1),ms);
}
function chooseRole(a){
  candidate=a;$('#role-preview-caption').textContent='候选 '+a+' · 已选';
  $('.v2-stage').style.setProperty('--demo-scarf',{A:'#76927a',B:'#b77251',C:'#8498a7'}[a]);
  $$('[data-candidate]').forEach(btn=>{const yes=btn.dataset.candidate===a;btn.classList.toggle('active',yes);btn.setAttribute('aria-pressed',String(yes));});
}
function dialog(title,paragraph,items=[]){
  const region=$('#demo-dialog-content');region.replaceChildren();
  const h=document.createElement('h2');h.textContent=title;region.append(h);
  const p=document.createElement('p');p.textContent=paragraph;region.append(p);
  if(items.length){const grid=document.createElement('div');grid.className='motion-list';for(const name of items){const cell=document.createElement('span');cell.textContent=name;grid.append(cell);}region.append(grid);}
  $('#demo-dialog').showModal();
}
document.addEventListener('click', event=>{
  const button=event.target.closest('button');if(!button)return;
  const d=button.dataset;
  if(d.nav){view(d.nav);return;}
  if(Object.hasOwn(d,'close')){if(active==='settings')view(from);else window.close();return;}
  if(d.frame){stop();showFrame(Number(d.frame),true);return;}
  if(d.theme){$('#comparison').toggleAttribute('data-dark',d.theme==='dark');$$('[data-theme]').forEach(el=>{const on=el===button;el.classList.toggle('chosen',on);el.setAttribute('aria-pressed',String(on));});return;}
  if(d.candidate){chooseRole(d.candidate);return;}
  if(d.roleInput){
    $$('[data-role-input]').forEach(el=>{const on=el===button;el.classList.toggle('chosen',on);el.setAttribute('aria-pressed',String(on));});
    notice(d.roleInput==='photo'?'上传参考图的入口演示。此页不会读取或上传文件。':'已切回文字描述。');return;
  }
  switch(d.action){
    case 'play':play();break;
    case 'reroll':notice('模拟重做第 '+selected+' 帧。没有发送参考图或调用 AI。');break;
    case 'generate':stop();showFrame(3,true);notice('已展示示例关键帧，静态预览不会调用 AI。');break;
    case 'show-export':dialog('导出 WebP（演示）','正式版会导出单行透明 WebP。目前只预览界面，不生成新文件。');break;
    case 'import':dialog('确认导入（演示）','正式版确认后才会将动作导入桌宠动作库。此演示不会写入角色或改动你的桌宠。');break;
    case 'recreate':chooseRole(({A:'B',B:'C',C:'A'})[candidate]);notice('已切换示例候选。未调用 AI。');break;
    case 'draft':notice('草稿操作演示。刷新页面后不会保留设置或草稿。');break;
    case 'role-next':dialog('进入动作制作（演示）','候选 '+candidate+' 将作为参考定稿。下面是正式版计划制作的 18 个标准动作。', ['待机','向左跑','向右跑','挥手','跳跃','思考','左右张望','打字','喝水','伸展','休息眼睛','吃饭','下班','想你','比心','抱抱','加油','害羞']);break;
    case 'demo-key':shown=!shown;$('#demo-key').textContent=shown?'demo-placeholder-not-a-real-key':'••••••••••••••••';break;
    case 'test':notice('测试连接（演示）：未发出网络请求，也没有上传参考图。');break;
    case 'save':notice('设置保存流程已演示。没有保存 Key 或配置。');break;
  }
});
showFrame(3,true);chooseRole('A');
})();
