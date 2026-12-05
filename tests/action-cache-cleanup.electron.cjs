// Isolated renderer smoke test; never touches the actual Pets profile.
const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const root=path.join(__dirname,'..')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pets-cache-cleanup-ui-'))
app.setPath('userData',tmp)
app.commandLine.appendSwitch('disable-http-cache')
process.once('exit',()=>{
  try { fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100}) }
  catch (error) { console.warn('Temporary Electron profile still busy:',error.code) }
})
let win
app.whenReady().then(async()=>{
  const html=fs.readFileSync(path.join(root,'ui','local-actions.html'),'utf8')
    .replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/g,'')
  const file=path.join(tmp,'local-actions.html')
  fs.writeFileSync(file,html)
  win=new BrowserWindow({width:350,height:406,useContentSize:true,show:false,webPreferences:{contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(file)
  const { outputFiles } = require('esbuild').buildSync({
    entryPoints:[path.join(root,'ui','chat-components.mjs')], bundle:true, format:'iife', outfile:path.join(tmp,'chat-controls.js'), write:false,
  })
  await win.webContents.executeJavaScript(outputFiles.find(file=>file.path.endsWith('.js')).text)
  await win.webContents.insertCSS(outputFiles.find(file=>file.path.endsWith('.css')).text)
  for (const stylesheet of ['local-actions.css','feedback.css']) {
    await win.webContents.insertCSS(fs.readFileSync(path.join(root,'ui',stylesheet),'utf8'))
  }
  await win.webContents.executeJavaScript(`
    globalThis.removed=[]
    globalThis.downloaded=[]
    globalThis.previewCalls=[]
    globalThis.trialCalls=[]
    const record=(id,name,cacheState,cacheRemovable)=>({id,name,cacheState,cacheRemovable,
      compatible:true,frameWidth:192,frameHeight:208,frameCount:8,frameMs:90,cacheBytes:2048,cachedId:'download-'+id})
    globalThis.petActions={
      onLocalChanged(){},
      listPublic:async()=>({items:[record('one','测试下载','outdated',true),record('two','自己的动作','offline',false),record('three','另一动作','missing',false)]}),
      list:async()=>downloaded.map(id=>({id:'download-'+id,publicAssetId:id,name:'另一动作',frameCount:8})),
      installPublic:async id=>{downloaded.push(id);return {id:'download-'+id,cacheBytes:2048,cacheDownloaded:true}},
      load:async (roleId,id)=>{previewCalls.push([roleId,id]);throw Error('unexpected automatic preview')},
      tryPublic:async(roleId,id,useCached)=>{trialCalls.push([roleId,id,useCached]);return 300},
      clearPublicCache:async(id,size)=>{removed.push([id,size]);return {cleanupPending:false}}
    }
    void 0
  `)
  for (const module of ['local-actions-preview.js','local-actions-community.js','local-actions-reminders.js']) {
    await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'ui',module),'utf8'))
  }
  const js=fs.readFileSync(path.join(root,'ui','local-actions.js'),'utf8').replace(/void init\(\)\s*$/,'')
  await win.webContents.executeJavaScript(js+'\n;void 0;')
  const result=await win.webContents.executeJavaScript(`(async()=>{
    role={id:'jingjing',motions:{}}
    await loadCommunity()
    const labels=[...document.querySelectorAll('#community-list .count')].map(x=>x.textContent)
    const buttons=[...document.querySelectorAll('#community-list .cache-clear-button')]
    const protectedOthers=buttons.length===1 && buttons[0].dataset.asset==="one"
    buttons[0].click()
    const dialog=document.querySelector('#clear-action-cache'), warning=document.querySelector('#clear-cache-detail').textContent
    async function until(pred,label){for(let i=0;i<400;i++){if(pred())return;await new Promise(r=>setTimeout(r,10))}throw Error(label || '动作库确认未结束')}
    await until(()=>dialog.open)
    dialog.querySelector('[value="cancel"]').click()
    await until(()=>!petFeedback.confirming())
    const canceled=removed.length===0
    buttons[0].click()
    await until(()=>dialog.open)
    dialog.querySelector('[data-accept]').click()
    await until(()=>document.querySelector('wa-toast')?.textContent.includes('下载缓存已清理。'))
    const community=document.querySelector('#community')
    community.showModal()
    document.querySelector('.community-download[data-asset="three"]').click()
    await until(()=>!locked && document.querySelector('.community-play[data-asset="three"]').closest('li').querySelector('.count').textContent.endsWith('已下载'))
    const silentDownload=trialCalls.length===0
    document.querySelector('.community-play[data-asset="three"]').click()
    await until(()=>!locked && trialCalls.length===1)
    const tile=document.querySelector('.community-play[data-asset="three"]')
    const downloadResult={silentDownload,trialCalls,labels,protectedOthers,warning,canceled,removed,current:document.querySelector('#community-list .count').textContent,
      downloaded,previewCalls,dialogStillOpen:community.open,focusPreserved:document.activeElement===tile}
    const stack=()=>document.querySelector('wa-toast')
    const item=text=>[...stack().children].find(element=>element.textContent===text)
    const visible=element=>element?.getBoundingClientRect().height>0
    const message='动作已下载，可离线使用。'
    await until(()=>stack().parentElement===community && visible(item(message)), 'download toast must be visible inside the library')
    const successStarted=performance.now()
    petFeedback.toast(message)
    if ([...stack().children].filter(element=>element.textContent===message).length!==1) throw Error('duplicate toast')
    community.close()
    await until(()=>stack().parentElement===document.body && visible(item(message)), 'download toast must remain visible after closing the library')
    const toast=item(message)
    await until(()=>toast.getBoundingClientRect().bottom <= innerHeight && toast.getBoundingClientRect().top >= 0, 'toast is outside the viewport')
    const rect=toast.getBoundingClientRect()
    if (rect.left<0 || rect.right>innerWidth) throw Error('toast does not fit the narrow window')
    const button=document.createElement('button')
    button.style.cssText='position:fixed; z-index:6; left:'+rect.left+'px; top:'+rect.top+'px; width:'+rect.width+'px; height:'+rect.height+'px'
    document.body.append(button)
    const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
    button.remove()
    if (hit!==button) throw Error('toast blocks the control under it: '+(hit?.outerHTML.slice(0,180) || 'no hit')+' '+JSON.stringify(rect)+' viewport '+innerWidth+'×'+innerHeight)

    community.showModal()
    const assembly=document.querySelector('#standard-assembly')
    assembly.hidden=false
    assembly.showModal()
    const warningStarted=performance.now()
    petFeedback.toast('当前装配', 'warning')
    await until(()=>stack().parentElement===assembly && visible(item('当前装配')), 'use modal opening order')
    const confirmation=petFeedback.confirm({title:'测试叠层',message:'测试提示',confirmLabel:'确认'})
    const brand=document.querySelector('wa-dialog[data-temporary]')
    await until(()=>stack().parentElement===brand && visible(item('当前装配')), 'toast should follow the brand modal')
    brand.querySelector('[data-accept]').click()
    await confirmation
    await until(()=>stack().parentElement===assembly, 'brand modal must hand the toast back')
    assembly.close()
    await until(()=>stack().parentElement===community, 'native modal must hand the toast back')
    community.close()
    await until(()=>!item(message), 'download toast should expire after closing the library')
    if (performance.now()-successStarted>1850) throw Error('success toast stayed too long')
    await until(()=>stack().children.length===0, 'toasts should expire after moving between modal layers')
    const warningElapsed=performance.now()-warningStarted
    if (warningElapsed<2350 || warningElapsed>2750) throw Error('warning toast lifetime is incorrect: '+warningElapsed)
    petFeedback.toast('随后提示')
    if (stack().children.length!==1) throw Error('old toasts were revived')
    return downloadResult
  })()`)
  assert.deepEqual(result.labels,['jingjing · 有新版','jingjing · 已下载','jingjing · 未下载'])
  assert.equal(result.protectedOthers,true)
  assert.match(result.warning,/2 KB/)
  assert.match(result.warning,/不能离线预览/)
  assert.equal(result.canceled,true)
  assert.deepEqual(result.removed,[['one',2048]])
  assert.equal(result.current,'jingjing · 未下载')
  assert.deepEqual(result.downloaded,['three'])
  assert.deepEqual(result.previewCalls,[])
  assert.equal(result.silentDownload,true)
  assert.deepEqual(result.trialCalls,[['jingjing','three',true]])
  assert.equal(result.dialogStillOpen,true)
  assert.equal(result.focusPreserved,true)
  console.log('Action cache Chromium: cache controls, nested modal placement, download feedback, click-through and expiry passed.')
  win.destroy();app.exit(0)
}).catch(e=>{console.error(e);win?.destroy();app.exit(1)})
