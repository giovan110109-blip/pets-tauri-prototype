const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const chat=fs.readFileSync(path.join(__dirname,'../ui/chat.js'),'utf8')
const summary=vm.runInNewContext(chat.slice(chat.indexOf('function gameResultSummary('),chat.indexOf('// Older servers send'))+'gameResultSummary')
test('settlement titles are relative to sender and match preview and conversation usage',()=>{
  const chess={gameKind:'gomoku',gameOutcome:'peer',text:'认输结束 · 共 6 手'}
  assert.match(summary({...chess,sender:'pet'}).title,/^对方赢了/)
  assert.match(summary({...chess,sender:'admin'}).title,/^你赢了/)
  assert.equal(summary(chess).detail,chess.text)
  assert.equal([...chat.matchAll(/gameResultSummary\(message\)/g)].length,3)
})
test('guess misses never gain the answer and early reveal is not a win',()=>{
  const miss=summary({sender:'pet',gameKind:'draw',gameOutcome:'miss',text:'猜错了，还可以猜 2 次。'})
  assert.match(miss.title,/你猜错了.*还剩 2 次/)
  assert.doesNotMatch(miss.detail,/答案/)
  assert.match(summary({gameOutcome:'closed',text:'提前揭晓'}).title,/不计胜负/)
})

test('a delayed older draw response cannot replace the winning state or its version',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../ui/game-draw.js'),'utf8')
  const context=vm.createContext({game:{id:'round',version:4,status:'revealed'},deadline:null,lastSync:0,performance,decision:null,onRoundVisible:undefined,mergePage:()=>{},directMulti:false})
  vm.runInContext(source.slice(source.indexOf('function applyGame('),source.indexOf('function updateClock(')),context)
  assert.equal(context.applyGame({game:{id:'round',version:3,status:'active'}}),false)
  assert.equal(context.game.status,'revealed')
  assert.equal(context.applyGame({game:{id:'next',version:5,status:'active'}}),true)
  assert.equal(context.game.version,5)
})

test('direct draw cards show the submitted word from both perspectives and only reveal the term at settlement',()=>{
  for (const [sender,label] of [['pet','我的答案'],['admin','对方的答案']]) {
    const card={sender,gameKind:'draw',gameGuess:'猫厕所',gameTerm:'猫砂盆',text:'猜错了，还可以猜 2 次。'}
    const miss=summary({...card,gameOutcome:'miss'})
    assert.equal(miss.detail,label+'：猫厕所')
    assert.match(miss.title,/还剩 2 次/)
    for (const gameOutcome of ['sender','peer']) {
      assert.equal(summary({...card,gameOutcome}).detail,label+'：猫厕所\n正确答案：猫砂盆')
    }
    assert.equal(summary({...card,gameOutcome:'group'}).detail,card.text)
    assert.equal(summary({...card,gameOutcome:'peer',gameGuess:undefined}).detail,card.text)
  }
})
