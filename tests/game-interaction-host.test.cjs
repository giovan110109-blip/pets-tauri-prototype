const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const chrome=process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
test('real interaction dialog opens both games for friends, Draw only for groups and the correct inbox destination', {skip:!fs.existsSync(chrome)}, () => {
  const dir=fs.mkdtempSync(join(tmpdir(),'pets-game-host-'))
  const names=['theme.css','chat.css','pet-social.css','desktop-popup-resize.css','game-gomoku.css','game-draw.css','game-gomoku.js','game-draw.js','pet-social.js']
  try{
    for(const name of names)fs.copyFileSync(join(__dirname,'../ui',name),join(dir,name))
    const html=join(dir,'test.html')
    fs.writeFileSync(html,'<!doctype html><meta charset=utf-8><style>body{margin:0}dialog{width:calc(100vw - 12px)!important;max-width:342px}</style>'+
      names.filter(x=>x.endsWith('.css')).map(x=>'<link rel="stylesheet" href="'+x+'">').join('')+
      '<button id="start">打开</button><output id="result"></output><script>('+fixture.toString()+')()</script>'+
      names.filter(x=>x.endsWith('.js')).map(x=>'<script src="'+x+'"></script>').join('')+
      '<script>('+run.toString()+')()</script>')
    const out=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--window-size=520,526',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=8000','--dump-dom',pathToFileURL(html).href],
      {encoding:'utf8',timeout:20000})
    assert.equal(out.status,0,out.stderr)
    assert.match(out.stdout,/<output id="result">PASS<\/output>/,out.stdout.slice(-3000))
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
function fixture(){
  const a='a'.repeat(24),b='b'.repeat(24), group='pet-group:'+'c'.repeat(24)
  window.hostTest={a,b,group,paths:[],invite:false,expiryReads:0}
  window.pet={
    socialList:async ()=>({ok:true,data:{items:[],more:false,canInteract:true}}),
    onGameNotices:callback=>{window.hostTest.notice=callback},
    gameRequest:async (path,body)=>{
      window.hostTest.paths.push(path)
      if(path==='draw/terms')return {ok:true,data:{terms:[{id:'paper-plane',label:'纸飞机'}]}}
      if(path==='gomoku/resign'){
        window.hostTest.resignBody=body
        const current=window.hostTest.liveBoard
        window.hostTest.liveBoard={...current,status:'won',version:current.version+1,turn:null,
          canResign:false,endReason:'resigned',resignedBy:current.you,winner:current.you==='white'?'black':'white'}
        return {ok:true,data:{game:structuredClone(window.hostTest.liveBoard)}}
      }
      if(path==='gomoku/decline'){
        window.hostTest.declineBody=body
        return {ok:true,data:{game:{id:'invite',version:2,status:'declined',moves:[],you:'white',turn:null}}}
      }
      if(path.startsWith('gomoku?') && window.hostTest.invite==='declinable')return {ok:true,data:{game:{
        id:'invite',version:1,status:'active',you:'white',turn:'white',moves:[{x:7,y:7,player:'black'}],
        invite:{canCancel:false,canDecline:true,remainingMs:240000},
      }}}
      if(path==='gomoku/cancel')return {ok:true,data:{game:{id:'id',version:2,status:'cancelled',moves:[],you:'black',turn:null}}}
      if(path==='draw/cancel')return {ok:true,data:{game:{id:'drawing',version:2,status:'cancelled',isDrawer:true}}}
      if(path.startsWith('gomoku?') && window.hostTest.liveBoard)
        return {ok:true,data:{game:structuredClone(window.hostTest.liveBoard)}}
      if(path.startsWith('gomoku?') && window.hostTest.invite==='short'){
        const active=window.hostTest.expiryReads++===0
        return {ok:true,data:{game:{id:'short',version:1,status:active?'active':'expired',moves:[],you:'white',
          turn:active?'white':null,...(active?{invite:{remainingMs:80,canCancel:false}}:{})}}}
      }
      if(path.startsWith('gomoku'))return {ok:true,data:{game:{
        id:'id',version:1,status:'active',moves:[{x:7,y:7,player:'black'}],you:window.hostTest.invite?'black':'white',turn:'white',winner:null,winningLine:[],
        ...(window.hostTest.invite?{invite:{remainingMs:240000,canCancel:true}}:{}),
      }}}
      if(path.startsWith('draw?'))return {ok:true,data:{game:{
        id:'drawing',status:'active',isDrawer:window.hostTest.invite,
        ...(window.hostTest.invite?{invite:{remainingMs:240000,canCancel:true}}:{}),eligibleCount:2,correctCount:0,
        strokes:[{color:'#362c24',width:4,points:[[.1,.1],[.9,.8]]}],
      }}}
      return {ok:true,data:{game:null}}
    }
  }
}
async function run(){
  const el=document.querySelector('#result')
  const {a,b,group,paths,notice}=window.hostTest
  const wait=()=>new Promise(resolve=>setTimeout(resolve,10))
  const check=(answer,reason)=>{if(!answer)throw Error(reason)}
  const node=()=>document.querySelector('.pet-social-dialog')
  const buttons=()=>[...node().querySelectorAll('button')]
  const button=label=>buttons().find(e=>e.textContent.trim()===label)
  const state=()=>document.querySelector('#pet-social-title').textContent
  try{
    window.petSocial.open('pet-friends:'+a+':'+b,'好友',2,'',{peerId:b,label:'好友'})
    await wait()
    check(button('五子棋')&&button('你画我猜'),'friend entries')
    button('送一朵花').click();await wait()
    check(node().textContent.includes('让你当前的桌宠给「好友」送一朵花？') &&
      !node().textContent.includes('不公开素材') && button('送花'),'flower confirmation remains; additional line removed')
    button('返回').click();await wait()
    button('五子棋').click();await wait()
    check(state()==='五子棋'&&paths.includes('gomoku?peerId='+b),'friend board opens')
    check(node().scrollWidth<=node().clientWidth+1,'dialog width')
    check(node().querySelector('.pet-social-header').hasAttribute('data-popup-drag'),'game title is a drag handle')
    node().querySelector('.pet-social-header-back').click()
    button('全部记录').click();await wait()
    button('游戏').click();await wait()
    check(button('五子棋轮到你'),'game history includes state')
    window.petSocial.openGroup(group,'摄影群')
    check(state()==='群互动'&&button('你画我猜')&&!button('五子棋')&&!button('送一朵花'),'group only Draw')
    button('你画我猜').click();await wait()
    check(state()==='你画我猜'&&paths.includes('draw?groupId='+encodeURIComponent(group)),'group game API')
    const form=node().querySelector('.pet-draw-footer')
    const scroll=node().querySelector('.pet-social-body')
    const box=node().querySelector('.pet-draw-board-preview').getBoundingClientRect()
    check(form && form.getBoundingClientRect().bottom + 7 <= scroll.getBoundingClientRect().bottom,
      'guess button is fully visible on a short window')
    check(Math.abs(box.width / box.height - 1.5) < .03,'preview preserves drawing proportions')
    node().close();await wait()
    notice([{kind:'draw',gameId:'d'.repeat(24),version:1,groupId:group}])
    check(!node().open,'notice does not pop the dialog')
    window.petSocial.openInbox(()=> '摄影群')
    check(state()==='好友互动'&&button('摄影群 · 你画我猜待猜'),'desktop inbox targets group')
    button('摄影群 · 你画我猜待猜').click();await wait()
    check(state()==='你画我猜','inbox opens correct game')
    node().querySelector('.pet-social-header-back').click()
    check(state()==='好友互动','back returns to inbox')
    notice([])
    const before = paths.length
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    check(state()==='五子棋' && paths.slice(before).join() === 'gomoku?peerId='+b,'reminder directly opens existing board without starting a round')
    node().querySelector('.pet-social-header-back').click()
    check(state()==='桌宠互动' && button('五子棋'),'back from reminder returns to the game list')
    window.petSocial.openGameFromReminder('gomoku',{groupId:group,label:'摄影群'})
    check(state()==='桌宠互动','Gomoku reminder cannot target a group')
    window.petSocial.openGameFromReminder('draw',{groupId:group,label:'摄影群'})
    await wait()
    check(state()==='你画我猜' && paths.includes('draw?groupId='+encodeURIComponent(group)),'group reminder opens Draw directly')
    window.hostTest.invite=true
    window.petSocial.open('pet-friends:'+a+':'+b,'好友',2,'',{peerId:b,label:'好友'})
    await wait()
    button('五子棋').click();await wait()
    check(button('取消邀请') && !button('结束对局') && node().querySelector('.pet-gomoku-invite-clock').textContent.includes('4:00'), 'Gomoku shows waiting deadline and host cancel')
    button('取消邀请').click();await wait()
    check(paths.includes('gomoku/cancel') && node().textContent.includes('邀请已取消') && button('再来一局'),'Gomoku cancel and restart')
    window.petSocial.openGroup(group,'摄影群')
    button('你画我猜').click();await wait()
    check(button('取消邀请') && node().querySelector('.pet-draw-invite-clock').textContent.includes('4:00'), 'Draw shows waiting deadline and host cancel')
    button('取消邀请').click();await wait()
    check(paths.includes('draw/cancel') && node().textContent.includes('邀请已取消') && button('再发一张画'),'Draw cancel and restart')
    window.hostTest.invite='short'
    window.petSocial.open('pet-friends:'+a+':'+b,'好友',2,'',{peerId:b,label:'好友'})
    await wait()
    button('五子棋').click();await wait()
    check(!button('取消邀请')&&node().textContent.includes('落子即应邀'),'guest cannot cancel')
    await new Promise(resolve=>setTimeout(resolve,1300))
    check(node().textContent.includes('邀请已超时')&&button('再来一局'),'clock triggers expiry refresh and unlocks restart')
    window.hostTest.invite=false
    window.hostTest.liveBoard={id:'live',version:1,status:'active',you:'black',turn:'white',
      moves:[{x:7,y:7,player:'black'}],winningLine:[]}
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    check(node().textContent.includes('等好友落子'),'starts with only local stone')
    const noOtherReads=paths.length
    notice([{kind:'gomoku',peerId:a,gameId:'other',version:2}]);await wait()
    check(paths.length===noOtherReads,'other conversations do not reload this board')
    const moves=window.hostTest.liveBoard.moves
    window.hostTest.liveBoard={...window.hostTest.liveBoard,version:2,turn:'black',moves:[...moves,{x:8,y:8,player:'white'}]}
    notice([{kind:'gomoku',peerId:b,gameId:'live',version:2}]);await wait()
    check(paths.length===noOtherReads+1 && node().textContent.includes('好友最新一手 · I9') &&
      node().textContent.includes('轮到你了'),'push notice reloads the matching board without waiting for its timer')
    const beforeStale=paths.length
    notice([{kind:'gomoku',peerId:b,gameId:'live',version:2}]);await wait()
    check(paths.length===beforeStale,'duplicate revisions do not pull again')
    window.hostTest.liveBoard={...window.hostTest.liveBoard,version:3,turn:'white',moves:[...window.hostTest.liveBoard.moves,
      {x:7,y:9,player:'black'}]}
    notice([{kind:'gomoku',peerId:b,gameId:'live',version:3}]);await wait()
    window.hostTest.liveBoard={...window.hostTest.liveBoard,version:4,status:'won',winner:'white',turn:null,
      moves:[...window.hostTest.liveBoard.moves,{x:9,y:9,player:'white'}]}
    notice([])
    await new Promise(resolve=>setTimeout(resolve,2550))
    check(node().textContent.includes('好友赢了') && button('再来一局'),
      'silent fallback picks up a finishing move without a turn reminder')
    // White can end the game even while it is black's turn.
    window.hostTest.liveBoard={id:'end',version:7,status:'active',you:'white',turn:'black',canResign:true,
      moves:[{x:7,y:7,player:'black'},{x:8,y:8,player:'white'}],winningLine:[]}
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    check(button('结束对局')&&!button('结束对局').disabled,'either player can end out of turn')
    button('结束对局').click()
    check(button('确认认输') && node().textContent.includes('结束后按认输处理'),'first click just explains result')
    check(!paths.includes('gomoku/resign'),'opening confirmation must not end the game')
    button('继续下棋').click()
    check(!button('确认认输') && !paths.includes('gomoku/resign'),'cancel keeps the game active')
    button('结束对局').click()
    button('确认认输').click();await wait()
    check(window.hostTest.resignBody?.peerId===b && window.hostTest.resignBody?.gameId==='end' &&
      window.hostTest.resignBody?.version===7,'resignation sends the displayed game and revision')
    check(node().textContent.includes('你已认输，本局结束') && !button('结束对局') &&
      !button('确认落子') && button('再来一局'),'resigning player sees result and rematch')
    window.hostTest.liveBoard={id:'peer-ends',version:3,status:'active',you:'black',turn:'black',canResign:true,
      moves:[{x:7,y:7,player:'black'},{x:8,y:8,player:'white'}],winningLine:[]}
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    notice([{kind:'gomoku',peerId:b,gameId:'peer-ends',version:3}])
    window.hostTest.liveBoard={...window.hostTest.liveBoard,status:'won',version:4,turn:null,
      endReason:'resigned',resignedBy:'white',winner:'black',canResign:false}
    notice([]);await wait()
    check(node().textContent.includes('好友已认输，你赢了') && !button('结束对局'),
      'other board sees the result on push even though it was their turn')
    window.hostTest.liveBoard=null
    window.hostTest.invite='declinable'
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    check(button('拒绝邀请') && !button('取消邀请') && !button('结束对局'),
      'white sees decline only for an unanswered invitation')
    button('拒绝邀请').click();await wait()
    check(window.hostTest.declineBody?.peerId===b && window.hostTest.declineBody?.gameId==='invite','decline targets the displayed invitation')
    check(node().textContent.includes('你已拒绝邀请') && !button('确认落子') && button('再来一局'),
      'declining ends only the invitation, not as a resignation')
    window.hostTest.invite=false
    window.hostTest.liveBoard={id:'invite',version:2,status:'declined',moves:[],you:'black',turn:null}
    window.petSocial.openGameFromReminder('gomoku',{peerId:b,label:'好友'})
    await wait()
    check(node().textContent.includes('好友已拒绝邀请') && button('再来一局'),'sender sees a refusal and can start again')
    el.textContent='PASS'
  }catch(e){el.textContent='FAIL: '+e.message}
}

test('desktop action bar has only messages and hearts', () => {
  const html=fs.readFileSync(join(__dirname,'../ui/pet.html'),'utf8')
  const actions=html.match(/<div class="pet-actions"[^>]*>([\s\S]*?)<\/div>/)[1]
  assert.deepEqual([...actions.matchAll(/<button id="([^"]+)"/g)].map(match=>match[1]),['pet-message','pet-heart'])
})


test('game reminder cards keep a direct entry after confirmation and only target the current conversation', () => {
  const vm = require('node:vm')
  const chat = fs.readFileSync(join(__dirname,'../ui/chat.js'),'utf8')
  const peerId = 'b'.repeat(24)
  const groupId = 'pet-group:' + 'c'.repeat(24)
  const ctx = { friends:{gamesVersion:1}, selected:{conversationId:'friend', canSend:true, peer:{id:peerId}},
    conversationName:()=> '好友', isGroup: row=>row.conversationId === groupId, mode:undefined }
  const helper = chat.slice(chat.indexOf('const gameReminderActions ='),chat.indexOf('const chatStatus ='))
  vm.runInNewContext(helper,ctx)
  const invite = {kind:'reminder',text:'邀请你下一局五子棋，到「互动」查看。',conversationId:'friend',confirmedAt:'now'}
  const action = ctx.gameReminderAction(invite)
  assert.equal(action.button,'进入游戏')
  const entry = {message:invite,gameAction:action,gameButton:{},content:{}}
  ctx.renderGameReminder(entry)
  assert.equal(entry.gameButton.hidden,false)
  assert.equal(entry.content.textContent,'邀请你下一局五子棋。')
  assert.equal(ctx.gameReminderTarget(invite,action).peerId,peerId)
  assert.equal(ctx.gameReminderAction({...invite,text:'五子棋轮到你了，到「互动」继续。'}).button,'继续游戏')
  for (const invalid of [{text:'喝水啦'},{kind:'text'},{localDelivery:true},{reminderId:'custom'}]) {
    assert.equal(ctx.gameReminderAction({...invite,...invalid}),undefined)
  }
  ctx.selected = {conversationId:groupId}
  ctx.renderGameReminder(entry)
  assert.equal(entry.gameButton.hidden,true)
  assert.equal(entry.content.textContent,invite.text)
  const groupNotice = {...invite,conversationId:groupId,text:'发了一张你画我猜，到「互动」猜一下。'}
  assert.equal(ctx.gameReminderTarget(groupNotice,ctx.gameReminderAction(groupNotice)).groupId,groupId)
  assert.equal(ctx.gameReminderTarget({...invite,conversationId:groupId},action),undefined)
  ctx.friends.gamesVersion = 0
  assert.equal(ctx.gameReminderTarget(groupNotice,ctx.gameReminderAction(groupNotice)),undefined)
})
