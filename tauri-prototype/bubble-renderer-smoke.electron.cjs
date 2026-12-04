const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const {join} = require('node:path')
const tmp = fs.mkdtempSync(join(os.tmpdir(),'pets-bubble-'))
app.setPath('userData',tmp)
const preload=join(tmp,'bridge.js')
fs.writeFileSync(preload,`
  window.calls=[]
  window.__TAURI__={
    event:{listen:async (name,callback)=>window.receive=payload=>callback({payload})},
    core:{invoke:async (name,args)=>{
      window.calls.push([name,args])
      if(name==='bubble_confirm')return {ok:false,message:'可以重试'}
      if(args.action==='current')return {key:4,title:'好友',body:'记得喝水',confirmId:'a'.repeat(24)}
    }}
  }
`)
app.whenReady().then(async()=>{
  const dist=file=>join(__dirname,'dist/ui',file)
  const src=file=>join(__dirname,'../ui',file)
  for(const file of ['bubble.js','bubble.css','theme.css','feedback.css']){
    assert.deepEqual(fs.readFileSync(src(file)),fs.readFileSync(dist(file)))
  }
  const baseline=fs.readFileSync(src('bubble.html'),'utf8').replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/,'')
  assert.equal(fs.readFileSync(dist('bubble.html'),'utf8').replace('  <script src="bubble-bridge.js" defer></script>\n',''),baseline)
  const win=new BrowserWindow({width:290,height:240,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(dist('bubble.html'))
  const states=await win.webContents.executeJavaScript(`
    (async()=>{
      const text=id=>document.getElementById(id).textContent
      const confirm=document.getElementById('confirm-reminder')
      const before={title:text('title'),body:text('body'),hidden:confirm.hidden}
      confirm.click()
      await new Promise(resolve=>setTimeout(resolve,20))
      const error=text('receipt-status')
      window.receive({key:5,title:'同一个好友',body:'敲敲你'})
      window.receive({key:4,title:'旧提醒',body:'不应覆盖'})
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
      return {before,error,current:text('title'),hidden:confirm.hidden,calls:window.calls}
    })()
  `)
  assert.deepEqual(states.before,{title:'好友',body:'记得喝水',hidden:false})
  assert.equal(states.error,'可以重试')
  assert.equal(states.current,'同一个好友')
  assert.equal(states.hidden,true)
  assert.deepEqual(states.calls.find(([name])=>name==='bubble_confirm')[1],{id:'a'.repeat(24),key:4})
  assert.ok(states.calls.some(([name,args])=>name==='bubble_control'&&args.action==='dismiss'&&args.key===5))
  console.log('PASS: original reminder layout, explicit receipt, retry, stale event ignored, knock without receipt')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
