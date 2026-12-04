const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'pets-empty-conversation-'))
app.setPath('userData', profile)
const preload = join(profile, 'mock.cjs')
writeFileSync(preload, `
const { contextBridge } = require('electron')
contextBridge.exposeInMainWorld('pet', {
  onChatMessages() {}, rememberChatView() {}, closeChat() {},
  chatFriends: async () => ({ok:true,data:{friendships:[],requests:[],groups:[]}}),
  chatQuickReminders: async () => ({ok:false})
})
`)
let win
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, webPreferences: { preload, backgroundThrottling: false } })
  await win.loadFile(join(__dirname, '../ui/chat.html'))
  const result = await win.webContents.executeJavaScript(`(async () => {
    document.querySelector('#contacts-back').dispatchEvent(new Event('click'))
    const hiddenImmediately = document.querySelector('#conversation-back').parentElement.closest('[hidden]') !== null
    for(let i=0;i<120;i++){
      const dir = document.querySelector('#conversation-items')
      if(dir.innerText.includes('先去添加好友'))return {hiddenImmediately, showsDirectory:true}
      await new Promise(r=>setTimeout(r,15))
    }
    throw Error(document.body.innerText)
  })()`)
  assert.deepEqual(result, { hiddenImmediately: true, showsDirectory: true })
  console.log('PASS: returning with no selected conversation shows the directory, never a placeholder private chat')
  win.destroy()
  app.exit(0)
}).catch(e => { console.error(e); win?.destroy(); app.exit(1) })
process.on('exit', () => { try { rmSync(profile, { recursive: true, force: true }) } catch {} })
