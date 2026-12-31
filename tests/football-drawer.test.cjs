const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('350 × 406 interaction drawer preserves the visible chat and routes supported controls only', {skip: !fs.existsSync(chrome)}, () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pets-football-drawer-'))
  try {
    for (const name of ['theme.css','chat.css','pet-social.css','pet-social.js']) fs.copyFileSync(join(__dirname,'../ui',name),join(dir,name))
    const page = join(dir,'index.html')
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="chat.css"><link rel="stylesheet" href="pet-social.css">
    <style>.chat-shell {width:350px;height:406px;margin:0}.composer{height:84px}</style>
    <main class="chat-shell" data-active-chat="true"><header class="pet-titlebar">醒酒器</header><div class="chat-content"><div id="conversation-heading">好友</div><section id="conversation"><p>消息仍在</p></section>
    <footer class="composer"><button id="social-open" aria-expanded="false">互动</button></footer></div></main><output id="result"></output>
    <script>window.pet={socialList:async()=>({data:{canInteract:true,items:[]}})}</script><script src="pet-social.js"></script><script>(${browser.toString()})()</script>`)
    const result = spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--window-size=520,430',
      '--user-data-dir='+join(dir,'chrome'),'--virtual-time-budget=1200','--dump-dom',pathToFileURL(page).href],{encoding:'utf8',timeout:20000})
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/<output id="result">PASS<\/output>/, result.stdout.match(/<output id="result">[^<]*/)?.[0])
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})
function browser() {
  const check = (flag, text) => {if (!flag) throw new Error(text)}
  try {
    const drawer = document.querySelector('#chat-social-drawer')
    const trigger = document.querySelector('#social-open')
    const modal = document.querySelector('.pet-social-dialog')
    const tiles = () => [...drawer.querySelectorAll('.chat-social-tile')]
    const labels = () => tiles().map(x=>x.textContent).join(',')
    const peerId = 'b'.repeat(24)
    let sent = 0
    const base = {id:'friend',name:'好友',socialEnabled:true,games:{peerId,label:'好友'},onFootball:()=>sent++}
    petSocial.toggleDrawer(base)
    check(!drawer.hidden && !modal.open, 'picker must not open a modal')
    check(labels()==='送花,合照,五子棋,你画我猜','do not offer football on older servers')
    check(document.querySelector('#conversation').getBoundingClientRect().height>=100, 'chat squeezed out at minimum width')
    check(drawer.getBoundingClientRect().bottom <= document.querySelector('.composer').getBoundingClientRect().top, 'picker overlaps compose')
    check(trigger.getAttribute('aria-expanded')==='true', 'picker must announce expanded')
    petSocial.retainDrawer('other-thread')
    check(drawer.hidden && trigger.getAttribute('aria-expanded')==='false','must close on leaving the thread')
    petSocial.toggleDrawer({...base,footballEnabled:true})
    check(labels()==='送花,合照,踢足球,五子棋,你画我猜','all five expected tiles')
    tiles()[2].click()
    check(sent===1 && drawer.hidden,'football should dispatch once and close picker')
    petSocial.toggleDrawer(base)
    drawer.querySelector('.chat-social-drawer-record').click()
    check(modal.open && !drawer.querySelector('.pet-social-recent-list') && document.querySelector('#pet-social-title').textContent==='互动记录','history is kept behind its own entry')
    document.querySelector('[aria-label="返回互动菜单"]').click()
    check(!modal.open && !drawer.hidden,'back from records returns to drawer')
    petSocial.closeDrawer()
    const groupId='pet-group:'+'c'.repeat(24)
    petSocial.toggleDrawer({id:groupId,group:true,games:{groupId},footballEnabled:true,onFootball:()=>sent++})
    check(labels()==='你画我猜','no private actions in groups')
    document.querySelector('#result').textContent='PASS'
  } catch (error) { document.querySelector('#result').textContent='FAIL: '+error.message }
}

test('interaction history separates dates, photos and games with readable states', {skip: !fs.existsSync(chrome)}, () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pets-interaction-history-'))
  try {
    for (const name of ['theme.css','pet-social.css','pet-social.js']) fs.copyFileSync(join(__dirname,'../ui',name),join(dir,name))
    const page = join(dir,'index.html')
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="pet-social.css">
      <main class="chat-shell" data-active-chat="true"><div class="chat-content"><footer class="composer"><button id="social-open">互动</button></footer></div></main><output id="result"></output><script src="fixture.js"></script><script src="pet-social.js"></script><script>(${browserHistory.toString()})()</script>`)
    fs.writeFileSync(join(dir,'fixture.js'), `window.pet = {
      socialList:async()=>({data:{canInteract:true,items:[
       {id:'old',type:'visit',createdAt:'2026-12-12T08:00:00Z'},
       {id:'new',type:'visit',createdAt:'2026-12-14T08:00:00Z',canReplay:true},
       {id:'sent',type:'visit',mine:true,createdAt:'2026-12-14T08:00:00Z'},
       {id:'photo',type:'photo',status:'pending',createdAt:'2026-12-14T08:00:00Z'}]}}),
      gameRequest:async path=>({ok:true,data:{game:path.startsWith('gomoku')?{status:'expired'}:{status:'revealed'}}}),
    }`)
    const result = spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--window-size=350,540',
      '--user-data-dir='+join(dir,'chrome'),'--virtual-time-budget=1500','--dump-dom',pathToFileURL(page).href],{encoding:'utf8',timeout:20000})
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/<output id="result">PASS<\/output>/,result.stdout.match(/<output id="result">[^<]*/)?.[0])
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})
async function browserHistory() {
  const $ = s=>document.querySelector(s)
  const $$ = s=>[...document.querySelectorAll(s)]
  const check = (flag,text)=>{if(!flag)throw Error(text)}
  const tick = ()=>new Promise(resolve=>setTimeout(resolve,30))
  try {
    petSocial.toggleDrawer({id:'friend',name:'好友',socialEnabled:true,games:{peerId:'b'.repeat(24)}})
    $('.chat-social-drawer-record').click()
    await tick()
    const pick = kind=>$('.pet-social-filters [data-record-kind="'+kind+'"]').click()
    check($$('.pet-social-record-day').length===2,'received flowers group by two dates')
    check(!$('[data-social-id="sent"]') && !$('.pet-social-game-record'),'only received flowers on initial tab')
    check($('[data-social-id="new"] button').textContent==='看串门','visit action preserved')
    pick('sent')
    check(Boolean($('[data-social-id="sent"]'))&&!$('[data-social-id="new"]'),'sent tab is separate')
    pick('photo')
    check($('[data-social-id="photo"] [data-tone="pending"]').textContent==='等待对方确认','photo state is labeled')
    pick('games')
    await tick()
    check(!$('.pet-social-history-card')&&$$('.pet-social-game-record').length===2,'games replace flower/photo records')
    const expired = $('.pet-social-game-record [data-tone="muted"]')
    const finished = $('.pet-social-game-record [data-tone="done"]')
    check(expired.textContent==='邀请已超时'&&finished.textContent==='已揭晓','games have readable status')
    check(getComputedStyle(expired).backgroundColor!==getComputedStyle(finished).backgroundColor,'outcomes have different colors')
    const tab = $('.pet-social-filters')
    check(tab.scrollWidth<=tab.clientWidth,'four categories fit window')
    document.querySelector('#result').textContent='PASS'
  } catch (e) { document.querySelector('#result').textContent='FAIL: '+e.message }
}

