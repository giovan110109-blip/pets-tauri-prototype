const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-social-refresh-ui-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('disable-http-cache')
process.on('exit', () => { try { fs.rmSync(profile,{recursive:true,force:true,maxRetries:3}) } catch {} })
const root=path.join(__dirname,'..')
let window
app.whenReady().then(async()=>{
  window=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}})
  await window.loadFile(path.join(root,'ui','pet-visitor.html'))
  await window.webContents.executeJavaScript(`
    globalThis.fixture={offline:true,sends:0,reads:0};
    const visit={id:'flower',type:'visit',mine:true,createdAt:new Date().toISOString()};
    globalThis.pet={
      socialList: async()=>{fixture.reads++;return fixture.offline?{ok:false,message:'账号校验请求过于频繁，请稍后重试'}:{data:{canInteract:true,items:fixture.sends?[visit]:[]}}},
      socialVisitInfo: async()=>({custom:true}),
      socialVisit: async()=>{fixture.sends++;fixture.offline=true;return {data:visit}},
      onSocialChanged(){}
    }
    void 0
  `)
  await window.webContents.executeJavaScript(fs.readFileSync(path.join(root,'ui','pet-social.js'),'utf8'))
  await window.webContents.insertCSS(fs.readFileSync(path.join(root,'ui','pet-social.css'),'utf8'))
  await window.webContents.insertCSS(fs.readFileSync(path.join(root,'ui','feedback.css'),'utf8'))
  const result=await window.webContents.executeJavaScript(`(async()=>{
    const btn=name=>[...document.querySelectorAll('button')].find(el=>el.textContent===name)
    async function wait(fn){for(let i=0;i<100;i++){const value=fn();if(value)return value;await new Promise(r=>setTimeout(r,15))}throw Error(document.body.innerText)}
    petSocial.open('friends','好友',2)
    await wait(()=>btn('重试读取'))
    if(document.body.innerText.includes('还没有互动记录'))throw Error('a failed read cannot be called empty history')
    fixture.offline=false
    btn('重试读取').click()
    await wait(()=>btn('送一朵花'))
    btn('送一朵花').click()
    await wait(()=>btn('送花'))
    if(document.querySelector('.pet-social-card').textContent.includes('不公开素材'))throw Error('flower prompt should not show the removed note')
    if(!document.querySelector('.pet-social-card').textContent.includes('让你当前的桌宠给「好友」送一朵花？'))throw Error('missing short flower prompt')
    btn('送花').click()
    await wait(()=>btn('重试读取'))
    const sent=document.querySelector('.pet-social-note').textContent
    const stillListed=!!document.querySelector('[data-social-id=flower]')
    fixture.offline=false
    btn('重试读取').click()
    await wait(()=>!btn('重试读取') && document.querySelector('[data-social-id=flower]'))
    return {sent,stillListed,sends:fixture.sends,reads:fixture.reads}
  })()`)
  assert.deepEqual(result,{sent:'花送出去了',stillListed:true,sends:1,reads:4})
  await window.webContents.executeJavaScript(`(async()=>{
    const click=name=>[...document.querySelectorAll('button')].find(el=>el.textContent===name)?.click()
    const ids=()=>[...document.querySelectorAll('[data-social-id]')].map(n=>n.dataset.socialId)
    const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,15))}throw Error(document.body.innerText)}
    const rows=Array.from({length:10},(_,i)=>({id:'row'+i,type:'visit',mine:true,createdAt:new Date(1700000000000+1000*i).toISOString()}))
    fixture.historyCalls=[]
    pet.socialList=async(_,before)=>{
      fixture.historyCalls.push(before)
      return {data:{canInteract:true,items:before?rows.slice(0,5):rows.slice(5),more:!before}}
    }
    petSocial.open('long','好友',2)
    await wait(()=>ids().join(',')==='row9,row8')
    const close=document.querySelector('.pet-social-close')
    const box=close.getBoundingClientRect()
    if(close.textContent||getComputedStyle(close,'::before').content==='none'||close.getAttribute('aria-label')!=='关闭'||box.width<44||box.height<44||parseFloat(getComputedStyle(close).borderWidth)!==0)throw Error('close icon style or touch target differs from design')
    if(document.querySelector('.pet-social-filters'))throw Error('home must not use history filters')
    click('全部记录')
    await wait(()=>document.querySelector('[aria-pressed="true"]')?.textContent==='收到的花')
    if(ids().length)throw Error('sent flowers leaked into received records')
    click('送出的花')
    await wait(()=>ids().join(',')==='row9,row8,row7,row6,row5')
    click('查看更早记录')
    await wait(()=>ids().join(',')==='row4,row3,row2,row1,row0')
    click('上一页')
    await wait(()=>ids().join(',')==='row9,row8,row7,row6,row5')
    if(fixture.historyCalls.length!==2||fixture.historyCalls[1]!=='row5')throw Error('incorrect history cursor')
    document.querySelector('[aria-label="返回桌宠互动"]').click()
    await wait(()=>ids().length===2)
    pet.socialVisitInfo=async()=>({custom:false})
    click('送一朵花')
    await new Promise(r=>setTimeout(r,30))
    if(document.querySelector('.pet-social-card .pet-social-state:not([hidden])'))throw Error('built-in roles should not show the extra note')
    close.click()
    if(document.querySelector('.pet-social-dialog').open)throw Error('close icon does not close the modal')
    return true
  })()`)
  console.log('PASS: successful send stays confirmed through failed history refresh; retry reads only')
  window.destroy();app.exit(0)
}).catch(e=>{console.error(e);window?.destroy();app.exit(1)})
