// electron tests/macos-packaged-start.electron.cjs /path/to/actual/app.asar
// Runs the archive's real main and renderer, but never starts/replaces the installed app.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const electron = require('electron')
const { app, BrowserWindow } = electron
const archive = require('original-fs').realpathSync(path.resolve(process.argv[2] ?? ''))
assert.ok(archive.endsWith('/app.asar') && require('original-fs').statSync(archive).isFile())
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-packaged-smoke-'))
app.setPath('userData', dir)
const realLoad = Module._load
let timer, pet
function finish(error) {
  clearTimeout(timer)
  if (error) console.error(error)
  else console.log('Verified packaged app main started and the guest pet painted its sprite')
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy()
  try { fs.rmSync(dir,{recursive:true,force:true}) } catch {}
  app.exit(error ? 1 : 0)
}
class HiddenWindow extends BrowserWindow {
  constructor(options) {
    super({...options, show:false})
    this.webContents.on('render-process-gone',(_event, detail)=>finish(Error(detail.reason)))
  }
  show() {}
  showInactive() {}
  async loadFile(file,...args) {
    const result = await super.loadFile(file,...args)
    if (path.basename(file)==='pet.html') pet=this
    return result
  }
}
class NoTray { setToolTip() {} setImage() {} setContextMenu() {} }
const isolatedApp = new Proxy(app, {
  get(target,key) {
    if (key==='isPackaged') return true
    if (key==='getPath') return name => name==='userData'?dir:target.getPath(name)
    if (key==='setLoginItemSettings') return ()=>{throw Error('Unexpected system startup write')}
    const value=Reflect.get(target,key,target)
    return typeof value==='function'?value.bind(target):value
  },
})
const stub={...electron,app:isolatedApp,BrowserWindow:HiddenWindow,Tray:NoTray}
Module._load = function (request, parent, ...rest) {
  return request==='electron' && parent?.filename?.startsWith(archive+'/')
    ? stub : realLoad.call(this,request,parent,...rest)
}
process.on('uncaughtException', finish)
process.on('unhandledRejection', finish)
timer=setTimeout(()=>finish(Error('Packaged desktop did not render in time')),15_000)
try { require(path.join(archive,'build','main.js')) } catch(error) { finish(error) }
app.whenReady().then(async()=>{
  for(let i=0;i<90;i++){
    if(pet && !pet.isDestroyed()){
      const painted = await pet.webContents.executeJavaScript(`(() => {
        const c=document.querySelector('#sprite')
        return !!c && c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((n,i)=>i%4===3&&n>0)
      })()`)
      if(painted) return finish()
    }
    await new Promise(resolve=>setTimeout(resolve,100))
  }
  finish(Error('No visible guest sprite in the package'))
}).catch(finish)