test('desktop football works on an idle-only pet, sends only on click, and stays retryable', async () => {
  const vm = require('node:vm')
  const file = fs.readFileSync(join(__dirname,'../ui/pet.js'),'utf8')
  const section = file.slice(file.indexOf('const football = document.querySelector'), file.indexOf('window.pet.onContextGreeting'))
  const events = Object.create(null)
  const pending = []
  const ball = {hidden:true, animate(frames,opts) {this.frames=frames; this.opts=opts; return this.animation={cancel(){}}}}
  const reply = {classList:{toggle(){}},addEventListener(_,fn){this.click=fn},setAttribute(key,value){this[key]=value}}
  const wrapper = {hidden:true}
  const player = {footballQuick:async()=>{throw Error("No quick-return setting should be consulted")},onFootballArrival:fn=>events.arrival=fn,onFootballKick:fn=>events.kick=fn,onFootballClear:fn=>events.clear=fn,
    onFootballReplied:fn=>events.replied=fn,
    replyFootball(...args){pending.push(args); return Promise.resolve(pending.length===1 ? {ok:false,status:503} : {ok:true,data:{id:'kick'}})}}
  const context = {lowPower:false,canStartMotion:()=>true,RANK:{explicit:4},pressedPointer:undefined,window:{pet:player},document:{querySelector:sel=>({
    '#pet-football':wrapper,'#pet-football-reply':reply,'#pet-football-flight':ball,
  })[sel]},canPlayIncomingAction:()=>true,isTyping:false,isMusicActive:false,incomingBuiltInSheet:()=>undefined,
    canvas:{animate(){}},dragMotion:undefined,isVisible:true,clearTimeout:()=>{},setTimeout:()=>0,crypto:{randomUUID:()=>'stable'},play:()=>{throw Error('missing run must not animate character')}}
  vm.runInNewContext(section,context)
  events.arrival({id:'pass',conversationId:'friend',senderName:'阿甲',ttlMs:10_000})
  assert.equal(wrapper.hidden,true,'reply ball must not jump into view before landing')
  ball.animation.onfinish()
  assert.equal(wrapper.hidden,false)
  assert.doesNotMatch(fs.readFileSync(join(__dirname,'../ui/pet.html'),'utf8'),/pet-football-label|点球回踢/)
  assert.equal(pending.length,0)
  assert.ok(ball.frames.some(frame=>frame.transform.includes('rotate(')))
  await Promise.all([reply.click(),reply.click()])
  assert.equal(pending.length,1,'double click must not send twice')
  assert.equal(reply['aria-label'],'回踢失败，点球重试')
  assert.equal(wrapper.hidden,false)
  await reply.click()
  assert.deepEqual(pending,[['friend','pass','stable'],['friend','pass','stable']])
  assert.equal(wrapper.hidden,true)
  assert.equal(ball.opts.delay,0)
  ball.animation.onfinish()
  events.arrival({id:'next',conversationId:'friend',ttlMs:10_000})
  events.replied('next')
  assert.equal(wrapper.hidden,true)
  events.arrival({id:'session',conversationId:'friend',ttlMs:10_000})
  events.clear()
  assert.equal(wrapper.hidden,true)
  assert.equal(ball.hidden,true)
})

