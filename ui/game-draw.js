;(function () {
  'use strict'

  const WIDTH = 600
  const HEIGHT = 400
  const PALETTE = [
    ['深棕', '#392824'], ['砖红', '#a4422f'], ['金色', '#d69a38'], ['绿色', '#4c987b'], ['蓝色', '#416e91'],
  ]
  const MAX_STROKES = 100
  const MAX_STROKE_POINTS = 400
  const MAX_POINTS = 3600
  // A bounded, per-account sample of actual prompts offered. Custom prompts never enter metrics.
  function recordPromptBatch(entries,key,ids){
    const existing=entries.find(i=>i.key===key)?.sample||[]
    const sample=[...existing,...[...new Set(ids)]].slice(-120)
    return [...entries.filter(i=>i.key!==key),{key,sample}].slice(-48)
  }
  const repeatStats=sample=>({shown:sample.length,repeated:sample.length-new Set(sample).size})
  const blank = () => ({ termId: '',customTerm:'',hint:'',strokes: [] })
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
  const icons = {
    group:'M15 21v-2a6 6 0 0 0-12 0v2zM13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0m3-3a4 4 0 0 1 0 7m1 3q5 1 5 7h-4',
    replay:'M3 4v6h6M3 10a9 9 0 1 1 2 9',
    full:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    stats:'M3 20h18M6 16V9m6 7V4m6 12v-5',
    shuffle:'M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3q2 0 4-3m4-6q2-3 4-3h3m-3-3 3 3-3 3',
    pen:'m3 21 5-1L21 7l-4-4L4 16zM14 6l4 4M4 16l4 4',
    erase:'m3 14 11-11 7 7-10 11H9zM8 9l7 7m-4 5h10',
    undo:'M9 4 3 10l6 6M3 10h12a5 5 0 0 1 0 10h-3',
    redo:'m15 4 6 6-6 6m6-6H9a5 5 0 0 0 0 10h3',
    clear:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
    hint:'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4',
    preview:'M2 12Q12-4 22 12 12 28 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    send:'m2 10 20-8-8 20-3-9zM11 13 22 2',
    gallery:'M3 3h18v18H3zM3 17l6-6 5 5 3-3 4 4M17 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  }
  function decorate(el, name, iconOnly = false) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns,'svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    svg.classList.add('pet-draw-icon')
    const path = document.createElementNS(ns,'path')
    path.setAttribute('d',icons[name])
    svg.append(path)
    if (iconOnly) {
      el.title = el.textContent
      el.setAttribute('aria-label',el.title)
      el.dataset.icon = name
      el.replaceChildren($('span','pet-draw-sr',el.title))
    }
    el.prepend(svg)
    return el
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

  function mount({ root, api, target, close, refresh, standalone, owner, onNotice, onRoundVisible }) {
    const scope = target?.groupId ? { groupId: target.groupId } : { peerId: target?.peerId }
    const key = scope.groupId ? 'groupId' : 'peerId'
    const query = 'draw?' + key + '=' + encodeURIComponent(scope[key] || '')
    const label = target?.label || (scope.groupId ? '这个群' : '好友')
    const wrapper = $('section', 'pet-draw')
    wrapper.setAttribute('aria-label', '你画我猜')
    root.replaceChildren(wrapper)

    let disposed = false, decision
    let pending = false
    let game = null
    let directMulti = false, selectedId = !scope.groupId && target?.gameId || ''
    let drawings = [], nextCursor = '', paged = false
    const readPath = (id = selectedId) => query + (id ? '&gameId=' + encodeURIComponent(id) : '')
    function mergePage(data, append = false) {
      if (scope.groupId || data?.directMulti !== true || !Array.isArray(data.games)) return
      directMulti = true
      const rows = data.games.filter(row => typeof row?.id === 'string')
      const merged = new Map()
      for (const row of append ? [...drawings,...rows] : [...rows,...drawings]) {
        if (!merged.has(row.id)) merged.set(row.id,row)
      }
      drawings = [...merged.values()]
      if (append || !paged) nextCursor = data.nextCursor || ''
      if (append) paged = true
    }
    function selectDrawing(id) {
      if (pending || id === game?.id) return
      return transact(() => api(readPath(id)), data => {
        if (data?.game?.id !== id) throw Error('这张画暂时无法打开。')
        applyGame(data); render(true)
      })
    }
    function directActions(body) {
      const section = $('div','pet-draw-row pet-draw-direct-actions')
      if (drawings.length > 1 || nextCursor) {
        const picker = $('select','pet-field pet-select')
        picker.setAttribute('aria-label','选择画作')
        drawings.forEach((row,index) => {
          const status = row.status === 'active'
            ? (row.isDrawer ? '等好友猜' : row.myResult === 'wrong' ? '猜错，可再猜' : '待猜')
            : row.status === 'revealed' ? (row.correctCount ? '已猜对' : '已揭晓') : '已结束'
          const text = (index+1) + ' · ' + (row.isDrawer?'我画的':'好友画的') + ' · ' + status + (row.hint ? ' · '+row.hint : '')
          const option = $('option','',text)
          option.value = row.id; picker.append(option)
        })
        picker.value = game?.id || ''
        picker.onchange = () => { const id=picker.value; picker.value=game?.id || ''; void selectDrawing(id) }
        section.append(picker)
      }
      if (nextCursor) section.append(button('更早的画', () => {
        const cursor = nextCursor
        return transact(() => api(query+'&cursor='+encodeURIComponent(cursor)), data => { mergePage(data,true);render() })
      }))
      section.append(button('画一张',loadingTerms,'primary'))
      body.prepend(section)
    }
    let deadline = null
    let lastSync = 0
    let syncing = false, refreshQueued = false
    let seriesLength=3,groupOrganizer=false
    const expiredLocally = () => deadline !== null && performance.now() >= deadline
    function applyGame(data) {
      const next=data?.game ?? null
      mergePage(data)
      if(next && game && (!directMulti || next.id===game.id) && Number.isSafeInteger(next.version) && Number.isSafeInteger(game.version) && next.version<game.version) return false
      if (decision && (game?.id !== next?.id || game?.version !== next?.version || game?.status !== next?.status)) decision.abort()
      game = next
      if (directMulti && game) {
        selectedId = game.id
        const index = drawings.findIndex(row=>row.id===game.id)
        const {id,isDrawer,status,myResult,correctCount,hint} = game
        const summary = {id,isDrawer,status,myResult,correctCount,hint}
        if (index < 0) drawings.unshift(summary)
        else drawings[index] = {...drawings[index],...summary}
      }
      onRoundVisible?.(game?.id || null)
      if(typeof data?.groupOrganizer==='boolean')groupOrganizer=data.groupOrganizer
      deadline = Number.isFinite(game?.invite?.remainingMs) ? performance.now()+game.invite.remainingMs : null
      lastSync = performance.now()
      return true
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
    let undoDraft, redoStrokes=[]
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
    const titlebar = standalone && document.querySelector('.game-titlebar')
    let windowHeader
    function cleanup() {
      windowHeader?.remove()
      disposed = true
      decision?.abort()
      clearInterval(inviteTimer)
      document.removeEventListener("visibilitychange",resume)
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
          drainRefresh()
        }
      }
    }
    function base(title, hint) {
      windowHeader?.remove()
      haltReplay()
      const header = $('div', 'pet-draw-heading')
      const back = button('', () => { cleanup(); close?.() })
      back.className = ''
      back.dataset.petBack = ''
      back.dataset.drawBack = '1'
      back.setAttribute('aria-label','返回游戏列表')
      back.title = '返回游戏列表'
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
      return transact(() => api(readPath()), data => {
        if (selectedId && data?.game?.id !== selectedId) throw Error('这张画暂时无法打开。')
        const before = game
        applyGame(data)
        const sameRound = before?.id && before.id === game?.id
        writing = Boolean(writing && (!game || game.status === 'revealed' || game.competition?.isMyTurn) && (!before || sameRound))
        render(replay && (!sameRound || first))
        if (first && standalone && (!game&&!scope.groupId || (!game?.competition || game.competition.isMyTurn) && game?.status !== 'active' && draft.strokes.length)) {
          setTimeout(() => { if (alive() && !writing) loadingTerms() },0)
        }
      })
    }
    const recentKey = owner && 'draw.recent.' + owner
    let recent = [], category = '',difficulty='',options = [],promptStats=[],showStats=false
    const statsKey=owner&&'draw.pool-stats.'+owner
    try {
      const saved = recentKey && JSON.parse(localStorage.getItem(recentKey))
      if (Array.isArray(saved)) recent = saved.slice(-120)
      const stats=statsKey&&JSON.parse(localStorage.getItem(statsKey))
      if(Array.isArray(stats))promptStats=stats.slice(-48).filter(s=>typeof s?.key==='string'&&Array.isArray(s.sample)).map(s=>({key:s.key,sample:s.sample.slice(-120)}))
    } catch {}
    function pickTerms(keep) {
      const pool = terms.filter(t => (!category || t.category === category) && (!difficulty || (t.difficulty||'normal')===difficulty))
      if (keep || pool.length > 3) {
        const index = pool.findIndex(t => t.id === draft.termId)
        if (index >= 0) pool.splice(index,1)
      }
      const fresh = pool.filter(t => !recent.includes(t.id))
      options = keep ? terms.filter(t => t.id === draft.termId) : []
      while (options.length < 3 && pool.length) {
        const index = fresh.length ? Math.floor(Math.random()*fresh.length) : -1
        const next = index >= 0 ? fresh.splice(index,1)[0] :
          pool.reduce((a,b) => recent.indexOf(a.id) < recent.indexOf(b.id) ? a : b)
        pool.splice(pool.indexOf(next),1)
        options.push(next)
      }
      if (!options.length) {
        if (!keep) draft.termId = ''
        return
      }
      const newChoices=options.filter(t=>!keep||t.id!==draft.termId)
      if(newChoices.length){
        promptStats=recordPromptBatch(promptStats,(category||'全部')+'/'+(difficulty||'all'),newChoices.map(t=>t.id))
        if(statsKey)try{localStorage.setItem(statsKey,JSON.stringify(promptStats))}catch{}
      }
      for (const t of options) recent = recent.filter(id => id !== t.id).concat(t.id).slice(-120)
      if (recentKey) try { localStorage.setItem(recentKey,JSON.stringify(recent)) } catch {}
      if (!keep) draft.termId = options[0].id
    }
    function loadingTerms() {
      return transact(() => api('draw/terms'), data => {
        terms = Array.isArray(data?.terms) ? data.terms.filter(t => t && typeof t.id === 'string' && typeof t.label === 'string') : []
        if (!terms.length) throw Error('没有可用题目，请稍后再试。')
        pickTerms(draft.termId==='custom'||terms.some(t => t.id === draft.termId))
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
    function changeSeries(command) {
      const target=game
      return transact(()=>api('draw/competition',{...scope,gameId:target?.id,version:target?.version,command,limit:seriesLength}),data=>{
        applyGame(data);render()
      },true)
    }
    function displaySeries(body,current,canConfigure=false) {
      if(!scope.groupId)return
      const series=current?.competition
      const available=!series||series.phase==='finished'
      const card=$('section','pet-draw-series')
      if(series){
        const title=series.phase==='ready'?'群赛准备':series.phase==='finished'?'整场结算':
          series.waitingForDrawer?'准备下一轮':'第 '+series.round+' / '+series.limit+' 轮'
        card.append($('strong','',title))
        const titleFor=id=>id===owner?'我':series.standings?.find(s=>s.userId===id)?.nickname||'群友'
        if(series.awards?.length){
          const round=$('div','pet-draw-series-list')
          round.append($('strong','','本轮得分'))
          for(const item of series.awards){
            const line=$('div','pet-draw-series-result')
            line.append($('span','',item.nickname||titleFor(item.userId)),$('span','pet-draw-earned','+'+item.earned+' 分'))
            round.append(line)
          }
          card.append(round)
        }else if(current?.status==='revealed'&&series.inRound){
          card.append($('p','pet-draw-muted','本轮无人猜中。'))
        }
        if(series.champions?.length){
          const champion=series.champions.length>1?'并列冠军':'整场冠军'
          card.append($('p','pet-draw-success',champion+' · '+series.champions.map(r=>r.nickname||titleFor(r.userId)).join('、')))
        }else if(series.phase==='finished')card.append($('p','pet-draw-muted','本场无人得分，无冠军。'))
        if(series.standings?.length&&series.phase!=='ready'){
          const total=$('details','pet-draw-series-list');total.append($('summary','','查看总榜'))
          for(const r of series.standings)total.append($('div','',r.rank+' · '+(r.nickname||titleFor(r.userId))+' · '+r.points+' 分'+(r.tied?'（并列）':'')))
          card.append(total)
        }
        if(series.phase==='ready'){
          card.append($('p','pet-draw-muted',series.readyCount+' 人已准备 · 共 '+series.limit+' 轮'))
          const ops=$('div','pet-draw-row')
          ops.append(button(series.ready?'取消准备':'准备',()=>changeSeries(series.ready?'unready':'ready'),series.ready||series.isOrganizer?'outline':'primary'))
          if(series.isOrganizer){
            const start=button('开始比赛',()=>changeSeries('start'),'primary');start.disabled=series.readyCount<2;ops.append(start)
          }
          card.append(ops)
        }
        if(series.phase==='running'){
          if(series.insufficient)card.append($('p','pet-draw-muted','已准备成员不足，群主可结束比赛。'))
          else if(series.isMyTurn)card.append(button('画下一轮',loadingTerms,'primary'))
          else if(series.waitingForDrawer)card.append($('p','pet-draw-muted','下一轮由'+titleFor(series.drawer)+'出题。'))
        }
        if(series.isOrganizer&&series.phase!=='finished'){
          const actions=$('div','pet-draw-row')
          if(series.maySkip)actions.append(button('跳过这位',()=>changeSeries('skip')))
          actions.append(button('结束比赛', event => void confirmGameAction({
            round: current, trigger: event.currentTarget, title: '结束比赛',
            message: '结束后不会再开始新一轮，已获得的成绩会保留。',
            confirmLabel: '结束比赛',
            stillAllowed: round => round?.competition?.isOrganizer && round.competition.phase !== 'finished',
            write: () => changeSeries('end'),
          }),'danger'))
          card.append(actions)
        }
      }
      if(available&&canConfigure&&(series?.isOrganizer??groupOrganizer)){
        const opts=$('div','pet-draw-row'),limit=$('select','pet-field pet-select pet-draw-series-limit')
        limit.setAttribute('aria-label','比赛总轮数')
        for(let i=2;i<=12;i++){const o=$('option','',i+' 轮');o.value=String(i);limit.append(o)}
        limit.value=String(seriesLength);limit.onchange=()=>{seriesLength=Number(limit.value)}
        opts.append(limit,button(series?'新开群赛':'准备群赛',()=>changeSeries('configure'),'soft'))
        card.append(opts)
      }
      if(card.childElementCount)body.append(card)
    }
    function empty() {
      const { header, body } = base('你画我猜', '还没有进行中的画题。')
      header.append(button('刷新', () => load({ replay: true })))
      body.append(button('画一张给' + label, loadingTerms, 'primary'))
      displaySeries(body,null,true)
    }
    function compose() {
      const { body, header } = base('画给' + label)
      body.classList.add('pet-draw-studio')
      if (directMulti && game) header.append(decorate(button('看画作',()=>{
        if (!pending) { writing=false; render(); void sync(true) }
      }),'gallery'))
      if (titlebar) {
        windowHeader = header
        titlebar.append(header)
      }
      const panel = $('section','pet-draw-topics')
      const row = $('div','pet-draw-row pet-draw-filters')
      row.append(decorate($('strong','pet-draw-term','选题'),'book'))
      const choices = $('div','pet-draw-row pet-draw-choices')
      const actions = $('div','pet-draw-row pet-draw-topic-actions')
      function shuffle() {
        pickTerms(Boolean(draft.strokes.length)||draft.termId==='custom')
        render()
      }
      const categories = [...new Set(terms.map(t => t.category).filter(Boolean))]
      if (categories.length) {
        const select = $('select','pet-field pet-select pet-draw-category')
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
      const level=$('select','pet-field pet-select pet-draw-category')
      level.setAttribute('aria-label','题目难度')
      for(const [v,n] of [['','全部难度'],['easy','简单'],['normal','普通'],['hard','困难']]){
        const o=$('option','',n);o.value=v;level.append(o)
      }
      level.value=difficulty;level.onchange=()=>{difficulty=level.value;shuffle()};row.append(level)
      if (terms.length > 3) actions.append(decorate(button('换一批',shuffle),'shuffle'))
      const customButton = button('自定义',()=>{
        if(draft.termId==='custom')return wrapper.querySelector('.pet-draw-custom')?.focus()
        if(draft.strokes.length)undoDraft=draft
        draft={...blank(),termId:'custom'};redoStrokes=[];saveDraft();render()
        wrapper.querySelector('.pet-draw-custom')?.focus()
      })
      customButton.setAttribute('aria-pressed',String(draft.termId==='custom'))
      actions.append(decorate(customButton,'pen'))
      for (const next of options) {
        const chosen = next.id === draft.termId
        const choice = button(next.label, () => {
          if (draft.strokes.length) undoDraft = draft
          draft = {...blank(),termId:next.id};redoStrokes=[]
          saveDraft()
          render()
          if (undoDraft) note('已换题，可撤销恢复原画。')
        },chosen ? 'soft' : 'outline')
        choice.disabled = chosen
        choice.setAttribute('aria-pressed',String(chosen))
        choices.append(choice)
      }
      const topics = $('div','pet-draw-row pet-draw-options')
      topics.append(choices,actions)
      panel.append(row,topics)
      body.append(panel)
      const summary=repeatStats(promptStats.find(s=>s.key===(category||'全部')+'/'+(difficulty||'all'))?.sample||[])
      const stats = button(showStats?'收起统计':'题库统计',()=>{showStats=!showStats;render()})
      stats.title = stats.textContent
      stats.setAttribute('aria-expanded',String(showStats))
      row.append(decorate(stats,'stats'))
      if (showStats) panel.append($('p','pet-draw-muted',summary.shown
        ? '最近 '+summary.shown+' 个候选 · 重复 '+Math.round(100*summary.repeated/summary.shown)+'%' : '当前筛选暂无记录'))
      if (!choices.childElementCount) choices.append($('span','pet-draw-muted','暂无匹配题目'))
      if(draft.termId==='custom'){
        const custom=$('input','pet-field pet-draw-custom');custom.placeholder='自定义题目';custom.maxLength=24
        custom.value=draft.customTerm||'';custom.setAttribute('aria-label','自定义题目')
        custom.oninput=()=>{draft.customTerm=custom.value;saveDraft();update()}
        panel.append(custom)
      }
      const { canvas, ctx } = getCanvas(body, true)
      if (!ctx) { note('画板无法加载。', true); return }
      paint(ctx, draft.strokes)
      let active = null
      let totalPoints = pointCount(draft.strokes)
      const toolbar = $('div', 'pet-draw-row pet-draw-palette')
      function toolState() {
        for (const [c, b] of colorButtons) b.setAttribute('aria-pressed', String(!erase && brush === c))
        brushBtn.lastChild.textContent = width === 4 ? '细笔' : '粗笔'
        brushBtn.title = erase ? '使用画笔' : width === 4 ? '切换粗笔' : '切换细笔'
        brushBtn.setAttribute('aria-pressed', String(!erase))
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
      brushBtn = button('细笔', () => { if (!erase) width = width === 4 ? 9 : 4; erase = false; toolState() })
      eraseBtn = button('橡皮', () => { erase = !erase; toolState() })
      eraseBtn.title = '橡皮'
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
        if(removed)redoStrokes.push(removed)
        saveDraft()
        if (removed) totalPoints -= removed.points.length
        paint(ctx, draft.strokes)
        update()
      })
      undo.classList.add('pet-draw-push')
      const redo=button('重做',()=>{
        if(active!=null||!redoStrokes.length)return
        const s=redoStrokes.pop();draft.strokes.push(s);totalPoints+=s.points.length
        paint(ctx,draft.strokes);saveDraft();update()
      })
      toolbar.append(decorate(brushBtn,'pen'),decorate(eraseBtn,'erase'),
        decorate(undo,'undo',true),decorate(redo,'redo',true))
      body.append(toolbar)
      const hint=$('input','pet-field pet-draw-hint');hint.placeholder='给对方的提示（可选）';hint.maxLength=48
      hint.value=draft.hint||'';hint.setAttribute('aria-label','可选提示')
      hint.hidden=!hint.value
      hint.oninput=()=>{draft.hint=hint.value;saveDraft()}
      const addHint = button('添加提示',()=>{
        hint.hidden=!hint.hidden
        addHint.setAttribute('aria-expanded',String(!hint.hidden))
        if (!hint.hidden) hint.focus()
      })
      addHint.setAttribute('aria-expanded',String(!hint.hidden))
      body.append(hint)
      const footer = $('div', 'pet-draw-row pet-draw-footer')
      const clear = button('清空', () => {
        if (active != null) return
        undoDraft = draft;redoStrokes=[]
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
        const request = { ...scope, termId: draft.termId, strokes: draft.strokes,
          ...(draft.termId==='custom'?{customTerm:draft.customTerm?.trim()}:{}),...(draft.hint?.trim()?{hint:draft.hint.trim()}:{}) }
        transact(async () => {
          if (directMulti) {
            // Reuse the UUID only for an identical draft; a lost response must not send two drawings.
            const bytes = new TextEncoder().encode(JSON.stringify(request))
            const digest = await crypto.subtle.digest('SHA-256',bytes)
            const fingerprint = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
            if (draft.delivery?.fingerprint !== fingerprint) {
              draft.delivery = {fingerprint,clientId:crypto.randomUUID()}
              saveDraft()
            }
            request.clientId = draft.delivery.clientId
          }
          return api('draw/start', request)
        }, data => {
          applyGame(data)
          writing = false
          draft = blank()
          undoDraft = null;redoStrokes=[]
          saveDraft()
          render()
          note('已发送，等对方来猜。')
        }, true)
      }, 'primary')
      send.classList.add('pet-draw-fill')
      const preview=button('预览',()=>{
        const next=canvas.classList.toggle('preview-only')
        preview.lastChild.textContent=next?'继续编辑':'预览'
        preview.setAttribute('aria-pressed',String(next))
        panel.hidden=toolbar.hidden=addHint.hidden=next
        hint.readOnly=next
        hint.hidden=next ? !hint.value.trim() : addHint.getAttribute('aria-expanded')!=='true'
      })
      toolbar.append(decorate(clear,'clear',true))
      footer.append(decorate(addHint,'hint'),decorate(preview,'preview'),decorate(send,'send'))
      body.append(footer)
      function update() {
        clear.disabled = !draft.strokes.length
        undo.disabled = clear.disabled && !undoDraft
        redo.disabled=!redoStrokes.length
        send.disabled = !draft.termId || !draft.strokes.some(s => !s.erase) || draft.termId==='custom'&&!draft.customTerm?.trim()
      }
      function point(e) {
        const r = canvas.getBoundingClientRect()
        const clamp = v => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000
        return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)]
      }
      function limitNote() { note('画到上限了，可以先撤销一笔或发送。') }
      canvas.onpointerdown = e => {
        if (e.button !== 0 || pending || active != null||canvas.classList.contains('preview-only')) return
        if (draft.strokes.length >= MAX_STROKES || totalPoints >= MAX_POINTS) { limitNote(); return }
        note('')
        if (erase && !draft.strokes.length) return
        redoStrokes=[]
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
      if (['cancelled','expired','lobby'].includes(round.status)) {
        const { header, body } = base(round.competition?'群赛':round.status==='cancelled'?'邀请已取消':'邀请已超时')
        header.append(button('刷新', () => load()))
        if (directMulti) { directActions(body); return }
        displaySeries(body,round,true)
        if(!round.competition||round.competition.phase==='finished')body.append(button('再发一张画',loadingTerms,'primary'))
        return
      }
      const groupGuess = titlebar && scope.groupId && !ended && !mine
      const { header, body } = base(groupGuess ? '你画我猜' : ended ? '答案揭晓' : mine ? (scope.groupId ? '等大家来猜' : '等' + label + '来猜') : (standalone ? label + ' · 猜画' : '收到一张画'),
        groupGuess || ended ? '' : mine ? '只有你看得到题目。' : '可以边看重播边猜。')
      header.append(button('刷新', () => load()))
      if (groupGuess) {
        header.classList.add('pet-draw-guess-heading')
        const back = header.querySelector('[data-draw-back]')
        back.dataset.petNavLabel = ''
        back.textContent = '返回'
        header.prepend(header.querySelector('h3'))
        windowHeader = header
        titlebar.append(header)
        body.classList.add('pet-draw-group-guess')
      }
      if (directMulti) directActions(body)
      const status = $('div', 'pet-draw-row pet-draw-between')
      if (groupGuess) {
        const title = $('strong','pet-draw-term',label + ' · 猜画')
        title.title = title.textContent
        status.append(decorate(title,'group'))
      } else if ((mine || ended) && round.term) status.append($('strong', 'pet-draw-term', (ended ? '答案：' : '题目：') + round.term))
      else status.append($('strong', 'pet-draw-term', '你画我猜'))
      if (scope.groupId && Number.isInteger(round.eligibleCount)) {
        status.append($('span', 'pet-draw-badge', (round.correctCount || 0) + ' / ' + round.eligibleCount + ' 猜中'))
      }
      if (round.invite) status.append($('span','pet-draw-badge pet-draw-invite-clock'))
      body.append(status)
      if(round.hint)body.append($('p','pet-draw-muted','提示：'+round.hint))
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
      if (groupGuess) {
        controls.append(decorate(button('重播', replay, 'primary'),'replay'), progress, decorate(button('看全图', full),'full'))
      } else controls.append(button('↻ 重播', replay, 'soft'), progress, button('看全图', full))
      body.append(controls)
      if (autoplay && !mine && !ended && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) replay()
      if (ended && scope.groupId && round.standings?.length) {
        const board = $('section','pet-draw-history')
        board.append($('strong','pet-draw-term','群积分榜'),$('p','pet-draw-muted','按猜中顺序，第一名 3 分，第二名 2 分，其余猜中者 1 分。'))
        const leader=round.guesses?.find(g=>g.correct)
        if(leader)body.prepend($('p','pet-draw-result',(leader.userId===owner?'你':leader.nickname||'群友')+'最先猜对 · '+(round.correctCount||0)+' / '+(round.eligibleCount||0)+' 人猜中'))
        const scores = $('ol','pet-draw-guesses')
        round.standings.forEach((score) => {
          const name = score.userId === owner ? '我' : score.nickname || '群友'
          const rank=round.standings.findIndex(s=>s.points===score.points)+1
          const tie=round.standings.filter(s=>s.points===score.points).length>1
          const line = $('li')
          line.append($('span','',rank + '. ' + name + (tie?'（并列）':'')),$('strong','', score.points + ' 分' + (score.earned ? '（+' + score.earned + '）' : '')))
          scores.append(line)
        })
        board.append(scores)
        body.append(board)
      }
      const history = ended ? round.guesses : round.myGuesses
      if (Array.isArray(history) && history.length) {
        const log = $('section', 'pet-draw-history')
        log.append($('strong', 'pet-draw-term', ended ? '作答记录' : '我的作答'))
        if (groupGuess) log.append($('span','pet-draw-muted',history.length + ' / ' + (round.maxAttempts || 3) + ' 次'))
        const list = $('ol', 'pet-draw-guesses')
        list.setAttribute('aria-label', ended ? '作答记录' : '我的作答')
        history.forEach((g, index) => {
          const name = !ended || String(g.userId) === String(owner || target?.userId)
            ? '我' : g.nickname || (scope.groupId ? '群友' : label)
          const li = $('li')
          if (groupGuess) li.append($('span','pet-draw-number',index + 1))
          li.append($('span', '', groupGuess ? g.answer : (index + 1) + '. ' + name + '：' + g.answer),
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
        if(!scope.groupId && !directMulti){
          const n=round.nextTurn
          const action=decision=>transact(()=>api('draw/next-turn',{...scope,gameId:round.id,version:round.version,decision,offerId:n?.id}),data=>{applyGame(data);render()},true)
          if(!n&&!mine)body.append(button('换我画',()=>action('request'),'primary'))
          else if(!n)body.append($('p','pet-draw-muted','等对方发起换画邀请。'))
          else if(n.state==='accepted'&&n.mine)body.append(button('开始出题',loadingTerms,'primary'))
          else if(n.state==='accepted')body.append($('p','pet-draw-muted','已同意换画，等对方出题。'))
          else if(n.mine)body.append($('p','pet-draw-muted','等对方同意后再画。'),button('撤回邀请',()=>action('cancel')))
          else body.append($('p','pet-draw-muted','对方想接力出题。'),button('拒绝',()=>action('reject')),button('同意换画',()=>action('accept'),'primary'))
        }else if(scope.groupId && (!round.competition||round.competition.phase==='finished')) body.append(button('画下一题',loadingTerms,'primary'))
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
        body.append($('p', groupGuess ? 'pet-draw-wait' : 'pet-draw-muted', attempts === 0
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
      displaySeries(body,round,ended)
    }
    async function confirmGameAction({ round, trigger, title, message, confirmLabel, stillAllowed, write }) {
      if (!alive() || pending || decision || expiredLocally() || !stillAllowed(game) || !globalThis.petFeedback) return
      const controller = new AbortController()
      decision = controller
      try {
        const accepted = await globalThis.petFeedback.confirm({
          title, message, confirmLabel, destructive: true, trigger, signal: controller.signal,
        })
        if (!accepted || controller.signal.aborted || !alive() || pending || !trigger.isConnected ||
            expiredLocally() || game?.id !== round.id || game?.version !== round.version || !stillAllowed(game)) return
        await write()
      } finally {
        if (decision === controller) decision = undefined
      }
    }
    function endRoundButton(round, label) {
      return button(label, event => void confirmGameAction({
        round, trigger: event.currentTarget, title: label,
        message: '结束后会立即公开答案，这一轮不能再作答。',
        confirmLabel: label,
        stillAllowed: current => current?.status === 'active' && !current.invite?.canCancel &&
          (current.canReveal === true || Boolean(scope.groupId && current.canReveal === undefined && byMe(current))),
        write: () => transact(() => api('draw/reveal', { ...scope, gameId: round.id }), data => {
          applyGame(data)
          render()
        }, true),
      }), 'danger')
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
      if (document.hidden || document.visibilityState !== 'visible') return
      updateClock()
      if (writing) return
      if (pending || syncing) {if(force)refreshQueued=true;return}
      if (!force && !directMulti && game?.status !== 'active' && !(game?.status==='revealed'&&!scope.groupId) && !scope.groupId) return
      refreshQueued=false
      const now = performance.now()
      if (!force && now-lastSync < (standalone ? 4000 : 10000)) return
      lastSync = now
      syncing = true
      const before = game
      try {
        const data = await api(readPath())
        if (!alive() || writing || pending || game !== before || (selectedId && data?.game?.id !== selectedId)) return
        const priorList = directMulti ? JSON.stringify(drawings) : ''
        const oldInput = wrapper.querySelector('.pet-draw-footer input')
        const focused = oldInput && document.activeElement === oldInput
        if(!applyGame(data))return
        if ((directMulti && priorList !== JSON.stringify(drawings)) || before?.version !== game?.version || before?.status !== game?.status || before?.id !== game?.id || before?.nextTurn?.id!==game?.nextTurn?.id || before?.competition?.drawer!==game?.competition?.drawer || before?.competition?.readyCount!==game?.competition?.readyCount) {
          render()
          const next = wrapper.querySelector('.pet-draw-footer input')
          if (oldInput && next && before?.id === game?.id) {
            next.value = oldInput.value
            if (focused) next.focus({preventScroll:true})
          }
        }
      } catch { /* Countdown is local; the next read can recover. */ }
      finally { syncing = false;drainRefresh() }
    }
    function drainRefresh(){if(refreshQueued&&!syncing&&!pending&&!writing&&alive()&&!document.hidden)void sync(true)}
    function resume(){if(!document.hidden&&alive())void sync(true)}
    const inviteTimer = setInterval(sync,1000)
    document.addEventListener("visibilitychange",resume)
    onNotice?.(notice => {
      if (notice.gameId !== game?.id || notice.version > game?.version) void sync(true)
    })
    load({ replay: true })
    return cleanup
  }

  window.PetDrawGame = { mount, recordPromptBatch, repeatStats, paintPreview: (canvas,strokes)=>{const ctx=canvas.getContext('2d');if(ctx)paint(ctx,strokes)} }
})()
