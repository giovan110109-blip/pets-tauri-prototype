const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'pets-action-library-'))
app.setPath('userData', profile)
const root = join(__dirname, '..')
let win
app.whenReady().then(async () => {
  const html = readFileSync(join(root,'ui/local-actions.html'),'utf8').replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/g,'')
  const withIcon = html.replace('../assets/icon.png','data:image/png;base64,' + readFileSync(join(root,'assets/icon.png')).toString('base64'))
  const file = join(profile, 'local-actions.html')
  writeFileSync(file, withIcon)
  win = new BrowserWindow({width:Number(process.env.PETS_LAYOUT_WIDTH) || 430,height:554,useContentSize:true,show:false,webPreferences:{backgroundThrottling:false}})
  await win.loadFile(file)
  for (const file of ['ui/local-actions.css','ui/pet-select.css','build/chat-controls.css','ui/feedback.css']) {
    await win.webContents.insertCSS(readFileSync(join(root,file),'utf8'))
  }
  await win.webContents.executeJavaScript(`
    globalThis.namesRequested = []
    globalThis.downloads = []
    globalThis.playedOnDesktop = []
    globalThis.toasts = []
    globalThis.trialFails = false
    globalThis.installed = []
    globalThis.petActions = {
      onLocalChanged() {},
      installPublic: async id => {
        installed.push(id)
        return {id:'installed-'+id}
      },
      list: async () => [...cached.filter(item=>item.publicAssetId!=='b'.repeat(24)),
        ...installed.map(id=>({id:'installed-'+id,publicAssetId:id,name:'喝咖啡',frameCount:5}))],
      tryOut: async (role,id) => { if(trialFails)throw Error('桌宠正忙');playedOnDesktop.push([role,id]) },
      downloadReference: async id => { downloads.push(['reference',id]);return {canceled:true} },
      downloadSkill: async id => { downloads.push(['skill',id]) },
      reminderActionNames: (role, ids) => new Promise(resolve => {
        namesRequested.push([role,[...ids]])
        if (namesRequested.length===1) {
          window.finishNames = () => resolve([{ id:'c'.repeat(24), unavailable:true }])
        } else resolve([{ id:'b'.repeat(24), name:'喝咖啡', downloadable:true }])
      })
    };
    globalThis.petFeedback={toast(...args){toasts.push(args)},confirming(){return false}};
    void 0
  `)
  for (const module of ['local-actions-preview.js','local-actions-community.js','local-actions-reminders.js']) {
    await win.webContents.executeJavaScript(readFileSync(join(root,'ui',module),'utf8'))
  }
  const source = readFileSync(join(root,'ui/local-actions.js'),'utf8').replace(/void init\(\)\s*$/,'')
  await win.webContents.executeJavaScript(source+'\n;void 0;')
  const image = 'data:image/png;base64,' + readFileSync(join(root,'assets/social-v1/chibi-glasses-idle.png')).toString('base64')
  const result = await win.webContents.executeJavaScript(`(async()=>{
    const expect=(ok,msg)=>{ if(!ok)throw Error(msg) }
    const settle=async()=>{for(let i=0;i<100&&locked;i++)await new Promise(r=>setTimeout(r,10))}
    role={ id:'chibi-glasses',displayName:'阿强',motions:{ wave:{frames:[0],row:0,delayMs:90} } }
    const img=await player.decode(${JSON.stringify(image)})
    selectedAction={id:'wave',motion:role.motions.wave,name:'挥手',group:'interaction'}
    display({ image:img,width:img.naturalWidth,height:img.naturalHeight,frames:[0],row:0,delays:[90],name:'挥手' },false)
    $('preview-meta').textContent='内置动作 · 9 帧';$('preview-meta').hidden=false
    cached=Array.from({length:25},(_,i)=>({id:'action-'+i,name:'自定义 '+i,frameCount:5,...(i===0?{publicAssetId:'a'.repeat(24)}:{})}))
    cached[0].name='叼花'
    reminders.configuration={active:true,local:[],preferences:{ok:true,data:{items:['a','b','c'].map(x=>({id:'public-action-'+x.repeat(24)})),defaults:[],revision:1}}}
    renderActions();renderAssembly();reminders.renderFriendSettings(true);busy(false)
    const card=document.querySelector('.window-card'), list=document.querySelector('.action-list-pane'), pane=document.querySelector('.action-info-pane')
    const ref=$('download-reference'), skill=$('download-skill'), before=ref.getBoundingClientRect(), skillRect=skill.getBoundingClientRect()
    expect(getComputedStyle(card).overflow==='hidden'&&list.scrollHeight>list.clientHeight,'only the action list should have excess height')
    expect(pane.scrollHeight<=pane.clientHeight+1,\`standard preview and uses should fit without scrolling: \${pane.clientHeight}/\${pane.scrollHeight}\`)
    expect(before.top===skillRect.top&&before.right<=skillRect.left&&skillRect.right<=innerWidth,'downloads must both be visible in the header')
    const fixedPreview=$('preview').getBoundingClientRect().top
    list.scrollTop=160
    expect(list.scrollTop>0&&ref.getBoundingClientRect().top===before.top&&$('preview').getBoundingClientRect().top===fixedPreview,'list scroll moved fixed toolbar or preview')
    search.value='自定义 18';search.dispatchEvent(new Event('input'))
    expect(ui.list.children.length===1&&ui.list.textContent.includes('自定义 18'),'search did not match the action name')
    document.querySelector('[data-category=interaction]').click()
    expect(!ui.list.children.length&&!ui.empty.hidden,'category should combine with search')
    ref.click();await settle();skill.click();await settle()
    toasts.length=0
    $('open-friend-settings').click()
    expect($('standard-assembly').open,'friend settings must open independently')
    document.querySelector('.friend-preview-button').click()
    await settle()
    expect($('standard-assembly').open && !$('friend-preview-status') && toasts.length===0
      && playedOnDesktop.length===1 && playedOnDesktop[0][1]==='action-0','trial did not play on desktop or left settings')
    const fields=[...document.querySelectorAll('.friend-setting-name input')]
    fields[1].value='自定义显示名';fields[1].dispatchEvent(new Event('input'));fields[1].focus()
    finishNames();await new Promise(r=>setTimeout(r,30))
    const initialLabels=[...document.querySelectorAll('.friend-original-name')].map(n=>n.textContent)
    expect(initialLabels[1]==='正在查找动作…'&&initialLabels[2]==='原动作已不可用','initial lookup must not mark a temporary miss as unavailable')
    for(let i=0;i<130 && fields[1].placeholder!=='喝咖啡';i++)await new Promise(r=>setTimeout(r,10))
    expect(document.activeElement===fields[1]&&fields[1].value==='自定义显示名','resolving names must not lose edits or focus')
    const labels=[...document.querySelectorAll('.friend-original-name')].map(n=>n.textContent)
    const media=[...document.querySelectorAll('.friend-setting-media')]
    expect(media[0].textContent==='试播'&&media[1].textContent==='下载'&&!media[2].textContent,'wrong download or play state')
    expect(Math.abs(media[0].getBoundingClientRect().left-media[1].getBoundingClientRect().left)<1 &&
      Math.abs(media[0].getBoundingClientRect().top-fields[0].getBoundingClientRect().top)<1 &&
      Math.abs(media[1].getBoundingClientRect().top-fields[1].getBoundingClientRect().top)<1,'action column is not aligned with inputs')
    media[1].querySelector('button').click();await settle()
    expect(installed[0]==='b'.repeat(24)&&playedOnDesktop.length===1&&media[1].textContent==='试播','download should flip to trial without autoplay')
    expect(fields[1].value==='自定义显示名'&&$('standard-assembly').open,'download lost unsaved edits or closed settings')
    expect(toasts.length===1 && toasts[0][0]==='动作已下载，可离线使用。','download result should use the shared toast')
    toasts.length=0
    media[1].querySelector('button').click();await settle()
    expect(playedOnDesktop[1][1]==='installed-'+'b'.repeat(24),'downloaded animation did not play on desktop')
    expect(toasts.length===0 && !document.body.innerText.includes('已在桌面试播'),'successful trial must not show a hint')
    trialFails=true
    media[1].querySelector('button').click();await settle()
    expect(toasts.length===1 && toasts[0][0]==='桌宠正忙' && toasts[0][1]==='danger','only failed trial uses the shared toast')
    trialFails=false
    const widths=[...fields].map(input=>input.getBoundingClientRect().width)
    expect(Math.max(...widths)-Math.min(...widths)<1,'rows with and without preview have different input widths')
    for (let i=0;i<20;i++) reminders.draft.push({id:'old-'+i,label:'测试提醒 '+i})
    reminders.renderFriendSettings()
    const scrolling=$('friend-settings-list')
    for (const check of scrolling.querySelectorAll('.friend-setting-check')) {
      const range=document.createRange()
      range.selectNode(check.lastChild)
      const label=range.getBoundingClientRect(), box=check.getBoundingClientRect()
      const checkbox=check.firstElementChild.getBoundingClientRect()
      expect(check.lastChild.textContent==='允许' && check.firstElementChild.getAttribute('aria-label').startsWith('允许好友发送') && range.getClientRects().length===1 && checkbox.right < label.left && label.right <= box.right+1,
        'the permission description must stay on one line within the checkbox column')
    }
    const header=$('friend-settings-title'), save=$('friend-settings-save')
    const top=header.getBoundingClientRect().top, bottom=save.getBoundingClientRect().bottom
    scrolling.scrollTop=200
    expect(scrolling.scrollTop>0 && header.getBoundingClientRect().top===top && save.getBoundingClientRect().bottom===bottom,
      'scrolling reminder rows moved the header or footer')
    $('standard-assembly').querySelector('[data-close-panel]').click()
    expect(!$('standard-assembly').open,'settings close should return to action library')
    selectedExtra=cached[0]
    renderAssembly()
    const entry=$('open-assembly')
    expect(!entry.hidden && entry.getBoundingClientRect().bottom<pane.getBoundingClientRect().bottom,
      'action purpose button should be visible without scrolling')
    entry.click()
    const assemblyPanel=$('assembly'), title=$('assembly-title'), tryButton=$('assembly-try')
    expect(assemblyPanel.open&&title.textContent==='动作用途','action uses should open in their own panel')
    expect(getComputedStyle(tryButton).whiteSpace==='nowrap' && assemblyPanel.scrollHeight<=assemblyPanel.clientHeight+1,
      'action uses should fit without cramped labels or scrolling')
    expect(assemblyPanel.querySelectorAll('input[type=checkbox]').length===2,'action use controls missing')
    assemblyPanel.querySelector('[data-close-panel]').click()
    expect(!assemblyPanel.open,'action purpose panel should close independently')
    return {labels,requests:namesRequested,downloads}
  })()`)
  assert.deepEqual(result,{labels:['叼花','喝咖啡','原动作已不可用'],requests:[['chibi-glasses',['b'.repeat(24),'c'.repeat(24)]],['chibi-glasses',['b'.repeat(24)]]],downloads:[['reference','chibi-glasses'],['skill','chibi-glasses']]})
  if (process.env.PETS_LAYOUT_CAPTURE) {
    await win.webContents.executeJavaScript(`(async () => {
      const key='public-action-'+'b'.repeat(24)
      cached=cached.filter(item=>item.publicAssetId!=='b'.repeat(24))
      reminders.draft=[{id:'public-action-'+'a'.repeat(24)},{id:key},{id:'public-action-'+'c'.repeat(24)}]
      reminders.renderFriendSettings()
      $('standard-assembly').showModal()
      $('friend-settings-list').scrollTop=0
      $('friend-settings-title').tabIndex=-1
      $('friend-settings-title').focus({preventScroll:true})
      await new Promise(resolve=>setTimeout(resolve,120))
    })()`)
    const png=await win.webContents.capturePage()
    assert.ok(!png.isEmpty())
    writeFileSync(process.env.PETS_LAYOUT_CAPTURE,png.toPNG())
  }
  const stale = await win.webContents.executeJavaScript(`(async () => {
    if ($('standard-assembly').open) $('standard-assembly').close()
    let resolveOldCatalog, resolveNewCatalog, resolveOldPrefs
    petActions.listPublic = () => new Promise(resolve => {
      if(role.id==='chibi-glasses') resolveOldCatalog=resolve
      else resolveNewCatalog=resolve
    })
    petActions.assembly = id => id==='chibi-glasses'
      ? new Promise(resolve=>{ resolveOldPrefs=resolve })
      : Promise.resolve({active:true,local:[],preferences:{ok:true,data:{items:[],defaults:[{id:'motion-water',label:'新角色的动作'}],revision:42}}})
    petActions.role = async id => ({id,displayName:'新角色',motions:{}})
    petActions.list = async () => []
    const oldCatalog=loadCommunity()
    const oldPrefs=loadAssembly()
    await chooseRole('jingjing')
    const newCatalog=loadCommunity()
    resolveNewCatalog({items:[{id:'new',name:'新角色公开动作',compatible:true}]})
    await newCatalog
    resolveOldCatalog({items:[{id:'old',name:'旧角色公开动作',compatible:true}],next:'obsolete'})
    resolveOldPrefs({active:true,local:[],preferences:{ok:true,data:{items:[],defaults:[],revision:4}}})
    await Promise.all([oldCatalog,oldPrefs])
    return {catalog:$('community-list').textContent, oldCursorHidden:$('community-more').hidden,
      revision:reminders.configuration.preferences.data.revision}
  })()`)
  assert.match(stale.catalog,/新角色公开动作/)
  assert.doesNotMatch(stale.catalog,/旧角色公开动作/)
  assert.equal(stale.oldCursorHidden,true)
  assert.equal(stale.revision,42)
  console.log('PASS: layout and reminder settings, download/preview separation, stale catalog/preferences ignored after changing role')
  win.destroy();app.exit(0)
}).catch(err=>{ console.error(err); win?.destroy(); app.exit(1) })
process.on('exit',()=>{try { rmSync(profile,{recursive:true,force:true}) } catch {}})