test('desktop overlay sends the ball past the pet window and the receiver sees it arrive from the screen edge', async () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(join(__dirname,'../ui/pet-visitor.js'),'utf8')
  const routes = []
  for (const [incoming, variant, targetX] of [[false,0,420],[true,0,420],[false,0,1020],[false,1,420],[false,2,420],[false,3,420]]) {
    let visit, next, done = 0, contact = 0
    const positions = []
    const ctx = {scale(){},clearRect(){},beginPath(){},ellipse(){},fill(){},save(){},
      translate(x,y){positions.push([x,y])},rotate(){},drawImage(ball){assert.equal(ball.src,'football-ball.svg')},restore(){}}
    const window = {innerWidth:1440,innerHeight:900,pet:{
      onSocialVisit(callback){visit=callback},finishSocialVisit(){done++},notifyFootballContact(){contact++}
    }}
    const sandbox = {window,document:{querySelector:()=>({getContext:()=>ctx})},
      Image:class {decode(){return Promise.resolve()}},matchMedia:()=>({matches:false}),
      performance:{now:()=>0},requestAnimationFrame(callback){next=callback;return 1},cancelAnimationFrame(){}}
    vm.runInNewContext(source,sandbox)
    await visit({football:true,incoming,variant,targetX,targetY:654,ballSize:32})
    for (const ms of [230,430,630,850,1060,1190,1310,1345]) { if (!done) next(ms) }
    assert.equal(positions[0][0], incoming ? 1456 : targetX)
    const x = positions.at(-1)[0]
    assert.ok(incoming ? Math.abs(x - targetX) < 10 : x > 1370)
    assert.ok(positions.every(([pos],i)=>i===0 || (incoming ? pos <= positions[i-1][0] : pos >= positions[i-1][0])))
    assert.ok(positions.some(([,y])=>y<653))
    if (!incoming && targetX === 420) routes.push(positions.map(([,y])=>Math.round(y)).join(','))
    assert.equal(done,1)
    assert.equal(contact,incoming ? 0 : 1)
  }
  assert.equal(new Set(routes).size,4,"four distinct desktop flight paths")
})

