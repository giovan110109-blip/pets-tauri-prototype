const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.join(__dirname,'..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'pets-popup-surfaces-'))
app.setPath('userData',path.join(temp,'profile'))
const read = file => fs.readFileSync(path.join(root,file),'utf8')

app.whenReady().then(async () => {
  const win=new BrowserWindow({width:430,height:554,useContentSize:true,show:false,webPreferences:{contextIsolation:false}})
  try {
    for (const [page,ids,more] of [
      ['local-actions',['community','standard-assembly'],[]],
      ['chat',['contact-profile-dialog','quick-dialog'],['ui/pet-social.css']],
    ]) {
      const file=path.join(temp,page+'.html')
      fs.writeFileSync(file,read('ui/'+page+'.html').replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/g,''))
      await win.loadFile(file)
      for (const css of ['ui/theme.css','ui/'+page+'.css',...more,'tauri-prototype/dist/build/chat-controls.css','ui/feedback.css'])
        await win.webContents.insertCSS(read(css))
      const verdict=await win.webContents.executeJavaScript(`(() => {
        const outside=document.createElement('button');
        document.body.append(outside);
        const ids=${JSON.stringify(ids)};
        return ids.map(id=>{
          const panel=document.getElementById(id);
          panel.showModal();outside.focus();
          const result=[getComputedStyle(panel).boxShadow,getComputedStyle(panel,'::backdrop').backgroundColor,
            document.activeElement!==outside,getComputedStyle(panel).borderStyle];
          panel.close();
          return result;
        });
      })()`)
      assert.deepEqual(verdict,ids.map(()=>['none','rgba(0, 0, 0, 0)',true,'solid']))
      if(page==='local-actions'){
        await win.webContents.executeJavaScript(read('tauri-prototype/dist/build/chat-controls.js')+'\n;void 0;')
        const result=await win.webContents.executeJavaScript(`(async()=>{
          await customElements.whenDefined('wa-dialog');
          const confirm=document.getElementById('publish-action-confirm');
          await confirm.updateComplete;
          confirm.open=true;
          await new Promise(r=>setTimeout(r,260));
          const panel=confirm.shadowRoot.querySelector('[part~=dialog]');
          return [getComputedStyle(panel).boxShadow,getComputedStyle(panel,'::backdrop').backgroundColor,confirm.open];
        })()`)
        assert.deepEqual(result,['none','rgba(0, 0, 0, 0)',true])
      }
    }
  } finally { win.destroy() }
  console.log('Native and WebAwesome dialogs have no outer shadow or backdrop tint and remain modal.')
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
