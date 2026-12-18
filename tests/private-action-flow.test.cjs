const { test }=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs')
const code=fs.readFileSync(require.resolve('../ui/local-actions-private.js'),'utf8')
function fixture(){
  class El{
    constructor(){this.children=[];this.disabled=false;this.value='';this.attrs={};this.isConnected=true;this.focusCount=0}
    setAttribute(key,value){this.attrs[key]=value} focus(){this.focusCount++}
    querySelector(){return this.canvas??=new El()}
    querySelectorAll(){return this.buttons??=[new El(),new El()]}
    getContext(){return {clearRect(){},drawImage(){}}}
    append(...items){this.children.push(...items)}
    replaceChildren(...items){this.children=items}
    showModal(){this.open=true}close(){this.open=false;this.onclose?.()}
  }
  const nodes={},get=id=>nodes[id]??=new El()
  const win={}
  vm.runInNewContext(code,{window:win,document:{getElementById:get,createElement:()=>new El()},
    Option:class{constructor(text,value){this.textContent=text;this.value=value}},
    Image:class{async decode(){this.naturalWidth=8;this.naturalHeight=4}},
    FileReader:class{readAsDataURL(file){this.result='data:image/webp;base64,'+file.hash;this.onload()}},
    performance:{now:()=>0},requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}})
  return {get,win}
}
test('图07：同名批量改名、相同内容不重复写，保存失败只重试失败项',async()=>{
 const {get,win}=fixture(), imported=[], owner='owner';let fail=true;const saved=new Set()
 const api={scope:async()=>owner,privateImport:async(role,user,name,ms,bytes,preview)=>{
   assert.equal(role,'jingjing');assert.equal(user,owner);assert.equal(ms,90)
   if(!preview){imported.push([name,bytes]);if(bytes==='b'&&fail){fail=false;throw Error('busy')}saved.add(bytes)}
   return {state:preview?(saved.has(bytes)?'duplicate':'ready'):'saved',name,frames:2,fingerprint:bytes}
 }}
 await win.petPrivateImport.open(api,{id:'jingjing'},[{value:'jingjing',textContent:'婧婧'}])
 const picker=get('batch-files')
 picker.files=['a','a','b'].map(hash=>({name:'举手.webp',size:10,hash}));await picker.onchange()
 assert.equal(imported.length,0)
 assert.match(get('batch-list').children[1].children[1].textContent,/重复/)
 assert.match(get('batch-list').children[2].children[1].textContent,/举手 2/)
 await get('batch-import').onclick();assert.equal(get('batch-retry').hidden,false)
 await get('batch-retry').onclick()
 assert.deepEqual(imported,[['举手','a'],['举手 2','b'],['举手 2','b']])
 assert.equal(get('batch-retry').hidden,true);assert.equal(get('batch-role').disabled,true)
 assert.equal(get('private-batch').attrs['aria-busy'],'false')
 get('private-batch').querySelectorAll()[0].onclick();assert.equal(get('pick').focusCount,1)
})
test('图07：仅试播或取消不写设置，保存只改勾选变化的场景',async()=>{
 const {get,win}=fixture(),called=[], role={id:'r',name:'角色'}, item={id:'x',name:'挥手',frameCount:2,forIdle:true}
 const api={scope:async()=>'A',incomingSettings:async()=>({text:{source:'local',id:'other'}}),
   load:async()=>({imageUrl:'data:ok',frameWidth:4,frameHeight:4,frameCount:2}),saveFlags:async(...a)=>called.push(a),
   saveIncoming:async(...a)=>called.push(a),saveMusicAction:async(...a)=>called.push(a),saveLocalAssembly:async(...a)=>called.push(a)}
 const open=()=>win.petActionScene.open(api,role,item,async()=>{})
 await open();assert.equal(get('scene-name').textContent,'挥手');assert.equal(get('scene-title').textContent,'角色 · 动作设置')
 assert.equal(get('scene-rows').children.length,6);assert.ok(get('scene-rows').children.every(row=>row.children[1].role==='switch'&&row.children[1].className==='pet-setting-switch'))
 get('scene-favorite').checked=true;get('scene-rows').children[1].children[1].checked=true
 get('scene-preview').onclick();get('action-scene').querySelectorAll()[0].onclick();assert.deepEqual(called,[])
 await open();assert.equal(get('scene-favorite').checked,false)
 get('scene-favorite').checked=true;get('scene-rows').children[1].children[1].checked=true;await get('scene-save').onclick()
 assert.equal(called.length,2);assert.deepEqual(called[0],['r','x','A',true,true])
 assert.deepEqual(JSON.parse(JSON.stringify(called[1])),['r','click',{source:'local',id:'x'},'A'])
})
test('真实点击共用桌宠唯一手势入口：有指派不再随机播放，切角色后忽略旧结果',async()=>{
 const petSource=fs.readFileSync(require.resolve('../ui/pet.js'),'utf8')
 const snip=petSource.slice(petSource.indexOf('window.pet.onMotion('),petSource.indexOf('window.pet.onDragMotion?.'))
 let handler, draws=0, fallbacks=0, release
 const sheet={}
 const ctx=vm.createContext({window:{pet:{onMotion:cb=>handler=cb,incomingAction:()=>{}}},reminderMotions:{},reactionMotions:{},sheet,
   incomingBuiltInSheet:()=>null,RANK:{explicit:1},canStartMotion:()=>true,pressedPointer:undefined,motionEpoch:0,gestures:[],dragMotion:null,tapSerial:0,role:{id:'a'},isTyping:false,isMusicActive:false,isReminderMotion:false,
   canPlayIncomingAction:()=>true,prepareIncomingChoice:()=>new Promise(resolve=>{release=resolve}),tryIncomingChoice:art=>(draws+=art?1:0,!!art),
   playRandomMotion:async()=>{fallbacks++;return true}})
 vm.runInContext(snip,ctx);handler('gesture',false);release({});await new Promise(setImmediate)
 assert.equal(draws,1);assert.equal(fallbacks,0)
 handler('gesture',false);ctx.role={id:'b'};release({});await new Promise(setImmediate)
 assert.equal(draws,1);assert.equal(fallbacks,0)
 handler('gesture',false);release(null);await new Promise(setImmediate)
 assert.equal(fallbacks,1)
})

test('图07：私有子页沿用主题、固定标题和操作区，各自只有一个主动作',()=>{
  const html=fs.readFileSync(require.resolve('../ui/local-actions.html'),'utf8')
  const css=fs.readFileSync(require.resolve('../ui/local-actions.css'),'utf8')
  assert.match(html,/href="settings-controls.css"/)
  for(const id of ['action-scene','private-batch']){
    const page=html.match(new RegExp('<dialog id="'+id+'"[^>]*>[\\s\\S]*?</dialog>'))[0]
    assert.ok(page.includes('class="pet-ui private-settings"'));assert.ok(page.includes('class="pet-titlebar" data-window-titlebar'))
    assert.ok(page.includes('class="pet-titlebar-icon"'));assert.equal((page.match(/data-tone="primary"/g)||[]).length,1)
    assert.ok(page.indexOf('<footer>')>page.indexOf('class="batch-body"'));assert.ok(page.includes('data-dismiss>取消'))
  }
  assert.match(css,/body:has\(\.private-settings\[open\]\) > \.window-card \{ visibility:hidden/)
  assert.match(css,/\.private-settings \.batch-body \{[^}]*min-height:0;[^}]*overflow:auto/)
  assert.match(css,/\.private-settings footer \{[^}]*flex-wrap:wrap/)
})
