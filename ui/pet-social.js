'use strict';

(() => {
  const art = window.petSocialArt
  const pet = window.pet
  const states = {
    pending: '等待对方确认', accepted: '已完成', rejected: '已拒绝',
    cancelled: '已取消', expired: '已过期', unavailable: '好友关系已变更',
  }
  const requests = new Map()
  let active = null
  function el(tag, className, label) {
    const n = document.createElement(tag)
    if (className) n.className = className
    if (label) n.textContent = label
    return n
  }
  const dialog = el('dialog', 'pet-social-dialog')
  dialog.setAttribute('aria-labelledby', 'pet-social-title')
  const header = el('header', 'pet-social-header')
  const title = el('h2', '', '桌宠互动')
  title.id = 'pet-social-title'
  const close = el('button', 'pet-social-button pet-social-close', '关闭')
  close.type = 'button'
  close.onclick = () => dialog.close()
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    dialog.close()
  })
  header.append(title, close)
  const body = el('section', 'pet-social-body')
  const note = el('p', 'pet-social-note')
  note.setAttribute('role', 'status')
  const content = el('div', 'pet-social-content')
  body.append(note, content)
  dialog.append(header, body)
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    const opener = active?.opener
    active = null
    if (opener?.isConnected) opener.focus()
  })

  function button(name, action, primary = false) {
    const b = el('button', 'pet-social-button' + (primary ? ' pet-social-primary' : ''), name)
    b.type = 'button'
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
        s.view = 'history'
        s.focusId = item.id
        render(s, false)
        setNote(s, message)
        void refresh(s)
      }
    } catch (err) {
      setNote(s, err?.message || '操作没完成，请重试', true)
    } finally {
      toggleBusy(s, false)
      if (active === s && s.focusId) focusCard(s)
    }
  }

  function focusCard(s) {
    const handoff = [...content.querySelectorAll('[data-social-id]')].find((n) => n.dataset.socialId === s.focusId)
    if (!handoff) return
    handoff.focus({ preventScroll: true })
    handoff.scrollIntoView({ block: 'nearest' })
    s.focusId = ''
  }

  function friend(s) { return s.name || '当前好友' }

  function render(s, resetScroll = true) {
    if (active !== s) return
    const scroll = body.scrollTop
    content.replaceChildren()
    content.inert = s.busy
    if (resetScroll) body.scrollTop = 0
    if (s.view === 'visit') {
      const card = el('section', 'pet-social-card')
      const p = el('p', '', '送一朵花给「' + friend(s) + '」。会用你当前的桌宠。若为自定义角色，只给这位好友分享一个角色画面，不会公开素材。对方离线也能稍后查看。')
      const actions = el('div', 'pet-social-actions')
      actions.append(button('返回', () => back(s)), button('确认送花', () => {
        const pending = pendingKey(s, 'visit', '')
        void write(s, () => pet.socialVisit(s.id, pending.clientId), '花送出去了', pending)
      }, true))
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
      const actions = el('div', 'pet-social-actions')
      let preview
      let sequence = 0
      const confirm = button(accepted ? '确认合照' : '发出邀请', () => {
        if (!preview) return
        const { id, roleId, pose, frame } = preview
        if (accepted) {
          void write(s, () => pet.socialPhotoRespond(s.id, s.invite.id, 'accept', pose, id, frame), '合照拍好了')
        } else {
          const pending = pendingKey(s, 'photo', roleId + ':' + pose)
          void write(s, () => pet.socialPhotoInvite(s.id, pending.clientId, pose, id, frame), '合照邀请已发出', pending)
        }
      }, true)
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
      actions.append(button('返回', () => back(s)), button('刷新预览', () => {
        select.value = 'idle'
        void previewPose()
      }), confirm)
      card.append(img, label, el('p', '', '可选当前角色的自带动作、本机导入和已缓存的公开表情。只把你确认的这一帧分享给本次合照好友。'), actions)
      void previewPose()
      content.append(card)
      return
    }
    if (s.canInteract) {
      const actions = el('div', 'pet-social-actions pet-social-menu')
      actions.append(button('串门送花', () => enter(s, 'visit')), button('双人合照', () => enter(s, 'invite'), true))
      content.append(actions)
    }
    if (!s.items.size) {
      content.append(el('p', 'pet-social-empty', s.loading ? '正在读取互动记录…' : '还没有互动记录'))
    } else {
      const heading = el('h3', 'pet-social-section', '互动记录')
      content.append(heading)
      for (const item of [...s.items.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))) {
        content.append(renderCard(s, item))
      }
      if (s.more) content.append(button('查看更多', () => void refresh(s, true)))
    }
    if (!resetScroll) body.scrollTop = scroll
    focusCard(s)
  }

  function renderCard(s, item) {
    const card = el('article', 'pet-social-card')
    card.tabIndex = -1
    card.dataset.socialId = item.id
    const actions = el('div', 'pet-social-actions')
    if (item.type === 'visit') {
      card.append(el('h3', '', item.mine ? '你送出一朵花' : (item.senderName || friend(s)) + ' 送来一朵花'))
      if (!item.mine && item.canReplay && s.canInteract) {
        actions.append(button('看串门', async () => {
          if (s.busy) return
          toggleBusy(s, true)
          try {
            const result = await pet.socialPlayVisit(item)
            if (result === false || result?.ok === false) throw new Error(result?.message || '桌宠现在不方便播放')
            setNote(s, '串门正在播放')
          } catch (err) { setNote(s, err?.message || '暂时不能播放', true) }
          finally { toggleBusy(s, false) }
        }), button('回送一朵花', () => enter(s, 'visit')))
      }
    } else {
      card.append(el('h3', '', '双人合照'))
      card.append(el('p', 'pet-social-state', states[item.status] || '状态暂不可用'))
      if (item.status === 'pending' && s.canInteract) {
        const respond = (action, message) => write(s, () => pet.socialPhotoRespond(s.id, item.id, action), message)
        if (item.mine) actions.append(button('取消邀请', () => void respond('cancel', '邀请已取消')))
        else actions.append(button('拒绝', () => void respond('reject', '已拒绝邀请')), button('一起拍', () => enter(s, 'accept', item), true))
      }
      if (item.status === 'accepted') {
        const canvas = el('canvas', 'pet-social-photo')
        canvas.hidden = true
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', '两只桌宠的合照')
        const unavailable = el('p', 'pet-social-state', '正在合成…')
        // 列表只传状态，有自定义角色时才单独读取这张合照的单帧。
        const needsFrames = item.roleId === 'local-custom' || item.partnerRoleId === 'local-custom'
        let photo
        async function readPhoto() {
          if (!needsFrames) return item
          if (photo) return photo
          const result = await pet.socialRecord(s.id, item.id)
          const full = record(result)
          if (result?.ok === false || full?.id !== item.id || full.canExport !== true) {
            throw new Error(result?.message || '当前好友关系无法查看这张合照')
          }
          photo = full
          return full
        }
        const save = button('保存 PNG', async () => {
          if (s.busy) return
          toggleBusy(s, true)
          try {
            const image = await art.compose(document.createElement('canvas'), await readPhoto())
            if (active !== s) return
            const result = await pet.socialSavePhoto(s.id, item.id, image.toDataURL('image/png'))
            if (result === true || result?.saved === true || result?.ok === true) setNote(s, '合照已保存')
            else if (result?.error || result?.ok === false && !result.cancelled && !result.canceled) throw new Error(result.error || result.message || '保存失败')
          } catch (err) { setNote(s, err?.message || '保存失败，请重试', true) }
          finally { toggleBusy(s, false) }
        })
        save.hidden = true
        card.append(canvas, unavailable)
        actions.append(save)
        const paint = () => readPhoto().then((full) => art.compose(canvas, full, true)).then(() => {
          unavailable.hidden = true
          canvas.hidden = false
          save.hidden = item.canExport === false
        }).catch(err => {
          photo = undefined
          unavailable.textContent = err.message || '合照暂不可用'
          const retry = button('重试合成', () => { retry.remove(); void paint() })
          actions.append(retry)
        })
        void paint()
      }
    }
    if (actions.childNodes.length) card.append(actions)
    else if (item.status === 'accepted') card.append(actions)
    return card
  }

  function back(s) {
    s.view = 'history'
    setNote(s, '')
    render(s)
    content.querySelector('button')?.focus()
  }
  function enter(s, view, item) {
    if (s.busy || !s.canInteract) return
    s.view = view
    s.invite = item
    s.pose = 'idle'
    setNote(s, '')
    render(s)
    content.querySelector('select,button')?.focus()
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
      s.canInteract = data.canInteract === true
      for (const item of data.items) s.items.set(item.id, item)
      if (paginate || !s.before) {
        s.before = data.items[0]?.id
        s.more = data.more === true
      }
      s.loading = false
      if (s.focusId && !s.items.has(s.focusId) && pet.socialRecord) {
        const id = s.focusId
        const response = await pet.socialRecord(s.id, id)
        if (active !== s) return
        const item = record(response)
        if (item?.id === id) s.items.set(id, item)
      }
      if (s.view === 'history') {
        if (!s.focusId) s.focusId = document.activeElement?.closest('[data-social-id]')?.dataset.socialId || ''
        render(s, false)
      }
    } catch (err) {
      s.loading = false
      setNote(s, err?.message || '读取失败，请重试', true)
      if (active === s && s.view === 'history') {
        render(s, false)
        content.append(button('重试读取', () => { setNote(s, ''); void refresh(s, paginate) }))
      }
    } finally {
      s.refreshing = false
      if (active === s && s.refreshAgain) { s.refreshAgain = false; void refresh(s) }
    }
  }

  function open(id, name, photoVersion, focusId = '') {
    if (typeof id !== 'string' || !id || id.length > 150) return
    const opener = dialog.open ? active?.opener : document.activeElement
    const s = { id, name, photoVersion, opener, focusId, items: new Map(), view: 'history', loading: true }
    active = s
    setNote(s, '')
    render(s)
    if (!dialog.open) dialog.showModal()
    close.focus()
    void refresh(s)
  }
  pet.onSocialChanged?.(() => { if (active && dialog.open) void refresh(active) })
  globalThis.petSocial = { open, openRecord: (conversationId, itemId, name, photoVersion) => open(conversationId, name, photoVersion, itemId) }
})()
