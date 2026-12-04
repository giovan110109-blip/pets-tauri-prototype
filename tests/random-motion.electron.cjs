const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const root=path.join(__dirname,'..')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pets-random-render-'))
app.setPath('userData',dir)
let win
app.whenReady().then(async()=>{
  // Load the shipped renderer and real assets, but use an isolated bridge.
  const ui=path.join(dir,'ui')
  fs.mkdirSync(ui)
  fs.symlinkSync(path.join(root,'assets'),path.join(dir,'assets'),'dir')
  const html=fs.readFileSync(path.join(root,'ui','pet.html'),'utf8')
    .replace(/<script\b[^>]*\bsrc="(?:pet-motion-data|pet)\.js"[^>]*><\/script>/g,'')
  fs.writeFileSync(path.join(ui,'pet.html'),html)
  win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}})
  await win.loadFile(path.join(ui,'pet.html'))
  const data='data:image/webp;base64,'+fs.readFileSync(path.join(root,'assets','reaction-sprites.webp')).toString('base64')
  await win.webContents.executeJavaScript(`
    globalThis.cb = {}; globalThis.loads = []
    const id='public:'+'a'.repeat(24)
    globalThis.pet={
      checkRole(cbfn){cb.role=cbfn},reportRoleCheck(_,ok){window.roleReady=ok},
      onVisibility(cbfn){cb.visibility=cbfn},onMotion(cbfn){cb.motion=cbfn},
      onTyping(cbfn){cb.typing=cbfn},onChatUnread(){},
      idleActionIds:async()=>[id],idleAction:async(role)=>{loads.push(role);return {id,roleId:role,imageUrl:${JSON.stringify(data)},frameWidth:192,frameHeight:208,frameCount:3,frameMs:90}},
      drag(phase){if(phase==='end')cb.motion('gesture')},incomingActionReady(){}
    }
    Math.random=()=>.999
    void 0
  `)
  for(const f of ['pet-motion-data.js','pet.js']) await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'ui',f),'utf8') + '\n;void 0;')
  const visual=JSON.parse(fs.readFileSync(path.join(root,'assets','roles','jingjing','pet.json'),'utf8'))
  const result=await win.webContents.executeJavaScript(`(async()=>{
    await cb.role('activate',${JSON.stringify(visual)},true)
    if(!window.roleReady) throw Error('role assets did not render')
    cb.visibility(true)
    const sprite=document.querySelector('#sprite')
    const click=()=>{
      sprite.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:1}))
      sprite.dispatchEvent(new PointerEvent('pointerup',{button:0,pointerId:1}))
    }
    sprite.setPointerCapture=()=>{}
    click()
    for(let n=0;n<80 && currentMotion!=='local-action';n++)await new Promise(r=>setTimeout(r,10))
    const playing=currentMotion
    const first=sprite.toDataURL()
    await new Promise(r=>setTimeout(r,110))
    const changed=first!==sprite.toDataURL()
    await new Promise(r=>setTimeout(r,240))
    cb.typing(true)
    click()
    await new Promise(r=>setTimeout(r,20))
    return {playing,changed,currentMotion,loads}
  })()`)
  assert.deepEqual(result,{playing:'local-action',changed:true,currentMotion:'typing',loads:['jingjing']})
  console.log('Verified real Electron canvas click plays cached public expression and preserves typing')
  win.destroy();app.exit(0)
}).catch(e=>{console.error(e);win?.destroy();app.exit(1)})
