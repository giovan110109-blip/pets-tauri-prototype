const {app,BrowserWindow}=require('electron')
const fs=require('node:fs')
const os=require('node:os')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const tmp=fs.mkdtempSync(join(os.tmpdir(),'pets-mcp-ui-'))
app.setPath('userData',tmp)
const preload=join(tmp,'bridge.cjs')
fs.writeFileSync(preload,`
window.calls=[]
window.__TAURI__={
 core:{invoke:async (name,args)=>{
  window.calls.push([name,args])
  if (args.action==='get')return {enabled:false,status:'off',shell:'终端'}
  if (args.action==='set')return {enabled:args.enabled,status:args.enabled?'ready':'off',shell:'终端'}
  if (args.action==='connect')return 'conflict'
 }},
 event:{listen:async()=>{}}
}
`)
app.whenReady().then(async()=>{
 const file=x=>join(__dirname,'dist/ui',x)
 for(const name of ['mcp-settings.js','mcp-settings.css']){
   assert.deepEqual(fs.readFileSync(file(name)),fs.readFileSync(join(__dirname,'../ui',name)))
 }
 const win=new BrowserWindow({width:398,height:265,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
 await win.loadFile(file('mcp-settings.html'))
 const states=await win.webContents.executeJavaScript(`
  (async()=>{
    const el=id=>document.getElementById(id)
    const until=async fn=>{for(let n=0;n<40;n++){if(fn())return;await new Promise(r=>setTimeout(r,25))}throw Error(document.body.innerText)}
    await until(()=>!el('enabled').disabled)
    const initiallyOff=!el('enabled').checked&&el('setup').hidden
    el('enabled').click()
    await until(()=>el('service').dataset.status==='ready'&&!el('setup').hidden)
    el('connect').click()
    await until(()=>el('feedback').textContent.includes('未覆盖'))
    return { initiallyOff, calls:window.calls.map(([,args])=>args.action), feedback:el('feedback').textContent }
  })()
 `)
 assert.equal(states.initiallyOff,true)
 assert.deepEqual(states.calls,['get','set','connect'])
 assert.match(states.feedback,/未覆盖/)
 console.log('PASS: original MCP settings, initial off, explicit enable and no-overwrite feedback')
 app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
