(() => {
  const sdk = window.GiovanGame
  const byId = id => document.getElementById(id)
  let room, busy = false, uncertain = false
  const announce = message => { byId('notice').textContent = message }
  function render(next) {
    if (!next || next.revision < (room?.revision ?? -1)) return
    if (room && next.revision > room.revision) uncertain = false
    room = next
    const {turnSeat,selfSeat,status,result} = room
    const board = room.gameState?.board
    if (!Array.isArray(board) || !board.length) { byId('state').textContent='这不是四连棋的局面'; byId('moves').replaceChildren(); byId('board').replaceChildren(); return }
    byId('state').textContent = status === 'finished' ? (result?.winnerSeat == null ? '平局' : result.winnerSeat === selfSeat ? '你赢了' : '对手获胜') :
      status === 'cancelled' ? '对局已取消' : status === 'invited' ? '等待好友加入' : turnSeat === selfSeat ? '轮到你落子' : '等待对手落子'
    const cols = board[0]?.length ?? 0
    const grid = byId('board'), moves = byId('moves')
    grid.style.gridTemplateColumns = moves.style.gridTemplateColumns = 'repeat(' + cols + ',minmax(0,1fr))'
    while (moves.children.length > cols) moves.lastElementChild.remove()
    for (let col = 0; col < cols; col++) {
      let button = moves.children[col]
      if (!button) { button = document.createElement('button'); button.type='button'; button.textContent = String(col+1); button.setAttribute('aria-label','投到第'+(col+1)+'列'); button.addEventListener('click',()=>drop(col)); moves.append(button) }
      button.disabled = busy || uncertain || status !== 'active' || turnSeat !== selfSeat || board[0][col] != null
    }
    grid.replaceChildren(...board.flat().map(seat => { const cell = document.createElement('span'); cell.className='cell'; if (seat != null) cell.dataset.seat=String(seat); return cell }))
    grid.setAttribute('aria-label', board.map((row,i)=>'第'+(i+1)+'行 '+row.map(v=>v==null?'空':v===0?'圈':'方').join(' ')).join('；'))
  }
  async function drop(column) {
    if (!room || busy || uncertain || room.status !== 'active' || room.selfSeat !== room.turnSeat) return
    busy=true; render(room); announce('')
    try {
      const actionId=crypto.randomUUID()
      const next=await sdk.submitAction({actionId,expectedRevision:room.revision,type:'drop',payload:{column}})
      render(next)
    } catch(error) { uncertain = true; announce(error.message+' 可退出并重新进入，确认最新局面。') }
    finally { busy=false; render(room) }
  }
  byId('exit').addEventListener('click', () => sdk.exit())
  sdk.onState(render); sdk.ready().then(render).catch(error=>{byId('state').textContent=error.message})
})()
