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
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=5000','--dump-dom',pathToFileURL(html).href],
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
    gameRequest:async (path)=>{
      window.hostTest.paths.push(path)
      if(path==='draw/terms')return {ok:true,data:{terms:[{id:'paper-plane',label:'纸飞机'}]}}
      if(path==='gomoku/cancel')return {ok:true,data:{game:{id:'id',version:2,status:'cancelled',moves:[],you:'black',turn:null}}}
      if(path==='draw/cancel')return {ok:true,data:{game:{id:'drawing',version:2,status:'cancelled',isDrawer:true}}}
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
    button('五子棋').click();await wait()
    check(state()==='五子棋'&&paths.includes('gomoku?peerId='+b),'friend board opens')
    check(node().scrollWidth<=node().clientWidth+1,'dialog width')
    node().querySelector('.pet-social-header-back').click()
    button('全部记录').click();await wait()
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
    window.hostTest.invite=true
    window.petSocial.open('pet-friends:'+a+':'+b,'好友',2,'',{peerId:b,label:'好友'})
    await wait()
    button('五子棋').click();await wait()
    check(button('取消邀请') && node().querySelector('.pet-gomoku-invite-clock').textContent.includes('4:00'), 'Gomoku shows waiting deadline and host cancel')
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
    el.textContent='PASS'
  }catch(e){el.textContent='FAIL: '+e.message}
}

test('desktop action bar has only messages and hearts', () => {
  const html=fs.readFileSync(join(__dirname,'../ui/pet.html'),'utf8')
  const actions=html.match(/<div class="pet-actions"[^>]*>([\s\S]*?)<\/div>/)[1]
  assert.deepEqual([...actions.matchAll(/<button id="([^"]+)"/g)].map(match=>match[1]),['pet-message','pet-heart'])
})
