const {readFileSync}=require('node:fs')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const test=require('node:test')
const vm=require('node:vm')
const source=readFileSync(join(__dirname,'../ui/pet.js'),'utf8')
const part=(start,end)=>{
  const a=source.indexOf(start),b=source.indexOf(end,a)
  assert.ok(a>=0&&b>a)
  return source.slice(a,b)
}
function setup(has=true) {
  const log=[],notes={hidden:true},timers=new Map()
  let serial=0
  const ctx=vm.createContext({
    canvas:{classList:{remove(){},add(){}}},performance:{now:()=>0},lowPower:false,document:{},MUSIC_RETURN_IDLE_MS:520, musicResumeTimer:undefined, musicNeedsIdle:false,
    clearTimeout:id=>timers.delete(id), setTimeout:(fn,ms)=>{timers.set(++serial,{fn,ms});return serial},
    MUSIC:'enjoyMusic', musicChoice:has?{builtIn:true,action:{id:'enjoyMusic'}}:undefined, musicChoiceRequest:0, musicRevision:0,isVisible:true,isMusicActive:false,pressedPointer:undefined,
    dragMotion:undefined,isTyping:false,isReminderMotion:false,currentMotion:'idle',
    role:{id:'jingjing',motions:has?{enjoyMusic:{sheet:'music.webp',frames:[0,1]}}:{}},
    roleSheets:new Map([['music.webp',{naturalWidth:768}]]), musicNotes:notes,
    incomingHeart:{hidden:true}, incomingText:{hidden:true},
    window:{pet:{incomingActionReady:()=>{},musicReady:(role,action)=>log.push(['ready',role,action]),onMusicAudio:fn=>{ctx.event=fn}}},
  })
  ctx.play=(name,restart)=>{
    if(name!==ctx.currentMotion||restart)log.push(['play',name])
    ctx.currentMotion=name; ctx.isReminderMotion=false; notes.hidden=name!=='enjoyMusic'
  }
  vm.runInContext(part('const RANK=', 'let isVisible =')+part('function hasMusicMotion()', 'function legacyMotionSheet(')+part('window.pet.onMusicAudio?.(', 'window.pet.onVisibility('),ctx)
  const runTimer=(ms)=>{const row=[...timers].find(([,value])=>value.ms===ms);assert.ok(row);timers.delete(row[0]);row[1].fn()}
  return {ctx,log,notes,timers,runTimer}
}
test('only the current role with the motion starts audio playback and notes',()=>{
  const {ctx,log,notes}=setup()
  ctx.reportMusicRole()
  ctx.event({roleId:'other',revision:1,active:true})
  assert.deepEqual(log,[['ready','jingjing','enjoyMusic']])
  ctx.event({roleId:'jingjing',revision:2,active:true})
  assert.equal(ctx.currentMotion,'enjoyMusic')
  assert.equal(notes.hidden,false)
  ctx.event({roleId:'jingjing',revision:1,active:false,immediate:true})
  assert.equal(notes.hidden,false,'stale event ignored')
  ctx.event({roleId:'jingjing',revision:3,active:false,immediate:true})
  assert.equal(ctx.currentMotion,'idle')
  assert.equal(notes.hidden,true)
})
test('a role without the dedicated action never animates on audio',()=>{
  const {ctx,log,notes}=setup(false)
  ctx.reportMusicRole()
  ctx.event({roleId:'jingjing',revision:1,active:true})
  assert.deepEqual(log,[['ready',null,null]])
  assert.equal(ctx.restingMotion(),'idle')
  assert.equal(notes.hidden,true)
})
test('bundled art never enables sound detection until explicitly checked',()=>{
  const {ctx,log,notes}=setup()
  ctx.musicChoice=undefined
  ctx.reportMusicRole()
  ctx.event({roleId:'jingjing',revision:1,active:true})
  assert.deepEqual(log,[['ready',null,null]])
  assert.equal(ctx.restingMotion(),'idle')
  assert.equal(notes.hidden,true)
})
test('a reminder is not interrupted; typing, drag and pointer activity override audio',()=>{
  const {ctx,log}=setup()
  ctx.isReminderMotion=true
  ctx.currentMotion='wave'
  ctx.event({roleId:'jingjing',revision:1,active:true})
  assert.deepEqual(log,[])
  ctx.isReminderMotion=false
  assert.equal(ctx.restingMotion(),'enjoyMusic')
  ctx.isTyping=true
  assert.equal(ctx.restingMotion(),'typing')
  ctx.isTyping=false
  ctx.dragMotion='runLeft'
  assert.equal(ctx.restingMotion(),'runLeft')
  ctx.dragMotion=undefined
  ctx.pressedPointer=1
  assert.equal(ctx.restingMotion(),'idle')
})

