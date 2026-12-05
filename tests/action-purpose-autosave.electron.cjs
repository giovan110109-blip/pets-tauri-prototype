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
  win=new BrowserWindow({show:false,webPreferences:{contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(file)
  await win.webContents.executeJavaScript(`
    globalThis.calls=[]
    globalThis.fail=''
    globalThis.feedbackCalls=[]
    globalThis.petFeedback={toast:(...x)=>feedbackCalls.push(x),confirming:()=>false}
    globalThis.petActions={
      onLocalChanged(){},
      musicSetting:async ()=>null,
      saveMusicAction:async (role,id,enabled)=>{
        calls.push(['music',role,id,enabled])
        if(fail==='music') throw Error('磁盘暂不可写')
        return enabled?id:null
      },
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
    selectedExtra={id:'item',name:'抱花',frameCount:4,publicAssetId:'a'.repeat(24)}
    reminders.configuration={active:true,local:[],preferences:{ok:true,data:{items:[],defaults:[{id:'motion-water',label:'喝水'}],revision:1}}}
    await reminders.loadAssembly(); renderAssembly();reminders.renderFriendSettings(true)
    reminders.draft[0].label='手动编辑草稿'
    reminders.dirty=true
    const timer=document.querySelector('#assembly-timer'), friends=document.querySelector('#assembly-friends')
    async function toggle(control){
      control.click()
      for(let i=0;i<50 && locked;i++)await new Promise(r=>setTimeout(r,10))
    }
    await toggle(timer)
    const independentTimer=timer.checked&&!friends.checked
    const unrelatedUses=document.querySelector("#purpose-random").textContent==="可用" && document.querySelector("#purpose-photo").textContent==="可用" && !friends.checked
    await toggle(friends)
    const independentFriend=timer.checked&&friends.checked
    const friendAllowed=document.querySelector("#purpose-friend").textContent==="" && friends.checked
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
    const first=selectedExtra
    const music=document.querySelector('#assembly-music')
    await toggle(music)
    const musicOn=music.checked&&!timer.checked&&!friends.checked
    selectedExtra={id:'private',name:'本机动作',frameCount:4}
    renderAssembly()
    const privateMusicAvailable=!music.checked&&!music.disabled
    await toggle(music)
    const privateMusicOn=music.checked
    selectedExtra=first
    renderAssembly()
    const exclusive=!music.checked
    selectedExtra={id:'private',name:'本机动作',frameCount:4}
    renderAssembly()
    fail='music'
    await toggle(music)
    const revertedMusic=music.checked&&document.querySelector('#assembly-note').textContent.includes('没有保存')
    fail=''
    await toggle(music)
    const musicOff=!music.checked
    renderAssembly()
    const privateDisabled=friends.disabled && document.querySelector("#purpose-friend").textContent==="未公开"
    selectedExtra=undefined
    selectedAction={id:'enjoyMusic',group:'interaction',motion:{frames:[0,1]}}
    renderAssembly()
    const builtInOptIn=!music.disabled&&!music.checked&&!document.querySelector('#purpose-music-row').hidden
    await toggle(music)
    const builtInChecked=music.checked
    selectedAction={id:'runRight',group:'interaction'}
    renderAssembly()
    const runOnly=document.querySelector("#purpose-random").textContent==="系统专用" &&
      document.querySelector("#purpose-photo").textContent==="可用" &&
      document.querySelector("#purpose-friend").textContent==="非提醒动作"
    return {builtInOptIn,builtInChecked,musicOn,privateMusicAvailable,privateMusicOn,exclusive,revertedMusic,musicOff,unrelatedUses,friendAllowed,runOnly,noSave:!document.querySelector('#assembly-save'), noDialog:!document.querySelector('#assembly'), quiet:feedbackCalls.length===0,independentTimer,independentFriend,draftKept,
      revertedFriend,revertedTimer,unchecked,privateDisabled,calls,lastRev:reminders.configuration.preferences.data.revision}
  }catch(error){return {error:error.stack}}})()`)
  assert.equal(result.error,undefined)
  assert.equal(result.noSave,true)
  assert.equal(result.noDialog,true)
  assert.equal(result.quiet,true)
  assert.equal(result.calls[4][3],null)
  for (const property of ['builtInOptIn','builtInChecked','musicOn','privateMusicAvailable','privateMusicOn','exclusive','revertedMusic','musicOff','unrelatedUses','friendAllowed','runOnly','independentTimer','independentFriend','draftKept','revertedFriend','revertedTimer','unchecked','privateDisabled']) assert.equal(result[property],true,property)
  assert.deepEqual(result.calls.map(([kind])=>kind),['timer','friend','friend','timer','timer','friend','music','music','music','music','music'])
  assert.deepEqual(result.calls[1][2],[{id:'motion-water'},{id:'public-action-'+'a'.repeat(24)}])
  assert.equal(result.calls[5][2][1].hidden,true)
  assert.equal(result.lastRev,3)
  console.log('Verified three independent auto-save controls, rollback and unavailable friend permission')
  win.destroy();app.exit(0)
}).catch(e=>{console.error(e);win?.destroy();app.exit(1)})
