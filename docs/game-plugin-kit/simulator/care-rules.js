/* Two independent cooldowns; simulation stops when this preview page closes. */
(function(root){
  function createGame(cfg,now=Date.now){
    let revision=1, growth=0
    const counts=[0,0], next=[0,0], receipts=new Map()
    const snapshot=seat=>({selfSeat:seat,turnSeat:null,revision,status:'active',deadlineAt:null,serverNow:now(),result:null,gameState:{species:cfg.species,growth,growthTarget:cfg.growthTarget,stage:growth>=cfg.growthTarget?'mature':growth?'growing':'seedling',careCount:counts[0]+counts[1],nextCareAt:next[seat]?new Date(next[seat]).toISOString():null,membersCareCounts:counts.slice()}})
    function submit(seat,action){
      if(!action||typeof action.actionId!=='string')throw Error('动作编号无效')
      const id=seat+':'+action.actionId
      if(receipts.has(id)){if(receipts.get(id)!==JSON.stringify(action))throw Error('编号重复');return snapshot(seat)}
      if(action.expectedRevision!==revision)throw Error('花园已更新')
      if(action.type!=='care' && !(action.type==='water' && cfg.species!=='pet'))throw Error('操作不适用于此伙伴')
      if(next[seat]>now())throw Error('还没到下次照顾时间')
      counts[seat]++;growth=Math.min(cfg.growthTarget,growth+1);next[seat]=now()+cfg.cooldownSeconds*1000;receipts.set(id,JSON.stringify(action));revision++
      return snapshot(seat)
    }
    return {snapshot,submit}
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={createGame}
  else root.GiovanCarePreview={createGame}
})(globalThis)
