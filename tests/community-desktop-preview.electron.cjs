const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const root=path.join(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pets-community-preview-'))
app.setPath('userData',tmp)
let win
app.whenReady().then(async()=>{
  const html=fs.readFileSync(path.join(root,'ui','local-actions.html'),'utf8')
    .replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/g,'')
  const file=path.join(tmp,'local-actions.html')
  fs.writeFileSync(file,html)
  win=new BrowserWindow({width:430,height:554,useContentSize:true,show:false,
    webPreferences:{contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(file)
  for(const css of ['theme.css','local-actions.css','feedback.css'])
    await win.webContents.insertCSS(fs.readFileSync(path.join(root,'ui',css),'utf8'))
  await win.webContents.executeJavaScript(`
    globalThis.events=[];globalThis.releaseTry=null
    globalThis.petFeedback={toast:(...a)=>events.push(['toast',...a]),confirming:()=>false}
    const sample=(id,roleId,roleName,name,playable,cacheState)=>({id,roleId,roleName,name,roleBuiltin:true,playable,compatible:playable,cacheState})
    globalThis.petActions={
      onLocalChanged(){},
      listPublic:async before=>{
        events.push(['list',before||null])
        return before
          ? {activeRoleId:'jingjing',activeRoleName:'婧婧',items:[sample('coffee','jingjing','婧婧','喝咖啡',true,'offline')]}
          : {activeRoleId:'jingjing',activeRoleName:'婧婧',next:'page-2',items:[
            sample('music-j','jingjing','婧婧','享受音乐',true,'missing'),
            sample('music-a','chibi-glasses','阿强','享受音乐',false,'missing'),
          ]}
      },
      tryPublic:(...a)=>{events.push(['preview',...a]);return new Promise(resolve=>{releaseTry=resolve})},
      installPublic:async(id)=>{events.push(['install',id]);return {id:'saved',cacheBytes:300}},
      list:async()=>[],
    };
    void 0
  `)
  for(const js of ['local-actions-preview.js','local-actions-community.js','local-actions-reminders.js','local-actions.js']){
    const source=fs.readFileSync(path.join(root,'ui',js),'utf8').replace(/void init\(\)\s*$/,'')
    await win.webContents.executeJavaScript(source+'\n;void 0;')
  }
  const result=await win.webContents.executeJavaScript(`(async()=>{
    const settle=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error('未显示预期状态')}
    role={id:'jingjing',displayName:'婧婧',motions:{}}
    const modal=$('community'), list=$('community-list'), search=$('community-search')
    modal.showModal()
    await loadCommunity()
    const defaultOnly=list.children.length===1 && list.textContent.includes('婧婧')&&!list.textContent.includes('阿强')
    const initialAvatar=list.querySelector('.community-avatar')
    await settle(()=>initialAvatar.querySelector('img') || initialAvatar.textContent==='婧')
    $('community-filters').querySelector('[data-scope="all"]').click()
    const roleLabels=[...list.querySelectorAll('.count')].map(x=>x.textContent)
    const otherRoleUnavailable=list.querySelector('.community-unavailable').textContent==='切到阿强后可试播'
    const separateControls=list.querySelector('.community-play') && list.querySelector('.community-download')
    list.querySelector('.community-play').click()
    await settle(()=>typeof releaseTry==='function' && locked)
    const pending=modal.open && list.querySelector('.community-play').textContent==='载入中'
    releaseTry(400)
    await settle(()=>!locked)
    const shown=list.querySelector('.community-play').textContent==='试播中'
    const didNotDownload=events.every(x=>x[0]!=='install')
    const noSuccessToast=events.every(x=>x[0]!=='toast')
    const stillOpen=modal.open
    search.value='阿强';search.dispatchEvent(new Event('input'))
    const roleSearchMatch=list.children.length===1 && !list.querySelector('.community-play')
    search.value='咖啡';search.dispatchEvent(new Event('input'))
    await settle(()=>list.textContent.includes('喝咖啡'))
    list.querySelector('.community-play').click()
    await settle(()=>locked)
    releaseTry(0)
    await settle(()=>!locked)
    search.value='';search.dispatchEvent(new Event('input'))
    const panel=modal.getBoundingClientRect(), bounds=list.children[0].getBoundingClientRect()
    return {defaultOnly,roleLabels,otherRoleUnavailable,separateControls:Boolean(separateControls),pending,shown,didNotDownload,noSuccessToast,stillOpen,roleSearchMatch,
      events,fit:bounds.left>=panel.left && bounds.right<=panel.right,noFooter:!modal.querySelector('.foot,.legend')}
  })()`)
  for(const k of ['defaultOnly','otherRoleUnavailable','separateControls','pending','shown','didNotDownload','noSuccessToast','stillOpen','roleSearchMatch','fit','noFooter'])assert.equal(result[k],true,k)
  assert.deepEqual(result.roleLabels,['婧婧 · 未下载','阿强 · 未下载'])
  assert.deepEqual(result.events,[['list',null],['preview','jingjing','music-j',false],['list','page-2'],['preview','jingjing','coffee',true]])
  console.log('Public action library: role and action search, desktop-only trial, offline trial, no install, modal stays open.')
  win.destroy();app.exit(0)
}).catch(e=>{console.error(e);win?.destroy();app.exit(1)})