test('music runs at 25 fps for repeated seamless cycles and stops at the seam',()=>{
  const {ctx}=setup()
  const manifest=JSON.parse(readFileSync(join(__dirname,'../assets/roles/jingjing/pet.json'),'utf8'))
  const motion=manifest.motions.enjoyMusic
  assert.equal(motion.frames.length,28)
  assert.equal(motion.delayMs,40)
  assert.equal(motion.delayMs*motion.frames.length,1120)
  const rendered=[]
  let next,stopped=0
  Object.assign(ctx,{
    role:manifest,currentMotion:'idle',isMusicActive:true,
    roleSheets:new Map([[motion.sheet,{naturalWidth:manifest.cellWidth*motion.frames.length}]]),
    reminderMotions:{},reactionMotions:{},motions:{},context:{},localActionGeneration:0,
    frameTimer:undefined,idleTimer:undefined,nextIdleBlink:undefined,
    clearTimeout:()=>{},setTimeout:(fn,ms)=>{assert.equal(ms,40);next=fn},
    draw:(_,row,frame)=>{assert.equal(row,0);rendered.push(frame)},
    playResting:()=>stopped++,
  })
  vm.runInContext(part('function play(name,','sheet.onload'),ctx)
  ctx.play('enjoyMusic')
  const length=motion.frames.length
  for(let i=1;i<length*100;i++)next()
  assert.equal(stopped,0)
  assert.deepEqual(rendered,Array.from({length:length*100},(_,i)=>i%length))
  ctx.isMusicActive=false
  next()
  assert.equal(stopped,1)
  assert.equal(rendered.length,length*100)
})

test('an opted-in imported action loops for a role without native music art and respects stop',()=>{
  const {ctx}=setup(false)
  const image={naturalWidth:576,naturalHeight:208}, drawn=[]
  let next, rested=0
  Object.assign(ctx,{
    musicChoice:{image, action:{roleId:'jingjing'}, motion:{row:0,frames:[0,1,2],delayMs:40}},
    isMusicActive:true, reminderMotions:{},reactionMotions:{},motions:{},context:{},
    localActionGeneration:0,frameTimer:undefined,idleTimer:undefined,nextIdleBlink:undefined,
    clearTimeout:()=>{},setTimeout:(fn,ms)=>{assert.equal(ms,40);next=fn},
    drawLocalFrame:(source,action,index)=>{assert.equal(source,image);drawn.push(index)},
    playResting:()=>rested++,
  })
  assert.equal(ctx.restingMotion(),'enjoyMusic')
  vm.runInContext(part('function play(name,','sheet.onload'),ctx)
  ctx.play('enjoyMusic')
  for(let i=0;i<11;i++)next()
  assert.deepEqual(drawn,[0,1,2,0,1,2,0,1,2,0,1,2])
  ctx.isMusicActive=false
  next()
  assert.equal(rested,1)
})
test('incoming text without a peek motion still interrupts music and resumes only if sound remains',()=>{
  for(const stillActive of [true,false]){
    const {ctx,notes,log,timers,runTimer}=setup()
    ctx.role.motions.lookAround=undefined
    Object.assign(ctx,{
      currentMotion:'enjoyMusic',isMusicActive:true,sheet:{},
      canvas:{classList:{add:()=>{},remove:()=>{}}},canPlayIncomingAction:()=>true,
      incomingTextTimer:undefined,roleGeneration:1,
    })
    notes.hidden=false
    Object.assign(ctx.window.pet,{
      onIncomingText:fn=>ctx.receiveText=fn,incomingActionResult:()=>{},
    })
    vm.runInContext(part('function incomingBuiltInSheet(', 'window.pet.onIncomingHeart?.(')+
      part('function clearIncomingText()', 'window.pet.onIncomingConfirmation')+
      part('function playTextFeedback(', 'const football = '),ctx)
    ctx.receiveText(1)
    assert.equal(ctx.currentMotion,'idle')
    assert.equal(notes.hidden,true)
    assert.equal(ctx.incomingText.hidden,false)
    ctx.isMusicActive=stillActive
    runTimer(1400)
    assert.equal(ctx.incomingText.hidden,true)
    assert.equal(ctx.currentMotion,'idle')
    if (stillActive) runTimer(520)
    else assert.equal(timers.size,0)
    assert.deepEqual(log,stillActive?[['play','idle'],['play','enjoyMusic']]:[['play','idle']])
  }
})

