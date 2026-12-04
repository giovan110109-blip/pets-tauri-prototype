const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const root=path.join(__dirname,'..')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pets-action-purpose-'))
app.setPath('userData',tmp)
let win
app.whenReady().then(async()=>{
  const html=fs.readFileSync(path.join(root,'ui','local-actions.html'),'utf8')
    .replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/g,'')
  const file=path.join(tmp,'local-actions.html')
  fs.writeFileSync(file,html)
  win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}})
  await win.loadFile(file)
  await win.webContents.executeJavaScript(`
    globalThis.calls=[]
    globalThis.fail=''
    globalThis.petActions={
      onLocalChanged(){},
      saveLocalAssembly:async (role,id,enabled)=>{
        calls.push(['timer',role,id,enabled])
        if(fail==='timer') throw Error('磁盘暂不可写')
        return enabled===null?[]:[{id,forTimer:enabled}]
      },
      saveFriendSettings:async (role,items,rev)=>{
        calls.push(['friend',role,items.map(x=>({...x})),rev])
        if(fail==='friends') return {ok:false,message:'设置已变化'}
        return {ok:true,data:{items,defaults:[{id:'motion-water',label:'喝水'}],revision:rev+1}}
      }
    }
    void 0
  `)
  for (const module of ['local-actions-preview.js','local-actions-community.js','local-actions-reminders.js']) {
    await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'ui',module),'utf8'))
  }
  const script=fs.readFileSync(path.join(root,'ui','local-actions.js'),'utf8').replace(/void init\(\)\s*$/,'')
  await win.webContents.executeJavaScript(script+'\n;void 0;')
  const result=await win.webContents.executeJavaScript(`(async()=>{try{
    role={id:'jingjing'}
    selectedExtra={id:'item',name:'抱花',publicAssetId:'a'.repeat(24)}
    reminders.configuration={active:true,local:[],preferences:{ok:true,data:{items:[],defaults:[{id:'motion-water',label:'喝水'}],revision:1}}}
    renderAssembly();reminders.renderFriendSettings(true)
    reminders.draft[0].label='手动编辑草稿'
    reminders.dirty=true
    const timer=document.querySelector('#assembly-timer'), friends=document.querySelector('#assembly-friends')
    async function toggle(control){
      control.click()
      for(let i=0;i<50 && locked;i++)await new Promise(r=>setTimeout(r,10))
    }
    await toggle(timer)
    const independentTimer=timer.checked&&!friends.checked
    const unrelatedUses=document.querySelector("#purpose-random").textContent==="可随机播放" && document.querySelector("#purpose-photo").textContent==="合照可用" && document.querySelector("#purpose-friend").textContent==="未开启"
    await toggle(friends)
    const independentFriend=timer.checked&&friends.checked
    const friendAllowed=document.querySelector("#purpose-friend").textContent==="可由好友触发"
    const draftKept=reminders.dirty&&reminders.draft[0].label==='手动编辑草稿'
    fail='friends'
    await toggle(friends)
    const revertedFriend=friends.checked&&document.querySelector('#assembly-note').textContent.includes('没有保存')
    fail='timer'
    await toggle(timer)
    const revertedTimer=timer.checked&&document.querySelector('#assembly-note').textContent.includes('没有保存')
    fail=''
    await toggle(timer);await toggle(friends)
    const unchecked=!timer.checked&&!friends.checked
    selectedExtra={id:'private',name:'本机动作'}
    renderAssembly()
    const privateDisabled=friends.disabled && document.querySelector("#purpose-friend").textContent.includes("不可触发")
    selectedExtra=undefined; selectedAction={id:'runRight',group:'interaction'}
    renderAssembly()
    const runOnly=document.querySelector("#purpose-random").textContent==="系统专用" &&
      document.querySelector("#purpose-photo").textContent==="合照可用" &&
      document.querySelector("#purpose-friend").textContent==="非提醒动作"
    return {unrelatedUses,friendAllowed,runOnly,noSave:!document.querySelector('#assembly-save'),independentTimer,independentFriend,draftKept,
      revertedFriend,revertedTimer,unchecked,privateDisabled,calls,lastRev:reminders.configuration.preferences.data.revision}
  }catch(error){return {error:error.stack}}})()`)
  assert.equal(result.error,undefined)
  assert.equal(result.noSave,true)
  for (const property of ['unrelatedUses','friendAllowed','runOnly','independentTimer','independentFriend','draftKept','revertedFriend','revertedTimer','unchecked','privateDisabled']) assert.equal(result[property],true,property)
  assert.deepEqual(result.calls.map(([kind])=>kind),['timer','friend','friend','timer','timer','friend'])
  assert.deepEqual(result.calls[1][2],[{id:'motion-water'},{id:'public-action-'+'a'.repeat(24)}])
  assert.equal(result.calls[5][2][1].hidden,true)
  assert.equal(result.lastRev,3)
  console.log('Verified two independent auto-save toggles, rollback and unavailable friend permission')
  win.destroy();app.exit(0)
}).catch(e=>{console.error(e);win?.destroy();app.exit(1)})
