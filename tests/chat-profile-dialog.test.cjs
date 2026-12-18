const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path')
const read=name=>fs.readFileSync(path.join(__dirname,'../ui',name),'utf8')
test('closed friend profile cannot inherit the visible shared window grid or capture pointer events',()=>{
  assert.match(read('theme.css'),/\.pet-window\s*\{\s*display:\s*grid/)
  assert.match(read('chat.html'),/<dialog id="contact-profile-dialog" class="pet-window" aria-labelledby=/)
  assert.match(read('chat.css'),/#contact-profile-dialog:not\(\[open\]\)\s*\{\s*display:\s*none;?\s*\}/)
  assert.match(read('chat.css'),/\.chat-shell > dialog\[open\]\s*\{\s*display:\s*flex/)
})
test('X and native close clear stale data, do not erase a reopened profile, and switching group dismisses profile',()=>{
  const source=read('chat.js');let closed=0,marked=0;const ids={}
  const element=id=>ids[id]??=( {hidden:false,textContent:'old',n:0,replaceChildren(){this.n++},addEventListener(key,fn){this[key]=fn}} )
  const dialog={open:true,close(){this.open=false;closed++},addEventListener(type,fn){this[type+'Listener']=fn}}
  const ctx={document:{querySelector:element},profileDialog:dialog,profileGeneration:0,scheduleMarkRead(){marked++}}
  vm.runInNewContext(source.slice(source.indexOf("document.querySelector('#contact-profile-close').addEventListener"),source.indexOf('function showStatus(')),ctx)
  element('#contact-profile-close').click();assert.equal(closed,1)
  dialog.open=true;dialog.closeListener();assert.equal(ctx.profileGeneration,0)
  dialog.open=false;dialog.closeListener();assert.equal(ctx.profileGeneration,1);assert.equal(marked,1)
  assert.equal(element('#contact-profile-info').n,1);assert.equal(element('#contact-profile-actions').n,1);assert.equal(element('#contact-profile-status').hidden,true)
  assert.match(source,/const current = \(\) => version === profileGeneration && profileDialog.open/)
  const f=source.slice(source.indexOf('function switchConversation('),source.indexOf('  clearTimeout(heartGlowTimer)',source.indexOf('function switchConversation(')))+'}'
  ctx.selected={conversationId:'other'};dialog.open=true;vm.runInNewContext(f,ctx);ctx.switchConversation({conversationId:'group:new'});assert.equal(closed,2)
  assert.doesNotMatch(source,/profileDialog\.addEventListener\(['"]cancel['"][^\n]*preventDefault/)
})