test('successive kicks shuffle four trajectories and use only a right-foot pose', async () => {
  const vm = require('node:vm')
  const file = fs.readFileSync(join(__dirname,'../ui/pet.js'),'utf8')
  const section = file.slice(file.indexOf('const football = document.querySelector'), file.indexOf('window.pet.onContextGreeting'))
  let kick, contact, landed
  const args = [], poses = []
  const math = Object.create(Math); math.random=()=>.65
  const ball = {hidden:true,animate(){ throw Error('desktop flight should be used') }}
  const nodes = {'#pet-football':{},'#pet-football-reply':{addEventListener(){}},'#pet-football-label':{},'#pet-football-flight':ball}
  vm.runInNewContext(section, {Math:math,lowPower:false,canStartMotion:()=>true,RANK:{explicit:4},pressedPointer:undefined,
    window:{pet:{onFootballKick:fn=>kick=fn,onFootballContact:fn=>contact=fn,onFootballLanded:fn=>landed=fn,
      playFootballOnDesktop:(...values)=>{args.push(values);return true}}},
    document:{querySelector:sel=>nodes[sel]},
    canvas:{animate(){throw Error("no sliding or running animation")}},
    canPlayIncomingAction:()=>true,isTyping:false,isMusicActive:false,dragMotion:undefined,
    incomingBuiltInSheet:()=>({naturalWidth:1}),isVisible:true,
    play:(motion,_a,_b,_c,pose)=>poses.push([motion,pose.holdMs]),clearTimeout(){},setTimeout:()=>1,
  })
  for (let i=0;i<5;i++) {
    kick({id:'test'+i})
    await Promise.resolve()
    assert.equal(poses.length,i)
    contact(i+1)
    landed(i+1)
  }
  assert.deepEqual(args,[[false,2,undefined,1,false],[false,1,undefined,2,false],[false,3,undefined,3,false],[false,0,undefined,4,false],[false,2,undefined,5,false]])
  assert.deepEqual(poses,Array.from({length:5},()=>['runRight',140]))
})

