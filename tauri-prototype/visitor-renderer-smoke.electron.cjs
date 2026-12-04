const {app,BrowserWindow}=require('electron')
const fs=require('node:fs')
const os=require('node:os')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const tmp=fs.mkdtempSync(join(os.tmpdir(),'pets-visitor-'))
app.setPath('userData',tmp)
const preload=join(tmp,'bridge.cjs')
fs.writeFileSync(preload,`
window.finished=0
window.__TAURI__={core:{invoke:async (name,{action})=>{
  if(action==='done'){window.finished++;return}
  return {id:'a'.repeat(24),roleId:'jingjing',phase:'leave',targetX:223,targetY:220}
}}}
`)
app.whenReady().then(async()=>{
 const file=x=>join(__dirname,'dist/ui',x)
 for(const name of ['pet-visitor.js','pet-visitor.css','pet-social-art.js']){
   assert.deepEqual(fs.readFileSync(file(name)),fs.readFileSync(join(__dirname,'../ui',name)))
 }
 const win=new BrowserWindow({width:440,height:260,show:false,webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
 await win.loadFile(file('pet-visitor.html'))
 const result=await win.webContents.executeJavaScript(`
  (async()=>{
    const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d')
    let opaque=0
    for(let i=0;i<65&&!window.finished;i++){
      await new Promise(resolve=>setTimeout(resolve,35))
      const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data
      let sum=0
      for(let i=3;i<bytes.length;i+=4)if(bytes[i]>50)sum++
      opaque=Math.max(opaque,sum)
    }
    return {opaque,finished:window.finished,area:canvas.width*canvas.height}
  })()
 `)
 assert.ok(result.opaque>100&&result.opaque<result.area)
 assert.equal(result.finished,1)
 console.log('PASS: original visitor canvas draws the Jingjing assets and flower, then dismisses once')
 app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}))
