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
  let notices = []
  function button(text, run, tone = 'soft') {
    const node = document.createElement('button')
    node.className = 'pet-button'
    node.dataset.tone = tone
    node.textContent = text
    node.onclick = run
    return node
  }
  function row(target, summary) {
    const item = document.createElement('div')
    item.className = 'game-row'
    const name = document.createElement('strong')
    name.textContent = label(target)
    const info = document.createElement('small')
    info.textContent = summary
    name.append(info)
    item.append(name)
    return item
  }
  function pending() {
    $('home').textContent = notices.length ? '全部游戏 · ' + notices.length : '全部游戏'
    const list = $('pending')
    list.replaceChildren()
    if (!notices.length || !context) return
    const title = document.createElement('h2')
    title.textContent = '等你参与'
    list.append(title)
    for (const target of notices) {
      const item = row(target, catalog[target.kind].name)
      const action = target.kind === 'draw' ? '去猜画' : target.version === 1 ? '查看邀请' : '继续下棋'
      item.append(button(action, () => play(target), 'primary'))
      list.append(item)
    }
  }
  function players() {
    const list = $('players')
    list.replaceChildren()
    const query = $('search').value.trim().toLowerCase()
    for (const player of context.players) {
      if (!player.label?.toLowerCase().includes(query)) continue
      const item = row(player, player.groupId ? '群聊' : '好友')
      for (const [kind, game] of Object.entries(catalog)) {
        if (player.groupId && !game.group) continue
        item.append(button(game.name, () => play({ ...player, kind })))
      }
      list.append(item)
    }
    if (!list.childElementCount) list.textContent = query ? '没找到匹配的好友或群聊' : '暂无可玩的好友或群聊'
  }
  function play(target) {
    const game = catalog[target?.kind]
    if (target && (!game || (!game.group && target.groupId))) return
    stop?.()
    stop = notify = undefined
    current = target
    $('error').textContent = ''
    $('round').replaceChildren()
    $('round').hidden = $('home').hidden = !target
    $('lobby').hidden = Boolean(target)
    document.querySelector('main').scrollTop = 0
    room.control('playing',target).catch(fail)
    if (!target) { pending(); players(); return }
    let initial = true
    async function api(path, body) {
      const data = await room.request(path,body)
      if (initial && !body && path.includes('?')) {
        if (target.gameId && target.gameId !== data.game?.id) throw Error('这局已结束或已换局，请从「全部游戏」查看当前对局。')
        initial = false
      }
      return data
    }
    stop = game.game.mount({ root: $('round'), api, target: {...target, label:label(target)},
      owner:context.owner, canInvite:context.canInvite, standalone:true,
      close: () => play(null), onNotice: fn => { notify = fn } })
  }
  async function route() {
    const request = ++serial
    const next = await room.control('route')
    if (request !== serial) return
    context = next
    $('mute').checked = next.muted
    if (next.target?.peerId && !next.target.kind) {
      context.players = [next.target,...context.players.filter(p => !same(p,next.target))]
      $('search').value = next.target.label
      play(null)
    } else {
      $('search').value = ''
      play(next.target)
    }
  }
  $('home').onclick = () => play(null)
  $('search').oninput = players
  $('mute').onchange = () => room.control('mute',$('mute').checked).catch(fail)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && current) play(null)
  })
  room.subscribe(route, items => {
    const matches = n => current && n.kind === current.kind && same(n,current)
    const before = notices.find(matches)
    notices = items.filter(n => Object.hasOwn(catalog,n.kind))
    pending()
    const after = notices.find(matches)
    if (after || before) notify?.(after || {})
  }).catch(fail)
})()