test('a contact pose draws one stride frame and returns to idle without playing the rest', () => {
  const vm = require('node:vm')
  const file = fs.readFileSync(join(__dirname,'../ui/pet.js'),'utf8')
  const section = file.slice(file.indexOf('function play(name,'), file.indexOf('sheet.onload ='))
  const drawn = []
  let next, resting = 0
  const ctx = {
    canvas:{classList:{remove(){}}},lowPower:false,pressedPointer:undefined,role:{},motions:{runRight:{row:1,frames:[0,1,2,3,4,5,6,7],delay:75,loop:true}},
    isVisible:true,currentMotion:'idle',isReminderMotion:false,isTyping:false,isMusicActive:false,localActionGeneration:0,
    nextIdleBlink:undefined,dragMotion:undefined,frameTimer:0,idleTimer:0,MUSIC:'enjoyMusic',musicNotes:null,
    reminderMotions:{},reactionMotions:{},context:{},sheetFilters:new Map(),legacyMotionSheet:()=>({naturalWidth:1}),
    holdMusicResume(){},clearTimeout(){},draw(_sheet,row,column){drawn.push([row,column])},
    setTimeout(callback,delay){assert.equal(delay,140);next=callback},playResting(){resting++},
  }
  vm.runInNewContext(file.slice(file.indexOf('const RANK='),file.indexOf('let isVisible =')) + section + '\nplay("runRight",true,false,true,{holdMs:140})',ctx)
  assert.deepEqual(drawn,[[1,2]])
  next()
  assert.deepEqual(drawn,[[1,2]])
  assert.equal(resting,1)
})

test('high passes and returns graze the head once and show orbiting stars; low or unlocated balls do not', async () => {
  const vm = require('node:vm')
  const file = fs.readFileSync(join(__dirname,'../ui/pet-visitor.js'),'utf8')
  const point=[418,530,25]
  for (const [head,variant,returned,shouldBump] of [[point,3,false,true],[point,3,true,true],[point,1,true,false],[null,3,true,false]]) {
    let visit, next, bumps=0, finished=0, stars=[], ball=[]
    const ctx = {scale(){},clearRect(){},beginPath(){},ellipse(){},fill(){},save(){},restore(){},
      moveTo(x,y){stars.push([x,y])},lineTo(){},closePath(){},stroke(){},rotate(){},translate(x,y){ball.push([x,y])},drawImage(){}}
    vm.runInNewContext(file,{
      window:{innerWidth:1200,innerHeight:800,pet:{onSocialVisit(fn){visit=fn},notifyFootballBump(){bumps++},finishSocialVisit(){finished++}}},
      document:{querySelector:()=>({getContext:()=>ctx})},Image:class {decode(){return Promise.resolve()}},
      matchMedia:()=>({matches:false}),performance:{now:()=>0},
      requestAnimationFrame(fn){next=fn;return 1},cancelAnimationFrame(){},
    })
    await visit({football:true,incoming:true,head,variant,returned,targetX:460,targetY:650,ballSize:32})
    next(0); next(360);assert.equal(stars.length,0)
    next(400)
    assert.equal(bumps,shouldBump ? 1 : 0)
    assert.equal(stars.length,shouldBump ? 3 : 0)
    if (shouldBump) {
      assert.ok(Math.hypot(ball.at(-1)[0]-418,ball.at(-1)[1]-530) < 25+16,'ball overlaps the modeled head boundary')
      const first=stars; stars=[]
      next(700)
      assert.equal(stars.length,3)
      assert.notDeepEqual(stars,first,'stars orbit instead of displaying a static image')
      next(1080)
      assert.deepEqual(ball.at(-1),[460,650],'ball settles at the existing reply position')
      stars=[]
    }
    next(1134)
    if (shouldBump) {
      assert.equal(stars.length,3)
      stars=[]
      next(1784)
    }
    assert.equal(stars.length,0)
    assert.equal(finished,1)
    assert.equal(bumps,shouldBump ? 1 : 0)
  }
})

