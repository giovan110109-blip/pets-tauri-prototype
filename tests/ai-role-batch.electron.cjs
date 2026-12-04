// Run with Electron: electron tests/ai-role-batch.electron.cjs [path/to/compiled/build]
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {app,BrowserWindow,ipcMain}=require('electron')
const root=path.resolve(__dirname,'..'), build=path.resolve(process.argv[2]||path.join(root,'build'))
const {packAiSheet,prepareCharacterPng}=require(path.join(build,'ai-studio'))
const {AiRoleBatch,readRoleBatchSpecs}=require(path.join(build,'ai-role-batch'))
const {RoleLibrary}=require(path.join(build,'role-library'))
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pets-batch-electron-'))
app.setPath('userData',path.join(temp,'profile'))
const specs=readRoleBatchSpecs(JSON.parse(fs.readFileSync(path.join(root,'assets/roles/jingjing/pet.json'))))
const roles=new RoleLibrary(path.join(temp,'roles'),root)
let ui,canvas,batch,controller,confirm,serial=0,reference,calls=[],cancelOnce=true
const ask=(event,title)=>new Promise(resolve=>{
  confirm={id:String(++serial),resolve}
  event.sender.send('pet:ai-studio-confirmation',{id:confirm.id,title,message:'隔离测试，不调用 AI',confirmLabel:'确认'})
})
ipcMain.on('pet:ai-studio-confirmation-reply',(event,id,ok)=>{
  assert.equal(event.sender,ui.webContents)
  assert.equal(confirm.id,id);confirm.resolve(ok);confirm=undefined
})
ipcMain.handle('pet:ai-studio-roles',()=>({roles:[]}))
ipcMain.handle('pet:ai-character-load-final',(_e,name)=>{
  assert.equal(name,'茶茶')
  return {id:'fixture-candidate',name,imageUrl:'data:image/png;base64,'+reference.toString('base64')}
})
ipcMain.handle('pet:ai-role-batch-run',async(event,id,jobId,key)=>{
  if(!await ask(event,key?'重做':'批量生成'))return
  assert.equal(id,'fixture-candidate')
  if(jobId)assert.equal(batch.id,jobId)
  batch??=new AiRoleBatch(id,'茶茶',reference,specs)
  controller=new AbortController()
  const current=controller
  try{
    const notify=()=>event.sender.send('pet:ai-role-batch-progress',batch.snapshot())
    return await batch.run(key?[key]:batch.remaining(),current.signal,async spec=>{
      assert.deepEqual(batch.reference,reference)
      calls.push(spec.key)
      if(cancelOnce&&spec.key==='runRight'){
        await new Promise(resolve=>current.signal.addEventListener('abort',resolve,{once:true}))
        cancelOnce=false
      }
      const raw=await canvas.webContents.executeJavaScript(`(()=>{
        const n=${spec.job.frames},cols=n<=4?2:3,rows=n===8?3:2,c=document.createElement('canvas');c.width=1024;c.height=1024;
        const x=c.getContext('2d'), cw=1024/cols,ch=1024/rows;x.fillStyle='#8d4811';
        for(let i=0;i<n;i++)x.fillRect((i%cols)*cw+cw/2-56+i*2,Math.floor(i/cols)*ch+ch/2-83,112,166);
        return c.toDataURL('image/png').split(',')[1];
      })()`)
      return packAiSheet(Buffer.from(raw,'base64'),192,208,spec.job.frames,code=>canvas.webContents.executeJavaScript(code),true)
    },notify)
  } finally{controller=undefined}
})
ipcMain.handle('pet:ai-studio-cancel',()=>{controller?.abort()})
ipcMain.handle('pet:ai-role-batch-preview',(_e,id,key)=>{assert.equal(batch.id,id);return batch.preview(key)})
ipcMain.handle('pet:ai-role-batch-import',async(event,id)=>{
  if(!await ask(event,'导入本机'))return
  assert.equal(id,batch.id)
  const pkg=await batch.makePackage(code=>canvas.webContents.executeJavaScript(code))
  const folder=fs.mkdtempSync(path.join(temp,'import-'))
  fs.writeFileSync(path.join(folder,'pet.json'),JSON.stringify(pkg.manifest))
  for(const [name,bytes] of pkg.parts)fs.writeFileSync(path.join(folder,name),bytes)
  const newId=await roles.importFolder(folder,visual=>canvas.webContents.executeJavaScript(`Promise.all(Object.values(${JSON.stringify(visual.assetUrls)}).map(async src=>{const i=new Image();i.src=src;await i.decode();return true})).then(a=>a.every(Boolean))`))
  batch.imported=true
  return {id:newId,name:'茶茶',state:batch.snapshot()}
})
const js=code=>ui.webContents.executeJavaScript(code)
const click=q=>js('document.querySelector('+JSON.stringify(q)+').click()')
async function eventually(expr,loops=150){
  while(loops--){if(await js(expr))return;await new Promise(r=>setTimeout(r,35))}
  throw Error('UI timeout: '+expr)
}
const selector=(action)=>'[data-view=v2] [data-action='+action+']'
const cardsFit=`[...document.querySelectorAll('.role-batch-item')].every(card=>{
  const bounds=card.getBoundingClientRect(), title=card.firstElementChild.getBoundingClientRect(),
    status=card.lastElementChild.getBoundingClientRect();
  return title.top>=bounds.top+4 && status.top>=title.bottom && status.bottom<=bounds.bottom-4;
})`;
async function consent(ok){await eventually("document.querySelector('#studio-confirmation').open");await click(ok?'#studio-confirmation-accept':'#studio-confirmation [value=cancel]')}
app.whenReady().then(async()=>{
 canvas=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}})
 await canvas.loadURL('data:text/html,'+encodeURIComponent('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">'))
 const specialGrid=async(mode)=>Buffer.from(await canvas.webContents.executeJavaScript(`(()=>{
   const c=document.createElement('canvas');c.width=1024;c.height=1024;
   const x=c.getContext('2d'),mode=${JSON.stringify(mode)};
   x.fillStyle='#994511';
   // First frame is deliberately outside the nominal portrait crop, but does not touch the real grid.
   for(let i=0;i<6;i++){
     const frameLeft=Math.floor(i%3*1024/3),top=Math.floor(i/3)*512;
     if(i===0&&mode==='empty')continue;
     if(i===0&&mode==='opaque'){x.fillRect(0,0,341,512);continue;}
     if(i===0&&mode==='clipped'){x.fillRect(0,160,155,180);continue;}
     x.fillRect(frameLeft+100+i*2,top+50,144,216)
   }
   return c.toDataURL('image/png').split(',')[1]
 })()`),'base64')
 const worker=code=>canvas.webContents.executeJavaScript(code)
 const corrected=await packAiSheet(await specialGrid('wide'),192,208,6,worker,true)
 const imageUrl='data:image/webp;base64,'+corrected.toString('base64')
 const bboxes=await worker(`(async()=>{const img=new Image();img.src=${JSON.stringify(imageUrl)};await img.decode()
 const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const x=c.getContext('2d');x.drawImage(img,0,0);
 return Array.from({length:6},(_,i)=>{const ar=x.getImageData(i*192,0,192,208).data;let left=192,top=208,right=0,bottom=0;
 for(let y=0;y<208;y++)for(let col=0;col<192;col++)if(ar[(y*192+col)*4+3]>32){left=Math.min(left,col);top=Math.min(top,y);right=Math.max(right,col);bottom=Math.max(bottom,y)}
 return {left,top,right,bottom}})})()`)
 assert.ok(bboxes.every(b=>b.left>0&&b.top>0&&b.right<191&&b.bottom<207))
 assert.ok(Math.max(...bboxes.map(b=>b.bottom-b.top))-Math.min(...bboxes.map(b=>b.bottom-b.top))<=1)
 for(const [mode,message] of [['empty',/没有检测到角色/],['opaque',/没有透明背景/],['clipped',/分格边界/]]){
   const raw=await specialGrid(mode)
   await assert.rejects(packAiSheet(raw,192,208,6,worker,true),message)
 }
 const png=Buffer.from(await canvas.webContents.executeJavaScript(`(()=>{const c=document.createElement('canvas');c.width=192;c.height=208;
  const x=c.getContext('2d');x.fillStyle='#8d4811';x.fillRect(56,27,80,160);return c.toDataURL('image/png').split(',')[1]})()`),'base64')
 reference=await prepareCharacterPng(png,'image/png',true,code=>canvas.webContents.executeJavaScript(code),true)
 assert.deepEqual(reference,png,'already standardized PNG should preserve original geometry and pixels')
 ui=new BrowserWindow({show:false,width:1080,height:690,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false,preload:path.join(build,'ai-studio-preload.js')}})
 await ui.loadFile(path.join(root,'ui','ai-studio.html'))
 await click('[data-view=v1] [data-nav=v2]')
 await js("document.querySelector('#role-name').value='茶茶'")
 await click(selector('load-final'))
 await eventually("!document.querySelector('#character-preview').hidden")
 await click(selector('batch-start'));await consent(false)
 await eventually("document.querySelector('#character-status').textContent.includes('未开始')")
 assert.equal(calls.length,0)
 await click(selector('batch-start'));await consent(true)
 await eventually("document.querySelector('#role-batch-count').textContent.includes('向右跑')")
 await click(selector('batch-cancel'))
 await eventually("document.querySelector('#character-status').textContent.includes('保留 1 个动作')")
 assert.equal(await js("document.querySelectorAll('#role-batch-list button').length"),18)
 assert.equal(await js(cardsFit),true,'status text stays inside every card at desktop width')
 assert.equal(await js("document.querySelector('[data-action=batch-import]').disabled"),true)
 await eventually("!document.querySelector('[data-action=batch-start]').disabled")
 await click(selector('batch-start'));await consent(true)
 await eventually("document.querySelector('#character-status').textContent.includes('18 个动作已完成')",500)
 await eventually("!document.querySelector('[data-action=batch-import]').disabled")
 assert.equal(calls.filter(x=>x==='idle').length,1)
 await click('[data-batch-key=wave]')
 await eventually("!document.querySelector('#role-batch-canvas').hidden")
 assert.equal(await js("document.querySelector('#role-batch-canvas').getContext('2d').getImageData(0,0,1,1).data[3]"),0)
 await click(selector('batch-play'));await eventually("document.querySelector('[data-action=batch-play]').textContent==='暂停'")
 await click(selector('batch-redo'));await consent(true)
 await eventually("!document.querySelector('[data-action=batch-import]').disabled")
 assert.equal(calls.filter(x=>x==='wave').length,2)
 ui.setContentSize(440,550)
 await eventually('innerWidth===440')
 assert.equal(await js(cardsFit),true,'status text stays inside every card at compact width')
 assert.equal(await js("document.querySelector('[data-view=v2] .pet-window-body').scrollWidth<=document.querySelector('[data-view=v2] .pet-window-body').clientWidth"),true)
 await click(selector('batch-import'));await consent(false)
 await eventually("document.querySelector('#character-footer-feedback').textContent.includes('已取消导入')")
 assert.equal(roles.list().length,3)
 await click(selector('batch-import'));await consent(true)
 await eventually("document.querySelector('#character-footer-feedback').textContent.includes('已导入')",350)
 const entry=roles.list().find(r=>r.displayName==='茶茶')
 assert.ok(entry)
 assert.equal(Object.keys(roles.candidate(entry.id).motions).length,18)
 assert.equal(roles.current().id,'xingjiuqi')
 assert.equal(await js("document.querySelector('[data-action=batch-import]').disabled"),true)
 console.log('PASS: real Chromium canvas, informed consent, 18 progress slots, cancel & resume, selective redo, mobile width, four WebP atlases, safe local import')
}).then(()=>{ui.destroy();canvas.destroy();cleanup();app.exit(0)}).catch(error=>{console.error(error);cleanup();app.exit(1)})
function cleanup(){
 try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:4,retryDelay:50})}
 catch(error){if(error.code!=='ENOTEMPTY')console.warn('临时测试目录未清理',error.code)}
}
