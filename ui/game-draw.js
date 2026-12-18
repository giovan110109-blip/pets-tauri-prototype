;(function () {
  'use strict'

  const WIDTH = 600
  const HEIGHT = 400
  const PALETTE = [
    ['深棕', '#392824'], ['橙色', '#e77f4c'], ['紫色', '#9b7bc4'], ['绿色', '#4c987b'],
  ]
  const MAX_STROKES = 100
  const MAX_STROKE_POINTS = 400
  const MAX_POINTS = 3600
  const blank = () => ({ termId: '', strokes: [] })
  const $ = (tag, className, text) => {
    const el = document.createElement(tag)
    if (className) el.className = className
    if (text != null) el.textContent = text
    return el
  }
  function button(label, run, tone = 'outline') {
    const b = $('button', 'pet-button pet-draw-button', label)
    b.type = 'button'
    b.dataset.tone = tone
    if (run) b.addEventListener('click', run)
    return b
  }
  function pointCount(strokes) {
    return strokes.reduce((n, s) => n + s.points.length, 0)
  }
  function paintStroke(ctx, stroke, start, end) {
    const pts = stroke.points
    if (!pts?.length || end <= start) return
    ctx.save()
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
    ctx.lineCap = ctx.lineJoin = 'round'
    ctx.lineWidth = stroke.width
    ctx.strokeStyle = ctx.fillStyle = stroke.erase ? '#000' : stroke.color
    ctx.beginPath()
    if (start === 0 && end === 1) {
      ctx.arc(pts[0][0] * WIDTH, pts[0][1] * HEIGHT, stroke.width / 2, 0, 2 * Math.PI)
      ctx.fill()
    } else {
      const prev = pts[Math.max(0, start - 1)]
      ctx.moveTo(prev[0] * WIDTH, prev[1] * HEIGHT)
      for (let i = Math.max(1, start); i < end; i++) ctx.lineTo(pts[i][0] * WIDTH, pts[i][1] * HEIGHT)
      ctx.stroke()
    }
    ctx.restore()
  }
  function paint(ctx, strokes, count = Infinity) {
    ctx.clearRect(0, 0, WIDTH, HEIGHT)
    for (const stroke of strokes) {
      if (count <= 0) break
      const n = Math.min(count, stroke.points.length)
      paintStroke(ctx, stroke, 0, n)
      count -= n
    }
  }
  const message = err => typeof err?.message === 'string' && err.message.trim() ? err.message : '操作没成功，请再试一次。'

  function mount({ root, api, target, close, refresh, standalone, owner, onNotice }) {
    const scope = target?.groupId ? { groupId: target.groupId } : { peerId: target?.peerId }
    const key = scope.groupId ? 'groupId' : 'peerId'
    const query = 'draw?' + key + '=' + encodeURIComponent(scope[key] || '')
    const label = target?.label || (scope.groupId ? '这个群' : '好友')
    const wrapper = $('section', 'pet-draw')
    wrapper.setAttribute('aria-label', '你画我猜')
    root.replaceChildren(wrapper)

    let disposed = false
    let pending = false
    let game = null
    let deadline = null
    let lastSync = 0
    let syncing = false
    const expiredLocally = () => deadline !== null && performance.now() >= deadline
    function applyGame(data) {
      game = data?.game ?? null
      deadline = Number.isFinite(game?.invite?.remainingMs) ? performance.now()+game.invite.remainingMs : null
      lastSync = performance.now()
    }
    function updateClock() {
      const clock = wrapper.querySelector('.pet-draw-invite-clock')
      if (!clock || deadline === null) return
      const sec = Math.max(0,Math.ceil((deadline-performance.now())/1000))
      clock.textContent = sec ? Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+' 后失效' : '邀请已到时 · 正在同步'
      if (!sec) wrapper.querySelectorAll('.pet-draw-footer button,.pet-draw-cancel').forEach(el=>{el.disabled=true})
    }
    let terms = []
    let draft = blank()
    const draftKey = owner && 'draw.v1.' + owner + '.' + query
    let undoDraft
    if (draftKey) {
      try {
        const saved = JSON.parse(localStorage.getItem(draftKey))
        if (saved?.strokes?.length && Array.isArray(saved.strokes) && saved.strokes.length <= MAX_STROKES &&
          saved.strokes.every(s => Array.isArray(s?.points) && s.points.length && s.points.length <= MAX_STROKE_POINTS &&
            s.points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) draft = saved
      } catch {}
    }
    function saveDraft() {
      if (!draftKey) return
      try {
        if (draft.strokes.length) localStorage.setItem(draftKey,JSON.stringify(draft))
        else localStorage.removeItem(draftKey)
      } catch { note('本机无法保存草稿，离开前请先发送。',true) }
    }
    let writing = false
    let brush = PALETTE[0][1]
    let width = 4
    let erase = false
    let replayId = 0
    let colorButtons = []
    let brushBtn, eraseBtn
    const alive = () => !disposed && wrapper.parentNode === root && root.isConnected

    function haltReplay() {
      if (replayId) window.cancelAnimationFrame(replayId)
      replayId = 0
    }
    function cleanup() {
      disposed = true
      clearInterval(inviteTimer)
      haltReplay()
    }
    const byMe = round => typeof round?.isDrawer === 'boolean'
      ? round.isDrawer
      : Boolean(round?.drawerId && target?.userId && String(round.drawerId) === String(target.userId))
    const feedback = $('p', 'pet-draw-feedback')
    feedback.setAttribute('role', 'status')
    feedback.setAttribute('aria-live', 'polite')
    function note(value = '', bad = false) {
      feedback.textContent = value
      feedback.classList.toggle('is-error', bad)
    }
    async function transact(run, next, afterWrite = false) {
      if (pending || !alive()) return
      pending = true
      for (const el of wrapper.querySelectorAll('button,input')) {
        if (!el.disabled && !el.hasAttribute('data-draw-back')) {
          el.dataset.drawBusy = '1'
          el.disabled = true
        }
      }
      wrapper.setAttribute('aria-busy', 'true')
      note('')
      try {
        const data = await run()
        if (!alive()) return
        next(data)
        if (afterWrite) { try { Promise.resolve(refresh?.()).catch(() => {}) } catch {} }
      } catch (err) {
        if (alive()) note(message(err), true)
      } finally {
        pending = false
        if (alive()) {
          wrapper.removeAttribute('aria-busy')
          for (const el of wrapper.querySelectorAll('[data-draw-busy]')) {
            delete el.dataset.drawBusy
            el.disabled = false
          }
        }
      }
    }
    function base(title, hint) {
      haltReplay()
      const header = $('div', 'pet-draw-heading')
      const back = button('‹ 返回', () => { cleanup(); close?.() }, 'soft')
      back.dataset.drawBack = '1'
      const h = $('h3', '', title)
      h.title = title
      header.append(back, h)
      const body = $('div', 'pet-draw-main')
      if (hint) body.append($('p', 'pet-draw-muted', hint))
      wrapper.replaceChildren(header, body, feedback)
      return { header, body }
    }
    function load({ replay = false } = {}) {
      const first = !wrapper.childElementCount
      if (first) base('你画我猜', '正在加载…').header.append(button('重试', () => load({ replay: true })))
      return transact(() => api(query), data => {
        const before = game
        applyGame(data)
        const sameRound = before?.id && before.id === game?.id
        writing = Boolean(writing && (!game || game.status === 'revealed') && (!before || sameRound))
        render(replay && (!sameRound || first))
        if (first && standalone && (!game || (game.status !== 'active' && draft.strokes.length))) {
          setTimeout(() => { if (alive() && !writing) loadingTerms() },0)
        }
      })
    }
    const recentKey = owner && 'draw.recent.' + owner
    let recent = [], category = '', options = []
    try {
      const saved = recentKey && JSON.parse(localStorage.getItem(recentKey))
      if (Array.isArray(saved)) recent = saved.slice(-120)
    } catch {}
    function pickTerms(keep) {
      const pool = terms.filter(t => (!category || t.category === category) && t.id !== draft.termId)
      const fresh = pool.filter(t => !recent.includes(t.id))
      options = keep ? terms.filter(t => t.id === draft.termId) : []
      while (options.length < 3 && pool.length) {
        const index = fresh.length ? Math.floor(Math.random()*fresh.length) : -1
        const next = index >= 0 ? fresh.splice(index,1)[0] :
          pool.reduce((a,b) => recent.indexOf(a.id) < recent.indexOf(b.id) ? a : b)
        pool.splice(pool.indexOf(next),1)
        options.push(next)
      }
      if (!options.length) return
      for (const t of options) recent = recent.filter(id => id !== t.id).concat(t.id).slice(-120)
      if (recentKey) try { localStorage.setItem(recentKey,JSON.stringify(recent)) } catch {}
      if (!keep) draft.termId = options[0].id
    }
    function loadingTerms() {
      return transact(() => api('draw/terms'), data => {
        terms = Array.isArray(data?.terms) ? data.terms.filter(t => t && typeof t.id === 'string' && typeof t.label === 'string') : []
        if (!terms.length) throw Error('没有可用题目，请稍后再试。')
        pickTerms(terms.some(t => t.id === draft.termId))
        writing = true
        render()
        if (draft.strokes.length) note('已恢复上次的画稿。')
      })
    }
    function getCanvas(body, editable) {
      const box = $('div', editable ? 'pet-draw-board' : 'pet-draw-board pet-draw-board-preview')
      const canvas = $('canvas', editable ? 'is-editable' : '')
      canvas.width = WIDTH
      canvas.height = HEIGHT
      canvas.setAttribute('aria-label', editable ? '画板' : '这轮的画')
      box.append(canvas)
      body.append(box)
      return { canvas, ctx: canvas.getContext('2d') }
    }
    function empty() {
      const { header, body } = base('你画我猜', '还没有进行中的画题。')
      header.append(button('刷新', () => load({ replay: true })))
      body.append(button('画一张给' + label, loadingTerms, 'primary'))
    }
    function compose() {
      const { body } = base('画给' + label)
      const term = terms.find(t => t.id === draft.termId)
      const row = $('div', 'pet-draw-row pet-draw-between')
      row.append($('strong', 'pet-draw-term', '题目：' + (term?.label || '')))
      const choices = $('div', 'pet-draw-row')
      function shuffle() {
        pickTerms(Boolean(draft.strokes.length))
        render()
      }
      const categories = [...new Set(terms.map(t => t.category).filter(Boolean))]
      if (categories.length) {
        const select = $('select','pet-field pet-draw-category')
        select.setAttribute('aria-label','题目分类')
        for (const name of ['',...categories]) {
          const option = $('option','',name || '全部题目')
          option.value = name
          select.append(option)
        }
        select.value = category
        select.onchange = () => { category = select.value; shuffle() }
        row.append(select)
      }
      if (terms.length > 3) row.append(button('换一批',shuffle))
      for (const next of options) {
        const chosen = next.id === draft.termId
        const choice = button(next.label, () => {
          if (draft.strokes.length) undoDraft = draft
          draft = {termId:next.id, strokes:[]}
          saveDraft()
          render()
          if (undoDraft) note('已换题，可撤销恢复原画。')
        },chosen ? 'soft' : 'outline')
        choice.disabled = chosen
        choice.setAttribute('aria-pressed',String(chosen))
        choices.append(choice)
      }
      body.append(row,choices)
      const { canvas, ctx } = getCanvas(body, true)
      if (!ctx) { note('画板无法加载。', true); return }
      paint(ctx, draft.strokes)
      let active = null
      let totalPoints = pointCount(draft.strokes)
      const toolbar = $('div', 'pet-draw-row pet-draw-palette')
      function toolState() {
        for (const [c, b] of colorButtons) b.setAttribute('aria-pressed', String(!erase && brush === c))
        brushBtn.textContent = width === 4 ? '细笔' : '粗笔'
        brushBtn.setAttribute('aria-pressed', String(!erase && width === 9))
        eraseBtn.setAttribute('aria-pressed', String(erase))
      }
      colorButtons = PALETTE.map(([name, color]) => {
        const b = button('', () => { brush = color; erase = false; toolState() })
        b.classList.add('pet-draw-swatch')
        b.style.setProperty('--draw-color', color)
        b.setAttribute('aria-label', name)
        b.title = name
        toolbar.append(b)
        return [color, b]
      })
      brushBtn = button('细笔', () => { width = width === 4 ? 9 : 4; erase = false; toolState() })
      eraseBtn = button('橡皮', () => { erase = !erase; toolState() })
      const undo = button('撤销', () => {
        if (active != null) return
        if (!draft.strokes.length && undoDraft) {
          draft = undoDraft
          undoDraft = null
          if (!options.some(t => t.id === draft.termId)) pickTerms(true)
          saveDraft()
          render()
          return
        }
        const removed = draft.strokes.pop()
        saveDraft()
        if (removed) totalPoints -= removed.points.length
        paint(ctx, draft.strokes)
        update()
      })
      undo.classList.add('pet-draw-push')
      toolbar.append(brushBtn, eraseBtn, undo)
      body.append(toolbar)
      const footer = $('div', 'pet-draw-row pet-draw-footer')
      const clear = button('清空', () => {
        if (active != null) return
        undoDraft = draft
        draft = {...draft,strokes:[]}
        saveDraft()
        totalPoints = 0
        paint(ctx, draft.strokes)
        note('')
        update()
      })
      const send = button('发送', () => {
        if (active != null) return
        const pixels = ctx.getImageData(0, 0, WIDTH, HEIGHT).data
        if (!pixels.some((v, i) => i % 4 === 3 && v > 0)) { note('画板还是空的。', true); return }
        const request = { ...scope, termId: draft.termId, strokes: draft.strokes }
        transact(() => api('draw/start', request), data => {
          applyGame(data)
          writing = false
          draft = blank()
          undoDraft = null
          saveDraft()
          render()
          note('已发送，等对方来猜。')
        }, true)
      }, 'primary')
      send.classList.add('pet-draw-fill')
      footer.append(clear, send)
      body.append(footer)
      function update() {
        clear.disabled = !draft.strokes.length
        undo.disabled = clear.disabled && !undoDraft
        send.disabled = !draft.strokes.some(s => !s.erase)
      }
      function point(e) {
        const r = canvas.getBoundingClientRect()
        const clamp = v => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000
        return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)]
      }
      function limitNote() { note('画到上限了，可以先撤销一笔或发送。') }
      canvas.onpointerdown = e => {
        if (e.button !== 0 || pending || active != null) return
        if (draft.strokes.length >= MAX_STROKES || totalPoints >= MAX_POINTS) { limitNote(); return }
        note('')
        if (erase && !draft.strokes.length) return
        active = e.pointerId
        try { canvas.setPointerCapture(e.pointerId) } catch {}
        const s = { color: brush, width: erase ? 24 : width, erase, points: [point(e)] }
        draft.strokes.push(s)
        totalPoints += 1
        paintStroke(ctx, s, 0, 1)
        update()
      }
      canvas.onpointermove = e => {
        if (e.pointerId !== active || pending) return
        const s = draft.strokes.at(-1)
        if (!s) return
        const events = e.getCoalescedEvents?.()
        const start = s.points.length
        for (const ev of events?.length ? events : [e]) {
          if (s.points.length >= MAX_STROKE_POINTS || totalPoints >= MAX_POINTS) {
            limitNote()
            break
          }
          const pt = point(ev)
          const prev = s.points.at(-1)
          if (pt[0] === prev[0] && pt[1] === prev[1]) continue
          s.points.push(pt)
          totalPoints += 1
        }
        paintStroke(ctx, s, start, s.points.length)
      }
      const release = e => { if (e.pointerId === active) { active = null; saveDraft() } }
      canvas.onpointerup = release
      canvas.onpointercancel = release
      canvas.onlostpointercapture = release
      toolState()
      update()
    }
    function view(autoplay) {
      const round = game
      const mine = byMe(round)
      const ended = round.status === 'revealed'
      if (round.status === 'cancelled' || round.status === 'expired') {
        const { header, body } = base(round.status === 'cancelled' ? '邀请已取消' : '邀请已超时')
        header.append(button('刷新', () => load()))
        body.append(button('再发一张画', loadingTerms, 'primary'))
        return
      }
      const { header, body } = base(ended ? '答案揭晓' : mine ? (scope.groupId ? '等大家来猜' : '等' + label + '来猜') : (standalone ? label + ' · 猜画' : '收到一张画'),
        mine && ended ? '' : ended ? '' : mine ? '只有你看得到题目。' : '可以边看重播边猜。')
      header.append(button('刷新', () => load()))
      const status = $('div', 'pet-draw-row pet-draw-between')
      if ((mine || ended) && round.term) status.append($('strong', 'pet-draw-term', (ended ? '答案：' : '题目：') + round.term))
      else status.append($('strong', 'pet-draw-term', '你画我猜'))
      if (scope.groupId && Number.isInteger(round.eligibleCount)) {
        status.append($('span', 'pet-draw-badge', (round.correctCount || 0) + ' / ' + round.eligibleCount + ' 猜中'))
      }
      if (round.invite) status.append($('span','pet-draw-badge pet-draw-invite-clock'))
      body.append(status)
      if (mine && round.progress) body.append($('p','pet-draw-result',round.progress))
      if (ended && !scope.groupId && round.guesses) {
        const correct = round.guesses.some(g => g.correct)
        const early = !correct && round.guesses.length < (round.maxAttempts || 3)
        const won = correct !== mine
        body.append($('p',won && !early ? 'pet-draw-success' : 'pet-draw-result',
          early ? '提前揭晓，本局不计胜负。' : (won ? '你赢了！' : '对方赢了。') + (correct ? '猜方答对了。' : '三次都没有猜中。')))
      } else if (ended && round.myResult === 'correct') body.append($('p','pet-draw-success','你猜对了！'))
      const { ctx } = getCanvas(body, false)
      if (!ctx) { note('画板无法加载。', true); return }
      const strokes = Array.isArray(round.strokes) ? round.strokes : []
      const total = pointCount(strokes)
      paint(ctx, strokes)
      const controls = $('div', 'pet-draw-row pet-draw-replay')
      const progress = $('progress', 'pet-draw-progress')
      progress.max = Math.max(1, total)
      progress.value = progress.max
      progress.setAttribute('aria-label', '笔迹播放进度')
      const full = () => { haltReplay(); paint(ctx, strokes); progress.value = progress.max }
      function replay() {
        haltReplay()
        if (!total || !alive()) return
        progress.value = 0
        paint(ctx, strokes, 0)
        const start = window.performance.now()
        const duration = Math.max(800, Math.min(4200, 500 + total * 5))
        let last = 0
        function frame(now) {
          if (!alive()) return
          const at = Math.min(total, Math.floor((now - start) / duration * total))
          if (at !== last) {
            paint(ctx, strokes, at)
            progress.value = at
            last = at
          }
          replayId = at < total ? window.requestAnimationFrame(frame) : 0
        }
        replayId = window.requestAnimationFrame(frame)
      }
      controls.append(button('↻ 重播', replay, 'soft'), progress, button('看全图', full))
      body.append(controls)
      if (autoplay && !mine && !ended && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) replay()
      if (ended && scope.groupId && round.standings?.length) {
        const board = $('section','pet-draw-history')
        board.append($('strong','pet-draw-term','群积分榜'),$('p','pet-draw-muted','按猜中顺序，第一名 3 分，第二名 2 分，其余猜中者 1 分。'))
        const scores = $('ol','pet-draw-guesses')
        round.standings.forEach((score,i) => {
          const name = score.userId === owner ? '我' : score.nickname || '群友'
          const line = $('li')
          line.append($('span','',(i+1) + '. ' + name),$('strong','', score.points + ' 分' + (score.earned ? '（+' + score.earned + '）' : '')))
          scores.append(line)
        })
        board.append(scores)
        body.append(board)
      }
      const history = ended ? round.guesses : round.myGuesses
      if (Array.isArray(history) && history.length) {
        const log = $('section', 'pet-draw-history')
        log.append($('strong', 'pet-draw-term', ended ? '作答记录' : '我的作答'))
        const list = $('ol', 'pet-draw-guesses')
        list.setAttribute('aria-label', ended ? '作答记录' : '我的作答')
        history.forEach((g, index) => {
          const name = !ended || String(g.userId) === String(owner || target?.userId)
            ? '我' : g.nickname || (scope.groupId ? '群友' : label)
          const li = $('li')
          li.append($('span', '', (index + 1) + '. ' + name + '：' + g.answer),
            $('span', 'pet-draw-badge ' + (g.correct ? 'is-correct' : 'is-wrong'), g.correct ? '猜中' : '猜错'))
          list.append(li)
        })
        log.append(list)
        body.append(log)
      }
      const attempts = Number.isInteger(round.myAttemptsLeft) ? round.myAttemptsLeft : null
      if (!ended && !mine && attempts !== null && round.myCanGuess !== false) {
        body.append($('p', 'pet-draw-muted', '还可猜 ' + attempts + ' 次'))
      }
      if (ended) {
        if (round.myResult === 'wrong' && attempts === 0) {
          body.append($('p', 'pet-draw-muted', '三次机会已用完，本局未猜中。'))
        }
        if (standalone) {
          const next = scope.groupId ? round.guesses?.find(g => g.correct)?.userId : mine ? null : owner
          const myTurn = next === owner || (scope.groupId && !next && !mine)
          body.append($('p','pet-draw-muted',myTurn ? '换你出题，画好后再发送。' : '可以等对方出题，也可以继续画。'))
          body.append(button(myTurn ? '换我画' : '再画一张',loadingTerms,'primary'))
        } else body.append(button(scope.groupId ? '画下一题' : '画一张回去', loadingTerms, 'primary'))
      } else if (mine) {
        if (round.invite?.canCancel) {
          const cancel = button('取消邀请', () => {
            if (expiredLocally()) return
            transact(() => api('draw/cancel',{ ...scope,gameId:round.id }),data=>{applyGame(data);render()},true)
          },'soft')
          cancel.classList.add('pet-draw-cancel')
          body.append(cancel)
        }
        if ((round.canReveal || scope.groupId && round.canReveal === undefined) && !round.invite?.canCancel) {
          body.append(endRoundButton(round, scope.groupId ? '揭晓答案' : '结束本局'))
        }
      } else if (round.myResult === 'correct') {
        body.append($('p', 'pet-draw-success', '你猜中了！等这一轮揭晓。'))
      } else if (round.myCanGuess === false) {
        body.append($('p', 'pet-draw-muted', attempts === 0
          ? '三次机会已用完，等其他群友猜完。' : '这轮已经开始了，可以等下一题。'))
      } else {
        const form = $('form', 'pet-draw-row pet-draw-footer')
        const input = $('input', 'pet-field pet-draw-fill')
        input.placeholder = '你觉得画的是什么？'
        input.setAttribute('aria-label', '输入答案')
        input.autocomplete = 'off'
        input.maxLength = 48
        const guess = button('猜一下', null, 'primary')
        guess.type = 'submit'
        form.append(input, guess)
        form.onsubmit = e => {
          e.preventDefault()
          if (expiredLocally()) return
          const answer = input.value.trim()
          if (!answer) { input.focus(); return }
          transact(() => api('draw/guess', { ...scope, gameId: round.id, answer }), data => {
            applyGame(data)
            render()
            if (game?.myResult === 'wrong' && game.status === 'active' && game.myCanGuess !== false) {
              note('没猜中。')
              if (document.activeElement === document.body) wrapper.querySelector('.pet-draw-footer input')?.focus()
            }
          }, true)
        }
        body.append(form)
      }
      if (!ended && !mine && round.canReveal) body.append(endRoundButton(round, '结束本局'))
    }
    function endRoundButton(round, label) {
      return button(label, e => {
        if (expiredLocally()) return
        if (e.currentTarget.dataset.confirm !== '1') {
          e.currentTarget.dataset.confirm = '1'
          e.currentTarget.textContent = label === '结束本局' ? '确认结束' : '确认揭晓'
          note('结束后会揭晓答案，本局不能再猜。')
          return
        }
        transact(() => api('draw/reveal', { ...scope, gameId: round.id }), data => {
          applyGame(data)
          render()
        }, true)
      }, 'soft')
    }
    function render(autoplay = false) {
      note('')
      if (writing) compose()
      else if (game) view(autoplay)
      else empty()
      updateClock()
    }
    async function sync(force = false) {
      if (!alive()) return cleanup()
      updateClock()
      if (writing || (!force && game?.status !== 'active') || pending || syncing || document.visibilityState !== 'visible') return
      const now = performance.now()
      if (!force && now-lastSync < (standalone ? 4000 : 10000)) return
      lastSync = now
      syncing = true
      const before = game
      try {
        const data = await api(query)
        if (!alive() || pending || game !== before) return
        const oldInput = wrapper.querySelector('.pet-draw-footer input')
        const focused = oldInput && document.activeElement === oldInput
        applyGame(data)
        if (before?.version !== game?.version || before?.status !== game?.status || before?.id !== game?.id) {
          render()
          const next = wrapper.querySelector('.pet-draw-footer input')
          if (oldInput && next && before.id === game?.id) {
            next.value = oldInput.value
            if (focused) next.focus({preventScroll:true})
          }
        }
      } catch { /* Countdown is local; the next read can recover. */ }
      finally { syncing = false }
    }
    const inviteTimer = setInterval(sync,1000)
    onNotice?.(notice => {
      if (notice.gameId !== game?.id || notice.version > game?.version) void sync(true)
    })
    load({ replay: true })
    return cleanup
  }

  window.PetDrawGame = { mount }
})()