test('the receiver exposes the reply ball only when its own overlay reports landing', async () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(join(__dirname,'../ui/pet.js'),'utf8')
  const section = source.slice(source.indexOf('const football = document.querySelector'), source.indexOf('window.pet.onContextGreeting'))
  const events = {}, overlay = [], gestures = []
  const math = Object.create(Math)
  math.random = () => .4
  const pixels = new Uint8ClampedArray(40*40*4)
  for (let y=4;y<36;y++) for (let x=12;x<28;x++) pixels[(y*40+x)*4+3]=255
  const reply = {classList:{toggle(){}},setAttribute(){}, addEventListener(_,fn){this.click=fn} }
  const wrapper = {}
  const player = {
    footballQuick:async()=>({ok:true,enabled:true}),onFootballArrival: fn=>events.arrival=fn, onFootballLanded: fn=>events.land=fn,
    onFootballContact: fn=>events.contact=fn,
    playFootballOnDesktop: (...args)=>{overlay.push(args); return true},
    replyFootball: async()=>({ok:true,data:{id:'return'}}),
  }
  vm.runInNewContext(section, {Math:math,lowPower:false,canStartMotion:()=>true,RANK:{explicit:4},pressedPointer:undefined,
    window:{pet:player}, document:{querySelector:sel=>({
      '#pet-football':wrapper, '#pet-football-reply':reply,
      '#pet-football-flight':{animate(){throw Error('unexpected fallback')}}
    })[sel]}, isVisible:true, dragMotion:undefined, isTyping:false, isMusicActive:false,
    context:{getImageData:()=>({data:pixels})},
    canvas:{width:40,height:40,offsetWidth:160,offsetHeight:160,offsetLeft:8,offsetTop:0,animate(...args){gestures.push(args)}}, canPlayIncomingAction:()=>true,
    incomingBuiltInSheet:()=>undefined, clearTimeout(){},setTimeout(){return 1},
    crypto:{randomUUID:()=>'test'},
  })
  events.arrival({id:'pass',conversationId:'friend',ttlMs:10_000})
  await Promise.resolve()
  assert.equal(wrapper.hidden,true)
  events.land(99)
  assert.equal(wrapper.hidden,true)
  events.land(1)
  assert.equal(wrapper.hidden,false)
  events.arrival({id:'second',conversationId:'friend',ttlMs:10_000,returned:true})
  events.arrival({id:'third',conversationId:'friend',ttlMs:10_000,returned:true})
  assert.equal(wrapper.hidden,true)
  const withoutVariant = ([incoming,,head,revision,returned])=>[incoming,head,revision,returned]
  assert.deepEqual(overlay.map(withoutVariant),[[true,undefined,1,false],[true,undefined,2,true]])
  events.land(2)
  await Promise.resolve()
  assert.equal(wrapper.hidden,true,'a newer ball waits for its own animation instead of appearing')
  assert.deepEqual(withoutVariant(overlay.at(-1)),[true,undefined,3,true])
  assert.equal(overlay.length,3,'all three incoming balls get a full animation')
  events.land(2)
  assert.equal(wrapper.hidden,true,'stale completion cannot skip the last ball')
  events.land(3)
  assert.equal(wrapper.hidden,false)
  await reply.click()
  assert.deepEqual(withoutVariant(overlay.at(-1)),[false,undefined,4,false])
  events.contact(1)
  assert.equal(gestures.length,0)
  events.arrival({id:'fourth',conversationId:'friend',ttlMs:10_000,returned:true})
  assert.equal(overlay.length,4,'new arrival cannot interrupt an outgoing kick')
  events.contact(4)
  assert.equal(gestures.length,1)
  events.land(4)
  const high = overlay.find(args=>args[0] && args[1]===3)
  assert.equal(high[4],true,'return passes can hit the head')
  assert.deepEqual(Array.from(high[2]),[86,40,30])
  assert.equal(high[3],5)
  assert.equal(gestures[0][1].duration,140)
  assert.deepEqual(overlay.filter(args=>args[0]).map(args=>args[1]).sort(),[0,1,2,3])
})

