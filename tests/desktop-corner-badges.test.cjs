const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const read=f=>fs.readFileSync(new URL('../ui/'+f,'file://'+__filename),'utf8')

test('the pet has one reminder affordance and no second unread or game layer',()=>{
  const html=read('pet.html'), css=read('pet.css')
  assert.equal([...html.matchAll(/id="pet-desk-pending"/g)].length,1)
  assert.doesNotMatch(html,/pet-games|pet-unread-envelope|pet-unread-dot|incoming-message-notice/)
  assert.doesNotMatch(css,/pet-games|pet-unread-envelope|incoming-message-notice/)
  assert.match(css,/#pet-desk-pending\[hidden\]\{display:none\}/)
})
function fixture(){
  const js=read('pet.js'),calls=[],hooks={}
  const btn=()=>({setAttribute(){}, addEventListener(_,fn){this.click=(detail=1)=>fn({detail})}})
  const badge=btn(),messageButton=btn()
  const pet={onChatUnread:fn=>hooks.unread=fn,onDeskCount:fn=>hooks.desk=fn,onGameNotices:fn=>hooks.game=fn,
    openDesktopReminder:()=>calls.push('dispatch'),openDeskPanel:()=>calls.push('panel'),openChat:x=>calls.push(x?'unread':'chat')}
  vm.runInNewContext(js.slice(js.indexOf('const reminderBadge='),js.indexOf('function clearHeartFeedback(')),
    {window:{pet},document:{querySelector:()=>badge},messageButton})
  return {calls,hooks,badge,pet}
}
test('one unread chat opens directly, while mixed or multiple badges dispatch to the reminder inbox',()=>{
  const {calls,hooks,badge}=fixture()
  hooks.desk({reminderCount:0,unreadChats:0});assert.equal(badge.hidden,true)
  hooks.unread(true);assert.equal(badge.textContent,'提醒 1');badge.click()
  hooks.desk({reminderCount:3,unreadChats:2});assert.equal(badge.textContent,'提醒 5');badge.click()
  assert.equal(badge.textContent,'提醒 5');badge.click(2)
  hooks.unread(false);assert.equal(badge.textContent,'提醒 3');badge.click()
  assert.deepEqual(calls,['unread','dispatch','dispatch'])
})
test('when the native count is unavailable legacy game rows still dedup, and unknown route falls back to panel',()=>{
  const {calls,hooks,badge,pet}=fixture()
  hooks.game([{kind:'draw',gameId:'aa',version:1},{kind:'draw',gameId:'aa',version:2}])
  assert.equal(badge.textContent,'提醒 1')
  delete pet.openDesktopReminder;badge.click()
  assert.deepEqual(calls,['panel'])
})

test('a game chat mirror and a game action are one item; exhausted or settled round drops away independently',()=>{
  const {calls,hooks,badge}=fixture()
  hooks.unread(true) // legacy aggregate still flags a game announcement in chat
  hooks.desk({reminderCount:1,unreadChats:0,unreadChatsExact:true})
  assert.equal(badge.textContent,'提醒 1');badge.click()
  assert.deepEqual(calls,['dispatch']) // a gameplay mirror is not a new chat
  hooks.desk({reminderCount:0,unreadChats:0,unreadChatsExact:true})
  assert.equal(badge.hidden,true)
  hooks.desk({reminderCount:2,unreadChats:1,unreadChatsExact:true})
  assert.equal(badge.textContent,'提醒 3');badge.click()
  hooks.desk({reminderCount:1,unreadChats:1,unreadChatsExact:true})
  assert.equal(badge.textContent,'提醒 2');badge.click()
  assert.deepEqual(calls,['dispatch','dispatch','dispatch'])
})
