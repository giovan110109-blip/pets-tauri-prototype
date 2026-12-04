(() => {
'use strict';
const $ = (q, r=document)=>r.querySelector(q);
const $$ = (q, r=document)=>Array.from(r.querySelectorAll(q));
const labels = {v1:'动作创作 · 本机',v2:'角色创作 · 本机',settings:'AI 设置 · 本机'};
let active='v1', from='v1', noticeTimer, playTimer, selected=3, display=3;
const roleSelect=$('#studio-role');
const reference=$('#studio-role-reference');
const referenceStatus=$('#studio-role-status');
const referencePlaceholder=$('#reference-placeholder');
const retryReference=$('[data-action=retry-reference]');
const roleApi=window.petAiStudio;
const availableRoles=new Map();
let wantedRole, currentReference, readingReference=false, demo=false;
let draft, draftImage, jobBusy=false, settingsBusy=false, settingsEpoch=0, imported=false;
let characterMode='text', characterReference, characterChoices=[], pickedCharacter, characterNumber=0, characterGenerating=false;
const characterStatus=$('#character-status');
let roleBatch, selectedBatchAction, batchPreview, batchImage, batchPlaying=false, batchTimer, batchEpoch=0, batchWorking=false;
const gstatus=$('#generation-status');
const status=(text)=>{ gstatus.textContent=text; };
const cfgStatus=$('#ai-settings-status');
const action=(key)=>$('[data-action='+key+']');
const errorText=(error)=>String(error?.message||'操作失败，请重试。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
const confirmation=$('#studio-confirmation');
let confirmationId, generationTarget;
const generationStages=new Map([
  ['action',{host:$('#action-stage'),label:'正在生成新动作…', announce:status}],
  ['character',{host:$('#character-stage'),label:'正在生成角色候选…', announce:text=>{characterStatus.textContent=text;}}],
]);
for(const state of generationStages.values()){
  state.overlay=$('#studio-loading-template').content.firstElementChild.cloneNode(true);
  $('.studio-loading-label span',state.overlay).textContent=state.label;
  state.host.append(state.overlay);
}
function showGeneration(target, busy){
  const state=generationStages.get(target);
  if(!state)return;
  state.overlay.hidden=!busy;state.host.setAttribute('aria-busy',String(busy));
  if(busy)state.announce(state.label);
}
confirmation.addEventListener('close',()=>{
  const id=confirmationId;confirmationId=undefined;
  if(id){
    const accepted=confirmation.returnValue==='accept';
    if(accepted)showGeneration(generationTarget,true);
    roleApi.answerConfirmation(id,accepted);
  }
});
roleApi?.onConfirmation?.(details=>{
  if(confirmation.open){roleApi.answerConfirmation(details.id,false);return;}
  confirmationId=details.id;confirmation.returnValue='cancel';
  $('#studio-confirmation-title').textContent=details.title;
  $('#studio-confirmation-message').textContent=details.message;
  const description=$('#studio-confirmation-detail');
  description.textContent=details.detail||'';description.hidden=!details.detail;
  const button=$('#studio-confirmation-accept');
  button.textContent=details.confirmLabel;button.classList.toggle('danger',Boolean(details.destructive));
  try{confirmation.showModal();}catch{confirmationId=undefined;roleApi.answerConfirmation(details.id,false);}
},id=>{
  if(confirmationId!==id)return;
  confirmationId=undefined;confirmation.close('cancel');
});
function footerFeedback(target, state='', title='', detail=''){
  const region=$('#'+target+'-footer-feedback')
  region.hidden=!state;region.dataset.state=state;region.replaceChildren()
  if(!state)return
  const mark=document.createElement('span');mark.setAttribute('aria-hidden','true')
  mark.className='result-mark';mark.textContent={success:'✓',error:'!',info:'·',pending:'…'}[state]
  const copy=document.createElement('div'), heading=document.createElement('strong')
  heading.textContent=title;copy.append(heading)
  if(detail){const note=document.createElement('span');note.textContent=detail;copy.append(note)}
  region.append(mark,copy)
}
function controls(){
  action('generate').disabled=jobBusy||!currentReference;
  action('cancel-ai').hidden=!jobBusy||!action('cancel-ai').dataset.cancelable;
  action('play').disabled=!(demo||draft)||jobBusy;
  action('reroll').hidden=true;
  action('show-export').disabled=!draft||imported||jobBusy;
  action('import').disabled=!draft||imported||jobBusy;
  $('#import-action-label').textContent=imported?'已导入动作库':'确认并导入动作库';
  for(const id of ['action-name','action-summary','frame-count','frame-delay']) $('#'+id).disabled=jobBusy;
  roleSelect.disabled=jobBusy||!availableRoles.size;
  for(const field of $$('[data-role-input], #role-name, #character-description, [data-action=pick-character], [data-action=recreate], [data-action=load-final], #character-candidates button'))
    field.disabled=jobBusy||!roleApi;
  action('role-next').disabled=jobBusy||!pickedCharacter||!roleApi;
  action('cancel-character').hidden=!characterGenerating;
  const api=Boolean(roleApi?.generateRoleBatch);
  const batch=currentBatch(), ready=batch?.actions.every(item=>item.hasPreview);
  action('batch-cancel').hidden=!batchWorking;
  action('batch-start').hidden=Boolean(ready||batch?.imported);
  action('batch-start').disabled=jobBusy||!pickedCharacter||!api;
  action('batch-start').textContent=batch?'继续生成未完成动作':'定稿并生成 18 个动作';
  action('batch-import').hidden=!ready;
  action('batch-import').disabled=jobBusy||!ready||Boolean(batch?.imported);
  action('batch-import').textContent=batch?.imported?'已导入本机':'导入本机角色库';
  action('batch-redo').disabled=jobBusy||!selectedBatchAction||!api||Boolean(batch?.imported);
  for(const button of $$('[data-nav]')) button.disabled=jobBusy||settingsBusy;
}
function clearDraft(){
  footerFeedback('action');
  draft=undefined;draftImage=undefined;imported=false;
  $('#generated-motion').hidden=true;
  $('#generated-frames').hidden=true;
  $('#generated-frames').replaceChildren();
}
function setJob(busy,cancelable=false) {
  jobBusy=busy;
  action('cancel-ai').dataset.cancelable=cancelable?'1':'';
  controls();
}
function frameGrid(){
  const container=$('#generated-frames');
  container.replaceChildren();
  for(let i=1;i<=draft.frames;i++){
    const b=document.createElement('button');
    b.type='button'; b.className='frame'; b.dataset.frame=String(i);
    b.textContent='第 '+i+' 帧'; b.setAttribute('aria-pressed','false');
    container.append(b);
  }
  container.hidden=false;
}
function restoreTrigger(button){
  if(button && !button.disabled && (document.activeElement===document.body || confirmation.contains(document.activeElement)))
    button.focus({preventScroll:true});
}
async function generate(trigger){
  if(!currentReference||!roleApi||jobBusy) return;
  const id=roleSelect.value;
  const spec={title:$('#action-name').value,description:$('#action-summary').value,
    frames:Number.parseInt($('#frame-count').value,10),frameMs:Number($('#frame-delay').value)};
  if(!spec.title.trim()||!spec.description.trim()||!Number.isInteger(spec.frameMs)||spec.frameMs<40||spec.frameMs>1000){
    status('请填写动作名称和描述，帧间隔须为 40–1000 毫秒。'); return;
  }
  stop();status('等待确认…');generationTarget='action';setJob(true,true);
  try{
    const result=await roleApi.generate(id,spec);
    if(!result){status('未生成新动作。');return;}
    const image=new Image();image.src=result.imageUrl;await image.decode();
    if(result.roleId!==id||id!==roleSelect.value||image.naturalWidth!==result.width*result.frames||image.naturalHeight!==result.height)
      throw Error('生成图集与当前角色不匹配。');
    footerFeedback('action');
    draft=result;draftImage=image;imported=false;setDemoVisible(false);
    const canvas=$('#generated-motion');
    canvas.width=result.width;canvas.height=result.height;canvas.hidden=false;
    $('#motion-placeholder').hidden=true;
    frameGrid();showFrame(1,true);
    status('生成完成。先检查形象和动作，再导出或导入。');
  }catch(error){status(errorText(error));}
  finally{showGeneration('action',false);generationTarget=undefined;setJob(false);restoreTrigger(trigger);}
}
async function finishDraft(exporting,trigger){
  if(!draft||jobBusy||imported)return;
  const id=draft.id;
  setJob(true);status('');
  footerFeedback('action','pending',exporting?'正在导出…':'正在导入…');
  try{
    const ok=await (exporting?roleApi.export(id):roleApi.import(id));
    if(ok){
      if(!exporting)imported=true;
      footerFeedback('action','success',exporting?'WebP 已导出':'导入成功',
        exporting?'文件已保存到所选位置。':'已加入本机动作库，不会公开。');
    } else footerFeedback('action','info',exporting?'已取消导出':'已取消导入','预览仍保留。');
  }catch(error){footerFeedback('action','error',exporting?'导出失败':'导入失败',errorText(error));}
  finally{setJob(false);restoreTrigger(trigger);}
}
const modelList=$('#model-list'), manualModel=$('#manual-model');
function toggleManualModel(open){
  manualModel.hidden=!open;
  $('[data-action=manual-model]').setAttribute('aria-expanded',String(open));
}
function renderModels(models=[], selected=''){
  const values=[...models];
  if(selected&&!values.includes(selected)) values.unshift(selected);
  modelList.replaceChildren(new Option(values.length?'请选择模型':'请先获取模型列表',''));
  for(const name of values) modelList.add(new Option(name,name));
  modelList.value=selected;
}
function selectedModel(){
  return manualModel.hidden ? modelList.value : $('#model').value.trim();
}
for(const id of ['server','api-key']) $('#'+id).addEventListener('input',()=>{
  renderModels();cfgStatus.textContent='';
});
modelList.addEventListener('change',()=>{if(modelList.value)toggleManualModel(false);});
async function showSettings(){
  if(!roleApi)return;
  const epoch=++settingsEpoch;
  try{
    const conf=await roleApi.settings();
    if(epoch!==settingsEpoch||active!=='settings')return;
    $('#server').value=conf.base;$('#model').value='';$('#api-key').value='';
    renderModels([],conf.model);toggleManualModel(false);
    $('#api-key').placeholder=conf.hasKey?'已保存，留空保留同地址的 Key':'输入服务的 API Key';
  }catch(error){if(active==='settings')cfgStatus.textContent=errorText(error);}
}
async function settingsAction(kind,trigger){
  if(!roleApi||settingsBusy)return;
  const fields=$$('#server,#model,#model-list,#api-key,[data-action=save],[data-action=test],[data-action=clear-settings],[data-action=models],[data-action=manual-model],.settings [data-close]');
  const currentModel=selectedModel(), key=$('#api-key').value, base=$('#server').value;
  settingsBusy=true;controls();
  for(const node of fields)node.disabled=true;
  cfgStatus.textContent=kind==='models'?'正在获取模型列表…':kind==='test'?'正在查询模型…':'正在更新本机设置…';
  try{
    if(kind==='save'){
      if(!currentModel)throw new Error('请从列表选择模型，或手动添加。');
      const options=Array.from(modelList.options,x=>x.value).filter(Boolean);
      const ok=await roleApi.saveSettings({base,model:currentModel,key});
      cfgStatus.textContent=ok?'已保存到本机。':'未保存新设置。';
      if(ok){await showSettings();renderModels(options,currentModel);}
    } else if(kind==='models'){
      const models=await roleApi.models({base,key});
      if(models===null){cfgStatus.textContent='已取消获取。';return;}
      const selected=models.includes(currentModel)?currentModel:'';
      renderModels(models,selected);
      if(selected)toggleManualModel(false);
      cfgStatus.textContent=models.length?'已获取 '+models.length+' 个模型。列表不代表支持图片编辑。':'没有可选模型，可手动添加。';
    } else if(kind==='clear-settings'){
      const ok=await roleApi.clearSettings();
      if(ok===false){cfgStatus.textContent='未清除设置。';return;}
      await showSettings();cfgStatus.textContent='已清除本机设置。';
    } else {
      const ok=await roleApi.test();
      cfgStatus.textContent=ok?'已连接，模型查询成功。图片编辑能力需实际生成验证。':'未能完成模型查询。';
    }
  }catch(error){cfgStatus.textContent=errorText(error);}
  finally{
    settingsBusy=false;controls();
    for(const node of fields)node.disabled=false;
    restoreTrigger(trigger);
  }
}
function setDemoVisible(enabled) {
  demo=enabled;
  for (const id of ['motion-preview','demo-framebar','demo-frames']) $('#'+id).hidden=!enabled;
  $('#motion-placeholder').hidden=enabled||Boolean(draft);
  controls();
  if(enabled) showFrame(3,true);
  else {
    stop();
    $('#preview-caption').textContent='待生成';
  }
}
function referenceLoading(text) {
  currentReference=undefined;
  reference.hidden=true;
  reference.removeAttribute('src');
  referencePlaceholder.hidden=false;
  referencePlaceholder.textContent=text;
  referenceStatus.textContent=text;
  retryReference.hidden=true;
  $('[data-action=generate]').disabled=true;
  setDemoVisible(false);
}
function referenceFailed() {
  referenceLoading('没有读到参考图，可以重试或更换角色。');
  retryReference.hidden=false;
}
function selectReference(id) {
  if(!availableRoles.has(id)) return;
  const item=availableRoles.get(id);
  clearDraft();status('');
  wantedRole={id,item};
  referenceLoading('正在读取「'+item.displayName+'」的参考图…');
  void readSelectedReference();
}
async function readSelectedReference() {
  if(readingReference) return;
  readingReference=true;
  try {
    while(wantedRole) {
      const job=wantedRole;
      wantedRole=undefined;
      try {
        const result=await roleApi.reference(job.id);
        if(wantedRole || roleSelect.value!==job.id) continue;
        if(!result || result.id!==job.id || !Number.isInteger(result.width) || !Number.isInteger(result.height) ||
          result.width<1 || result.width>512 || result.height<1 || result.height>512 ||
          typeof result.imageUrl!=='string' || !result.imageUrl.startsWith('data:image/png;base64,')) throw Error('Invalid role reference');
        reference.src=result.imageUrl;
        await reference.decode();
        if(wantedRole || roleSelect.value!==job.id) continue;
        currentReference=job;
        reference.alt=job.item.displayName+'的原始待机参考图';
        reference.hidden=false;
        referencePlaceholder.hidden=true;
        referenceStatus.textContent='原尺寸透明参考图 · '+result.width+' × '+result.height;
        setDemoVisible(job.id==='jingjing');
      } catch {
        if(!wantedRole && roleSelect.value===job.id) referenceFailed();
      }
    }
  } finally { readingReference=false; }
}
async function loadStudioRoles() {
  roleSelect.disabled=true;
  referenceLoading('正在读取本机角色…');
  if(!roleApi) {
    referenceLoading('请从桌宠菜单打开 AI 创作。');
    return;
  }
  try {
    const result=await roleApi.roles();
    if(!Array.isArray(result.roles) || result.roles.length===0) throw Error('No local roles');
    availableRoles.clear();
    const options=[];
    for(const item of result.roles) {
      if(typeof item.id!=='string' || typeof item.displayName!=='string' || availableRoles.has(item.id)) continue;
      availableRoles.set(item.id,item);
      const option=document.createElement('option');
      option.value=item.id;
      option.textContent=item.displayName+(item.selected?'（当前桌宠）':'');
      options.push(option);
    }
    if(!options.length) throw Error('No valid roles');
    roleSelect.replaceChildren(...options);
    roleSelect.value=availableRoles.has(result.initialRoleId) ? result.initialRoleId : options[0].value;
    roleSelect.disabled=false;
    selectReference(roleSelect.value);
  } catch {
    referenceLoading('角色列表未能加载。');
    retryReference.hidden=false;
  }
}
roleSelect.addEventListener('change',()=>selectReference(roleSelect.value));

const notice=(msg)=>{
  const el=$('#notice');el.textContent=msg;el.hidden=false;clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{el.hidden=true;},3200);
};
function view(key, setFocus=true){
  if(!Object.hasOwn(labels,key))key='v1';
  stop();
  if(key!=='v2')stopBatchPlayback();
  if(key==='settings'&&active!=='settings')from=active;
  active=key;
  $$('[data-view]').forEach(p=>{p.hidden=p.dataset.view!==key;});
  $('#demo-label').textContent=labels[key];window.scrollTo(0,0);
  if(key==='settings')void showSettings();else {settingsEpoch++;$('#api-key').value='';}
  if(setFocus)$('[data-view="'+key+'"] h2')?.focus({preventScroll:true});
}
$$('h2').forEach(node=>node.tabIndex=-1);
function showFrame(index, commit=false){
  display=index;
  $('#motion-preview').style.setProperty('--frame-x',((index-1)*100/7)+'%');
  if(draft && draftImage){
    if(index<1||index>draft.frames)return;
    const ctx=$('#generated-motion').getContext('2d');
    ctx.clearRect(0,0,draft.width,draft.height);
    ctx.drawImage(draftImage,(index-1)*draft.width,0,draft.width,draft.height,0,0,draft.width,draft.height);
    $('#preview-caption').textContent='生成结果 · 第 '+index+' 帧';
  } else if(demo) $('#preview-caption').textContent='婧婧示例 · 第 '+index+' 帧';
  if(commit){
    selected=index;
    $$(draft?'#generated-frames [data-frame]':'#demo-frames [data-frame]').forEach(btn=>{
      const yes=Number(btn.dataset.frame)===index;
      const label=btn.querySelector('small');
      if(label){
        label.dataset.caption ||= label.textContent === '当前选中' ? '举手示意' : label.textContent;
        label.textContent=yes ? '当前选中' : label.dataset.caption;
      }
      btn.classList.toggle('active',yes);
      btn.setAttribute('aria-pressed',String(yes));
    });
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
  if(!demo&&!draft) return;
  if(playTimer){stop();return;}
  const btn=$('[data-action=play]');
  btn.setAttribute('aria-pressed','true');btn.lastChild.textContent='暂停';showFrame(1);
  const ms=Math.min(1000,Math.max(40,Number($('#frame-delay').value)||130));
  playTimer=setInterval(()=>showFrame(display%(draft?.frames||8)+1),draft?.frameMs||ms);
}
function currentBatch(){return roleBatch?.candidateId===pickedCharacter?.id?roleBatch:undefined;}
function stopBatchPlayback(){
  clearTimeout(batchTimer);batchPlaying=false;
  action('batch-play').textContent='播放';
  action('batch-play').setAttribute('aria-pressed','false');
}
function drawBatchFrame(index){
  if(!batchPreview||!batchImage)return;
  const canvas=$('#role-batch-canvas'),ctx=canvas.getContext('2d');
  const {width,height,frames}=batchPreview;
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(batchImage,frames[index]*width,0,width,height,0,0,width,height);
}
function playBatch(){
  if(!batchPreview||!batchImage)return;
  if(batchPlaying){stopBatchPlayback();return;}
  batchPlaying=true;
  action('batch-play').textContent='暂停';
  action('batch-play').setAttribute('aria-pressed','true');
  const motion=batchPreview;
  let index=0;
  function tick(){
    if(!batchPlaying||batchPreview!==motion)return;
    drawBatchFrame(index);
    const delay=Array.isArray(motion.delayMs)?motion.delayMs[index]:motion.delayMs;
    batchTimer=setTimeout(()=>{
      index++;
      if(index>=motion.frames.length){if(!motion.loop){stopBatchPlayback();return;}index=0;}
      tick();
    },delay);
  }
  tick();
}
function renderRoleBatch(){
  const batch=currentBatch(), section=$('#role-batch');
  section.hidden=!batch;
  if(!batch){$('#role-batch-detail').hidden=true;return;}
  const done=batch.actions.filter(item=>item.hasPreview).length;
  $('#role-batch-progress').value=done;
  const running=batch.actions.find(item=>item.status==='running');
  $('#role-batch-count').textContent=done+' / 18'+(running?' · 正在生成 '+running.label:'');
  const list=$('#role-batch-list');
  const statuses={pending:'待生成',running:'生成中',done:'已完成',failed:'失败'};
  if(list.dataset.batch!==batch.id){
    list.dataset.batch=batch.id;list.replaceChildren();
    for(const item of batch.actions){
      const button=document.createElement('button');
      button.type='button';button.className='role-batch-item';button.dataset.batchKey=item.key;
      const title=document.createElement('span'),state=document.createElement('small');
      title.textContent=item.label;button.append(title,state);list.append(button);
    }
  }
  for(const [index,item] of batch.actions.entries()){
    const button=list.children[index];
    button.dataset.state=item.status;
    button.lastElementChild.textContent=statuses[item.status];
    button.setAttribute('aria-pressed',String(item.key===selectedBatchAction));
  }
  const selected=batch.actions.find(item=>item.key===selectedBatchAction);
  $('#role-batch-detail').hidden=!selected;
  if(selected){
    $('#role-batch-action-title').textContent=selected.label;
    $('#role-batch-action-error').textContent=selected.error||'';
    action('batch-redo').textContent=selected.hasPreview?'重做此动作':selected.status==='failed'?'重试此动作':'仅生成此动作';
  }
}
async function openBatchAction(key){
  const batch=currentBatch(),item=batch?.actions.find(row=>row.key===key);
  if(!item)return;
  selectedBatchAction=key;
  const epoch=++batchEpoch;
  stopBatchPlayback();batchPreview=batchImage=undefined;
  const empty=$('#role-batch-empty'), canvas=$('#role-batch-canvas');
  empty.hidden=false;empty.textContent=item.hasPreview?'正在读取预览…':'这个动作还没生成';
  canvas.hidden=true;action('batch-play').hidden=true;
  renderRoleBatch();controls();
  if(!item.hasPreview)return;
  try{
    const result=await roleApi.roleBatchPreview(batch.id,key);
    if(!result)throw new Error('预览已失效。');
    const image=new Image();image.src=result.imageUrl;await image.decode();
    if(epoch!==batchEpoch||currentBatch()?.id!==batch.id)return;
    batchImage=image;batchPreview=result;drawBatchFrame(0);
    canvas.hidden=false;empty.hidden=true;action('batch-play').hidden=false;
  }catch(error){if(epoch===batchEpoch)empty.textContent=errorText(error);}
}
roleApi?.onRoleBatchProgress?.(next=>{
  if(roleBatch?.id!==next.id){
    ++batchEpoch;stopBatchPlayback();selectedBatchAction=undefined;batchPreview=batchImage=undefined;
  }
  roleBatch=next;
  if(batchWorking)characterStatus.textContent='';
  renderRoleBatch();controls();
});
async function runRoleBatch(trigger,key){
  if(jobBusy||!pickedCharacter||!roleApi?.generateRoleBatch)return;
  const batch=currentBatch();
  batchWorking=true;setJob(true);
  footerFeedback('character');
  characterStatus.textContent='等待确认生成请求…';
  try{
    const next=await roleApi.generateRoleBatch(pickedCharacter.id,batch?.id,key);
    if(!next){characterStatus.textContent='未开始生成。';return;}
    roleBatch=next;renderRoleBatch();
    const done=next.actions.filter(item=>item.hasPreview).length;
    if(next.cancelled)characterStatus.textContent='已暂停，保留 '+done+' 个动作。';
    else if(next.stopReason)characterStatus.textContent='已暂停生成：'+next.stopReason;
    else characterStatus.textContent=done===18?'18 个动作已完成。请逐项预览，再确认导入角色。':'已完成 '+done+' / 18 个动作。';
    const first=next.actions.find(item=>item.hasPreview);
    const target=key??selectedBatchAction??first?.key;
    if(target)await openBatchAction(target);
  }catch(error){characterStatus.textContent=errorText(error);}
  finally{batchWorking=false;setJob(false);restoreTrigger(trigger);}
}
async function importRoleBatch(trigger){
  const batch=currentBatch();
  if(!batch||batch.imported||jobBusy||!batch.actions.every(item=>item.hasPreview))return;
  setJob(true);
  footerFeedback('character','pending','正在校验并导入…');
  try{
    const result=await roleApi.importRoleBatch(batch.id);
    if(!result){footerFeedback('character','info','已取消导入','这套动作仍保留。');return;}
    roleBatch=result.state;
    footerFeedback('character','success','「'+result.name+'」已导入','可在角色库选择。没有上传或替换当前角色。');
    renderRoleBatch();
    void loadStudioRoles();
  }catch(error){footerFeedback('character','error','导入失败',errorText(error));}
  finally{setJob(false);restoreTrigger(trigger);}
}
function chooseCharacter(id){
  const before=pickedCharacter?.id;
  pickedCharacter=characterChoices.find(item=>item.id===id);
  footerFeedback('character');
  const preview=$('#character-preview'), caption=$('#role-preview-caption');
  preview.hidden=caption.hidden=!pickedCharacter;
  $('#character-empty').hidden=Boolean(pickedCharacter);
  if(pickedCharacter){
    preview.src=pickedCharacter.imageUrl;
    caption.textContent='候选 '+pickedCharacter.number+' · '+pickedCharacter.name;
  }
  for(const button of $$('[data-candidate]')){
    const on=button.dataset.candidate===id;
    button.classList.toggle('active',on);button.setAttribute('aria-pressed',String(on));
  }
  if(before!==id){++batchEpoch;stopBatchPlayback();selectedBatchAction=undefined;batchPreview=batchImage=undefined;}
  renderRoleBatch();controls();
}
function updateCharacterChoices(){
  const grid=$('#character-candidates');grid.replaceChildren();
  for(const item of characterChoices){
    const button=document.createElement('button');button.type='button';button.className='frame';button.dataset.candidate=item.id;
    const image=new Image();image.src=item.imageUrl;image.alt='';
    const label=document.createElement('span');label.textContent='候选 '+item.number;
    button.append(image,label);grid.append(button);
  }
  grid.hidden=!characterChoices.length;
}
async function pickCharacter(trigger){
  if(!roleApi||jobBusy)return;
  setJob(true);
  try{
    const ref=await roleApi.pickCharacterReference();
    if(!ref)return;
    characterReference=ref;
    const image=$('#character-reference-image');image.src=ref.imageUrl;image.hidden=false;
    characterStatus.textContent='已选参考图。点生成并确认后才会发送。';
  }catch(error){characterStatus.textContent=errorText(error);}
  finally{setJob(false);restoreTrigger(trigger);}
}
async function generateCharacter(trigger){
  if(!roleApi||jobBusy)return;
  const useReference=characterMode==='photo', name=$('#role-name').value.trim(), description=$('#character-description').value.trim();
  if(!name||[...name].length>30||(!description&&!useReference)){
    characterStatus.textContent='请填写角色名称；文字模式还需要角色描述。';return;
  }
  if(useReference&&!characterReference){characterStatus.textContent='请先选择参考图。';return;}
  generationTarget='character';characterGenerating=true;setJob(true);
  characterStatus.textContent='确认后开始生成候选…';
  try{
    const result=await roleApi.generateCharacter({name,description,useReference},useReference?characterReference.id:undefined);
    if(!result){characterStatus.textContent='没有生成新候选。';return;}
    characterChoices=[...characterChoices,{...result,number:++characterNumber}].slice(-3);
    updateCharacterChoices();chooseCharacter(result.id);
    characterStatus.textContent='候选已生成。选定后可保存透明定稿。';
  }catch(error){characterStatus.textContent=errorText(error);}
  finally{showGeneration('character',false);generationTarget=undefined;characterGenerating=false;setJob(false);restoreTrigger(trigger);}
}
async function loadFinalCharacter(trigger){
  if(jobBusy||!roleApi?.loadFinalCharacter)return;
  const name=$('#role-name').value.trim();
  if(!name||name.length>30){characterStatus.textContent='请先填写角色名称。';$('#role-name').focus();return;}
  setJob(true);
  try{
    const result=await roleApi.loadFinalCharacter(name);
    if(!result)return;
    characterChoices=[...characterChoices,{...result,number:++characterNumber}].slice(-3);
    updateCharacterChoices();chooseCharacter(result.id);
    characterStatus.textContent='定稿已打开，生成动作时会直接使用这张图。';
  }catch(error){characterStatus.textContent=errorText(error);}
  finally{setJob(false);restoreTrigger(trigger);}
}
async function saveCharacter(trigger){
  if(!pickedCharacter||jobBusy||!roleApi)return;
  setJob(true);characterStatus.textContent='';
  footerFeedback('character','pending','正在保存定稿…');
  try{
    const ok=await roleApi.exportCharacter(pickedCharacter.id);
    if(ok)footerFeedback('character','success','定稿已保存','透明 PNG，还不是可导入的角色包。');
    else footerFeedback('character','info','已取消保存','候选仍保留。');
  }catch(error){footerFeedback('character','error','保存失败',errorText(error));}
  finally{setJob(false);restoreTrigger(trigger);}
}
document.addEventListener('click', event=>{
  const button=event.target.closest('button');if(!button)return;
  const d=button.dataset;
  if(d.nav){view(d.nav);return;}
  if(Object.hasOwn(d,'close')){if(active==='settings')view(from);else window.close();return;}
  if(d.frame){if(!jobBusy&&(demo||draft)){stop();showFrame(Number(d.frame),true);}return;}
  if(d.theme){$('#comparison').toggleAttribute('data-dark',d.theme==='dark');$$('[data-theme]').forEach(el=>{const on=el===button;el.classList.toggle('chosen',on);el.setAttribute('aria-pressed',String(on));});return;}
  if(d.candidate){chooseCharacter(d.candidate);return;}
  if(d.batchKey){void openBatchAction(d.batchKey);return;}
  if(d.roleInput){
    $$('[data-role-input]').forEach(el=>{const on=el===button;el.classList.toggle('chosen',on);el.setAttribute('aria-pressed',String(on));});
    characterMode=d.roleInput;
    $('#character-reference').hidden=characterMode!=='photo';
    characterStatus.textContent='';
    return;
  }
  switch(d.action){
    case 'play':play();break;
    case 'reroll':notice('模拟重做第 '+selected+' 帧。没有发送参考图或调用 AI。');break;
    case 'retry-reference': roleSelect.disabled ? void loadStudioRoles() : selectReference(roleSelect.value); break;
    case 'generate':void generate(button);break;
    case 'cancel-ai':void roleApi.cancel().catch(error=>status(errorText(error)));break;
    case 'show-export':void finishDraft(true,button);break;
    case 'import':void finishDraft(false,button);break;
    case 'pick-character':void pickCharacter(button);break;
    case 'load-final':void loadFinalCharacter(button);break;
    case 'recreate':void generateCharacter(button);break;
    case 'cancel-character':void roleApi.cancel().catch(error=>{characterStatus.textContent=errorText(error);});break;
    case 'role-next':void saveCharacter(button);break;
    case 'batch-start':void runRoleBatch(button);break;
    case 'batch-redo':if(selectedBatchAction)void runRoleBatch(button,selectedBatchAction);break;
    case 'batch-cancel':void roleApi.cancel().catch(error=>{characterStatus.textContent=errorText(error);});break;
    case 'batch-play':playBatch();break;
    case 'batch-import':void importRoleBatch(button);break;
    case 'manual-model':{
      const open=manualModel.hidden, previous=selectedModel();toggleManualModel(open);
      if(open){$('#model').value=previous;$('#model').focus();}break;
    }
    case 'models':case 'test':case 'save':case 'clear-settings':void settingsAction(d.action,button);break;
  }
});
controls();void loadStudioRoles();
})();