test('chat keeps only the one card per conversation across different football rallies without hiding other messages', () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(join(__dirname, '../ui/chat.js'), 'utf8')
  const entry = (id, sender, footballReplyTo) => ({
    message: { id, sender, footballReplyTo, kind:'text', interaction:'football' },
    row: {}, footballButton: sender === 'admin' ? {} : null, footballStatus: {},
  })
  const initial = entry('1', 'admin')
  const returned = entry('2', 'pet', '1')
  const pending = entry('3', 'admin', '2')
  const separate = entry('4', 'admin')
  const text = { message:{ id:'5', kind:'text' }, row:{} }
  const messages = new Map([pending, text, initial, separate, returned].map(item => [item.message.id,item]))
  const context = {messages, selected:{canSend:true}, friends:{footballVersion:1}, mode:null, sending:false, isGroup:()=>false,
    compareMessages:(a,b)=>a.id.localeCompare(b.id)}
  vm.createContext(context)
  vm.runInContext(source.slice(source.indexOf('function isFootball('), source.indexOf('// Older servers')) + '\nrefreshFootballCards()', context)
  assert.equal(initial.row.hidden,true)
  assert.equal(returned.row.hidden,true)
  assert.equal(pending.row.hidden,true)
  assert.equal(pending.footballButton.hidden,true)
  assert.equal(separate.row.hidden,false)
  assert.equal(separate.footballButton.hidden,false)
  assert.notEqual(text.row.hidden,true)
  assert.equal(messages.size,5)
  const next = entry('6','pet','3')
  messages.set('6',next)
  vm.runInContext('refreshFootballCards()',context)
  assert.equal(pending.row.hidden,true)
  assert.equal(next.row.hidden,false)
  assert.equal(separate.row.hidden,true)
})

test('returned ball enters off-screen and visibly rolls on the ground before landing', async () => {
  const vm = require('node:vm')
  const source = fs.readFileSync(join(__dirname,'../ui/pet-visitor.js'),'utf8')
  let visit,next,done=false
  const steps=[]
  const ctx = {scale(){},clearRect(){},beginPath(){},ellipse(){},fill(){},save(){},
    translate(x,y){steps.push([x,y])},rotate(angle){steps.at(-1).push(angle)},drawImage(){},restore(){}}
  vm.runInNewContext(source,{
    window:{innerWidth:1200,innerHeight:800,pet:{onSocialVisit(fn){visit=fn},finishSocialVisit(){done=true}}},
    document:{querySelector:()=>({getContext:()=>ctx})}, Image:class { decode(){return Promise.resolve()} },
    matchMedia:()=>({matches:false}),requestAnimationFrame(fn){next=fn;return 1},cancelAnimationFrame(){},
  })
  await visit({football:true,incoming:true,returned:true,variant:0,targetX:950,targetY:650,ballSize:32})
  for (const ms of [80,180,380,680,1160]) next(ms)
  assert.deepEqual(steps[0],[1216,650,0])
  assert.equal(steps.at(-1)[0],950)
  assert.ok(steps.every(([x,y,angle],i)=>y===650 && (i===0 || (x<steps[i-1][0] && angle<steps[i-1][2]))))
  assert.equal(done,false)
  next(1194)
  assert.equal(done,true)
})

test('the selected friend gets the ball on first click, with no confirmation and no in-flight or stale send',()=>{
  const vm=require('node:vm')
  const source=fs.readFileSync(join(__dirname,'../ui/chat.js'),'utf8')
  const start=source.indexOf('function beginFootball(')
  const end=source.indexOf('function refreshFootballCards',start)
  const calls=[]
  const state={selected:{conversationId:'friend-A'},friends:{footballVersion:1},canSend:()=>true,sending:false,isGroup:()=>false,sendCurrent:value=>{calls.push([state.selected.conversationId,value.kind]);state.sending=true}}
  vm.runInNewContext(source.slice(start,end),state)
  state.beginFootball({conversationId:'friend-B'})
  state.beginFootball({conversationId:'friend-A'})
  state.beginFootball({conversationId:'friend-A'})
  assert.deepEqual(calls,[['friend-A','football']])
})
