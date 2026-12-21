const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8')
const scope={
  pet:['pet','desktop-only'],
  account:['account','chrome'],profile:['profile','chrome'],
  roles:['role-picker','chrome'],actions:['local-actions','chrome'],
  chat:['chat','chrome'],games:['games','native-close'],
  bubble:['bubble','dismiss'],timers:['personal-reminders','chrome'],
  visitor:['pet-visitor','transient'], 'mcp-settings':['mcp-settings','chrome'],
  'mcp-confirm':['feedback-window','shared-dialog'],'update-prompt':['update-prompt','chrome'],
  'desktop-feedback':['feedback-window','shared-dialog'],'desk-panel':['desk-panel','chrome'],
  'settings-hub':['settings-hub','chrome'],
}
test('all registered windows are classified: shared custom controls or an explicit platform/transient role',()=>{
  const ids=JSON.parse(read('tauri-prototype/capabilities/pet.json')).windows
  assert.deepEqual(Object.keys(scope).sort(),ids.sort())
  for(const [page,kind] of Object.values(scope)){
    const html=read('ui/'+page+'.html')
    const chrome=[...html.matchAll(/<button\b[^>]*\bdata-pet-(?:close|back)\b[^>]*>/g)]
    if(['chrome','native-close'].includes(kind))assert.ok(chrome.length,page)
    if(kind==='chrome')assert.match(html,/data-pet-close/)
    if(chrome.length)assert.match(html,/href="feedback.css"/)
    for(const [button] of chrome){
      assert.match(button,/aria-label="[^"]+"/,page)
      assert.match(button,/title="[^"]+"/,page)
    }
  }
  const room=read('tauri-prototype/src/game_room.rs').split('WebviewWindowBuilder::new')[1].split('.build()')[0]
  assert.doesNotMatch(room,/decorations\(false\)/)
  assert.match(read('ui/bubble.html'),/知道了/)
  assert.match(read('ui/feedback-window.js'),/petFeedback.confirm/)
})
test('games keeps the shared back button and moves secondary actions into one menu',()=>{
  const html=read('ui/games.html')
  assert.match(html,/data-pet-back id="home" aria-label="返回游戏大厅"/)
  assert.doesNotMatch(html,/data-pet-tabs/)
  assert.match(html,/<details id="more">[\s\S]*id="showRecords"[\s\S]*id="showScores"[\s\S]*class="pet-setting-switch" id="mute"[\s\S]*<\/details>/)
})
test('custom navigation uses one 34px style, a visible focus ring and a graphic that is not a text glyph',()=>{
  const css=read('ui/feedback.css')
  assert.match(css,/button:is\(\[data-pet-close\],\[data-pet-back\]\) \{/)
  assert.match(css,/width: var\(--pet-titlebar-close-size, 34px\)/)
  assert.match(css,/button:is\(\[data-pet-close\],\[data-pet-back\]\):focus-visible \{ outline: 2px/)
  assert.match(css,/button\[data-pet-back\]::before/)
  assert.doesNotMatch(read('ui/desk-panel.html'),/>×<\/button>/)
  assert.doesNotMatch(read('ui/local-actions.html'),/>×<\/button>/)
  assert.doesNotMatch(read('ui/chat.html'),/close-message-search[^>]*>×/)
  for(const game of ['game-draw','game-gomoku'])assert.match(read('ui/'+game+'.js'),/dataset\.petBack\s*=\s*'/)
})
