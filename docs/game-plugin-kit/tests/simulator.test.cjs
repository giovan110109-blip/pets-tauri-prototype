const test=require('node:test'), assert=require('node:assert/strict')
const {createGame}=require('../simulator/rules.js')
function step(g,seat,col,id=crypto.randomUUID()) { return g.submit(seat,{type:'drop',actionId:id,expectedRevision:g.snapshot(seat).revision,payload:{column:col}}) }
test('同一服务的两份玩家视图都独立，重放只落一颗',()=>{
  const g=createGame(), old=g.snapshot(0), action={type:'drop',actionId:'00000000-0000-4000-8000-000000000001',expectedRevision:1,payload:{column:4}}
  assert.throws(()=>g.submit(1,action))
  assert.equal(g.submit(0,action).revision,2);assert.equal(g.submit(0,action).revision,2)
  assert.throws(()=>g.submit(0,{...action,payload:{column:1}}))
  assert.equal(g.snapshot(1).gameState.board[5][4],0);assert.equal(old.gameState.board[5][4],null);assert.equal(g.snapshot(1).selfSeat,1)
})
test('合法轮次、垂直四连和结算后拒绝继续',()=>{
  const g=createGame();[1,2,1,2,1,2,1].forEach((c,i)=>step(g,i%2,c))
  assert.deepEqual(g.snapshot(1).result,{reason:'line',winnerSeat:0});assert.throws(()=>step(g,1,3))
})
test('水平、双斜线、满盘平局',()=>{
  for(const list of [[0,4,1,4,2,5,3],[0,1,1,2,4,2,2,3,4,3,5,3,3],[6,5,5,4,2,4,4,3,2,3,1,3,3]]){
    const g=createGame();list.forEach((c,i)=>step(g,i%2,c));assert.equal(g.snapshot(0).result?.winnerSeat,0)
  }
  const g=createGame({columns:4,rows:4,connect:4,turnSeconds:60})
  ;[0,2,1,3,2,0,3,1,0,2,1,3,2,0,3,1].forEach((c,i)=>step(g,i%2,c))
  assert.equal(g.snapshot(0).result.reason,'draw')
})
test('截止时间按服务端时钟，重开窗口不重置',()=>{
  let clock=10000;const g=createGame({columns:7,rows:6,connect:4,turnSeconds:15},()=>clock)
  const limit=g.snapshot(0).deadlineAt;clock=limit;assert.equal(g.snapshot(1).result.reason,'timeout');assert.equal(g.snapshot(0).result.winnerSeat,1)
})
