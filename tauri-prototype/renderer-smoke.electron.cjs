const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const profile = mkdtempSync(join(tmpdir(), 'pets-tauri-renderer-'))
app.setPath('userData', profile)
const preload = join(profile, 'preload.js')
writeFileSync(preload, `
  window.prototypeCalls = []
  window.prototypeEvents = new Map()
  window.__TAURI__ = {
    core: { invoke: async (cmd,args) => {
      if (cmd === 'current_role') return { revision: 1, visual: { id:'chibi-glasses', displayName:'阿强' } }
      window.prototypeCalls.push(cmd)
      if (cmd === "send_desktop_heart" && args.client) return {ok:true}
    } },
    event: { listen: async (name, callback) => window.prototypeEvents.set(name, callback) },
  }
`)

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width:136, height:216, useContentSize:true, show:false,
    transparent:true, frame:false, webPreferences:{ preload, contextIsolation:false, backgroundThrottling:false } })
  await win.loadFile(join(__dirname, 'dist/ui/pet.html'))
  const state = await win.webContents.executeJavaScript(`
    (async () => {
      const canvas = document.querySelector('#sprite')
      const sum = () => {
        const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
        return data.filter((value,index) => index % 4 === 3 && value > 0).length
      }
      let pixels = 0
      for (let i = 0; i < 40 && !pixels; i++) {
        await new Promise(resolve => setTimeout(resolve, 30))
        pixels = sum()
      }
      const emit = (name,payload) => window.prototypeEvents.get(name)({payload})
      const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
      const heart=document.querySelector('#incoming-heart-effect')
      const nudge=document.querySelector('#incoming-text-effect')
      emit('prototype-incoming',[{kind:'heart',id:'1'.repeat(24),ttlMs:2000}])
      for(let i=0;i<20&&heart.hidden;i++) await pause(50)
      const heartVisible=!heart.hidden
      emit('prototype-effects-clear',null)
      for(let i=0;i<35&&!heart.hidden;i++) await pause(50)
      await pause(250)
      emit('prototype-typing', true)
      emit('prototype-incoming',[{kind:'text',id:'2'.repeat(24),ttlMs:3000}])
      const suppressedWhileTyping=nudge.hidden
      emit('prototype-effects-clear',null)
      emit('prototype-typing', false)
      await pause(280)
      const suppressedAfterReset=nudge.hidden
      emit('prototype-incoming',[{kind:'knock',id:'3'.repeat(24),ttlMs:1000}])
      const knockVisible=!nudge.hidden
      emit('prototype-effects-clear',null)
      emit('prototype-motion', 'wave')
      const mouse = (type,x,buttons) => new PointerEvent(type, { isPrimary:true, pointerId:1,
        button:0, screenX:x, screenY:10, buttons })
      canvas.setPointerCapture = () => {}
      canvas.dispatchEvent(mouse('pointerdown',10,1))
      canvas.dispatchEvent(mouse('pointermove',12,1))
      const before = window.prototypeCalls.length
      canvas.dispatchEvent(mouse('pointermove',16,1))
      canvas.dispatchEvent(mouse('pointermove',22,1))
      canvas.dispatchEvent(mouse('pointerup',22,0))
      const heartButton=document.querySelector('#pet-heart')
      heartButton.click()
      await pause(20)
      const sent=heartButton.classList.contains('is-lit')
      return { sent, heartVisible, suppressedWhileTyping, suppressedAfterReset, knockVisible, pixels, area:canvas.width*canvas.height, before, calls:window.prototypeCalls,
        width:canvas.getBoundingClientRect().width, height:canvas.getBoundingClientRect().height,
        remoteDisabled: !document.getElementById('pet-message').disabled && !document.getElementById('pet-heart').disabled }
    })()
  `)
  assert.ok(state.pixels > 100 && state.pixels < state.area, 'original Ah Qiang sprite renders with alpha')
  assert.deepEqual([state.width,state.height], [117,160])
  assert.equal(state.before, 0)
  assert.deepEqual(state.calls, ['drag_pet','send_desktop_heart'])
  assert.equal(state.remoteDisabled,true)
  assert.equal(state.sent,true)
  assert.equal(state.heartVisible,true)
  assert.equal(state.suppressedWhileTyping,true)
  assert.equal(state.suppressedAfterReset,true)
  assert.equal(state.knockVisible,true)
  console.log('PASS: original Ah Qiang sprites, canvas size and transparency; drag threshold, chat enabled, incoming heart/knock, busy suppression and queue reset (mock native bridge)')
  win.destroy()
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
process.on('exit', () => rmSync(profile,{recursive:true,force:true}))
