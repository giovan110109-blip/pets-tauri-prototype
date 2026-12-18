(() => {
  'use strict'
  const SIZE = 15
  const WAIT_REFRESH_MS = 2_000
  const IDLE_REFRESH_MS = 25_000
  const LETTERS = 'ABCDEFGHIJKLMNO'
  const mounted = new WeakMap()
  const coordinate = (x, y) => LETTERS[x] + (y + 1)
  const inside = (x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < SIZE && y >= 0 && y < SIZE
  function node(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }
  function button(text, cls, click) {
    const b = node('button', cls, text)
    b.type = 'button'
    b.addEventListener('click', click)
    return b
  }
  function mount({root, api, target, close, refresh, onNotice, canInvite, standalone, onRoundVisible}) {
    if (!root || !target?.peerId || typeof api !== 'function') return () => {}
    mounted.get(root)?.()
    const panel = node('section', 'pet-gomoku')
    root.replaceChildren(panel)
    let done = false, pending = false, loaded = false, error = '', game = null
    let selected = null, nextRound = false, endTarget = null
    let quick = Boolean(standalone)
    try { if (standalone) quick = localStorage.getItem('gomoku.confirm') !== 'yes' } catch {}
    let focusX = 7, focusY = 7
    const matches = (a, x, y) => a?.x === x && a.y === y
    let deadline = null
    let nextRefresh = 0
    let expiredRefresh = false
    let syncing = false, queuedNotice
    const expiredLocally = () => deadline !== null && performance.now() >= deadline
    const moves = () => Array.isArray(game?.moves) ? game.moves : []
    const playable = () => loaded && !pending && !endTarget && (!game || nextRound || (game.status === 'active' && !expiredLocally() && game.turn === game.you))
    const canEnd = () => loaded && !pending && game?.status === 'active' && game.canResign === true && !game.invite
    const inScope = () => !done && panel.parentNode === root && root.isConnected
    const targetLabel = target.label?.trim() || '好友'
    const uri = 'gomoku?peerId=' + encodeURIComponent(target.peerId)
    function cleanup() {
      done = true
      clearInterval(timer)
      document.removeEventListener("visibilitychange", resume)
      if (mounted.get(root) === cleanup) mounted.delete(root)
    }
    function showError(cause, message) {
      const supplied = typeof cause?.message === 'string' ? cause.message.trim() : ''
      return supplied ? supplied.slice(0, 120) : message
    }
    function apply(reply) {
      const incoming = reply?.game || null
      if (game?.id !== incoming?.id || game?.version !== incoming?.version) {
        selected = null
        nextRound = false
        endTarget = null
      }
      game = incoming
      onRoundVisible?.(game?.id || null)
      deadline = Number.isFinite(incoming?.invite?.remainingMs) ? performance.now() + incoming.invite.remainingMs : null
      nextRefresh = performance.now() + (incoming?.invite || incoming?.canResign || incoming?.turn !== incoming?.you ? WAIT_REFRESH_MS : IDLE_REFRESH_MS)
      expiredRefresh = false
    }
    async function load() {
      if (pending || !inScope()) return
      pending = true
      error = ''
      render()
      try {
        const reply = await api(uri)
        if (!inScope()) return
        apply(reply)
        loaded = true
      } catch (cause) {
        if (inScope()) error = showError(cause, '棋局加载失败，请刷新。')
      } finally {
        if (inScope()) {
          pending = false
          render()
          drainNotice()
        }
      }
    }
    async function sync(notice) {
      if (!inScope() || document.visibilityState !== 'visible' || !loaded) return
      if (notice && game && notice.gameId === game.id && notice.version <= game.version) return
      if (syncing || pending) {
        if (notice) queuedNotice = notice
        return
      }
      const before = game
      syncing = true
      nextRefresh = performance.now() + WAIT_REFRESH_MS
      try {
        const reply = await api(uri)
        if (!inScope() || pending || game !== before) return
        const incoming = reply?.game || null
        if (incoming && before?.id === incoming.id && incoming.version < before.version) return
        const changed = before?.id !== incoming?.id || before?.version !== incoming?.version ||
          before?.status !== incoming?.status || before?.canResign !== incoming?.canResign || Boolean(before?.invite) !== Boolean(incoming?.invite)
        apply(reply)
        if (changed) render()
        else updateClock()
      } catch {
        // Keep the board and current selection usable during a transient network failure.
      } finally {
        syncing = false
        drainNotice()
      }
    }
    function drainNotice() {
      if (pending || syncing || !queuedNotice) return
      const notice = queuedNotice
      queuedNotice = undefined
      void sync(notice)
    }
    async function send(guestFirst = false) {
      const start = !game || nextRound
      if (!playable() || !inScope() || (guestFirst ? !start || !canInvite : !selected)) return
      const body = guestFirst ? {peerId:target.peerId,guestFirst:true} : {peerId:target.peerId,...selected}
      pending = true
      error = ''
      render()
      try {
        if (!start) Object.assign(body,{gameId:game.id,version:game.version})
        const reply = await api(start ? 'gomoku/start' : 'gomoku/move',body)
        if (!inScope()) return
        apply(reply)
        selected = null
        nextRound = false
        try { Promise.resolve(refresh?.()).catch(() => {}) } catch { /* Host refresh is independent. */ }
      } catch (cause) {
        if (!inScope()) return
        error = showError(cause, '落子未确认。请刷新棋局后再试。')
        // A reply can be lost after a successfully applied move. Never blindly replay a write.
        selected = null
        try {
          const latest = await api(uri)
          if (inScope()) apply(latest)
        } catch { /* Keep the previous state visible with an error. */ }
      } finally {
        if (inScope()) {
          pending = false
          render()
          drainNotice()
        }
      }
    }
    async function closeInvite(declining) {
      const allowed = declining ? game?.invite?.canDecline : game?.invite?.canCancel
      if (!inScope() || pending || !allowed || expiredLocally()) return
      const gameId = game.id
      pending = true
      error = ''
      render()
      try {
        const reply = await api(declining ? 'gomoku/decline' : 'gomoku/cancel',{peerId:target.peerId,gameId})
        if (inScope()) apply(reply)
      } catch (cause) {
        if (!inScope()) return
        error = showError(cause,declining ? '拒绝失败，请刷新后重试。' : '取消失败，请刷新后重试。')
        try { const latest = await api(uri); if (inScope()) apply(latest) } catch { /* Keep the previous status. */ }
      } finally {
        if (inScope()) { pending = false; render(); drainNotice() }
      }
    }
    async function endRound() {
      if (!inScope() || !canEnd() || !endTarget || game.id !== endTarget.gameId || game.version !== endTarget.version) return
      const body = { peerId: target.peerId, ...endTarget }
      endTarget = null
      pending = true
      error = ''
      render()
      try {
        const reply = await api('gomoku/resign', body)
        if (inScope()) apply(reply)
      } catch (cause) {
        if (!inScope()) return
        error = showError(cause,'未能结束对局，请刷新确认状态。')
        try {
          const latest = await api(uri)
          if (inScope()) {
            apply(latest)
            if (game?.status !== 'active') error = ''
          }
        } catch { /* Don't retry a write; the outcome may already be recorded. */ }
      } finally {
        if (inScope()) { pending = false; render(); drainNotice() }
      }
    }
    async function negotiate(type,decision){
      if(!inScope()||pending||!game)return
      pending=true;error='';render()
      try{
        const result=await api('gomoku/offer',{peerId:target.peerId,gameId:game.id,version:game.version,type,decision,offerId:game.offer?.id})
        if(inScope()){apply(result);Promise.resolve(refresh?.()).catch(()=>{})}
      }catch(cause){
        if(!inScope())return
        error=showError(cause,'操作未确认，请刷新棋局。')
        try{const updated=await api(uri);if(inScope())apply(updated)}catch{}
      }finally{if(inScope()){pending=false;render();drainNotice()}}
    }
    function updateClock() {
      const clock = panel.querySelector('.pet-gomoku-invite-clock')
      if (!clock || deadline === null) return
      const sec = Math.max(0,Math.ceil((deadline-performance.now())/1000))
      clock.textContent = sec ? (Math.floor(sec/60) + ':' + String(sec%60).padStart(2,'0') + ' 后失效') : '邀请已到时 · 正在同步'
      if (!sec) panel.querySelectorAll('.pet-gomoku-invite-action').forEach(el => { el.disabled = true })
    }
    function focusCell(x,y) {
      focusX = x
      focusY = y
      panel.querySelectorAll('.pet-gomoku-spot[tabindex="0"]').forEach(spot => { spot.tabIndex = -1 })
      const spot = panel.querySelector('[data-coordinate="' + coordinate(x,y) + '"]')
      if (spot) {
        spot.tabIndex = 0
        spot.focus({preventScroll:true})
      }
    }
    function drawBoard() {
      const mock = nextRound ? null : game
      const stones = mock ? moves() : []
      const occupied = new Map(stones.map(m => [coordinate(m.x,m.y), m]))
      const last = stones.at(-1)
      const opponentLast = last && last.player !== mock?.you ? last : null
      const line = new Set((Array.isArray(mock?.winningLine) ? mock.winningLine : []).map(m => coordinate(m.x,m.y)))
      const shell = node('div','pet-gomoku-board')
      const grid = node('div','pet-gomoku-grid')
      grid.setAttribute('role','group')
      grid.setAttribute('aria-label','十五乘十五棋盘，方向键选点')
      const letters = node('div','pet-gomoku-letters',LETTERS.split('').join(''))
      letters.setAttribute('aria-hidden','true')
      letters.replaceChildren(...Array.from(LETTERS, letter => node('span','',letter)))
      const numbers = node('div','pet-gomoku-numbers')
      numbers.setAttribute('aria-hidden','true')
      numbers.replaceChildren(...Array.from({length:SIZE}, (_,i) => node('span','',String(i+1))))
      for (let y=0;y<SIZE;y++) for (let x=0;x<SIZE;x++) {
        const coord = coordinate(x,y), move = occupied.get(coord), isSelected = matches(selected,x,y)
        const isLast = matches(last,x,y)
        const won = line.has(coord)
        const playableHere = playable() && !move
        const spot = button('', 'pet-gomoku-spot', () => {
          if (!playableHere) return
          focusX = x
          focusY = y
          selected = isSelected ? null : {x,y}
          if (quick && selected && mock && !mock.invite) { void send(); return }
          render()
          focusCell(x,y)
        })
        spot.dataset.coordinate = coord
        spot.tabIndex = focusX === x && focusY === y ? 0 : -1
        spot.setAttribute('aria-label', coord + (move ? (move.player === 'black' ? '，黑棋' : '，白棋') : '，空位') + (isLast ? '，最新一手' : '') + (won ? '，获胜连线' : ''))
        spot.setAttribute('aria-pressed',String(isSelected))
        spot.setAttribute('aria-disabled',String(!playableHere))
        if (x === 0) spot.classList.add('edge-left')
        if (x === SIZE-1) spot.classList.add('edge-right')
        if (y === 0) spot.classList.add('edge-top')
        if (y === SIZE-1) spot.classList.add('edge-bottom')
        if ((x === 7 && y === 7) || ([3,11].includes(x) && [3,11].includes(y))) spot.append(node('i','pet-gomoku-star'))
        if (move) {
          spot.append(node('i','pet-gomoku-stone pet-gomoku-stone--' + (move.player === 'black' ? 'black' : 'white') + (isLast ? ' pet-gomoku-stone--latest' : '') + (won ? ' pet-gomoku-stone--winning' : '')))
        } else if (isSelected) {
          const color = mock?.you === 'white' ? 'white' : 'black'
          spot.append(node('i','pet-gomoku-stone pet-gomoku-stone--'+color+' pet-gomoku-stone--draft'))
        }
        spot.addEventListener('keydown',e => {
          const steps = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}
          const step = steps[e.key]
          if (!step) return
          e.preventDefault()
          const nx = x+step[0], ny = y+step[1]
          if (inside(nx,ny)) focusCell(nx,ny)
        })
        grid.append(spot)
      }
      shell.append(letters,numbers,grid)
      return {shell,opponentLast}
    }
    function render() {
      if (!inScope()) return
      const focused = document.activeElement?.dataset?.coordinate
      panel.replaceChildren()
      const head = node('header','pet-gomoku-heading')
      head.append(node('h2','', '和'+targetLabel+'的五子棋'))
      const reload = button('刷新','pet-gomoku-button',load)
      reload.disabled = pending
      if (standalone) {
        const label = node('label')
        const check = node('input')
        check.type = 'checkbox'
        check.checked = !quick
        check.disabled = pending
        check.onchange = () => {
          quick = !check.checked
          try { localStorage.setItem('gomoku.confirm', quick ? 'no' : 'yes') } catch {}
          selected = null
          render()
        }
        label.append(check,'落子前确认')
        head.append(label)
      }
      const back=button('','',()=>{cleanup();close?.()})
      back.dataset.petBack=''
      back.setAttribute('aria-label','返回游戏列表')
      back.title='返回游戏列表'
      head.append(reload,back)
      panel.append(head)
      if (!loaded) {
        const p = node('p','pet-gomoku-status',pending?'正在加载棋局…':error || '还未加载棋局')
        p.setAttribute('role',error?'alert':'status')
        panel.append(p)
        return
      }
      const showingGame = nextRound ? null : game
      const you = showingGame?.you === 'white' ? 'white' : 'black'
      const players = node('div','pet-gomoku-players')
      for (const [label,color] of [['我',you],[targetLabel,you === 'black' ? 'white' : 'black']]) {
        const cell = node('div','pet-gomoku-player')
        cell.append(node('i','pet-gomoku-key pet-gomoku-stone--'+color),node('span','',label+' · '+(color==='black'?'黑棋':'白棋')))
        players.append(cell)
      }
      panel.append(players)
      if (showingGame?.record && showingGame.status !== 'active') {
        const {wins,losses,draws} = showingGame.record
        panel.append(node('p','pet-gomoku-caption', '双方战绩 · 我 ' + wins + ' 胜 ' + losses + ' 负 ' + draws + ' 平'))
      }
      const {shell,opponentLast} = drawBoard()
      let turn = !showingGame ? '你执黑，先下一子' : showingGame.status === 'expired' ? '邀请已超时'
        : showingGame.status === 'declined' ? ((showingGame.guestFirst ? you === 'black' : you === 'white') ? '你已拒绝邀请' : '好友已拒绝邀请')
        : showingGame.status === 'cancelled' ? '邀请已取消' : showingGame.invite ? (showingGame.invite.canCancel ? '等好友应邀' : '落子即应邀') : showingGame.status === 'draw' ? '平局'
        : showingGame.endReason === 'resigned' ? (showingGame.resignedBy === you ? '你已认输，本局结束' : '好友已认输，你赢了')
        : showingGame.status === 'won' ? (showingGame.winner === you ? '你赢了' : '好友赢了')
          : showingGame.turn === you ? '轮到你了' : '等好友落子'
      if (pending) turn = '正在同步棋局…'
      const strip = node('div','pet-gomoku-strip')
      const status = node('strong','pet-gomoku-status',turn)
      status.setAttribute('role','status')
      strip.append(status)
      if (showingGame?.invite) strip.append(node('span','pet-gomoku-invite-clock'))
      if (opponentLast) strip.append(node('span','', '好友最新一手 · '+coordinate(opponentLast.x,opponentLast.y)))
      panel.append(strip,shell)
      if (error) {
        const p = node('p','pet-gomoku-error',error)
        p.setAttribute('role','alert')
        panel.append(p)
      }
      const foot = node('footer','pet-gomoku-footer')
      const ended = showingGame && showingGame.status !== 'active'
      foot.append(node('span','pet-gomoku-caption',selected ? '已选 '+coordinate(selected.x,selected.y)+' · 尚未落子' : '15 × 15 · 先连成五子获胜'))
      if(showingGame?.offer){
        const {type,mine}=showingGame.offer
        const title={rematch:'交换先手再战',undo:'撤回最后一手',draw:'和棋'}[type]
        const names=mine?'等待对方确认 · ':'好友申请 · '
        const hint=node('span','pet-gomoku-caption pet-gomoku-offer-note',names+title);hint.setAttribute('role','status');foot.append(hint)
        const actions=mine?[['撤回申请','cancel']]:[['拒绝','reject'],['同意','accept']]
        for(const [label,decision] of actions){const b=button(label,'pet-gomoku-button'+(decision==='accept'?' pet-gomoku-primary':''),()=>negotiate(type,decision));b.disabled=pending;foot.append(b)}
      }
      if (ended) {
        if(['won','draw'].includes(showingGame.status)){
          if(!showingGame.offer){
            const again=button('邀请再战','pet-gomoku-button pet-gomoku-primary',()=>negotiate('rematch','request'))
            again.disabled=pending;foot.append(node('span','pet-gomoku-caption','下一局交换先手，等对方确认。'),again)
          }
        }else{
          const again=button('重新发起','pet-gomoku-button pet-gomoku-primary',()=>{nextRound=true;selected=null;render()})
          again.disabled=pending;foot.append(again)
        }
      } else if (showingGame?.invite?.canCancel) {
        const cancel = button('取消邀请','pet-gomoku-button pet-gomoku-invite-action',()=>closeInvite(false))
        cancel.disabled = pending
        foot.append(cancel)
      } else {
        if (!showingGame && canInvite && !selected) {
          const invite = button('邀请好友先手','pet-gomoku-button pet-gomoku-primary',()=>send(true))
          invite.disabled = pending
          foot.append(invite)
        }
        const confirm = button(showingGame?.invite ? '应邀并落子' : showingGame ? '确认落子' : '落子并邀请', 'pet-gomoku-button pet-gomoku-primary pet-gomoku-invite-action',()=>send())
        confirm.disabled = !playable() || !selected
        if (selected) foot.append(button('取消选择','pet-gomoku-button',()=>{selected=null;render()}))
        if (showingGame?.invite?.canDecline) {
          const decline = button('拒绝邀请','pet-gomoku-button pet-gomoku-invite-action',()=>closeInvite(true))
          decline.disabled = pending
          foot.append(decline)
        }
        if(showingGame?.canResign&&!showingGame.offer&&!endTarget){
          if(moves().at(-1)?.player===you)foot.append(button('悔棋','pet-gomoku-button',()=>negotiate('undo','request')))
          foot.append(button('求和','pet-gomoku-button',()=>negotiate('draw','request')))
        }
        if (showingGame?.canResign === true && !showingGame.invite && !endTarget) {
          const end = button('结束对局','pet-button pet-gomoku-end',()=>{
            if (!canEnd()) return
            endTarget = { gameId: game.id, version: game.version }
            render()
            panel.querySelector('.pet-gomoku-keep-playing')?.focus({preventScroll:true})
          })
          end.dataset.tone = 'danger'
          end.disabled = pending
          foot.append(end)
        }
        if (!standalone || selected || showingGame?.invite || (!showingGame && !canInvite)) foot.append(confirm)
      }
      panel.append(foot)
      if (endTarget && canEnd()) {
        const prompt = node('section','pet-gomoku-end-panel pet-decision-actions')
        prompt.setAttribute('role','group')
        prompt.setAttribute('aria-label','确认结束对局')
        const hint = node('p','', '结束后按认输处理，好友获胜。')
        hint.setAttribute('role','status')
        const keep = button('继续下棋','pet-button pet-gomoku-keep-playing',()=>{
          endTarget = null
          render()
          panel.querySelector('.pet-gomoku-end')?.focus({preventScroll:true})
        })
        const end = button('确认认输','pet-button',endRound)
        keep.dataset.tone = 'outline'
        end.dataset.tone = 'danger'
        prompt.append(hint,keep,end)
        panel.append(prompt)
      }
      updateClock()
      if (focused && inside(focusX,focusY)) focusCell(focusX,focusY)
    }
    function resume(){
      if (document.hidden || !inScope()) return
      updateClock()
      if (!loaded) return
      if (pending || syncing) queuedNotice ??= {}
      else void sync()
    }
    const timer = setInterval(() => {
      if (!inScope()) return cleanup()
      if (document.hidden) return
      updateClock()
      if (document.visibilityState !== 'visible' || pending || !game || !['active','won','draw'].includes(game.status)) return
      const now = performance.now()
      const expired = expiredLocally()
      if ((expired && !expiredRefresh) || (now >= nextRefresh)) {
        expiredRefresh = expired
        void sync()
      }
    },500)
    mounted.set(root,cleanup)
    document.addEventListener("visibilitychange",resume)
    onNotice?.(notice => { void sync(notice) })
    void load()
    return cleanup
  }
  window.PetGomoku = Object.freeze({mount})
})()
