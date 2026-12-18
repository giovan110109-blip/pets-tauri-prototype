const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../ui/pet.js'), 'utf8')
const excerpt = (a,b) => {
  const start = source.indexOf(a), end = source.indexOf(b, start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start,end)
}
function solidAlpha(width,height,left,top,right,bottom) {
  const data=new Uint8ClampedArray(width*height*4)
  for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)data[(y*width+x)*4+3]=255
  return data
}
function fixture() {
  const output = [], requests = [], acks = [], classes = new Set()
  const local = {id:'local-file',roleId:'dong',imageUrl:'data:ok',frameWidth:192,frameHeight:208,frameCount:2}
  const settings = { text: local, knock: {builtIn:true,id:'wave',roleId:'dong'}, heart: {builtIn:true,id:'cheer',roleId:'dong'} }
  const role = {id:'dong',motions:Object.fromEntries(['lookAround','shy','wave','cheer'].map(name => [name,{sheet:name}]))}
  const heart = {hidden:true}, rain = {hidden:true}, waves = {hidden:true,style:{},dataset:{}}, text = {hidden:true,toggleAttribute(){}}
  const timers = new Map(); let serial = 0
  const reads = new Map(Object.keys(role.motions).map(name => [name,{naturalWidth:192,naturalHeight:208,complete:true}]))
  const pet = {
    onIncomingHeart: fn => ctx.receiveHeart = fn,
    onHeartRainReplay: fn => ctx.replayRain = fn,
    onKnockReplay: fn => ctx.replayKnock = fn,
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
    document:{querySelector:()=>null}, window:{pet}, role, roleGeneration:1, roleSheets:reads, Image,
    incomingHeart:heart, heartRain:rain, knockTap:waves, incomingText:text, incomingHeartTimer:undefined, incomingTextTimer:undefined,
    pendingHeartSheet:undefined, isVisible:true, pressedPointer:undefined, dragMotion:undefined,
    isReminderMotion:false, isTyping:false,isMusicActive:true,currentMotion:'idle', MUSIC:'enjoyMusic',
    context:{getImageData:()=>({data:solidAlpha(32,32,11,7,24,30)})},
    canvas:{width:32,height:32,clientWidth:160,clientHeight:160,offsetLeft:8,offsetTop:0,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}},
    play:(...args)=>{if(args.length===6){assert.equal(args.pop(),2);assert.equal(args.pop(),undefined)}output.push(['builtIn',...args]);return true},
    playLocalAction:(action,ambient,image)=>output.push(['local',action.id,ambient,image.naturalWidth]),
    holdMusicResume:()=>{},playResting:()=>{}, clearTimeout:id=>timers.delete(id),
    setTimeout:(fn,ms)=>{timers.set(++serial,{fn,ms});return serial},
    lowPower:false,
  })
  vm.runInContext(excerpt('const RANK=', 'function queueScheduled(')+excerpt('function clearIncomingHeart(', 'window.pet.onMotion('),ctx)
  return {ctx,pet,settings,role,local,output,requests,acks,heart,rain,waves,text,classes,timers}
}
test('message, knock and heart independently select the exact assigned action and retain feedback', async () => {
  const f=fixture()
  await f.ctx.receiveText(1,'a','text')
  ;[...f.timers.values()].find(t=>t.ms===1400).fn()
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
  ;[...f.timers.values()].find(t=>t.ms===1400).fn()
  await f.ctx.receiveText(2,'b','knock')
  await f.ctx.receiveHeart(3,'c')
  assert.deepEqual(f.output,[['builtIn','lookAround',true,true,true],['builtIn','lookAround',true,true,true],['builtIn','shy',true,true]])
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

test('slower rain survives the old 1.4s action window; replay plays the selected action without acknowledging another message', async () => {
  const f = fixture()
  await f.ctx.receiveHeart(3,'heart-1')
  assert.equal(f.heart.hidden,false)
  assert.equal(f.rain.hidden,false)
  ;[...f.timers.values()].find(t=>t.ms===1400).fn()
  assert.equal(f.heart.hidden,true)
  assert.equal(f.rain.hidden,false)
  ;[...f.timers.values()].find(t=>t.ms===2900).fn()
  assert.equal(f.rain.hidden,true)
  await f.ctx.replayRain()
  assert.equal(f.rain.hidden,false)
  assert.equal(f.heart.hidden,false)
  assert.deepEqual(f.acks,[[3,true]])
  assert.deepEqual(f.output,[['builtIn','cheer',true,true,true],['builtIn','cheer',true,true,true]])
  f.ctx.isVisible=false
  f.ctx.clearIncomingHeart()
  await f.ctx.replayRain()
  assert.equal(f.rain.hidden,true)
})

test('local replay uses the normal default or custom motion and does not interrupt an active reminder', async () => {
  const f=fixture()
  f.settings.heart=undefined
  await f.ctx.replayRain()
  assert.deepEqual(f.output,[['builtIn','shy',true,true]])
  f.ctx.clearIncomingHeart()
  f.settings.heart=f.local
  await f.ctx.replayRain()
  assert.deepEqual(f.output.at(-1),['local','local-file',false,384])
  f.ctx.clearIncomingHeart()
  vm.runInContext('motionRank=RANK.reminder',f.ctx)
  await f.ctx.replayRain()
  assert.equal(f.rain.hidden,false)
  assert.equal(f.output.length,2)
  assert.deepEqual(f.acks,[])
})

test('knock replay uses the assigned or default action locally without adding an ack', async () => {
  const f=fixture()
  await f.ctx.receiveText(1,'knock-1','knock')
  assert.equal(f.waves.hidden,false)
  assert.equal(f.waves.style.top,'40px')
  assert.deepEqual(f.output,[['builtIn','wave',true,true,true]])
  const off=[...f.timers.values()].find(t=>t.ms===540)
  assert.ok(off)
  off.fn()
  assert.equal(f.waves.hidden,true)
  ;[...f.timers.values()].find(t=>t.ms===1400).fn()
  await f.ctx.replayKnock()
  assert.equal(f.waves.hidden,false)
  assert.deepEqual(f.output.at(-1),['builtIn','wave',true,true,true])
  f.ctx.clearIncomingText()
  f.settings.knock=undefined
  await f.ctx.replayKnock()
  assert.deepEqual(f.output.at(-1),['builtIn','lookAround',true,true,true])
  f.ctx.clearIncomingText()
  f.settings.knock=f.local
  await f.ctx.replayKnock()
  assert.deepEqual(f.output.at(-1),['local','local-file',false,384])
  vm.runInContext('motionRank=RANK.reminder',f.ctx)
  await f.ctx.replayKnock()
  assert.equal(f.waves.hidden,false)
  assert.equal(f.output.length,4)
  assert.deepEqual(f.acks,[[1,true]])
  f.ctx.isVisible=false
  vm.runInContext('stopKnockEffect()',f.ctx)
  await f.ctx.replayKnock()
  assert.equal(f.waves.hidden,true)
})

test('a knock lands on the rendered silhouette, not a fixed desktop point',()=>{
  const f=fixture()
  const get=(data)=>JSON.parse(JSON.stringify(f.ctx.findKnockAnchor(data,32,32)))
  assert.deepEqual(get(solidAlpha(32,32,10,7,22,26)),{x:15,y:8})
  assert.deepEqual(get(solidAlpha(32,32,15,15,27,30)),{x:20,y:16})
  assert.equal(get(new Uint8ClampedArray(32*32*4)),null)
})


test('knock without the original default uses a real role action and keeps sparks separate', async () => {
  const f=fixture()
  f.settings.knock=undefined
  delete f.role.motions.lookAround
  await f.ctx.receiveText(1,'first','knock')
  assert.deepEqual(f.output,[['builtIn','wave',true,true,true]])
  assert.deepEqual(f.acks,[[1,true]])
  assert.equal(f.waves.hidden,false)
  assert.equal(f.classes.has('knock-tapped'),true)
  const off=[...f.timers.values()].find(t=>t.ms===540)
  off.fn()
  assert.equal(f.classes.has('knock-tapped'),false)
  // Finishing the effect did not switch to idle or start another motion.
  assert.equal(f.output.length,1)
})
