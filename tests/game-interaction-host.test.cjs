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
  const names=['theme.css','pet-social.css','game-gomoku.css','game-draw.css','game-gomoku.js','game-draw.js','pet-social.js']
  try{
    for(const name of names)fs.copyFileSync(join(__dirname,'../ui',name),join(dir,name))
    const html=join(dir,'test.html')
    fs.writeFileSync(html,'<!doctype html><meta charset=utf-8><style>body{margin:0}dialog{width:calc(100vw - 12px)!important;max-width:342px}</style>'+
      names.filter(x=>x.endsWith('.css')).map(x=>'<link rel="stylesheet" href="'+x+'">').join('')+
      '<button id="start">打开</button><output id="result"></output><script>('+fixture.toString()+')()</script>'+
      names.filter(x=>x.endsWith('.js')).map(x=>'<script src="'+x+'"></script>').join('')+
      '<script>('+run.toString()+')()</script>')
    const out=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--window-size=580,600',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=1200','--dump-dom',pathToFileURL(html).href],
      {encoding:'utf8',timeout:20000})
    assert.equal(out.status,0,out.stderr)
    assert.match(out.stdout,/<output id="result">PASS<\/output>/,out.stdout.slice(-3000))
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
function fixture(){
  const a='a'.repeat(24),b='b'.repeat(24), group='pet-group:'+'c'.repeat(24)
  window.hostTest={a,b,group,paths:[]}
  window.pet={
    socialList:async ()=>({ok:true,data:{items:[],more:false,canInteract:true}}),
    onGameNotices:callback=>{window.hostTest.notice=callback},
    gameRequest:async (path)=>{
      window.hostTest.paths.push(path)
      if(path==='draw/terms')return {ok:true,data:{terms:[{id:'paper-plane',label:'纸飞机'}]}}
      if(path.startsWith('gomoku'))return {ok:true,data:{game:{
        id:'id',version:1,status:'active',moves:[{x:7,y:7,player:'black'}],you:'white',turn:'white',winner:null,winningLine:[],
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
    node().close();await wait()
    notice([{kind:'draw',gameId:'d'.repeat(24),version:1,groupId:group}])
    check(!node().open,'notice does not pop the dialog')
    window.petSocial.openInbox(()=> '摄影群')
    check(state()==='好友互动'&&button('摄影群 · 你画我猜待猜'),'desktop inbox targets group')
    button('摄影群 · 你画我猜待猜').click();await wait()
    check(state()==='你画我猜','inbox opens correct game')
    node().querySelector('.pet-social-header-back').click()
    check(state()==='好友互动','back returns to inbox')
    el.textContent='PASS'
  }catch(e){el.textContent='FAIL: '+e.message}
}
