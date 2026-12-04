// Run with Electron as an isolated hidden fixture, not the desktop application.
const {app,BrowserWindow,ipcMain}=require('electron')
const assert=require('node:assert/strict')
const path=require('node:path')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const tmp=mkdtempSync(path.join(tmpdir(),'pets-mcp-ui-'))
app.setPath('userData',tmp)
let copies=0, closed=0, setting={enabled:false,status:'off'}
ipcMain.handle('pet:mcp-get',()=>setting)
ipcMain.handle('pet:mcp-set',(evt,on)=>{
  setting={enabled:on,status:on?'ready':'off'}
  evt.sender.send('pet:mcp-state',setting)
  return setting
})
ipcMain.handle('pet:mcp-copy',()=>{copies++})
ipcMain.on('pet:mcp-close',()=>{closed++})
let win
const check=async(code,expected)=>{
  for(let i=0;i<30;i++){
    if(await win.webContents.executeJavaScript(code)===expected)return
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  assert.equal(await win.webContents.executeJavaScript(code),expected)
}
app.whenReady().then(async()=>{
  win=new BrowserWindow({show:false,width:380,height:330,useContentSize:true,webPreferences:{
    preload:path.join(process.argv[2],'mcp-settings-preload.js'),sandbox:true,contextIsolation:true,backgroundThrottling:false,
  }})
  await win.loadFile(path.join(__dirname,'../ui/mcp-settings.html'))
  await check("document.querySelector('#status-text').textContent",'MCP 已关闭')
  assert.equal(await win.webContents.executeJavaScript("document.querySelector('#setup').hidden"),true)
  await win.webContents.executeJavaScript("document.querySelector('#enabled').click();true")
  await check("document.querySelector('#status-text').textContent",'服务已就绪')
  await check("document.querySelector('#setup').hidden || document.querySelector('#copy').disabled",false)
  assert.equal(await win.webContents.executeJavaScript("(()=>{const x=document.querySelector('main');return x.scrollHeight<=x.clientHeight&&x.scrollWidth<=x.clientWidth})()"),true)
  await win.webContents.executeJavaScript("document.querySelector('#copy').click();true")
  await check("document.querySelector('#feedback').textContent",'命令已复制。')
  assert.equal(copies,1)
  await win.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
  for(let i=0;closed===0&&i<20;i++)await new Promise(resolve=>setTimeout(resolve,20))
  assert.equal(closed,1)
  await win.webContents.executeJavaScript("document.querySelector('#enabled').click();true")
  await check("document.querySelector('#status-text').textContent",'MCP 已关闭')
  console.log('MCP settings: native Chromium switch, copy feedback, Escape and no overflow verified')
  win.destroy();app.exit(0)
}).catch(err=>{ console.error(err);win?.destroy();app.exit(1) }).finally(()=>rmSync(tmp,{recursive:true,force:true}))
