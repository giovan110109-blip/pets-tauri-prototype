// Isolated Chromium fixture; it does not open the real desktop pet or touch its role library.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {app,BrowserWindow,ipcMain}=require('electron')
const storage=fs.mkdtempSync(path.join(os.tmpdir(),'role-remove-ui-'))
app.setPath('userData',storage)
const root=path.join(__dirname,'..')
const id='public-'+'a'.repeat(32)
let roles=[{id:'xingjiuqi',displayName:'醒酒器',imported:false,selected:false},
  {id:'fixture-in-use',displayName:'正在使用的本地角色',imported:true,selected:true},
  {id:'fixture-private',displayName:'本地素材',imported:true},
  {id,displayName:'公开测试角色',imported:true,publicCache:true}]
let closedPicker=0
const removed=[]
ipcMain.handle('pet:roles-list',()=>roles)
const artDir=path.join(root,'assets','roles','jingjing')
const visual=JSON.parse(fs.readFileSync(path.join(artDir,'pet.json'),'utf8'))
const sheet=visual.motions.idle.sheet
visual.assetUrls={[sheet]:'data:image/webp;base64,'+fs.readFileSync(path.join(artDir,sheet)).toString('base64')}
ipcMain.handle('pet:roles-preview',()=>visual)
ipcMain.handle('pet:roles-cloud-list',()=>({items:[{roleId:id,id:'cloud-id',name:'公开测试角色'}]}))
ipcMain.handle('pet:roles-cloud-thumbnail',()=>null)
ipcMain.on('pet:roles-close',()=>{closedPicker++})
ipcMain.handle('pet:roles-remove-local',(_e,target)=>{
  assert.equal(target,id);removed.push(target);roles=roles.filter(r=>r.id!==target);return {cleanupPending:false}
})
let win
async function waitFor(expr) {
  for(let n=0;n<35;n++){
    if(await win.webContents.executeJavaScript(expr))return
    await new Promise(r=>setTimeout(r,25))
  }
  assert.fail('UI condition did not become true: '+expr)
}
app.whenReady().then(async()=>{
  win=new BrowserWindow({show:false,width:414,height:500,useContentSize:true,webPreferences:{
    sandbox:true,contextIsolation:true,backgroundThrottling:false,preload:path.join(process.argv[2],'preload.js')
  }})
  await win.loadFile(path.join(root,'ui','role-picker.html'))
  const run=(code)=>win.webContents.executeJavaScript(code)
  await waitFor("document.querySelectorAll('.remove-button').length===3 && document.querySelector('[data-install-role]')?.textContent==='已缓存'")
  assert.equal(await run("document.querySelectorAll('.remove-button')[0].disabled"),true)
  assert.equal(await run("document.querySelector('#roles li').querySelector('.remove-button')===null"),true)
  await run("document.querySelectorAll('.remove-button')[1].click();true")
  await waitFor("document.querySelector('#remove-dialog').open && document.querySelector('#remove-note').textContent.includes('原始角色包')")
  await waitFor("document.activeElement.id==='remove-cancel'")
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
  await waitFor("!document.querySelector('#remove-dialog').open && document.activeElement.classList.contains('remove-button')")
  assert.deepEqual(removed,[]);assert.equal(closedPicker,0)
  await run("document.querySelectorAll('.remove-button')[2].click();true")
  await waitFor("document.querySelector('#remove-note').textContent.includes('重新下载')")
  assert.equal(await run("document.querySelector('#remove-dialog').scrollWidth <= document.querySelector('#remove-dialog').clientWidth"),true)
  await run("document.querySelector('#remove-confirm').click();true")
  await waitFor("document.querySelector('[data-install-role]')?.textContent==='下载' && document.querySelector('#status-text').textContent.includes('已从本机移除')")
  assert.deepEqual(removed,[id])
  assert.equal(await run("document.querySelectorAll('.remove-button').length"),2)
  console.log('Role picker Chromium: disabled active role, cancel focus, confirmation and cloud re-download verified.')
  win.destroy();app.exit(0)
}).catch(e=>{ console.error(e);win?.destroy();app.exit(1) }).finally(()=>fs.rmSync(storage,{recursive:true,force:true}))
