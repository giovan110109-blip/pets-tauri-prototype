const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('desktop unread envelope replaces the toolbar dot only while the toolbar is hidden', {skip:!fs.existsSync(chrome)}, () => {
  const root = fs.mkdtempSync(join(tmpdir(),'pets-unread-envelope-'))
  try {
    const ui = join(root,'ui')
    fs.mkdirSync(ui)
    for (const name of ['pet.html','pet.js','pet.css','glass-heart.css','pet-motion-data.js','desktop-appearance.js']) {
      fs.copyFileSync(join(__dirname,'../ui',name),join(ui,name))
    }
    fs.writeFileSync(join(ui,'fixture.js'),'('+fixture.toString()+')()')
    const html = fs.readFileSync(join(ui,'pet.html'),'utf8')
      .replace('<script src="pet-motion-data.js">','<script src="fixture.js"></script><script src="pet-motion-data.js">')
      .replace('</body>','<output id="result"></output></body>')
    fs.writeFileSync(join(ui,'pet.html'),html)
    const out = spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking',
      '--user-data-dir='+join(root,'chrome'),'--virtual-time-budget=500',
      '--dump-dom',pathToFileURL(join(ui,'pet.html')).href],{encoding:'utf8',timeout:20_000})
    assert.equal(out.status,0,out.stderr)
    assert.match(out.stdout,/<output id="result">PASS<\/output>/,out.stdout.match(/<output id="result">[^<]*/)?.[0])
  } finally {
    fs.rmSync(root,{recursive:true,force:true})
  }
})

function fixture() {
  let unread, notice, visibility, toolbarChange, opens = 0
  window.pet = new Proxy({
    onChatUnread(callback) {unread = callback; callback(false)},
    openChat() {opens++},
    onVisibility(callback) {visibility = callback},
    onMessageNotice(callback) {notice = callback},
  },{get:(target,key)=>target[key] ?? (()=>{})})
  window.__TAURI__ = {
    core: {invoke: async name=>name === 'desktop_controls_visible' ? false : null},
    event: {listen: async (name,callback)=>{if(name === 'prototype-controls-visible') toolbarChange = callback}},
  }
  window.addEventListener('DOMContentLoaded',()=>setTimeout(()=>{
    const result = document.querySelector('#result')
    try {
      const toolbar = document.querySelector('.pet-actions')
      const dot = document.querySelector('#pet-unread-dot')
      const envelope = document.querySelector('#pet-unread-envelope')
      const check = (ok,label)=>{if(!ok)throw new Error(label)}
      const shown = el=>el.getClientRects().length>0
      check(!shown(toolbar) && !shown(envelope),'stored hidden toolbar without unread')
      unread(true)
      check(!shown(dot) && shown(envelope),'hidden toolbar with unread')
      const {left,top,width,height} = envelope.getBoundingClientRect()
      check(envelope.contains(document.elementFromPoint(left+width/2,top+height/2)),'envelope is an actual hit target')
      visibility(true)
      notice(true)
      const hint = document.querySelector('#incoming-message-notice')
      check(shown(hint) && hint.textContent==='新消息' && hint.getBoundingClientRect().right < left,'new-message hint is next to the envelope')
      notice(false)
      check(!shown(hint) && shown(envelope),'clearing the transient hint leaves unread entry')
      envelope.focus()
      check(document.activeElement===envelope,'envelope is keyboard accessible')
      envelope.click()
      check(opens===1 && shown(envelope),'click opens chat without marking read')
      toolbarChange({payload:true})
      check(shown(dot) && !shown(envelope),'visible toolbar shows only the existing dot')
      toolbarChange({payload:false})
      check(shown(envelope),'hiding the toolbar restores the still-unread envelope')
      unread(false)
      check(!shown(envelope) && dot.hidden,'reading clears both indicators')
      result.textContent='PASS'
    } catch (error) { result.textContent='FAIL: '+error.message }
  },20))
}
