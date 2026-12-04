const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const os=require('node:os')
const tmp=fs.mkdtempSync(join(os.tmpdir(),'pets-tauri-actions-'))
app.setPath('userData',tmp)
const preload=join(tmp,'preload.js')
fs.writeFileSync(preload,`
  const states = { installed:false }
  const cached={id:'local',roleId:'chibi-glasses',publicAssetId:'a'.repeat(24),name:'测试公开动作',frameWidth:192,frameHeight:208,
    frameCount:4,frameMs:90,cacheBytes:4096,cacheDownloaded:true}
  window.calls=[]
  window.__TAURI__={ event:{listen:async()=>{}},core:{invoke:async(name,args)=>{
    window.calls.push([name,args])
    if (name==='actions_roles') return [{id:'chibi-glasses',displayName:'阿强'}]
    if (name==='actions_role') return {id:'chibi-glasses',displayName:'阿强'}
    if (name==='actions_list') return states.installed?[cached]:[]
    if (name==='actions_public') return {items:[{...cached,id:'a'.repeat(24),compatible:true,
      cacheState:states.installed?'offline':'missing',cachedId:states.installed?'local':undefined,cacheRemovable:states.installed}]}
    if (name==='stage_action') {
      const canvas=document.createElement('canvas')
      canvas.width=384;canvas.height=208;canvas.getContext('2d').fillRect(10,10,20,20)
      return {draftId:'draft',roleId:'chibi-glasses',frameWidth:192,frameHeight:208,frameCount:2,frameMs:90,imageUrl:canvas.toDataURL()}
    }
    if (name==='save_action') return {...cached,name:args.name}
    if (name==='install_action') {states.installed=true;return cached}
    if (name==='clear_action') {states.installed=false;return {ok:true}}
    return undefined
  }}}
`)
const wait='(test,label)=>new Promise((resolve,reject)=>{let n=160;const timer=setInterval(()=>{if(test()){clearInterval(timer);resolve()}else if(--n<0){clearInterval(timer);reject(Error("动作库回归等待超时：" + label + "; status=" + document.querySelector("#status")?.textContent + "; bridge=" + window.calls.map(([name])=>name).join(",")))}},25)})'
app.whenReady().then(async()=>{
  const dist=name=>join(__dirname,'dist/ui',name)
  for (const name of ['local-actions.js','local-actions.css','local-actions-preview.js','local-actions-community.js',
    'local-actions-reminders.js','pet-select.css','theme.css']) {
    assert.deepEqual(fs.readFileSync(dist(name)),fs.readFileSync(join(__dirname,'../ui',name)))
  }
  const original=fs.readFileSync(join(__dirname,'../ui/local-actions.html'),'utf8')
    .replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/,'')
  assert.equal(fs.readFileSync(dist('local-actions.html'),'utf8').replace('  <script src="action-library-bridge.js" defer></script>\n',''),original)
  const win=new BrowserWindow({width:430,height:554,useContentSize:true,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(dist('local-actions.html'),{query:{roleId:'chibi-glasses'}})
  const outcome=await win.webContents.executeJavaScript(`
    (async()=>{
      const until=${wait}
      const action=()=>document.querySelector('#community-list .community-asset-card button')
      await until(()=>!document.querySelector('#open-community').disabled && !!document.querySelector('#list button'), '初始化角色和动作')
      const builtins=document.querySelectorAll('#list button').length
      document.querySelector('#open-community').click()
      await until(()=>!!action(), '公开动作列表')
      action().click()
      await until(()=>window.calls.some(([name])=>name==='install_action') && !action().disabled, '下载动作')
      const before=window.calls.filter(([name])=>name==='try_action').length
      action().click()
      await until(()=>window.calls.some(([name])=>name==='try_action'), '已下载动作试播')
      const open=document.querySelector('#community').open
      document.querySelector('#community').close()
      document.querySelector('#pick').click()
      await until(()=>!document.querySelector('#editor').hidden && !document.querySelector('#save').disabled, '导入预览')
      document.querySelector('#name').value='测试动作'
      const submit=()=>document.querySelector('#editor').dispatchEvent(new Event('submit',{cancelable:true}))
      const modal=()=>document.querySelector('wa-dialog[data-temporary]')
      submit()
      await until(()=>modal()?.open, '首次确认框')
      const beforeApprove=window.calls.filter(([name])=>name==='save_action').length
      modal().querySelector('[value="cancel"]').click()
      await until(()=>!modal(), '取消关闭确认框')
      const afterCancel=window.calls.filter(([name])=>name==='save_action').length
      submit()
      await until(()=>modal()?.open, '再次打开确认框')
      modal().querySelector('[data-accept]').click()
      await until(()=>window.calls.some(([name])=>name==='save_action'), '保存动作')
      return {builtins,before,open,calls:window.calls,beforeApprove,afterCancel,
        horizontal:document.documentElement.scrollWidth}
    })()
  `)
  assert.ok(outcome.builtins>=10)
  assert.equal(outcome.before,0)
  assert.equal(outcome.open,true)
  assert.equal(outcome.horizontal,430)
  assert.equal(outcome.beforeApprove,0)
  assert.equal(outcome.afterCancel,0)
  assert.equal(outcome.calls.find(([name])=>name==='save_action')[1].name,'测试动作')
  assert.deepEqual(outcome.calls.find(([name])=>name==='try_action')[1],{roleId:'chibi-glasses',id:'local'})
  console.log('PASS: original action library styles, built-in previews, download and explicit desktop trial remain separate')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
