'use strict';

(() => {
  const art = window.petSocialArt
  const pet = window.pet
  const states = {
    pending: '等待对方确认', accepted: '已完成', rejected: '已拒绝',
    cancelled: '已取消', expired: '已过期', unavailable: '好友关系已变更',
  }
  const historyPageSize = 5
  const filters = { received: '收到的花', sent: '送出的花', photo: '合照' }
  const category = item => item.type === 'photo' ? 'photo' : item.mine ? 'sent' : 'received'
  const homeOrHistory = s => s.view === 'home' || s.view === 'history'
  const requests = new Map()
  let active = null
  let gameNotices = []
  let drawerState
  const gameLabels = { gomoku: '五子棋', draw: '你画我猜' }
  const gameKinds = target => target ? target.groupId ? ['draw'] : ['gomoku','draw'] : []
  const gameTargetQuery = target => target.groupId
    ? 'groupId=' + encodeURIComponent(target.groupId) : 'peerId=' + encodeURIComponent(target.peerId)
  const sameGameTarget = (notice, target) => target.groupId ? notice.groupId === target.groupId : notice.peerId === target.peerId
  async function gameApi(path, body) {
    const result = await pet.gameRequest(path, body)
    if (result?.ok && result.data && typeof result.data === 'object') return result.data
    const err = new Error(result?.message || '暂时无法读取互动游戏')
    err.status = result?.status
    throw err
  }
  function stopGame(s) {
    s?.stopGame?.()
    if (s) { s.stopGame = undefined; s.gameNotice = undefined }
  }
  function openGame(s, kind, target = s.games) {
    if (active !== s || s.busy || !gameKinds(target).includes(kind)) return
    if (pet.openGames) {
      pet.openGames({...target,kind}).then(() => { if (s === active) dialog.close() }).catch(() => setNote(s,'游戏窗口未能打开，请重试。'))
      return
    }
    s.gameReturn = s.view
    s.gameKind = kind
    s.gameTarget = target
    s.view = 'game'
    setNote(s, '')
    render(s)
    title.focus({ preventScroll: true })
  }
  function gameEntries(s, history) {
    const target = s.games
    const section = el('section','pet-social-game-entries')
    section.append(el('h3','pet-social-section', history ? '游戏记录' : '和好友玩'))
    if (target.groupId && !history) section.firstChild.textContent = '群互动'
    const list = el('div', history ? 'pet-social-recent-list' : 'pet-social-game-menu')
    section.append(list)
    const label = kind => gameLabels[kind] + (gameNotices.some(row => row.kind === kind && sameGameTarget(row,target)) ? ' · 等你' : '')
    if (!history) {
      for(const kind of gameKinds(target)) list.append(button(label(kind), () => openGame(s,kind)))
    } else {
      const pending = el('p','pet-social-empty','正在读取游戏记录…')
      list.append(pending)
      void Promise.allSettled(gameKinds(target).map(async kind => [kind,(await gameApi(kind+'?'+gameTargetQuery(target))).game])).then(results => {
        if (active !== s || s.view !== 'history' || !list.isConnected) return
        list.replaceChildren()
        for (const r of results) {
          if (r.status !== 'fulfilled' || !r.value[1]) continue
          const [kind,game]=r.value
          let summary = '进行中'
          const closedInvite = ['expired','cancelled','declined'].includes(game.status)
          if (closedInvite) summary = game.status === 'expired' ? '邀请已超时' : game.status === 'declined' ? '邀请已拒绝' : '邀请已取消'
          else if (game.status === 'won') summary = game.winner === game.you ? '你赢了' : '对方赢了'
          else if (game.status === 'draw') summary = '平局'
          else if (kind === 'gomoku') summary = game.turn === game.you ? '轮到你' : '等好友'
          else if (game.status === 'revealed' && game.guesses) {
            const first = game.guesses.find(g => g.correct)
            if (target.groupId) summary = first ? (first.nickname || '群友') + ' 最先猜对' : '无人猜中'
            else if (!first && game.guesses.length < (game.maxAttempts || 3)) summary = '提前揭晓'
            else summary = Boolean(first) !== game.isDrawer ? '你赢了' : '对方赢了'
          }
          else summary = game.status === 'revealed' ? '已揭晓' : !game.isDrawer && game.myCanGuess !== false && game.myResult !== 'correct' ? '待猜' : '等揭晓'
          const row=button('',()=>openGame(s,kind))
          row.classList.add('pet-social-recent-row','pet-social-game-record')
          row.append(recordIcon(kind),el('strong','',gameLabels[kind]),recordBadge(summary,
            closedInvite ? (game.status === 'declined' ? 'negative' : 'muted') :
              game.status !== 'active' ? 'done' : 'pending'))
          list.append(row)
        }
        if (!list.childElementCount) list.append(el('p','pet-social-empty',results.some(r=>r.status==='rejected')?'暂未能读取游戏记录':'还没有游戏记录'))
      })
    }
    return section
  }
  function renderInbox(s) {
    const section=el('section','pet-social-game-entries')
    section.append(el('h3','','等你参与'))
    if (!gameNotices.length) section.append(el('p','pet-social-empty','暂时没有等你的棋局或画纸。'))
    for (const notice of gameNotices) {
      const kind=notice.kind
      const label=s.resolveName?.(notice) || (notice.groupId ? '群互动' : '好友互动')
      const target=notice.groupId?{groupId:notice.groupId,label}:{peerId:notice.peerId,label}
      const row=button('',()=>openGame(s,kind,target))
      row.classList.add('pet-social-recent-row')
      row.append(el('span','',label+' · '+gameLabels[kind]),el('span','pet-social-time',kind==='gomoku'?'轮到你':'待猜'))
      section.append(row)
    }
    content.append(section)
  }
  function el(tag, className, label) {
    const n = document.createElement(tag)
    if (className) n.className = className
    if (label) n.textContent = label
    return n
  }
  function lineIcon(shape) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = document.createElementNS(svg.namespaceURI, 'path')
    path.setAttribute('d', shape)
    svg.append(path)
    return svg
  }
  const dialog = el('dialog', 'pet-social-dialog')
  dialog.setAttribute('aria-labelledby', 'pet-social-title')
  const header = el('header', 'pet-social-header pet-titlebar')
  header.dataset.windowTitlebar=''
  header.dataset.popupDrag = ''
  const title = el('h2', '', '桌宠互动')
  title.id = 'pet-social-title'
  title.tabIndex = -1
  const close = el('button', 'pet-social-close')
  close.dataset.petClose = ''
  close.setAttribute('aria-label', '关闭互动面板')
  close.title = '关闭互动面板'
  close.type = 'button'
  close.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => {
    if(event.defaultPrevented)return
    event.preventDefault()
    const keepPlaying=dialog.querySelector('.pet-gomoku-keep-playing')
    if(keepPlaying&&!keepPlaying.disabled){keepPlaying.click();return}
    if(!historyBack.hidden&&!historyBack.disabled)historyBack.click()
    else dialog.close()
  })
  const historyBack = el('button','pet-social-button pet-social-header-back')
  historyBack.dataset.petBack=''
  historyBack.type = 'button'
  historyBack.setAttribute('aria-label', '返回桌宠互动')
  historyBack.onclick = () => {
    if (!active || active.busy) return
    if (active.fromDrawer) {
      const original = active.fromDrawer
      dialog.close()
      toggleDrawer(original)
      return
    }
    const wasGame = active.view === 'game'
    active.view = wasGame ? active.gameReturn || 'home' : 'home'
    setNote(active, '')
    render(active)
    if (wasGame) title.focus({ preventScroll: true })
    else content.querySelector('.pet-social-all-records')?.focus()
  }
  const headingGroup = el('div', 'pet-social-title-group')
  headingGroup.append(historyBack, title)
  header.append(headingGroup, close)
  const body = el('section', 'pet-social-body')
  const note = el('p', 'pet-social-note')
  note.setAttribute('role', 'status')
  const content = el('div', 'pet-social-content')
  body.append(note, content)
  dialog.append(header, body)
  for (const [edge, name] of [['nw','左上'],['ne','右上'],['sw','左下'],['se','右下']]) {
    const grip = el('button')
    grip.type = 'button'
    grip.dataset.desktopResize = edge
    grip.setAttribute('aria-label', name + '角调整互动窗口大小')
    dialog.append(grip)
  }
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    const opener = active?.opener
    stopGame(active)
    active = null
    if (drawer.hidden && opener?.isConnected) opener.focus()
  })

  function button(name, action, primary = false) {
    const b = el('button', 'pet-social-button' + (primary ? ' pet-social-primary' : ''), name)
    b.type = 'button'
    b.addEventListener('click', action)
    return b
  }
  function decisionButton(name, action, tone = 'outline') {
    const b = el('button', 'pet-button', name)
    b.type = 'button'
    b.dataset.tone = tone
    b.addEventListener('click', action)
    return b
  }
  function setNote(s, message, error = false) {
    if (active !== s) return
    note.textContent = message
    note.classList.toggle('pet-social-error', error)
  }
  function toggleBusy(s, busy) {
    s.busy = busy
    if (active === s) content.inert = busy
  }
  function pendingKey(s, type, signature) {
    const k = JSON.stringify([s.id, type, signature])
    if (!requests.has(k)) {
      if (requests.size >= 100) requests.delete(requests.keys().next().value)
      requests.set(k, crypto.randomUUID())
    }
    return { k, clientId: requests.get(k) }
  }
  function record(value) { return value?.item || value?.record || value?.data || value }

  async function write(s, fn, message, pending) {
    if (s.busy) return
    toggleBusy(s, true)
    setNote(s, '正在提交…')
    try {
      const response = await fn()
      if (response?.ok === false) throw new Error(response.message || '操作没完成，请重试')
      const item = record(response)
      if (!item?.id) throw new Error('没有收到操作结果，请重试')
      if (pending) requests.delete(pending.k)
      if (active === s) {
        s.items.set(item.id, item)
        if (item.type === 'photo' && item.status === 'accepted') {
          openPhoto(s, item, s.returnView === 'album' ? 'album' : 'history')
        } else if (s.fromDrawer) {
          dialog.close()
          window.petFeedback?.toast(message)
          return
        } else {
          s.view = homeOrHistory(s) ? s.view : s.returnView || 'home'
          if (s.view === 'history') s.filter = category(item)
          s.focusId = item.id
          render(s, false)
        }
        setNote(s, message)
        if (s.album) s.album.invalidate()
        void refresh(s)
      }
    } catch (err) {
      setNote(s, err?.message || '操作没完成，请重试', true)
    } finally {
      toggleBusy(s, false)
      if (active === s && s.view === 'photo') content.querySelector('.pet-social-photo-title')?.focus()
      else if (active === s && s.focusId) focusCard(s)
    }
  }

  function focusCard(s) {
    if (s.busy) return
    const handoff = [...content.querySelectorAll('[data-social-id]')].find((n) => n.dataset.socialId === s.focusId)
    if (!handoff) return
    handoff.focus({ preventScroll: true })
    handoff.scrollIntoView({ block: 'nearest' })
    s.focusId = ''
  }

  function friend(s) { return s.name || '当前好友' }

  function render(s, resetScroll = true) {
    if (active !== s) return
    dialog.classList.toggle('pet-album-dialog', s.view === 'album')
    title.textContent = s.view === 'album' ? '合照相册' : s.view === 'game' ? gameLabels[s.gameKind] : s.view === 'inbox' ? '好友互动' : s.view === 'history' ? '互动记录' : s.group ? '群互动' : '桌宠互动'
    historyBack.hidden = !['album','history','game'].includes(s.view)
    const backLabel=s.fromDrawer?'返回互动菜单':s.view==='game'&&s.gameReturn==='history'?'返回互动记录':'返回桌宠互动'
    historyBack.setAttribute('aria-label',backLabel);historyBack.title=backLabel
    dialog.classList.toggle('pet-social-game-dialog', s.view === 'game')
    const scroll = body.scrollTop
    stopGame(s)
    content.replaceChildren()
    content.inert = s.busy
    if (resetScroll) body.scrollTop = 0
    if (s.view === 'album') {
      s.album ??= window.PetPhotoAlbum.create({pet, art, el, button, conv:s.id, name:friend(s),
        current:()=>active===s && s.view==='album', paint:()=>render(s,false), content,
        open:item=>{s.items.set(item.id,item);openPhoto(s,item,'album')},
        respond:item=>enter(s,'accept',item), invite:()=>enter(s,'invite'),
        canInvite:()=>s.photoVersion===2 && s.canInteract,
        permission:v=>{s.canInteract=v}, notice:(m,err)=>setNote(s,m,err), busy:v=>toggleBusy(s,v)})
      s.album.render(); if (!resetScroll) body.scrollTop=scroll
      return
    }
    if (s.view === 'inbox') { renderInbox(s); return }
    if (s.view === 'game') {
      const game = s.gameKind === 'gomoku' ? window.PetGomoku : window.PetDrawGame
      if (!game || typeof pet.gameRequest !== 'function') {
        content.append(el('p','pet-social-empty','互动游戏暂不可用。'))
        return
      }
      const root = el('section','pet-social-game-root')
      content.append(root)
      s.stopGame = game.mount({root,api:gameApi,target:s.gameTarget,
        close:()=>{ if(active===s) historyBack.click() },
        onNotice: callback => { s.gameNotice = callback },
        refresh:()=>{ /* Background chat sync picks up the mutation without another poll here. */ }})
      return
    }
    if (s.view === 'photo') {
      renderPhoto(s, s.items.get(s.photoId))
      return
    }
    if (s.view === 'visit') {
      const card = el('section', 'pet-social-card')
      const p = el('p', '', '让你当前的桌宠给「' + friend(s) + '」送一朵花？')
      const actions = el('div', 'pet-social-actions pet-decision-actions')
      actions.append(decisionButton('返回', () => back(s)), decisionButton('送花', () => {
        const pending = pendingKey(s, 'visit', '')
        void write(s, () => pet.socialVisit(s.id, pending.clientId), '花送出去了', pending)
      }, 'primary'))
      card.append(p, actions)
      content.append(card)
      return
    }
    if (s.view === 'invite' || s.view === 'accept') {
      const accepted = s.view === 'accept'
      const card = el('section', 'pet-social-card')
      const name = accepted ? (s.invite?.senderName || friend(s)) : friend(s)
      card.append(el('h3', '', accepted ? '和 ' + name + ' 一起拍' : '邀请 ' + name + ' 合照'))
      if (s.photoVersion !== 2) {
        card.append(el('p', '', '合照服务还未更新，暂不能发起或确认新合照。'),
          button('返回', () => back(s)))
        content.append(card)
        return
      }
      const img = el('img', 'pet-social-pose')
      img.hidden = true
      const label = el('label', 'pet-social-picker', '当前桌宠的动作')
      const select = el('select', 'pet-social-select pet-select')
      select.append(new Option('待机', 'idle'))
      select.disabled = true
      const actions = el('div', 'pet-social-actions pet-decision-actions')
      let preview
      let sequence = 0
      const confirm = decisionButton(accepted ? '确认合照' : '发出邀请', () => {
        if (!preview) return
        const { id, roleId, pose, frame } = preview
        if (accepted) {
          void write(s, () => pet.socialPhotoRespond(s.id, s.invite.id, 'accept', pose, id, frame), '合照拍好了')
        } else {
          const pending = pendingKey(s, 'photo', roleId + ':' + pose)
          void write(s, () => pet.socialPhotoInvite(s.id, pending.clientId, pose, id, frame), '合照邀请已发出', pending)
        }
      }, 'primary')
      async function previewPose() {
        const n = ++sequence
        const pose = select.value || 'idle'
        s.pose = pose
        preview = undefined
        confirm.disabled = true
        // 切换表情时不把上一张图显示成当前已确认的素材。
        img.hidden = true
        setNote(s, '正在预览当前桌宠…')
        try {
          const next = await pet.socialPhotoPreview(pose)
          if (!next?.ok) throw new Error(next?.message || '无法读取当前桌宠')
          const frame = await art.capture(next.legacy ? art.legacyPose(pose) : next)
          await art.load(frame)
          if (active !== s || n !== sequence || !card.isConnected) return
          const options = next.motions.map((key) => new Option(art.actionNames[key] || key, key))
          for (const [isPublic,label] of [[false,'本机导入'],[true,'公开表情']]) {
            const extras = (next.extras || []).filter((entry) => (entry.source === 'public') === isPublic)
            if (!extras.length) continue
            const group = el('optgroup')
            group.label = label
            group.append(...extras.map(({ id, name }) => new Option(name, 'extra:' + id)))
            options.push(group)
          }
          select.replaceChildren(...options)
          select.value = pose
          select.disabled = false
          preview = { ...next, frame }
          img.alt = next.name + '的动作预览'
          img.src = frame
          img.hidden = false
          confirm.disabled = false
          setNote(s, '')
        } catch (err) {
          if (active === s && n === sequence && card.isConnected) setNote(s, err.message || '预览失败，请重试', true)
        }
      }
      select.onchange = () => void previewPose()
      label.append(select)
      confirm.disabled = true
      actions.append(decisionButton('返回', () => back(s)), decisionButton('刷新预览', () => {
        select.value = 'idle'
        void previewPose()
      }, 'soft'), confirm)
      card.append(img, label, el('p', '', '可选当前角色的自带动作、本机导入和已缓存的公开表情。只把你确认的这一帧分享给本次合照好友。'), actions)
      void previewPose()
      content.append(card)
      return
    }
    if (s.view === 'home' && s.canInteract && s.socialEnabled) {
      const launch = el('section', 'pet-social-launch')
      launch.append(el('h3', 'pet-social-section', '发起互动'),
        launchCard('串门送花', '让桌宠去好友家串门', '送一朵花', 'visit'),
        launchCard('双人合照', '邀请好友一起拍', '发出邀请', 'invite'))
      content.append(launch)
    }
    const hasGames = Boolean(s.games && (s.canInteract || s.group))
    if (hasGames && s.view === 'home') content.append(gameEntries(s, false))
    if (hasGames && s.view === 'history' && (s.group || !s.socialEnabled)) content.append(gameEntries(s, true))
    if (s.group || !s.socialEnabled) {
      if (s.view === 'home') {
        const link = button('互动记录',()=>{s.view='history';render(s)})
        link.classList.add('pet-social-all-records')
        content.append(link)
      }
      return
    }
    if (s.view === 'home' || (s.view==='history' && s.filter==='photo')) {
      const album = button('合照相册',()=>{s.view='album';render(s)})
      album.classList.add('pet-social-all-records');content.append(album)
    }
    if (s.historyError && s.filter !== 'games') {
      const warning = el('p', 'pet-social-history-warning', (s.items.size ? '互动记录暂未刷新，已保留当前记录。' : '暂时没能读取互动记录。') + s.historyError.message)
      warning.setAttribute('role', 'status')
      content.append(warning, button('重试读取', () => void refresh(s, s.historyError?.paginate === true)))
    }
    const items = [...s.items.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    if (s.view === 'home') {
      const heading = el('div', 'pet-social-recent-heading pet-section-bar')
      const all = button('全部记录', () => showHistory(s))
      all.classList.add('pet-section-action')
      heading.append(el('h3', 'pet-section-heading', '最近互动'), all)
      content.append(heading)
      const recent = el('div', 'pet-social-recent-list')
      for (const item of items.slice(0, 2)) {
        const row = button('', () => showHistory(s, item))
        row.classList.add('pet-social-recent-row')
        row.dataset.socialId = item.id
        row.append(el('span', '', itemTitle(s, item) + (item.type === 'photo' ? ' · ' + (states[item.status] || '暂无状态') : '')),
          el('span', 'pet-social-time', formatTime(item.createdAt)))
        recent.append(row)
      }
      content.append(recent)
      if (!items.length && !s.historyError) content.append(el('p', 'pet-social-empty', s.loading ? '正在读取互动记录…' : '还没有互动记录'))
    } else {
      const choices = el('div', 'pet-social-filters')
      choices.setAttribute('role', 'group')
      choices.setAttribute('aria-label', '互动记录分类')
      for (const [key, label] of Object.entries(hasGames ? {...filters, games:'游戏'} : filters)) {
        const chip = button(label, () => {
          s.filter = key
          s.historyPage = 0
          s.focusId = ''
          render(s)
          content.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
        })
        chip.dataset.recordKind = key
        chip.setAttribute('aria-pressed', String(s.filter === key))
        choices.append(chip)
      }
      content.append(choices)
      if (s.filter === 'games') {
        if (hasGames) content.append(gameEntries(s,true))
        else content.append(el('p','pet-social-empty','游戏记录暂不可用'))
        if (!resetScroll) body.scrollTop = scroll
        return
      }
      const filtered = historyItems(s, items)
      const focusIndex = filtered.findIndex(item => item.id === s.focusId)
      if (focusIndex !== -1) s.historyPage = Math.floor(focusIndex / historyPageSize)
      const lastPage = Math.max(0, Math.floor((filtered.length - 1) / historyPageSize))
      s.historyPage = Math.min(s.historyPage, lastPage)
      const start = s.historyPage * historyPageSize
      const list = el('div', 'pet-social-history-list')
      let section, lastDay
      for (const item of filtered.slice(start, start + historyPageSize)) {
        const {day,time} = historyDate(item.createdAt)
        if (!section || lastDay !== day) {
          section = el('section','pet-social-record-day')
          section.append(el('h3','pet-section-heading',day))
          list.append(section)
          lastDay = day
        }
        section.append(renderCard(s,item,time))
      }
      content.append(list)
      if (!filtered.length && !s.historyError) content.append(el('p', 'pet-social-empty',
        s.loading ? '正在读取互动记录…' : s.more ? '最近记录里没有这一类。' : '还没有这类互动记录。'))
      if (lastPage > 0 || s.more) {
        const pagination = el('nav', 'pet-social-pagination')
        pagination.setAttribute('aria-label', '互动记录分页')
        if (s.historyPage > 0) pagination.append(button('上一页', () => void changeHistoryPage(s, -1)))
        if (s.historyPage < lastPage || s.more) pagination.append(button('查看更早记录', () => void changeHistoryPage(s, 1)))
        content.append(pagination)
      }
    }
    if (!resetScroll) body.scrollTop = scroll
    focusCard(s)

    function launchCard(name, hint, label, view) {
      const row = el('div', 'pet-social-launch-card')
      const mark = el('span', 'pet-social-launch-icon')
      mark.setAttribute('aria-hidden', 'true')
      mark.append(lineIcon(view === 'visit'
        ? 'M12 21v-8m0 5c2-3 5-3 6-3m-6 5c-2-3-5-3-6-3M12 5c-2-4-6-1-4 2-4 1-2 5 1 4 0 4 5 4 6 0 4 1 5-3 1-4 2-4-3-5-4-2Z'
        : 'M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v11H3V8a1 1 0 0 1 1-1ZM15 12.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'))
      const copy = el('div', 'pet-social-launch-copy')
      copy.append(el('h3', '', name), el('p', 'pet-social-state', hint))
      row.append(mark, copy, button(label, () => enter(s, view), view === 'visit'))
      return row
    }
  }

  function showHistory(s, item) {
    if (s.busy) return
    s.view = 'history'
    s.filter = item ? category(item) : 'received'
    s.historyPage = 0
    s.focusId = item?.id || ''
    setNote(s, '')
    render(s)
    if (!item) content.querySelector('[aria-pressed="true"]')?.focus()
  }
  function historyItems(s, items = [...s.items.values()]) {
    const pending = item => item.status === 'pending' && !item.mine
    return items.filter(item => category(item) === s.filter).sort((a, b) =>
      (s.filter === 'photo' ? Number(pending(b)) - Number(pending(a)) : 0) ||
      new Date(b.createdAt) - new Date(a.createdAt))
  }
  function itemTitle(s, item) {
    return item.type === 'photo' ? '双人合照' : item.mine
      ? '你给「' + friend(s) + '」送了一朵花'
      : (item.senderName || friend(s)) + '送来一朵花'
  }
  function historyDate(value) {
    const at = new Date(value)
    if (!Number.isFinite(at.getTime())) return {day:'日期未知',time:''}
    const today = new Date()
    const yesterday = new Date()
    yesterday.setDate(today.getDate() - 1)
    const day = at.toDateString()
    const date = day === today.toDateString() ? '今天' : day === yesterday.toDateString() ? '昨天'
      : (at.getFullYear() === today.getFullYear() ? '' : at.getFullYear() + ' 年 ') + (at.getMonth() + 1) + ' 月 ' + at.getDate() + ' 日'
    return {day:date,time:String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0')}
  }

  function formatTime(value) {
    const {day,time} = historyDate(value)
    return time ? day + ' ' + time : ''
  }
  function recordIcon(kind) {
    const icon = el('span','pet-social-record-icon')
    icon.dataset.recordKind = kind
    icon.append(lineIcon(drawerIcons[kind === 'photo' ? 'invite' : ['received','sent'].includes(kind) ? 'visit' : kind]))
    return icon
  }
  function recordBadge(label, tone) {
    const badge = el('span','pet-social-record-badge',label)
    badge.dataset.tone = tone
    return badge
  }
  function renderCard(s, item, time) {
    const card = el('article', 'pet-social-card pet-social-history-card')
    card.tabIndex = -1
    card.dataset.socialId = item.id
    const actions = el('div', 'pet-social-actions')
    const copy = el('div', 'pet-social-history-copy')
    copy.append(el('h3','',itemTitle(s,item)))
    const meta = el('div','pet-social-record-meta')
    if (time) meta.append(el('span','pet-social-time',time))
    if (item.type === 'photo') meta.append(recordBadge(states[item.status] || '状态暂不可用',
      ({pending:'pending',accepted:'done',rejected:'negative'})[item.status] || 'muted'))
    if (meta.childElementCount) copy.append(meta)
    card.append(recordIcon(category(item)),copy)
    if (item.type === 'visit') {
      if (!item.mine && item.canReplay && s.canInteract) {
        actions.append(button('看串门', async () => {
          if (s.busy) return
          toggleBusy(s, true)
          try {
            const result = await pet.socialPlayVisit(s.id, item.id)
            if (result === false || result?.ok === false) throw new Error(result?.message || '桌宠现在不方便播放')
            setNote(s, '串门正在播放')
          } catch (err) { setNote(s, err?.message || '暂时不能播放', true) }
          finally { toggleBusy(s, false) }
        }))
      }
    } else {
      if (item.status === 'pending' && s.canInteract) {
        const respond = (action, message) => write(s, () => pet.socialPhotoRespond(s.id, item.id, action), message)
        if (item.mine) actions.append(button('取消邀请', () => void respond('cancel', '邀请已取消')))
        else actions.append(button('拒绝', () => void respond('reject', '已拒绝邀请')), button('一起拍', () => enter(s, 'accept', item), true))
      }
      if (item.status === 'accepted') {
        if (item.canExport !== false) actions.append(button('预览合照', () => openPhoto(s, item), true))
        else copy.append(el('p', 'pet-social-state', '当前好友关系下不能预览或保存。'))
      }
    }
    if (actions.childNodes.length) card.append(actions)
    return card
  }

  function renderPhoto(s, item) {
    const card = el('section', 'pet-social-card')
    const heading = el('h3', 'pet-social-photo-title', '双人合照预览')
    heading.tabIndex = -1
    card.append(heading)
    const actions = el('div', 'pet-social-actions')
    actions.append(button(s.photoReturn==='album'?'返回相册':'返回记录', () => back(s)))
    if (!item || item.status !== 'accepted' || item.canExport === false || s.canInteract === false) {
      card.append(el('p', 'pet-social-state', '这张合照暂不能查看或保存。'), actions)
      content.append(card)
      heading.focus()
      return
    }
    const canvas = el('canvas', 'pet-social-photo')
    canvas.hidden = true
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', '两只桌宠的最终合照')
    const status = el('p', 'pet-social-state')
    status.setAttribute('role', 'status')
    const retry = button('重试生成预览', () => void paint())
    retry.hidden = true
    const save = button('保存 PNG', async () => {
      if (s.busy || active !== s || !card.isConnected || !painted) return
      toggleBusy(s, true)
      setNote(s, '')
      try {
        // 保存同一个画布的原尺寸像素，不再用实时角色或另一条绘制路径重新合成。
        const result = await pet.socialSavePhoto(s.id, item.id, canvas.toDataURL('image/png'))
        if (result === true || result?.saved === true || result?.ok === true) petFeedback.toast('合照已保存。')
        else if (result?.error || result?.ok === false && !result.cancelled && !result.canceled) {
          throw new Error(result.error || result.message || '保存失败')
        }
      } catch (err) { setNote(s, err?.message || '保存失败，请重试', true) }
      finally {
        toggleBusy(s, false)
        if (active === s && card.isConnected && !save.hidden) save.focus()
      }
    }, true)
    save.hidden = true
    let painted = false
    const current = () => active === s && card.isConnected
    async function paint() {
      painted = false
      retry.hidden = true
      save.hidden = true
      canvas.hidden = true
      status.textContent = '正在生成最终预览…'
      try {
        // 历史记录保存了双方确认时的表情；自定义角色从这张合照的详情读取快照，
        // 不从当前角色或动作库读取，切换角色后也不会改变合照。
        const needsFrames = item.roleId === 'local-custom' || item.partnerRoleId === 'local-custom'
        let photo = item
        if (needsFrames) {
          const response = await pet.socialRecord(s.id, item.id)
          photo = record(response)
          if (response?.ok === false || photo?.id !== item.id || photo.type !== 'photo' ||
              photo.status !== 'accepted' || photo.canExport !== true) {
            throw new Error(response?.message || '当前好友关系无法查看这张合照')
          }
        }
        if (!current()) return
        await art.compose(canvas, photo)
        if (!current()) return
        painted = true
        canvas.hidden = false
        save.hidden = false
        status.textContent = '这是保存后的构图。点击「保存 PNG」才会写入本机。'
      } catch (err) {
        if (!current()) return
        status.textContent = err?.message || '预览失败，请重试'
        retry.hidden = false
      }
    }
    card.append(canvas, status, actions)
    actions.append(retry, save)
    content.append(card)
    heading.focus()
    void paint()
  }

  function openPhoto(s, item, returnView = s.view) {
    if (active !== s || item.status !== 'accepted') return
    s.photoReturn = ['album','home'].includes(returnView) ? returnView : 'history'
    if (returnView==='album' && s.view==='album')s.albumScroll=body.scrollTop
    if (s.photoReturn === 'history') {
      s.historyScroll = s.view === 'history' ? body.scrollTop : 0
      s.filter = 'photo'
    }
    s.view = 'photo'
    s.photoId = item.id
    s.focusId = ''
    setNote(s, '')
    render(s)
  }

  function back(s) {
    const photoId = s.view === 'photo' ? s.photoId : ''
    if (!photoId && s.fromDrawer && !s.returnView) {
      dialog.close()
      toggleDrawer(s.fromDrawer)
      return
    }
    s.view = photoId ? s.photoReturn : s.returnView || 'home'
    if (photoId) {
      s.focusId = photoId
      body.scrollTop = (s.view==='album'?s.albumScroll:s.historyScroll) || 0
    }
    setNote(s, '')
    render(s, !photoId)
    if(photoId && s.view==='album')body.scrollTop=s.albumScroll || 0
    if (!photoId) content.querySelector('button')?.focus()
  }
  function enter(s, view, item) {
    if (s.busy || !s.canInteract) return
    s.returnView = s.view
    s.view = view
    s.invite = item
    s.pose = 'idle'
    setNote(s, '')
    render(s)
    content.querySelector('select,button')?.focus()
  }

  async function changeHistoryPage(s, direction) {
    if (s.busy || s.refreshing || active !== s) return
    const target = s.historyPage + direction
    if (target < 0) return
    const filter = s.filter
    if (target * historyPageSize >= historyItems(s).length && s.more) {
      await refresh(s, true)
    }
    if (active !== s || s.view !== 'history' || s.filter !== filter || target * historyPageSize >= historyItems(s).length) return
    s.focusId = ''
    s.historyPage = target
    render(s)
    content.querySelector('nav button:not(:disabled)')?.focus({ preventScroll: true })
  }

  async function refresh(s, paginate = false) {
    if (s.refreshing) { if (!paginate) s.refreshAgain = true; return }
    s.refreshing = true
    try {
      const response = await pet.socialList(s.id, paginate ? s.before : undefined)
      if (response?.ok === false) throw new Error(response.message || '读取失败，请重试')
      const data = response?.data || response
      if (!data || !Array.isArray(data.items)) throw new Error('未能读取互动记录')
      if (active !== s) return
      s.historyError = undefined
      s.canInteract = data.canInteract === true
      for (const item of data.items) s.items.set(item.id, item)
      if (paginate || !s.before) {
        const nextCursor = data.items[0]?.id
        s.more = data.more === true && Boolean(nextCursor) && nextCursor !== s.before
        s.before = nextCursor
      }
      s.loading = false
      if (s.focusId && !s.items.has(s.focusId) && pet.socialRecord) {
        const id = s.focusId
        const response = await pet.socialRecord(s.id, id)
        if (active !== s) return
        const item = record(response)
        if (item?.id === id) s.items.set(id, item)
      }
      if (s.view === 'photo' && (!s.canInteract || s.items.get(s.photoId)?.canExport === false)) {
        render(s, false)
      }
      if (homeOrHistory(s)) {
        if (s.openPhotoOnFocus && s.items.has(s.focusId)) s.filter = category(s.items.get(s.focusId))
        const photo = s.openPhotoOnFocus && s.items.get(s.focusId)
        s.openPhotoOnFocus = false
        if (photo?.type === 'photo' && photo.status === 'accepted') { openPhoto(s, photo); return }
        if (!s.focusId) s.focusId = document.activeElement?.closest('[data-social-id]')?.dataset.socialId || ''
        render(s, false)
      }
    } catch (err) {
      s.loading = false
      s.historyError = { message: err?.message ? ' ' + err.message : '', paginate }
      if (active === s && homeOrHistory(s)) render(s, false)
    } finally {
      s.refreshing = false
      if (active === s && s.refreshAgain) { s.refreshAgain = false; void refresh(s) }
    }
  }

  function show(s) {
    s.opener = dialog.open ? active?.opener : document.activeElement
    stopGame(active)
    active = s
    setNote(s, '')
    render(s)
    if (!dialog.open) dialog.showModal()
    title.focus({ preventScroll: true })
  }
  function open(id, name, photoVersion, focusId = '', games, socialEnabled = true, initialView = 'home', fromDrawer) {
    if (typeof id !== 'string' || !id || id.length > 150) return
    const s = { id, name, photoVersion, focusId, games, socialEnabled, fromDrawer, canInteract:Boolean(games)&&!socialEnabled,
      openPhotoOnFocus: Boolean(focusId), items: new Map(), historyPage: 0, filter: 'received', view: focusId ? 'history' : initialView, loading: socialEnabled }
    show(s)
    if (socialEnabled) void refresh(s)
  }
  function openGroup(id,label) {
    if (!/^pet-group:[a-f0-9]{24}$/i.test(id)) return
    show({id,name:label,games:{groupId:id,label},canInteract:true,group:true,view:'home'})
  }
  function openGameFromReminder(kind, target, fromDrawer) {
    if (!gameKinds(target).includes(kind)) return
    if (target.groupId ? !/^pet-group:[a-f0-9]{24}$/i.test(target.groupId) : !/^[a-f0-9]{24}$/i.test(target.peerId ?? '')) return
    if (pet.openGames) {
      pet.openGames({...target,kind}).catch(() => window.petFeedback?.toast('游戏窗口未能打开，请重试。'))
      return
    }
    show({ id: target.groupId || target.peerId, name: target.label, games: target,
      canInteract: true, group: Boolean(target.groupId), socialEnabled: false,
      view: 'game', gameReturn: 'home', gameKind: kind, gameTarget: target, fromDrawer })
  }
  function openInbox(resolveName) { show({view:'inbox',resolveName}) }
  pet.onSocialChanged?.(() => { if (active?.socialEnabled && dialog.open) { active.album?.invalidate(); void refresh(active) } })
  pet.onGameNotices?.(items => {
    const previous = gameNotices
    gameNotices = Array.isArray(items) ? items.filter(row => Object.hasOwn(gameLabels,row.kind)) : []
    // The inbox updates live; never replace guessed text, drawings or a selected square.
    if (active?.view === 'inbox' && dialog.open) render(active,false)
    else if (active?.view === 'game' && active.gameKind === 'gomoku' && dialog.open) {
      const matchesBoard = item => item.kind === 'gomoku' && sameGameTarget(item, active.gameTarget)
      const move = gameNotices.find(matchesBoard)
      if (move) active.gameNotice?.(move)
      else if (previous.some(matchesBoard)) active.gameNotice?.({}) // Game can end without a new turn notice.
    }
  })
  const drawerComposer = document.querySelector('.chat-content > .composer')
  const drawerTrigger = document.querySelector('#social-open')
  const drawer = el('section', 'chat-social-drawer')
  drawer.id = 'chat-social-drawer'
  drawer.hidden = true
  drawer.setAttribute('aria-label', '桌宠互动')
  drawerComposer?.before(drawer)
  const drawerIcons = {
    visit: 'M12 21v-8m0 5c2-3 5-3 6-3m-6 3c-2-3-5-3-6-3M12 5c-2-4-6-1-4 2-4 1-2 5 1 4 0 4 5 4 6 0 4 1 5-3 1-4 2-4-3-5-4-2Z',
    invite: 'M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v11H3V8a1 1 0 0 1 1-1ZM15 12.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    football: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 8l4 3-1.5 4.5h-5L8 11zM12 8V3m4 8 4.5-1.5M14.5 15.5l3 3.5m-8-3.5L6.5 19M8 11l-4.5-1.5',
    gomoku: 'M4 4h16v16H4zM9 4v16m6-16v16M4 9h16M4 15h16m6-6h.1M9 15h.1',
    draw: 'm4 16 1 4 4-1L20 8l-4-4zM14 6l4 4M4 16l4 3',
  }
  function scrollAnchor() {
    const log = document.querySelector('#conversation')
    if (log && log.scrollHeight - log.scrollTop - log.clientHeight <= 28) return () => { log.scrollTop = log.scrollHeight }
    return () => {}
  }
  function closeDrawer(restoreFocus = false) {
    if (drawer.hidden) return false
    const anchor = scrollAnchor()
    drawer.hidden = true
    drawerState = undefined
    drawerTrigger?.setAttribute('aria-expanded', 'false')
    anchor()
    if (restoreFocus) drawerTrigger?.focus()
    return true
  }
  function retainDrawer(id) { if (drawerState?.id !== id) closeDrawer() }
  function toggleDrawer(state) {
    if (!drawer.isConnected || !drawerTrigger) return false
    if (drawerState?.id === state.id) { closeDrawer(true); return }
    const anchor = scrollAnchor()
    drawerState = state
    const { id, name, photoVersion, games, group, socialEnabled } = state
    const row = el('div', 'chat-social-drawer-heading')
    const heading = el('strong', '', (group ? '群互动' : '桌宠互动') + ' · ' + name)
    heading.title = name
    row.append(heading)
    const record = button('', () => {
      closeDrawer(true)
      if (group) show({ id, name, games, canInteract: true, group: true, view: 'history', fromDrawer: state })
      else open(id, name, photoVersion, '', games, socialEnabled, 'history', state)
    })
    record.className = 'chat-social-drawer-record'
    record.append(lineIcon('M4 9a8 8 0 1 1 1 9M4 4v5h5m3-2v5l3 2'), el('span', '', '记录'))
    const dismiss = el('button', 'chat-social-drawer-close')
    dismiss.type = 'button'
    dismiss.setAttribute('aria-label', '关闭互动面板')
    dismiss.append(lineIcon('m6 6 12 12M18 6 6 18'))
    dismiss.onclick = () => closeDrawer(true)
    row.append(record, dismiss)
    const grid = el('div', 'chat-social-drawer-grid')
    function add(key, name, run) {
      const tile = button('', () => { closeDrawer(true); run() })
      tile.className = 'chat-social-tile'
      const mark = el('span', 'chat-social-tile-mark ' + key)
      mark.append(lineIcon(drawerIcons[key]))
      tile.append(mark, el('span', '', name))
      grid.append(tile)
    }
    if (socialEnabled && !group) {
      add('visit', '送花', () => open(id, name, photoVersion, '', games, socialEnabled, 'visit', state))
      add('invite', '合照', () => open(id, name, photoVersion, '', games, socialEnabled, 'invite', state))
    }
    if (state.footballEnabled && !group && typeof state.onFootball === 'function') {
      add('football', '踢足球', state.onFootball)
    }
    for (const kind of gameKinds(games)) {
      const pending = gameNotices.some(notice => notice.kind === kind && sameGameTarget(notice, games))
      add(kind, gameLabels[kind], () => openGameFromReminder(kind, games, state))
      if (pending) grid.lastElementChild.append(el('span', 'chat-social-tile-dot'))
    }
    drawer.replaceChildren(row, grid)
    if (!group && state.footballEnabled && pet.footballQuick) {
      const label=el('label','pet-quick-return'), box=el('input')
      box.type='checkbox'; box.disabled=true; label.append(box,document.createTextNode('快捷回踢')); drawer.append(label)
      pet.footballQuick().then(r=>{if(r?.ok){box.checked=r.enabled===true;box.disabled=false}}).catch(()=>{})
      box.onchange=async()=>{const next=box.checked;box.disabled=true
        try { const r=await pet.footballQuick(next); if(!r?.ok)throw Error();box.checked=r.enabled===true }
        catch {box.checked=!next;window.petFeedback?.toast('设置未保存')} finally {box.disabled=false}}
    }
    drawer.hidden = false
    drawerTrigger.setAttribute('aria-expanded', 'true')
    anchor()
    grid.querySelector('button')?.focus({ preventScroll: true })
    return true
  }
  globalThis.petSocial = { open,openGroup,openInbox,openGameFromReminder,toggleDrawer,closeDrawer,retainDrawer,
    openRecord: (conversationId, itemId, name, photoVersion, games) => open(conversationId, name, photoVersion, itemId, games) }
})()
