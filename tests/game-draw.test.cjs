const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('draw game canvas, async direct and group states fit a 300px panel', { skip: !existsSync(chrome) }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-draw-ui-'))
  const ui = join(__dirname, '../ui')
  try {
    const helpers = testRunner.toString()
    const html = '<!doctype html><meta charset=utf-8><link rel=stylesheet href=theme.css><link rel=stylesheet href=game-draw.css>' +
      '<div id=root style="width:300px" class=pet-ui></div><output id=result></output><script src=game-draw.js></script><script>(' + helpers + ')()</script>'
    for (const f of ['theme.css', 'game-draw.css', 'game-draw.js']) writeFileSync(join(dir, f), readFileSync(join(ui, f)))
    const path = join(dir, 'test.html')
    writeFileSync(path, html)
    const browser = spawnSync(chrome, ['--headless', '--no-first-run', '--disable-background-networking',
      '--user-data-dir=' + join(dir, 'profile'), '--window-size=620,780', '--virtual-time-budget=2000',
      '--dump-dom', pathToFileURL(path).href], { encoding: 'utf8', timeout: 25000 })
    assert.equal(browser.status, 0, browser.stderr)
    assert.match(browser.stdout, /<output id="result">PASS<\/output>/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function testRunner() {
  const root = document.querySelector('#root')
  const result = document.querySelector('#result')
  const wait = () => new Promise(resolve => setTimeout(resolve, 1))
  const check = (value, info) => { if (!value) throw Error(info) }
  const click = label => {
    const b = [...root.querySelectorAll('button')].find(e => e.textContent.trim() === label)
    check(b && !b.disabled, 'missing or disabled: ' + label)
    b.click()
  }
  let decision
  window.petFeedback = { confirm: args => new Promise(resolve => { decision = { args, resolve } }) }
  const answer = accepted => {
    check(decision?.args.destructive && decision.args.trigger.isConnected, 'shared branded confirmation')
    decision.resolve(accepted)
    decision = undefined
  }
  const points = [[0.08, .2], [.12, .35]]
  const fixture = { id: 'round', status: 'active', version: 1, drawerId: 'one', correctCount: 0, eligibleCount: 2,
    strokes: [{ color: '#392824', width: 4, erase: false, points }] }
  let actor = 'one'
  let group = false
  let round = null
  let writes = 0
  let refreshed = 0
  let captured = null
  const api = async (path, body) => {
    if (path === 'draw/terms') return { terms: [{ id: 'sandbox', label: '猫砂盆' }, { id: 'plane', label: '纸飞机' }] }
    check(path.startsWith('draw'), 'path')
    if (body) {
      writes++
      check(group ? body.groupId === 'group-1' && !body.peerId : body.peerId === 'two' && !body.groupId, 'target scope')
      if (path === 'draw/start') {
        captured = body.strokes
        round = { ...fixture, term: '猫砂盆' }
      } else if (path === 'draw/guess') {
        const correct = body.answer === '猫砂盆'
        const myGuesses = [...(round.myGuesses || []), { answer: body.answer, correct }]
        const left = 3 - myGuesses.length
        round = { ...fixture, version: (round.version || 1) + 1, myGuesses,
          myAttemptsLeft: left, myCanGuess: !correct && left > 0, myResult: correct ? 'correct' : 'wrong',
          correctCount: correct ? 1 : 0 }
        if (!group && (correct || left === 0)) {
          round.status = 'revealed'
          round.term = '猫砂盆'
          round.guesses = myGuesses.map(guess => ({userId:'two', ...guess}))
        }
      } else if (path === 'draw/reveal') round = { ...round, status: 'revealed', term: '猫砂盆',
        guesses: (round.myGuesses || []).map(guess => ({userId:'two', ...guess})) }
      else throw Error('unexpected POST')
    }
    if (!round) return { game: null }
    const game = { ...round, isDrawer: actor === 'one', canReveal: round.status === 'active' && (!group || actor === 'one') }
    if (actor === 'one') { delete game.myGuesses; delete game.myAttemptsLeft }
    if (actor === 'one') game.term = '猫砂盆'
    if (actor !== 'one' && game.status !== 'revealed') delete game.term
    return { game }
  }
  let cleanup
  const open = (userId, groupId = '') => {
    cleanup?.()
    actor = userId
    group = Boolean(groupId)
    cleanup = window.PetDrawGame.mount({ root, api, target: { ...(groupId ? { groupId } : { peerId: 'two' }),
      userId, label: group ? '桌角群' : '婧婧' }, refresh: () => refreshed++ })
  }
  const drawAt = (canvas, type, x, y) => {
    const r = canvas.getBoundingClientRect()
    canvas.dispatchEvent(new PointerEvent(type, { clientX: r.left + x * r.width, clientY: r.top + y * r.height, button: 0, pointerId: 9 }))
  }
  try {
    open('one')
    await wait()
    click('画一张给婧婧')
    await wait()
    const canvas = root.querySelector('canvas')
    const alpha = canvas.getContext('2d')
    check(canvas.clientWidth > 0 && canvas.clientWidth <= 300, 'canvas width')
    check([...root.querySelectorAll('button')].find(e => e.textContent === '发送').disabled, 'empty disabled')
    const stroke = () => {
      drawAt(canvas, 'pointerdown', .2, .2)
      drawAt(canvas, 'pointermove', .7, .2)
      drawAt(canvas, 'pointerup', .7, .2)
    }
    stroke()
    check(alpha.getImageData(180, 80, 1, 1).data[3] > 0, 'canvas pixels changed')
    click('预览')
    check(root.querySelector('.pet-draw-topics').hidden && root.querySelector('.pet-draw-palette').hidden,'preview hides editing tools')
    stroke()
    click('继续编辑')
    check(!root.querySelector('.pet-draw-palette').hidden && root.scrollWidth <= 300,'narrow editor restored')
    click('撤销')
    check(alpha.getImageData(180, 80, 1, 1).data[3] === 0, 'undo removes ink')
    stroke()
    click('橡皮')
    stroke()
    check(alpha.getImageData(180, 80, 1, 1).data[3] === 0, 'eraser removes ink')
    click('撤销')
    click('发送')
    await wait()
    check(captured.length === 1 && captured[0].points.length === 2 && Math.abs(captured[0].points[1][0] - .7) < .005, 'normalized request')
    check(root.textContent.includes('已发送'), 'sent composer')
    open('two')
    await wait()
    check(!root.textContent.includes('猫砂盆') && root.querySelector('progress'), 'unrevealed answer')
    click('看全图')
    check(root.querySelector('progress').value === root.querySelector('progress').max, 'skip playback')
    root.querySelector('input').value = '浴缸'
    click('猜一下')
    await wait()
    check(root.textContent.includes('猜错') && root.textContent.includes('浴缸') && root.textContent.includes('还可猜 2 次'), 'wrong answer recorded')
    open('two'); await wait()
    check(root.textContent.includes('我的作答') && root.textContent.includes('浴缸'), 'wrong history survives reopen')
    root.querySelector('input').value = '猫砂盆'
    click('猜一下')
    await wait()
    check(root.textContent.includes('答案：猫砂盆') && root.textContent.includes('换我画'), 'direct revealed')
    round = { ...fixture }
    open('two', 'group-1')
    await wait()
    root.querySelector('input').value = '猫砂盆'
    click('猜一下')
    await wait()
    check(root.textContent.includes('你猜中了') && root.textContent.includes('我：猫砂盆') &&
      !root.textContent.includes('答案：猫砂盆'), 'group sees its own guess without revealing the round')
    open('one', 'group-1')
    await wait()
    click('揭晓答案')
    check(writes === 4, 'reveal confirmations before request')
    answer(false)
    await wait()
    check(writes === 4 && round.status === 'active', 'explicit cancellation never writes')
    click('揭晓答案')
    answer(true)
    await wait()
    check(root.textContent.includes('答案：猫砂盆') && root.textContent.includes('画下一题'), 'group revealed')
    check(refreshed === 5, 'host callback')
    check(root.scrollWidth <= root.clientWidth, 'no horizontal overflow')
    round = { ...fixture, myAttemptsLeft: 3 }
    open('two')
    await wait()
    check(root.textContent.includes('还可猜 3 次'), 'attempt count displayed before guessing')
    for (const word of ['浴缸','椅子','桌子']) {
      root.querySelector('input').value = word
      click('猜一下')
      await wait()
    }
    check(!root.querySelector('input') && root.textContent.includes('三次机会已用完') &&
      root.textContent.includes('答案：猫砂盆') && root.querySelectorAll('.pet-draw-guesses li').length === 3,
      'three wrong guesses reveal and stop accepting guesses')
    round = { ...fixture, myAttemptsLeft: 3 }
    open('two')
    await wait()
    click('结束本局')
    check(round.status === 'active', 'requires explicit confirmation')
    answer(true)
    await wait()
    check(!root.querySelector('input') && root.textContent.includes('答案：猫砂盆'), 'direct guesser can end a round')
    let delayed
    cleanup?.()
    cleanup = window.PetDrawGame.mount({ root, target: { peerId: 'two' }, api: () => new Promise(resolve => { delayed = resolve }) })
    cleanup?.()
    root.replaceChildren()
    delayed({ game: null })
    await wait()
    check(!root.childNodes.length, 'late response ignored')
    // Real mount and pointer/submit flows through the new negotiated private API.
    const pieces = [], peerWrites = [], delivered = new Map()
    let dropAck = false
    let player='a', initialTarget='', incomingNotice
    const people = {a:'b', b:'a'}
    const gameView = row => row && {
      id:row.id, status:row.status, version:row.version, isDrawer:row.author===player,
      strokes:row.strokes, myGuesses:row.guesses, myCanGuess:row.author!==player && row.status==='active',
      myAttemptsLeft:3-row.guesses.length, myResult:row.guesses.at(-1)?.correct?'correct':row.guesses.length?'wrong':undefined,
      correctCount:Number(row.guesses.some(g=>g.correct)), hint:row.hint,
      ...(row.author===player || row.status==='revealed'?{term:'猫砂盆'}:{}),
      ...(row.status==='revealed'?{guesses:row.guesses}:{}),
    }
    let delayedRead
    const manyApi=async(path,body)=>{
      if(path==='draw/terms')return {terms:[{id:'sandbox',label:'猫砂盆'}]}
      const params=new URLSearchParams(path.split('?')[1]), id=body?.gameId || params.get('gameId')
      let item=id?pieces.find(p=>p.id===id):pieces[0]
      if(id && !item)throw Error('这幅画不存在')
      if(body){
        check(body.peerId===people[player],'new endpoint must be peer scoped');peerWrites.push([path,body.gameId])
        if(path==='draw/start'){
          check(/^[a-f0-9-]{36}$/.test(body.clientId),'stable client UUID')
          if(delivered.has(body.clientId))return {game:gameView(delivered.get(body.clientId))}
          item={id:String(pieces.length+1).padStart(24,'0'),author:player,version:1,status:'active',hint:body.hint,strokes:body.strokes,guesses:[]}
          pieces.unshift(item);delivered.set(body.clientId,item)
          if(dropAck){dropAck=false;throw Error('发送回执丢失')}
        }else if(path==='draw/guess'){
          check(item.author!==player&&item.status==='active','must select an actionable drawing')
          const correct=body.answer==='猫砂盆'
          item.guesses.push({answer:body.answer,correct,userId:player});item.version++
          if(correct||item.guesses.length===3)item.status='revealed'
        }else throw Error('unexpected invitation or approval request')
        return {game:gameView(item)}
      }
      const cursor=params.get('cursor'), offset=cursor?pieces.findIndex(p=>p.id===cursor)+1:0, page=pieces.slice(offset,offset+2)
      const response={directMulti:true,game:gameView(item)||null,games:page.map(gameView),
        nextCursor:pieces.length>offset+2?page.at(-1).id:null}
      if(delayedRead?.waiting){const held=delayedRead;held.waiting=false;await new Promise(resolve=>{held.finish=resolve})}
      return response
    }
    const enter=async(user,targetId='')=>{
      cleanup?.();player=user;initialTarget=targetId
      cleanup=window.PetDrawGame.mount({root,api:manyApi,target:{peerId:people[user],userId:user,label:'好友',gameId:initialTarget},
        onNotice:fn=>{incomingNotice=fn}});await wait()
    }
    const choose=async id=>{
      const picker=root.querySelector('[aria-label="选择画作"]')
      check(picker&&[...picker.options].some(o=>o.value===id),'select reachable drawing '+id)
      picker.value=id;picker.dispatchEvent(new Event('change'));await wait()
    }
    const send=async text=>{
      click(pieces.length?'画一张':'画一张给好友');await wait()
      const current=root.querySelector('canvas.is-editable');check(current,'always writable')
      drawAt(current,'pointerdown',.2,.3);drawAt(current,'pointerup',.2,.3)
      click('添加提示');const hint=root.querySelector('.pet-draw-hint');hint.value=text;hint.dispatchEvent(new Event('input'))
      click('发送')
      for(let i=0;i<30&&root.getAttribute('aria-busy')!=='false'&&root.querySelector('[aria-busy="true"]');i++)await wait()
      await wait()
    }
    const submit=async text=>{
      const input=root.querySelector('[aria-label="输入答案"]');check(input,'guess input')
      input.value=text;click('猜一下');await wait()
    }
    await enter('a');dropAck=true;await send('第一幅')
    check(root.textContent.includes('发送回执丢失') && pieces.length===1,'lost ack leaves draft open')
    click('发送');for(let i=0;i<30&&root.querySelector('[aria-busy="true"]');i++)await wait()
    check(pieces.length===1&&root.textContent.includes('已发送'),'same draft retried without duplicate')
    const firstId=pieces[0].id
    await send('第二幅');const secondId=pieces[0].id
    await send('第三幅');const thirdId=pieces[0].id
    check(pieces.length===3 && pieces.every(p=>p.status==='active'),'three sent without replies')
    await enter('b',secondId)
    check(root.querySelector('[aria-label="选择画作"]').value===secondId && root.textContent.includes('提示：第二幅'),'deep link selects actual drawing, not latest')
    await submit('错误');check(root.textContent.includes('猜错')&&root.textContent.includes('还可猜 2 次'),'marked wrong on second')
    click('更早的画');await wait();await choose(firstId)
    check(root.textContent.includes('提示：第一幅')&&root.textContent.includes('还可猜 3 次'),'older independent game version and guesses')
    await submit('猫砂盆')
    check(root.textContent.includes('你赢了') && !root.textContent.includes('同意换画'),'correct without handshake')
    await choose(secondId)
    check(root.textContent.includes('错误')&&root.textContent.includes('还可猜 2 次'),'saved wrong result only on selected drawing')
    await send('回画')
    check(pieces[0].author==='b'&&pieces.find(p=>p.id===thirdId).guesses.length===0,'other player may send whilst their other guesses pending')
    await choose(thirdId);await submit('另一个错误')
    check(peerWrites.filter(w=>w[0]==='draw/guess').map(w=>w[1]).join() === [secondId,firstId,thirdId].join(),'mutations target exact ID')
    // Out-of-order background response from a previous selection must be ignored.
    delayedRead={waiting:true};incomingNotice({gameId:firstId,version:20});await wait()
    await choose(secondId);delayedRead.finish?.();await wait()
    check(root.querySelector('[aria-label="选择画作"]').value===secondId&&root.textContent.includes('提示：第二幅'),'late refresh cannot replace selection')
    check(!root.textContent.includes('同意换画')&&!root.textContent.includes('撤回邀请') && root.scrollWidth<=root.clientWidth,'no approval or 300px overflow')
    cleanup?.()
    result.textContent = 'PASS'
  } catch (error) {
    result.textContent = 'FAIL: ' + error.message
  }
}
