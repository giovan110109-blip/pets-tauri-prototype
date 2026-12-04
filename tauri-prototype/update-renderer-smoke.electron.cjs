const {app,BrowserWindow}=require('electron')
const fs=require('node:fs')
const os=require('node:os')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const tmp=fs.mkdtempSync(join(os.tmpdir(),'pets-update-ui-'))
app.setPath('userData',tmp)
const preload=join(tmp,'bridge.cjs')
fs.writeFileSync(preload,`
window.calls=[]
window.__TAURI__={core:{invoke:async(name,args)=>{
  window.calls.push([name,args])
  if(!args)return {id:1,prompt:{type:'question',title:'实验版更新',message:'你可以下载',notes:'保留原样式'}}
}},event:{listen:async(_,fn)=>window.notify=payload=>fn({payload})}}
`)
app.whenReady().then(async()=>{
  const file=x=>join(__dirname,'dist/ui',x)
  for(const name of ['update-prompt.js','update-prompt.css']){
    assert.deepEqual(fs.readFileSync(file(name)),fs.readFileSync(join(__dirname,'../ui',name)))
  }
  const win=new BrowserWindow({width:382,height:326,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(file('update-prompt.html'))
  const result=await win.webContents.executeJavaScript(`
    (async()=>{
      const node=id=>document.getElementById(id)
      for(let n=0;n<40&&!node('notes').textContent;n++)await new Promise(r=>setTimeout(r,25))
      const ready={button:node('download').hidden,notes:node('notes').textContent,focus:document.activeElement.id}
      node('download').click()
      window.notify({id:2,prompt:{type:'info',title:'正在下载更新',message:'54%'}})
      window.notify({id:1,prompt:{type:'question',title:'旧内容',message:'不要覆盖'}})
      const during={text:node('message').textContent,button:node('download').hidden}
      node('close').click()
      return {ready,during,args:window.calls.slice(1).map(([,args])=>args)}
    })()
  `)
  assert.deepEqual(result.ready,{button:false,notes:'保留原样式',focus:'later'})
  assert.deepEqual(result.during,{text:'54%',button:true})
  assert.deepEqual(result.args,[{id:1,choice:true},{id:2,choice:false}])
  console.log('PASS: original update window, focus on later, explicit download choice, progress and cancel')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
