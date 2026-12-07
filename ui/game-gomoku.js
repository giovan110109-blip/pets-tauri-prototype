(() => {
  'use strict'
  const SIZE = 15
  const REFRESH_MS = 25_000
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
  function mount({root, api, target, close, refresh}) {
    if (!root || !target?.peerId || typeof api !== 'function') return () => {}
    mounted.get(root)?.()
    const panel = node('section', 'pet-gomoku')
    root.replaceChildren(panel)
    let done = false, pending = false, loaded = false, error = '', game = null
    let selected = null, nextRound = false
    let focusX = 7, focusY = 7
    const matches = (a, x, y) => a?.x === x && a.y === y
    const moves = () => Array.isArray(game?.moves) ? game.moves : []
    const playable = () => loaded && !pending && (!game || nextRound || (game.status === 'active' && game.turn === game.you))
    const inScope = () => !done && panel.parentNode === root && root.isConnected
    const targetLabel = target.label?.trim() || '好友'
    const uri = 'gomoku?peerId=' + encodeURIComponent(target.peerId)
    function cleanup() {
      done = true
      clearInterval(timer)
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
      }
      game = incoming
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
        }
      }
    }
    async function send() {
      if (!playable() || !selected || !inScope()) return
      const {x, y} = selected
      const start = !game || nextRound
      pending = true
      error = ''
      render()
      try {
        const body = {peerId:target.peerId,x,y}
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
        }
      }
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
        const isOppLast = matches(opponentLast,x,y)
        const won = line.has(coord)
        const playableHere = playable() && !move
        const spot = button('', 'pet-gomoku-spot', () => {
          if (!playableHere) return
          focusX = x
          focusY = y
          selected = isSelected ? null : {x,y}
          render()
          focusCell(x,y)
        })
        spot.dataset.coordinate = coord
        spot.tabIndex = focusX === x && focusY === y ? 0 : -1
        spot.setAttribute('aria-label', coord + (move ? (move.player === 'black' ? '，黑棋' : '，白棋') : '，空位') + (isOppLast ? '，好友最新一手' : '') + (won ? '，获胜连线' : ''))
        spot.setAttribute('aria-pressed',String(isSelected))
        spot.setAttribute('aria-disabled',String(!playableHere))
        if (x === 0) spot.classList.add('edge-left')
        if (x === SIZE-1) spot.classList.add('edge-right')
        if (y === 0) spot.classList.add('edge-top')
        if (y === SIZE-1) spot.classList.add('edge-bottom')
        if ((x === 7 && y === 7) || ([3,11].includes(x) && [3,11].includes(y))) spot.append(node('i','pet-gomoku-star'))
        if (move) {
          spot.append(node('i','pet-gomoku-stone pet-gomoku-stone--' + (move.player === 'black' ? 'black' : 'white') + (isOppLast ? ' pet-gomoku-stone--latest' : '') + (won ? ' pet-gomoku-stone--winning' : '')))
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
      head.append(reload,button('返回','pet-gomoku-button',() => { cleanup(); close?.() }))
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
      const {shell,opponentLast} = drawBoard()
      let turn = !showingGame ? '你执黑，先下一子' : showingGame.status === 'draw' ? '平局'
        : showingGame.status === 'won' ? (showingGame.winner === you ? '你赢了' : '好友赢了')
          : showingGame.turn === you ? '轮到你了' : '等好友落子'
      if (pending) turn = '正在同步棋局…'
      const strip = node('div','pet-gomoku-strip')
      const status = node('strong','pet-gomoku-status',turn)
      status.setAttribute('role','status')
      strip.append(status)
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
      if (ended) {
        const again = button('再来一局','pet-gomoku-button pet-gomoku-primary',()=>{nextRound=true;selected=null;render()})
        again.disabled = pending
        foot.append(again)
      } else {
        const confirm = button(showingGame ? '确认落子' : '落子并邀请', 'pet-gomoku-button pet-gomoku-primary',send)
        confirm.disabled = !playable() || !selected
        if (selected) foot.append(button('取消选择','pet-gomoku-button',()=>{selected=null;render()}))
        foot.append(confirm)
      }
      panel.append(foot)
      if (focused && inside(focusX,focusY)) focusCell(focusX,focusY)
    }
    const timer = setInterval(() => {
      if (!inScope()) return cleanup()
      if (document.visibilityState === 'visible' && game?.status === 'active' && game.turn !== game.you) void load()
    },REFRESH_MS)
    mounted.set(root,cleanup)
    void load()
    return cleanup
  }
  window.PetGomoku = Object.freeze({mount})
})()
