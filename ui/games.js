(() => {
  const room = window.gameRoom
  const catalog = {
    gomoku: { name: '五子棋', game: window.PetGomoku, group: false },
    draw: { name: '你画我猜', game: window.PetDrawGame, group: true },
  }
  const $ = id => document.getElementById(id)
  const same = (a,b) => a.peerId === b.peerId && a.groupId === b.groupId
  const label = target => context.players.find(p => same(p,target))?.label || target.label || (target.groupId ? '群聊' : '好友')
  const fail = err => { $('error').textContent = err?.message || String(err) }
  let context, current, stop, notify, serial = 0
  let notices = [], tab='ongoing', overview=[], overviewSerial=0, overviewError=false, overviewLoading=false,lastOverview=0, scopedHistory=null, scopedSerial=0
  let historyMore=null,historyBusy=false,historyError=false
  const filters={kind:'',target:'',date:''}
  const date=stamp=>new Date(stamp).toLocaleDateString('zh-CN')
  const peerKey=t=>t.groupId||t.peerId
  const activeKey=t=>t.kind+'/'+peerKey(t)
  const history=()=>overview.flatMap(s=>(s.history||[]).map(h=>({...s,...h,history:undefined,active:undefined})))
    .sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt))
  let selectedPlayer = null
  const avatars = new Map()
  const observer = window.IntersectionObserver && new window.IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting || !target.isConnected) continue
      observer.unobserve(target)
      const { groupId, slot, peer } = target.dataset
      const id = groupId ? groupId + '/' + slot : peer
      const request = groupId ? { groupId, slot: Number(slot) } : peer
      if (!avatars.has(id)) {
        if (avatars.size >= 64) avatars.delete(avatars.keys().next().value)
        avatars.set(id, room.control('avatar', request).catch(() => null))
      }
      avatars.get(id).then(src => {
        if (!src || !target.isConnected) return
        const image = document.createElement('img')
        image.alt = ''
        const initial = target.textContent
        image.onerror = () => { target.textContent = initial }
        image.src = src
        target.replaceChildren(image)
      })
    }
  })
  let pickedPlugin = null
  function showPage(id, selection = null) {
    pickedPlugin = selection
    $('more').open = false
    tab = id
    selectedPlayer = null
    $('search').value = ''
    document.querySelector('main').scrollTop = 0
    if (id === 'records') void loadRecords()
    else paintLobby()
    if (id === 'ongoing' || id === 'scores') void loadOverview()
    if (pickedPlugin || catalog[id]) $('search').focus()
    else if (id !== 'ongoing') $('home').focus()
  }
  function showGames() {
    const games = $('games')
    games.replaceChildren()
    for (const [kind, game] of Object.entries(catalog)) {
      const tile = button(game.name, () => selectedPlayer ? play({...selectedPlayer, kind}) : showPage(kind))
      tile.className = 'game-tile'
      tile.dataset.kind = kind
      tile.dataset.initial = Array.from(game.name)[0]
      games.append(tile)
    }
  }
  async function loadRecords(more=false){
    if(!context||disposed||(more&&(historyBusy||!historyMore)))return
    const owner=context.owner,stamp=++scopedSerial,qs=[]
    if(filters.kind)qs.push('kind='+encodeURIComponent(filters.kind))
    if(filters.target){const person=context.players.find(t=>peerKey(t)===filters.target)
      if(!person){scopedHistory=[];historyBusy=historyError=false;historyMore=null;paintLobby();return}
      qs.push(targetQuery(person))
    }
    if(filters.date){const t=new Date(filters.date+'T00:00:00'),end=new Date(+t);end.setDate(end.getDate()+1)
      qs.push('from='+Number(t),'to='+Number(end))}
    if(more)qs.push('cursor='+encodeURIComponent(historyMore))
    else{scopedHistory=null;historyMore=null}
    historyBusy=true;historyError=false;paintLobby()
    try{
      const r=await room.request('draw/records'+(qs.length?'?'+qs.join('&'):''))
      if(disposed||stamp!==scopedSerial||context.owner!==owner)return
      if(!Array.isArray(r?.history))throw Error('无法读取完整战绩')
      const previous=more?(scopedHistory||[]):[],seen=new Set(previous.map(g=>g.kind+':'+g.id))
      scopedHistory=[...previous,...r.history.filter(g=>!seen.has(g.kind+':'+g.id))]
      historyMore=r.nextCursor||null
    }catch{
      if(disposed||stamp!==scopedSerial||context.owner!==owner)return
      historyError=true
      if(!more)scopedHistory=[]
    }finally{if(!disposed&&stamp===scopedSerial&&context.owner===owner){historyBusy=false;if(!current&&tab==='records')paintLobby()}}
  }
  async function loadOverview(force=false){
    if(!context||overviewLoading||(!force&&Date.now()-lastOverview<4000))return
    const stamp=++overviewSerial;overviewLoading=true
    try{
      const results=await Promise.allSettled(Object.keys(catalog).map(async kind=>{
        const r=await room.request(kind+'/overview')
        return (Array.isArray(r.scopes)?r.scopes:[]).filter(t=>peerKey(t)).map(t=>({...t,kind,receivedAt:performance.now()}))
      }))
      if(stamp!==overviewSerial)return
      const known=new Set(Object.keys(catalog).filter((_,i)=>results[i].status==='fulfilled'))
      const good=results.flatMap(r=>r.status==='fulfilled'?r.value:[])
      overview=[...overview.filter(s=>!known.has(s.kind)),...good]
      overviewError=results.some(r=>r.status==='rejected');lastOverview=Date.now()
    }finally{
      if(stamp===overviewSerial){overviewLoading=false;if(!current && (tab==='ongoing'||tab==='scores'))paintLobby()}
    }
  }
  function targetQuery(t){return t.groupId?'groupId='+encodeURIComponent(t.groupId):'peerId='+encodeURIComponent(t.peerId)}
  function summary(t){
    if(t.kind==='draw'){
      const w=t.winnerName?' · '+t.winnerName+'最先猜对':''
      return '答案「'+(t.term||'未记录')+'」'+w
    }
    return t.status==='draw'?'平局':t.winner===t.you?'你赢了':'好友赢了'
  }
  function detailText(t){
    if(t.kind==='gomoku')return (t.endReason==='resigned'?'认输结束':t.endReason==='agreed'?'双方和棋':t.status==='draw'?'棋盘已满':'五子连线')+(Number.isFinite(t.steps)?' · '+t.steps+' 手':'')
    return (t.endReason==='revealed'?'画题揭晓':'猜画结束')+' · '+(t.correctCount||0)+' / '+(t.eligibleCount||0)+' 人猜中'
  }
  function openHistory(t){
    const token=++detailSerial
    stop?.();stop=notify=undefined
    current={history:true}
    $('pageTitle').textContent = '对局详情'
    $('home').title = '返回战绩'
    $('home').setAttribute('aria-label', '返回战绩')
    room.control('playing',null).catch(()=>{})
    $('round').hidden=$('home').hidden=false;$('lobby').hidden=true
    const shell=document.createElement('div');shell.className='history-detail'
    const heading=document.createElement('h2');heading.textContent=catalog[t.kind].name+' · '+label(t)
    const card=document.createElement('div');card.className='history-summary';card.textContent=summary(t)+' · '+detailText(t)
    const tag=document.createElement('p');tag.className='archive-tag';tag.textContent='历史对局 · 只读'
    shell.append(heading,tag,card);$('round').replaceChildren(shell)
    room.request(t.kind+'/history?'+targetQuery(t)+'&gameId='+encodeURIComponent(t.id)).then(({game})=>{
      if(!current?.history||token!==detailSerial||!game||game.id!==t.id)return
      if(t.kind==='gomoku'){
        const valid=m=>m&&[m.x,m.y].every(n=>Number.isInteger(n)&&n>=0&&n<15)
        const index=m=>m.y*15+m.x
        const color=p=>p==='black'||p==='white'?p:
          typeof p==='string'&&game.blackId&&game.whiteId&&game.blackId!==game.whiteId?
            p===game.blackId?'black':p===game.whiteId?'white':null:null
        const cells=new Map()
        if(Array.isArray(game.moves))for(const m of game.moves){
          const stone=m&&color(m.player)
          if(!stone||!valid(m)||cells.has(index(m)))break
          cells.set(index(m),stone)
        }
        if(!cells.size||cells.size!==game.moves?.length){empty(shell,'棋谱资料不完整，仅显示结算。');return}
        const board=document.createElement('div');board.className='archive-board';board.setAttribute('aria-label','已结算棋谱')
        const winner=color(game.winner??t.winner),path=game.winningLine
        const line=winner&&Array.isArray(path)&&path.length>=5&&path.every(m=>valid(m)&&cells.get(index(m))===winner)?new Set(path.map(index)):new Set()
        const last=index(game.moves.at(-1))
        const legend=document.createElement('p');legend.className='archive-legend'
        legend.textContent='黑棋 / 白棋 · 圆环：最后一手'+(line.size?' · 下划线：'+(winner==='black'?'黑':'白')+'棋获胜连线':'')
        for(let i=0;i<225;i++){const piece=document.createElement('span');const stone=cells.get(i)
          if(stone)piece.dataset.stone=stone
          if(line.has(i))piece.dataset.line='1'
          if(last===i)piece.dataset.last='1'
          board.append(piece)
        }
        shell.append(legend,board)
      }else if(t.kind==='draw'&&game.strokes?.length){
        const canvas=document.createElement('canvas');canvas.width=600;canvas.height=400
        canvas.setAttribute('aria-label','已公开画作');shell.append(canvas)
        catalog.draw.game.paintPreview?.(canvas,game.strokes)
      }
    }).catch(()=>{if(current?.history&&token===detailSerial){const n=document.createElement('p');n.textContent='暂时无法回放，仍可查看结算。';shell.append(n)}})
  }
  let detailSerial=0
  function recordList(list,items){
    for(const item of items){
      const result = item.kind === 'draw' ? '「' + (item.term || '未记录') + '」' : summary(item)
      const line = row(item, catalog[item.kind].name + ' · ' + date(item.updatedAt), result, () => openHistory(item))
      line.title = item.kind === 'gomoku' ? '查看棋谱' : '查看结算'
      list.append(line)
    }
  }
  const empty=(list,text)=>{const n=document.createElement('p');n.className='game-empty';n.textContent=text;list.append(n)}
  function selectFilter(wrap,value,key,entries){
    const field=document.createElement('select');field.className='pet-field pet-select';field.setAttribute('aria-label',entries[0][1])
    for(const [v,n] of entries){const option=document.createElement('option');option.textContent=n;option.value=v;field.append(option)}
    field.value=value;field.onchange=()=>{filters[key]=field.value;void loadRecords()};wrap.append(field)
  }
  function paintLobby(){
    if(!context)return
    const game = pickedPlugin || catalog[tab]
    const extensions=$('catalogStatus')
    if(extensions)extensions.hidden=tab!=='ongoing'||!extensions.childElementCount||Boolean(selectedPlayer?.groupId)
    if(room.plugin)for(const tile of $('games').children){
      if(tile.dataset.kind==='plugin')tile.hidden=Boolean(selectedPlayer?.groupId)
    }
    const home = tab === 'ongoing' && !selectedPlayer
    $('more').hidden = !home
    $('home').hidden = home
    $('home').title = '返回游戏大厅'
    $('home').setAttribute('aria-label', $('home').title)
    $('pageTitle').textContent = selectedPlayer?.label || game?.pluginName || game?.name || ({records:'战绩', scores:'群排行'})[tab] || '小游戏'
    $('games').hidden = tab !== 'ongoing'
    if (tab === 'ongoing' && !$('games').childElementCount) showGames()
    $('pending').hidden = !home
    $('records').hidden = tab !== 'records'
    $('scores').hidden = tab !== 'scores'
    $('available').hidden = !game
    observer?.disconnect()
    if (home) pending()
    if (game) {
      const hint = game.group ? '搜索好友或群聊' : '搜索好友'
      $('search').placeholder = hint
      $('search').setAttribute('aria-label', hint)
      players()
    }
    if(tab==='records'){
      const root=$('records');root.replaceChildren()
      const bar=document.createElement('div');bar.className='game-filters'
      selectFilter(bar,filters.kind,'kind',[['','全部玩法'],...Object.entries(catalog).map(([k,v])=>[k,v.name])])
      selectFilter(bar,filters.target,'target',[['','所有好友和群'],...context.players.map(t=>[peerKey(t),label(t)])])
      const from=document.createElement('input');from.type='date';from.value=filters.date;from.setAttribute('aria-label','对局日期');from.className='pet-field'
      from.onchange=()=>{filters.date=from.value;void loadRecords()};bar.append(from);root.append(bar)
      const rows=(scopedHistory||history()).filter(h=>(!filters.kind||h.kind===filters.kind)&&(!filters.target||peerKey(h)===filters.target)&&
        (!filters.date||new Date(h.updatedAt).toLocaleDateString('sv-SE')===filters.date))
      recordList(root,rows)
      if(historyError){empty(root,'战绩读取失败');root.append(button('重新读取',()=>loadRecords(Boolean(historyMore))))}
      else if(historyBusy)empty(root,'正在读取战绩…')
      else if(!rows.length)empty(root,'没有符合条件的对局')
      if(historyMore&&!historyBusy&&!historyError)root.append(button('加载更早的战绩',()=>loadRecords(true)))
    }
    if(tab==='scores'){
      const root=$('scores');root.replaceChildren()
      const rows=history().filter(r=>r.groupId&&r.kind==='draw'&&r.standings?.length)
      const series=overview.filter(r=>r.lastContest)
      if(!rows.length&&!series.length)empty(root,'群对局结束后才会显示积分。')
      for(const r of series){
        const t=document.createElement('h2');t.textContent=label(r)+' · 上场比赛';root.append(t)
        const list=r.lastContest.standings||[]
        for(const n of list){const row=document.createElement('p');row.className='game-row'
          row.textContent=n.rank+' · '+(n.nickname||(n.userId===context.owner?'我':'群友'))+' · '+n.points+' 分'+(n.tied?'（并列）':'');root.append(row)}
      }
      const seen=new Set()
      for(const r of rows){if(seen.has(r.groupId))continue;seen.add(r.groupId);const title=document.createElement('h2');title.textContent=label(r);root.append(title)
        let rank=0;r.standings.forEach((x,i)=>{if(i===0||x.points!==r.standings[i-1].points)rank=i+1
          const n=document.createElement('p');n.className='game-row';n.textContent=rank+' · '+(x.userId===context.owner?'我':x.nickname||'群友')+' · '+x.points+' 分'+(r.standings.filter(m=>m.points===x.points).length>1?'（并列）':'');root.append(n)})
      }
    }
  }
  function button(text, run, tone = 'soft') {
    const node = document.createElement('button')
    node.className = 'pet-button'
    node.dataset.tone = tone
    node.textContent = text
    node.onclick = run
    return node
  }
  function row(target, summary, action, run) {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'game-row'
    item.onclick = run
    const avatar = document.createElement('span')
    avatar.className = 'game-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    const title = target.label || label(target)
    avatar.textContent = Array.from(title)[0]
    const initials = target.groupId && context.groupInitials?.[target.groupId]
    if (initials?.length >= 2) {
      avatar.className = 'game-avatar game-group-avatar'
      avatar.textContent = ''
      initials.forEach((initial, slot) => {
        const cell = document.createElement('span')
        cell.textContent = initial
        cell.dataset.groupId = target.groupId
        cell.dataset.slot = String(slot)
        avatar.append(cell)
        observer?.observe(cell)
      })
    } else if (target.peerId) {
      avatar.dataset.peer = target.peerId
      observer?.observe(avatar)
    }
    const copy = document.createElement('span')
    copy.className = 'game-row-copy'
    const name = document.createElement('strong')
    name.className = 'game-row-name'
    name.textContent = title
    const info = document.createElement('span')
    info.className = 'game-row-detail'
    info.textContent = summary
    copy.append(name)
    name.title = name.textContent
    if (summary) copy.append(info)
    item.append(avatar, copy)
    if (action) {
      const tail = document.createElement('span')
      tail.className = 'game-status'
      tail.textContent = action
      item.append(tail)
    }
    return item
  }
  function pending() {
    const list = $('pending')
    list.replaceChildren()
    if(!context)return
    const seen=new Set();const candidates=[]
    for(const t of overview){
      if(!t.active)continue
      const r={...t,...t.active,gameId:t.active.id}
      seen.add(activeKey(r))
      if(Number.isFinite(r.remainingMs)&&performance.now()-r.receivedAt>=r.remainingMs)continue
      candidates.push(r)
    }
    for(const n of notices){if(!seen.has(activeKey(n)))candidates.push({...n,turn:'mine'})}
    if (candidates.length) {
      const heading = document.createElement('h2')
      heading.className = 'pet-section-heading'
      heading.textContent = '进行中'
      list.append(heading)
    }
    candidates.sort((a,b) => Number(b.turn === 'mine') - Number(a.turn === 'mine'))
    for (const t of candidates) {
      const mine = t.turn === 'mine'
      const action = !mine ? '等待对方' : t.series ? '进入群赛' : t.kind === 'draw' ? '去猜画' : t.invited ? '查看邀请' : '轮到你'
      const progress = t.series === 'ready' ? ' · 准备中' : t.series === 'running' ? ' · 第 ' + Math.max(1,t.seriesRound) + ' 轮' : ''
      const item = row(t, catalog[t.kind].name + progress, action, () => play(t))
      item.dataset.turn = t.turn
      list.append(item)
    }
    if (overviewError) list.append(button('重新读取对局', () => loadOverview(true)))
    else if (!candidates.length) empty(list, lastOverview ? '暂无进行中的对局，选个游戏开始吧' : '正在读取对局…')
  }
  function players() {
    const list = $('players')
    observer?.disconnect()
    list.replaceChildren()
    const query = $('search').value.trim().toLowerCase()
    const kind = tab
    const selection = pickedPlugin
    const group = (selection || catalog[kind]).group
    for (const player of context.players) {
      if (player.groupId && !group || selection && !player.peerId) continue
      if (!player.label?.toLowerCase().includes(query)) continue
      list.append(row(player, '', player.groupId ? '群聊' : '', () => play({ ...player, kind, ...selection }, Boolean(selection))))
    }
    if (!list.childElementCount) empty(list, query ? '没有匹配的结果' : group ? '暂无可玩的好友或群聊' : '暂无可玩的好友')
  }
  function play(target, directInvite = false) {
    const plugin = target?.kind==='plugin' && context?.plugins && !target.groupId
    const game = plugin ? {name:target.pluginName || '扩展小游戏',group:false} : catalog[target?.kind]
    if (target && (!game || (!game.group && target.groupId))) return
    if (plugin && target.pluginId && !target.peerId && !target.roomId) {
      if (current) play(null)
      showPage('plugin', {pluginId:target.pluginId, pluginName:game.name})
      return
    }
    const viewId=++detailSerial
    stop?.()
    stop = notify = undefined
    current = target
    $('more').open = false
    $('more').hidden = true
    $('error').textContent = ''
    $('round').replaceChildren()
    $('round').hidden = $('home').hidden = !target
    $('lobby').hidden = Boolean(target)
    if (target) {
      observer?.disconnect()
      $('pageTitle').textContent = game.name
      document.querySelector('main').scrollTop = 0
    }
    // Route target is not necessarily the round that was actually loaded.
    const entered=room.control('playing',target ? {...target,viewId} : null)
    entered.catch(fail)
    let shown,revision=0
    function onRoundVisible(id){
      const gameId=id || null
      if(current!==target || detailSerial!==viewId || shown===gameId)return
      shown=gameId
      const version=++revision
      entered.then(()=>{
        if(current===target && detailSerial===viewId && version===revision)
          return room.control('viewed',{kind:target.kind,viewId,revision:version,gameId})
      }).catch(()=>{if(revision===version)shown=undefined})
    }
    if (!target) { paintLobby();void loadOverview();return }
    if (plugin) {
      const owner=context.owner
      stop=window.PetGamePlugins.mount({root:$('round'),plugin:(op,args)=>room.plugin(op,{...args,expectedOwner:owner}),target:{...target,
        selectPeer:(peerId,roomId)=>play({...target,peerId,roomId})},players:context.players,
        owner,directInvite,setTitle:name=>{$('pageTitle').textContent=name},initialGameId:target.pluginId,close:()=>play(null)})
      return
    }
    let initial = true
    async function api(path, body) {
      const data = await room.request(path,body)
      if (initial && !body && path.includes('?')) {
        if (target.gameId && target.gameId !== data.game?.id) throw Error('这局已结束或已换局，请从「大厅」查看当前对局。')
        initial = false
      }
      return data
    }
    stop = game.game.mount({ root: $('round'), api, target: {...target, label:label(target)},
      owner:context.owner, canInvite:context.canInvite, standalone:true,onRoundVisible,
      refresh:()=>loadOverview(true),close: () => play(null), onNotice: fn => { notify = fn } })
    // Mounted games have their own back control; history and failed mounts use the titlebar back.
    $('home').hidden=Boolean($('round').querySelector?.('[data-pet-back]') || document.querySelector('.game-titlebar .pet-gomoku-heading'))
  }
  async function route() {
    if(disposed)return
    const request = ++serial
    const next = await room.control('route')
    if (request !== serial) return
    if (context?.owner !== next.owner) {
      overview = []
      scopedHistory = historyMore = null
      historyBusy = historyError = overviewLoading = overviewError = false
      filters.kind = filters.target = filters.date = ''
      ++scopedSerial
      ++overviewSerial
      lastOverview = 0
      notices = []
      $('players').replaceChildren()
      $('records').replaceChildren()
      $('scores').replaceChildren()
      $('pending').replaceChildren()
    }
    avatars.clear()
    context = next
    const extensions=$('catalogStatus')
    if(room.plugin)showGames()
    if(extensions){extensions.replaceChildren();extensions.hidden=true}
    if(next.target?.kind==='plugin'){
      try { next.plugins=(await room.plugin?.('enabled'))===true } catch {}
      if(disposed||request!==serial)return
      if(!next.plugins){next.target=null;fail(Error('此版本暂不支持扩展游戏'))}
    }
    if(room.plugin && extensions){
      // A browse request deliberately does not register play capability.
      const host=window.PetGamePlugins
      empty(extensions,'正在加载游戏…')
      const currentRoute=()=>!disposed&&request===serial&&context===next
      async function loadExtensions(){
        const status=await room.plugin('availability')
        const data=await room.plugin('browse',{expectedOwner:next.owner})
        if(!Array.isArray(data?.games))throw Error('扩展目录返回的数据不完整')
        const local=status.reason==='local-mac'&&status.playable&&data.assetTransport==='bundle'
        const origin=status.playable && !local ? await room.plugin('origin') : null
        if(!currentRoute())return
        const playable=local||status.playable&&data.assetTransport!=='bundle'&&typeof origin==='string'
        next.plugins=playable
        extensions.replaceChildren()
        const covers=[]
        for(const g of data.games.filter(host.listMetadata)){
          const enabled=local ? (g.assetTransport??data.assetTransport)==='bundle' : playable&&host.packageEntry(g,origin)
          const tile=button(g.name,()=>play({...(selectedPlayer||{}),kind:'plugin',pluginId:g.id,pluginName:g.name},true))
          tile.className='game-tile'
          tile.dataset.kind='plugin'
          tile.dataset.initial=Array.from(g.name.trim())[0]||'游'
          covers.push({tile,id:g.id,version:g.version})
          if(!enabled){
            tile.disabled=true
            tile.textContent+=' · 暂不可开局'
            tile.title=playable?'游戏资源不可用':host.availabilityLabel(status.reason,data.assetTransport)
          }
          tile.hidden=Boolean(selectedPlayer?.groupId)
          $('games').append(tile)
        }
        // Only this catalogue owns these requests. Lobby repaints reuse its tiles.
        const queue=covers.values()
        async function loadCovers(){
          for(const {tile,id,version} of queue){
            if(!currentRoute())return
            try {
              const src=await room.plugin('cover',{id,version,expectedOwner:next.owner})
              if(!currentRoute()||typeof src!=='string'||src.length>349551||
                !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src))continue
              const img=document.createElement('img')
              img.alt=''
              img.src=src
              await img.decode()
              if(!currentRoute())return
              tile.append(img)
              tile.dataset.cover='ready'
            } catch {} // Keep the initial on older servers or invalid images.
          }
        }
        for(let i=0;i<Math.min(4,covers.length);i++)void loadCovers()
        if(!current)paintLobby()
      }
      void loadExtensions().catch(error=>{
        if(!currentRoute())return
        extensions.replaceChildren()
        empty(extensions,error?.status===401?'登录后可查看扩展小游戏。':error?.status===404?'当前服务还未开放玩家扩展目录。':'扩展目录读取失败。')
        if(error?.status!==401&&error?.status!==404)extensions.append(button('重试',()=>{void route()}))
        if(!current)paintLobby()
      })
    }
    pickedPlugin = null
    tab = 'ongoing'
    selectedPlayer = next.target?.peerId && !next.target.kind ? next.target : null
    $('search').value = ''
    $('mute').checked = next.muted
    play(selectedPlayer ? null : next.target)
  }
  function back() {
    if (current) play(null)
    else if (tab !== 'ongoing' || selectedPlayer) showPage('ongoing')
    else void room.control('close').catch(fail)
  }
  $('home').onclick = back
  $('showRecords').onclick = () => showPage('records')
  $('showScores').onclick = () => showPage('scores')
  document.addEventListener('click', event => {
    if (!$('more').contains(event.target)) $('more').open = false
  })
  const refreshVisible=() => {
    if(!document.hidden && context && !current && tab==='ongoing' && !selectedPlayer){observer?.disconnect();pending();void loadOverview(true)}
  }
  const lobbyTimer=setInterval(refreshVisible,15000)
  document.addEventListener('visibilitychange',refreshVisible)
  let disposed=false,unwire
  window.addEventListener?.('pagehide',()=>{
    disposed=true;++serial;++detailSerial;++overviewSerial;++scopedSerial
    observer?.disconnect()
    clearInterval(lobbyTimer);document.removeEventListener('visibilitychange',refreshVisible)
    stop?.();stop=notify=undefined;unwire?.()
  },{once:true})
  $('search').oninput = players
  $('mute').onchange = async () => {
    const control=$('mute'), value=control.checked
    control.disabled=true
    try {await room.control('mute',value);if(context)context.muted=value}
    catch(error){control.checked=!value;fail(error)}
    finally{control.disabled=false}
  }
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented || globalThis.petFeedback?.confirming()) return
    event.preventDefault?.()
    if ($('more').open) { $('more').open = false; $('more').querySelector('summary').focus(); return }
    if (!current) { back(); return }
    const keep=$('round').querySelector?.('.pet-gomoku-keep-playing')
    if(keep&&!keep.disabled)keep.click()
    else play(null)
  })
  room.subscribe(route, items => {
    if(disposed)return
    const matches = n => current && n.kind === current.kind && same(n,current)
    const before = notices.find(matches)
    notices = items.filter(n => Object.hasOwn(catalog,n.kind))
    if(!current&&!document.hidden && tab==='ongoing'){paintLobby();void loadOverview()}
    const after = notices.find(matches)
    if (after || before) notify?.(after || {})
  }, muted=>{
    if(disposed||typeof muted!=='boolean')return
    if(context)context.muted=muted
    $('mute').checked=muted
  }).then(stopListening=>{if(disposed)stopListening?.();else unwire=stopListening}).catch(error=>{if(!disposed)fail(error)})
})()
