/* Developer preview only. Not packaged into a submitted game or used for official results. */
(function (root) {
  function createGame(conf={columns:7,rows:6,connect:4,turnSeconds:60}, now=Date.now) {
    const board=Array.from({length:conf.rows},()=>Array(conf.columns).fill(null)), receipts=new Map()
    let revision=1, turnSeat=0, status='active', result=null, deadline=now()+conf.turnSeconds*1000
    function finish(winnerSeat,reason) { result={winnerSeat,reason}; status='finished'; turnSeat=null; deadline=null }
    function tick() { if(status==='active' && now()>=deadline){finish(1-turnSeat,'timeout');revision++} }
    function snapshot(seat) { tick(); return {revision,selfSeat:seat,turnSeat,status,deadlineAt:deadline,serverNow:now(),gameState:{board:board.map(row=>row.slice())},result:result&&{...result}} }
    function submit(seat,action) {
      tick()
      if(!action || typeof action.actionId!=='string') throw Error('动作缺少编号')
      const key=seat+':'+action.actionId, col=action.payload?.column
      if(receipts.has(key)){ if(receipts.get(key)!==JSON.stringify(action))throw Error('编号与动作不符'); return snapshot(seat) }
      if(status!=='active' || seat!==turnSeat || action.expectedRevision!==revision) throw Error('回合或版本已变化')
      if(action.type!=='drop' || !Number.isInteger(col) || col<0 || col>=conf.columns || board[0][col]!=null) throw Error('不能投到这一列')
      let row=conf.rows-1; while(board[row][col]!==null)row--
      board[row][col]=seat
      function count(dr,dc) {
        let total=1
        for(const sign of [-1,1]){let r=row+dr*sign,c=col+dc*sign;while(r>=0&&r<conf.rows&&c>=0&&c<conf.columns&&board[r][c]===seat){total++;r+=dr*sign;c+=dc*sign}}
        return total
      }
      if([[1,0],[0,1],[1,1],[1,-1]].some(([dr,dc])=>count(dr,dc)>=conf.connect))finish(seat,'line')
      else if(board[0].every(v=>v!==null))finish(null,'draw')
      else{turnSeat=1-seat;deadline=now()+conf.turnSeconds*1000}
      revision++;receipts.set(key,JSON.stringify(action));return snapshot(seat)
    }
    return {snapshot,submit}
  }
  if(typeof module!=='undefined' && module.exports)module.exports={createGame}
  else root.GiovanLocalPreview={createGame}
})(globalThis)