test('finished reminder first rests; a second interruption restarts the entire idle pause',()=>{
  const {ctx,log,timers,runTimer}=setup()
  Object.assign(ctx,{currentMotion:'wave',isReminderMotion:true,isMusicActive:true})
  ctx.playResting()
  assert.deepEqual(log,[['play','idle']])
  assert.equal(timers.size,1)
  ctx.holdMusicResume()
  assert.equal(timers.size,0)
  Object.assign(ctx,{currentMotion:'local-action',isReminderMotion:true})
  ctx.playResting()
  assert.equal(ctx.currentMotion,'idle')
  runTimer(520)
  assert.equal(ctx.currentMotion,'enjoyMusic')
})

test('stop sound during the idle pause cancels the pending return',()=>{
  const {ctx,timers}=setup()
  Object.assign(ctx,{currentMotion:'wave',isReminderMotion:true,isMusicActive:true})
  ctx.playResting()
  assert.equal(timers.size,1)
  ctx.event({roleId:'jingjing',revision:1,active:false})
  assert.equal(timers.size,0)
  assert.equal(ctx.currentMotion,'idle')
})

test('native drag runs both directions, settles on release and waits before resuming music',()=>{
  const {ctx,log,runTimer}=setup()
  ctx.currentMotion='enjoyMusic'
  ctx.isMusicActive=true
  ctx.pressedPointer=4
  ctx.window.pet.onDragMotion=fn=>{ctx.nativeDrag=fn}
  vm.runInContext(part('window.pet.onDragMotion?.(', 'window.pet.onTyping('),ctx)
  ctx.nativeDrag('runRight')
  ctx.nativeDrag('runLeft')
  ctx.nativeDrag('idle')
  assert.equal(ctx.dragMotion,'idle')
  assert.equal(ctx.currentMotion,'idle')
  ctx.nativeDrag(null)
  assert.equal(ctx.dragMotion,undefined)
  assert.equal(ctx.pressedPointer,undefined)
  assert.deepEqual(log,[['play','runRight'],['play','runLeft'],['play','idle']])
  runTimer(520)
  assert.equal(ctx.currentMotion,'enjoyMusic')
})

function systemFixture() {
  const {ctx,log,timers}=setup()
  Object.assign(ctx,{
    windowVisible:true,systemAsleep:false,lowPower:false,
    canvas:{classList:{remove(){}}},stopHeartRain:()=>{},localActionGeneration:0,frameTimer:undefined,randomMotionPending:undefined,pendingHeartSheet:undefined,lastReceivedHeartId:undefined,
    clearIncomingHeart:()=>{},clearIncomingText:()=>{},stopKnockEffect:()=>{},showMessageNotice:()=>{},
    localTypingTimer:undefined,desktopTyping:false,clearFootball:()=>{},typingBricks:{clear:()=>{ctx.clearedBricks=(ctx.clearedBricks??0)+1}},
    idleTimer:undefined,lastIdleMotion:undefined,
  })
  Object.assign(ctx.window.pet,{
    onVisibility: fn=>{ctx.visibility=fn},
    onDesktopSystem: fn=>{ctx.system=fn},
  })
  vm.runInContext(part('function updateVisibility()', "canvas.addEventListener('pointerdown'")+
    part('function scheduleIdleMotion()', 'function play(name,'),ctx)
  return {ctx,log,timers}
}

test('sleep pauses audio readiness; wake respects a manually hidden pet',()=>{
  const {ctx,log}=systemFixture()
  ctx.currentMotion='enjoyMusic'
  ctx.isMusicActive=true
  ctx.system({asleep:true,lowPower:false})
  assert.equal(ctx.isVisible,false)
  assert.equal(ctx.isMusicActive,false)
  assert.equal(ctx.clearedBricks,1)
  assert.deepEqual(log[0],['ready',null,null])
  ctx.visibility(false)
  ctx.system({asleep:false,lowPower:false})
  assert.equal(ctx.isVisible,false)
  ctx.visibility(true)
  assert.equal(ctx.isVisible,true)
  assert.equal(ctx.currentMotion,'idle')
  assert.ok(log.some(line=>line.join(',')==='ready,jingjing,enjoyMusic'))
})

test('low battery suppresses only background idle scheduling without interrupting a reminder',()=>{
  const {ctx,log,timers}=systemFixture()
  ctx.currentMotion='wave'
  ctx.isReminderMotion=true
  ctx.system({asleep:false,lowPower:true})
  assert.deepEqual(log,[])
  assert.equal(ctx.clearedBricks,1)
  ctx.scheduleIdleMotion()
  assert.equal(timers.size,0)
  ctx.system({asleep:false,lowPower:false})
  ctx.scheduleIdleMotion()
  assert.equal(timers.size,1)
})
