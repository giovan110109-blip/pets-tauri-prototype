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
  {id:'fixture-in-use',displayName:'正在使用的本地角色原名不能被裁切',imported:true,selected:true},
  {id:'fixture-private',displayName:'本地素材',imported:true},
  {id,displayName:'公开测试角色',imported:true,publicCache:true,cacheRemovable:true,cacheBytes:2*1024*1024}]
let closedPicker=0
const removed=[], installed=[], selected=[], refs=[]; let cloudReads=0
const downloaded=roles.at(-1)
ipcMain.handle('pet:roles-list',()=>roles)
const artDir=path.join(root,'assets','roles','jingjing')
const visual=JSON.parse(fs.readFileSync(path.join(artDir,'pet.json'),'utf8'))
const sheet=visual.motions.idle.sheet
visual.assetUrls={[sheet]:'data:image/webp;base64,'+fs.readFileSync(path.join(artDir,sheet)).toString('base64')}
ipcMain.handle('pet:roles-preview',()=>visual)
ipcMain.handle('pet:roles-cloud-list',()=>{cloudReads++;return {items:[{roleId:id,id:'cloud-id',name:'公开测试角色',cacheState:roles.some(role=>role.id===id)?'offline':'missing'}]}})
ipcMain.handle('pet:roles-select',(_event,target)=>{selected.push(target);roles=roles.map(role=>({...role,selected:role.id===target}))})
ipcMain.handle('pet:roles-reference-download',(_event,source,target)=>{refs.push([source,target]);return {canceled:true}})
for(let i=0;i<15;i++)roles.push({id:'filler-'+i,displayName:'内置角色 '+i})
ipcMain.handle('pet:roles-cloud-install',(_event,assetId)=>{ assert.equal(assetId,'cloud-id'); installed.push(assetId); roles.push(downloaded); return id })
ipcMain.handle('pet:roles-cloud-thumbnail',()=>null)
ipcMain.on('pet:roles-close',()=>{closedPicker++})
ipcMain.handle('pet:roles-remove-local',(_e,target)=>{
  assert.equal(target,id);removed.push(target);roles=roles.filter(r=>r.id!==target);return {cleanupPending:false}
})
let win
async function waitFor(expr) {
  for(let n=0;n<90;n++){
    if(await win.webContents.executeJavaScript(expr))return
    await new Promise(r=>setTimeout(r,25))
  }
  assert.fail('UI condition did not become true: '+expr)
}
app.whenReady().then(async()=>{
  win=new BrowserWindow({show:false,width:Number(process.env.PETS_ROLE_WIDTH)||414,height:500,useContentSize:true,webPreferences:{
    sandbox:true,contextIsolation:true,backgroundThrottling:false,preload:path.join(process.argv[2],'preload.js')
  }})
  await win.loadFile(path.join(root,'ui','role-picker.html'))
  const run=(code)=>win.webContents.executeJavaScript(code)
  await waitFor("document.querySelector('#focused-caption')?.textContent.includes('当前使用')")
  assert.equal(cloudReads,0,'public catalog should not load until opened')
  await waitFor("document.querySelector('#roles canvas')")
  const names = await run(`(() => {
    const probes = [...document.querySelectorAll('#roles .name'), document.querySelector('#focused-name')]
    return probes.every(node => {
      const box=node.getBoundingClientRect(), r=document.createRange()
      r.selectNodeContents(node)
      return getComputedStyle(node).whiteSpace==='normal' && [...r.getClientRects()].every(rect=>
        rect.top>=box.top-2 && rect.bottom<=box.bottom+2 && rect.left>=box.left-2 && rect.right<=box.right+2)
    })
  })()`)
  assert.equal(names,true,'short and long role names must fit vertically and wrap without clipping')
  const clickRole=async roleId=>run("document.querySelector('[data-role-id="+roleId+"]').click();true")
  assert.equal(await run("document.querySelector('#focused-remove').disabled"),true)
  await clickRole('xingjiuqi')
  assert.equal(await run("document.querySelector('#focused-remove').hidden"),true)
  assert.deepEqual(selected,[],'browsing a card should not activate it')
  await run("document.querySelector('#focused-use').click();true")
  await waitFor("document.querySelector('#focused-caption').textContent.includes('当前使用')")
  assert.deepEqual(selected,['xingjiuqi'])
  const geometry=await run(`(() => {
    const body=document.querySelector('#role-scroll')
    const skill=document.querySelector('#download-role-skill')
    const ref=document.querySelector('#focused-reference')
    const start=skill.getBoundingClientRect().top, bottom=ref.getBoundingClientRect().bottom
    body.scrollTop=180
    const stable=body.scrollTop>0&&start===skill.getBoundingClientRect().top&&bottom===ref.getBoundingClientRect().bottom
    body.scrollTop=0
    return {stable, refVisible:bottom<=innerHeight, width:document.querySelector('.role-shell').scrollWidth<=innerWidth}
  })()`)
  assert.deepEqual(geometry,{stable:true,refVisible:true,width:true})
  await clickRole('fixture-private')
  await run("document.querySelector('#focused-remove').focus();document.querySelector('#focused-remove').click();true")
  await waitFor("document.querySelector('#remove-dialog').open && document.querySelector('#remove-note').textContent.includes('原始角色包')")
  await waitFor("document.activeElement.id==='remove-cancel'")
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,composed:true}));true")
  await waitFor("!document.querySelector('#remove-dialog').open && document.activeElement.id==='focused-remove'")
  assert.deepEqual(removed,[]);assert.equal(closedPicker,0)
  await clickRole(id)
  await run("document.querySelector('#focused-remove').focus();document.querySelector('#focused-remove').click();true")
  await waitFor("document.querySelector('#remove-note').textContent.includes('重新下载') && document.querySelector('#remove-note').textContent.includes('2.0 MB') && document.querySelector('#remove-note').textContent.includes('不可离线使用')")
  assert.equal(await run("(()=>{const dialog=document.querySelector('#remove-dialog').shadowRoot.querySelector('dialog');return dialog.scrollWidth<=dialog.clientWidth})()"),true)
  await run("document.querySelector('#remove-confirm').click();true")
  await waitFor("!document.querySelector('[data-role-id="+id+"]')")
  assert.deepEqual(removed,[id])
  await run("document.querySelector('[data-library=public]').click();true")
  await waitFor("document.querySelector('#focused-install')?.textContent==='下载角色' && !document.querySelector('#focused-install').hidden")
  await run("document.querySelector('#focused-reference').click();true")
  await waitFor("!document.querySelector('#focused-install').disabled")
  assert.deepEqual(refs,[['public','cloud-id']])
  await run("document.querySelector('#focused-install').click();true")
  await waitFor("document.querySelector('#focused-install').hidden && document.querySelector('#focused-caption').textContent==='已下载'")
  assert.deepEqual(installed,['cloud-id'])
  assert.deepEqual(selected,['xingjiuqi'],'downloading must not activate a role')
  await run("document.querySelector('[data-library=local]').click();const s=document.querySelector('#role-search');s.value='公开测试';s.dispatchEvent(new Event('input'));true")
  await waitFor("document.querySelectorAll('#roles li').length===1 && !document.querySelector('#focused-remove').hidden")
  console.log('PASS: role layout, fixed actions, browsing/activation separation, cancel, safe cleanup, reference export and re-download')
  win.destroy();app.exit(0)
}).catch(e=>{ console.error(e);win?.destroy();app.exit(1) })
process.on('exit',()=>{ try { fs.rmSync(storage,{recursive:true,force:true,maxRetries:4,retryDelay:75}) } catch {} })
