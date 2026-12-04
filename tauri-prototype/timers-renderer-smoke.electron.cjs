const {app,BrowserWindow}=require('electron')
const fs=require('node:fs')
const os=require('node:os')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const tmp=fs.mkdtempSync(join(os.tmpdir(),'pets-timers-'))
app.setPath('userData',tmp)
const preload=join(tmp,'bridge.cjs')
fs.writeFileSync(preload,`
window.calls=[]
window.__TAURI__={core:{invoke:async(name,args)=>{
  window.calls.push([name,args])
  if(args.action==='list')return {ok:true,rules:[{id:'morning',enabled:true,title:'早上好',body:'开始',motion:'wave',schedule:{kind:'fixed',days:[1],times:['09:30']}}],limit:27,motions:['wave'],actions:[]}
  if(args.action==='save')return {ok:true,rules:args.rules}
}}}
`)
app.whenReady().then(async()=>{
 const file=x=>join(__dirname,'dist/ui',x)
 for(const name of ['personal-reminders.js','personal-reminders.css']){
   assert.deepEqual(fs.readFileSync(file(name)),fs.readFileSync(join(__dirname,'../ui',name)))
 }
 const win=new BrowserWindow({width:398,height:500,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
 await win.loadFile(file('personal-reminders.html'))
 const state=await win.webContents.executeJavaScript(`
  (async()=>{
    const wait=async f=>{for(let i=0;i<50;i++){if(f())return;await new Promise(r=>setTimeout(r,20))}throw Error(document.body.innerText)}
    await wait(()=>document.querySelector('#rules h2'))
    document.querySelector('#rules .rule-controls button').click()
    await wait(()=>document.querySelector('#rules .rule-controls button').textContent==='启用')
    document.querySelector('#add').click()
    const select=document.querySelector('#kind')
    select.value='interval';select.dispatchEvent(new Event('change'))
    const row=window.calls.find(([name,args])=>name==='timers_control'&&args.action==='save')[1].rules[0]
    return {title:document.querySelector('#rules h2').textContent,enabled:row.enabled,
      schedule:row.schedule.kind,interval:!document.querySelector('#interval-fields').hidden}
  })()
 `)
 assert.deepEqual(state,{title:'早上好',enabled:false,schedule:'fixed',interval:true})
 console.log('PASS: reminder list, pause persistence, original interval editor and assets')
 app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
