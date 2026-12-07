const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../ui/pet.js'), 'utf8')
const excerpt = (a,b) => {
  const start = source.indexOf(a), end = source.indexOf(b, start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start,end)
}
function fixture() {
  const output = [], requests = [], acks = [], classes = new Set()
  const local = {id:'local-file',roleId:'dong',imageUrl:'data:ok',frameWidth:192,frameHeight:208,frameCount:2}
  const settings = { text: local, knock: {builtIn:true,id:'wave',roleId:'dong'}, heart: {builtIn:true,id:'cheer',roleId:'dong'} }
  const role = {id:'dong',motions:Object.fromEntries(['lookAround','shy','wave','cheer'].map(name => [name,{sheet:name}]))}
  const heart = {hidden:true}, text = {hidden:true,toggleAttribute(){}}
  const reads = new Map(Object.keys(role.motions).map(name => [name,{naturalWidth:192,naturalHeight:208,complete:true}]))
  const pet = {
    onIncomingHeart: fn => ctx.receiveHeart = fn,
    onIncomingText: fn => ctx.receiveText = fn,
    onIncomingConfirmation:()=>{}, onMessageNotice:()=>{},
    incomingAction: async (id,event) => {requests.push([id,event]);return settings[event]},
    incomingActionPending:()=>true,
    incomingActionResult: (attempt,started) => acks.push([attempt,started]),
    incomingActionReady:()=>{}
  }
  class Image {
    async decode() {
      if (this.src !== 'data:ok') throw new Error('broken')
      this.naturalWidth=384
      this.naturalHeight=208
    }
  }
  const ctx=vm.createContext({
    window:{pet}, role, roleGeneration:1, roleSheets:reads, Image,
    incomingHeart:heart, incomingText:text, incomingHeartTimer:undefined, incomingTextTimer:undefined,
    pendingHeartSheet:undefined, isVisible:true, pressedPointer:undefined, dragMotion:undefined,
    isReminderMotion:false, isTyping:false,isMusicActive:true,currentMotion:'idle', MUSIC:'enjoyMusic',
    canvas:{classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}},
    play:(...args)=>output.push(['builtIn',...args]),
    playLocalAction:(action,ambient,image)=>output.push(['local',action.id,ambient,image.naturalWidth]),
    holdMusicResume:()=>{},playResting:()=>{}, clearTimeout:()=>{}, setTimeout:()=>0,
    messageNotice:undefined,messageNoticeTimer:undefined,
  })
  vm.runInContext(excerpt('function clearIncomingHeart()', 'window.pet.onMotion('),ctx)
  return {ctx,pet,settings,role,local,output,requests,acks,heart,text,classes}
}
test('message, knock and heart independently select the exact assigned action and retain feedback', async () => {
  const f=fixture()
  await f.ctx.receiveText(1,'a','text')
  await f.ctx.receiveText(2,'b','knock')
  await f.ctx.receiveHeart(3,'c')
  assert.deepEqual(f.requests,[['dong','text'],['dong','knock'],['dong','heart']])
  assert.deepEqual(f.output,[['local','local-file',false,384],['builtIn','wave',true,true,true],['builtIn','cheer',true,true,true]])
  assert.deepEqual(f.acks,[[1,true],[2,true],[3,true]])
  assert.equal(f.heart.hidden,false)
  assert.equal(f.text.hidden,true)
})
test('reset, missing action and invalid image or role use the original default', async () => {
  const f=fixture()
  f.settings.text={...f.local,imageUrl:'data:broken'}
  f.settings.knock=undefined
  f.settings.heart={builtIn:true,id:'wave',roleId:'other'}
  await f.ctx.receiveText(1,'a','text')
  await f.ctx.receiveText(2,'b','knock')
  await f.ctx.receiveHeart(3,'c')
  assert.deepEqual(f.output,[['builtIn','lookAround',true,false,true],['builtIn','lookAround',true,false,true],['builtIn','shy',true,true]])
})
test('a delayed art lookup cannot accept an event after a role switch or during drag', async () => {
  for (const flag of ['roleGeneration','dragMotion','cleared']) {
    const f=fixture()
    let release
    f.pet.incomingAction = () => new Promise(ok=>{release=ok})
    const pending=f.ctx.receiveText(1,'a','text')
    if (flag==='cleared') f.pet.incomingActionPending=()=>false
    else f.ctx[flag]=flag==='roleGeneration'?2:'runLeft'
    release(f.local)
    await pending
    assert.deepEqual(f.output,[])
    assert.deepEqual(f.acks,[[1,false]])
  }
})
test('a game reminder uses its own configured action and does not add a desktop text tip', async () => {
  const f=fixture()
  f.settings.interaction={builtIn:true,id:'cheer',roleId:'dong'}
  await f.ctx.receiveText(8,'game-1','interaction')
  assert.deepEqual(f.requests,[['dong','interaction']])
  assert.deepEqual(f.output,[['builtIn','cheer',true,true,true]])
  assert.deepEqual(f.acks,[[8,true]])
  assert.equal(f.text.hidden,true)
  f.settings.interaction=undefined
  await f.ctx.receiveText(9,'game-2','interaction')
  assert.deepEqual(f.output.at(-1),['builtIn','wave',true,true,true])
  assert.equal(f.text.hidden,true)
})
