const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const {pathToFileURL} = require('node:url')
const {spawnSync} = require('node:child_process')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('standalone game room routes notifications, protects old rounds and restores drawings', {skip:!fs.existsSync(chrome)}, () => {
  const dir = fs.mkdtempSync(join(tmpdir(),'pet-room-'))
  try {
    const page = join(dir,'test.html')
    const html = fs.readFileSync(join(__dirname,'../ui/games.html'),'utf8')
    fs.writeFileSync(page,html.replace('<head>', '<head><base href="' + pathToFileURL(join(__dirname,'../ui/')).href + '"><script>(' + fixture.toString() + ')()</script>'))
    const out = spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--window-size=500,500',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=6000','--dump-dom',pathToFileURL(page).href],{encoding:'utf8',timeout:30000})
    assert.equal(out.status,0,out.stderr)
    assert.match(out.stdout,/data-result="PASS"/,out.stdout.slice(-1000))
  } finally { fs.rmSync(dir,{force:true,recursive:true}) }
})

function fixture() {
  const player = {peerId:'b'.repeat(24), label:'很长的好友昵称'.repeat(8)}
  let target = null, game = null, writes = []
  const wait = () => new Promise(resolve => setTimeout(resolve,30))
  const check = (v,msg) => {if (!v) throw Error(msg)}
  const click = text => {
    const b = [...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent === text)
    check(b && !b.disabled,'missing ' + text)
    b.click()
  }
  window.gameRoom = {
    control: async action => action === 'route' ? {target,owner:'me',canInvite:true,players:[player,{groupId:'pet-group:'+'c'.repeat(24),label:'群聊'}]} : null,
    request: async (path,body) => {
      if (body) writes.push({path,body})
      if (path === 'draw/terms') return {terms:Array.from({length:24},(_,i)=>({label:'题目'+i,id:'term'+i,category:i<12?'动物':'植物'}))}
      if (path === 'gomoku/start') game = {id:'new',version:1,you:'white',turn:'black',moves:[],status:'active',invite:{canCancel:true,remainingMs:8000}}
      return {game}
    },
    async subscribe(route,notify) {
      try {
        await route()
        document.body.style.width='320px'
        const grid = document.getElementById('games')
        check(grid.childElementCount === 2, 'two registered games')
        for (let i = 2; i < 8; i++) {
          const tile = grid.firstElementChild.cloneNode()
          tile.dataset.kind = 'example' + i
          tile.textContent = '游戏' + i
          grid.append(tile)
        }
        check(grid.scrollWidth <= grid.clientWidth && grid.scrollHeight > grid.clientHeight, 'extra games scroll vertically')
        grid.scrollTop = grid.scrollHeight
        check(grid.lastElementChild.getBoundingClientRect().bottom <= grid.getBoundingClientRect().bottom + 1, 'last game reachable')
        while (grid.childElementCount > 2) grid.lastElementChild.remove()
        const more = document.getElementById('more')
        more.querySelector('summary').click()
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
        check(!more.open, 'escape closes more menu')
        more.querySelector('summary').click()
        click('群排行')
        check(!more.open && !document.getElementById('scores').hidden, 'standings open separately')
        document.getElementById('home').click()
        const players = () => document.querySelectorAll('#players button')
        click('你画我猜')
        check(players().length === 2 && players()[1].textContent.includes('群聊'),'group offers draw')
        const search = document.getElementById('search')
        search.value='不存在'
        search.dispatchEvent(new Event('input'))
        check(!players().length,'unmatched search')
        document.getElementById('home').click()
        click('五子棋'); await wait()
        check(players().length === 1 && !search.value,'chess excludes groups')
        players()[0].click(); await wait()
        click('邀请好友先手'); await wait()
        check(writes.length === 1 && writes[0].body.guestFirst && !('x' in writes[0].body),'empty invite')
        target = {...player,kind:'gomoku',gameId:'old'}
        await route(); await wait()
        check(document.body.textContent.includes('换局'),'stale link')
        game = {id:'new',version:3,you:'white',turn:'white',moves:[],status:'active'}
        target = null
        await route()
        notify([{...player,kind:'gomoku',gameId:'new',version:3}])
        document.querySelector('#pending button').click(); await wait()
        const {resultBoard} = window.PetGomoku
        check(!resultBoard({moves:[15,15],line:[]}) && !resultBoard({moves:[225],line:[]}), 'reject invalid snapshots')
        const result = resultBoard({moves:[0,15,1,16,2,17,3,18,4],line:[0,1,2,3,4]},'你赢了','黑棋获胜')
        document.body.append(result)
        result.querySelector('button').click()
        const review = document.querySelector('.pet-gomoku-review')
        const pixel = review.querySelector('canvas').getContext('2d').getImageData(120,40,1,1).data
        check(review.open && pixel[0] > 230 && pixel[1] < 150 && writes.length===1,'read-only review highlights the winning line')
        review.querySelector('button').click()
        result.remove()
        document.querySelector('.pet-gomoku-spot').click(); await wait()
        check(writes[1]?.path === 'gomoku/move' && writes[1].body.version === 3,'direct move')
        game = null
        notify([])
        document.querySelector('.pet-gomoku-heading [data-pet-back]').click(); click('你画我猜'); players()[0].click(); await wait()
        const choices = () => [...document.querySelectorAll('.pet-draw-choices button')].map(b=>b.textContent)
        const previous = choices()
        click('换一批')
        check(previous.length === 3 && choices().every(v=>!previous.includes(v)),'fresh batch')
        const category = document.querySelector('.pet-draw-category')
        category.value = '植物'
        category.dispatchEvent(new Event('change'))
        check(choices().length === 3 && choices().every(v=>Number(v.slice(2))>=12),'category')
        const canvas = document.querySelector('canvas')
        const rect = canvas.getBoundingClientRect()
        for (const type of ['pointerdown','pointerup']) canvas.dispatchEvent(new PointerEvent(type,{pointerId:2,button:0,clientX:rect.x+20,clientY:rect.y+20}))
        click('清空'); click('撤销')
        document.querySelector('[data-draw-back]').click(); players()[0].click(); await wait()
        check(document.body.textContent.includes('已恢复'),'draft')
        check(document.querySelector('main').scrollWidth<=320,'overflow')
        document.body.dataset.result='PASS'
      } catch (err) { document.body.textContent=err.stack }
    }
  }
}

test('chat result headline follows the viewer, with no false winner for partial or tied rounds', () => {
  const source = fs.readFileSync(join(__dirname,'../ui/chat.js'),'utf8')
  const title = require('node:vm').runInNewContext('(' + source.slice(source.indexOf('function gameResultSummary'),source.indexOf('// Older servers')).trim() + ')')
  for (const kind of ['draw','gomoku']) {
    const first = (sender,gameOutcome) => title({sender,gameOutcome,gameKind:kind}).title.split(' · ')[0]
    assert.equal(first('pet','sender'),'你赢了')
    assert.equal(first('admin','sender'),'对方赢了')
    assert.equal(first('pet','peer'),'对方赢了')
    assert.equal(first('admin','peer'),'你赢了')
    assert.equal(first('admin','tie'),'平局')
    assert.equal(first('pet','closed'),'提前揭晓')
    assert.equal(first('admin','miss'),'对方猜错了')
  }
  assert.match(title({gameKind:'draw',gameOutcome:'group',gameLeader:'小夏'}).title,/最先猜对.*小夏/)
})
