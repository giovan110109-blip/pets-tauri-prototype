'use strict'

function createActionReminders({ $, api, ctx, busy, message, builtIns, renderActions, loadCommunity, refresh }) {
  const reservedRandomMotions = new Set(['idle','runLeft','runRight','typing'])
  const purpose = Object.fromEntries(['random','photo','friend'].map(key => [key,$('purpose-' + key)]))
  let musicChoice, musicLoaded = false
  let assembly, friendDraft = [], friendDirty = false, assemblyEpoch = 0
  let needsRefresh = false
  const friendNames = new Map(), friendDownloadable = new Set(), friendNamesMissing = new Set(), friendNamesTried = new Set()
  let friendNamesPending = new Set(), friendNamesLoading = false, friendNamesFollowup = false
  const roleActionsUI = Object.fromEntries(['assembly-note','assembly-friends','assembly-timer','assembly-music',
    'assembly-publish','friend-settings','friend-settings-note',
    'friend-settings-list','friend-settings-save','friend-settings-reload'].map(id=>[id.replaceAll('-', '_'),$(id)]))
  function prefItems(prefs = assembly?.preferences?.data) {
    // 先采用服务端保存的顺序，再接上还没有配置过的默认项。
    return prefs ? [...prefs.items.map((item) => ({...item})), ...(prefs.defaults || []).filter(({id}) => !prefs.items.some((row) => row.id === id))
      .map(({id}) => ({id}))] : []
  }
  function readExtraAllowed() {
    return ctx.selectedExtra?.publicAssetId && !ctx.selectedExtra.publicHidden && assembly?.preferences?.data?.items
      .some(({id, hidden}) => id === 'public-action-' + ctx.selectedExtra.publicAssetId && !hidden) || false
  }
  let useStatus, useScope
  function useNote(text = '') {
    roleActionsUI.assembly_note.textContent = text
    roleActionsUI.assembly_note.hidden = !text
  }
  function renderPurpose() {
    const action = ctx.selectedExtra || ctx.selectedAction
    $('action-purpose').hidden = !action || Boolean(ctx.draft)
    if (!action || ctx.draft) return
    const set = (key, value, available) => {
      purpose[key].textContent = value
      purpose[key].dataset.state = available ? 'available' : 'off'
    }
    const extra = Boolean(ctx.selectedExtra)
    const random = extra ? action.forIdle!==false : !reservedRandomMotions.has(action.id)
    set('random', random ? '可用' : extra ? '未启用' : '系统专用', random)
    set('photo', '可用', true)
    const pref = assembly?.preferences
    const standardId = !extra && action.group === 'reminder' ? 'motion-' + action.id : ''
    if (extra) {
      if (action.publicHidden || !action.publicAssetId) set('friend', '未公开', false)
      else if (!pref?.ok) set('friend', assembly ? '暂不可用' : '读取中', false)
      else set('friend', assembly.active ? '' : '角色未启用', false)
      return
    }
    if (!standardId) { set('friend', '非提醒动作', false); return }
    if (!pref?.ok) { set('friend', assembly ? '暂不可用' : '读取中', false); return }
    const row = pref.data.items.find(item => item.id === standardId)
    const allowed = Boolean(pref.data.defaults?.some(item => item.id === standardId) && !row?.hidden)
    set('friend', allowed ? (assembly.active ? '已允许' : '角色未启用') : '未开启', allowed)
  }

  function musicTarget() {
    if (ctx.draft) return undefined
    if (ctx.selectedExtra) return ctx.selectedExtra
    return ctx.selectedAction?.id === 'enjoyMusic' && ctx.selectedAction.motion
      ? {id:'enjoyMusic',frameCount:ctx.selectedAction.motion.frames.length} : undefined
  }
  function updateAssemblyControls() {
    const form = roleActionsUI
    const pref = assembly?.preferences
    form.assembly_timer.disabled = ctx.locked || !assembly || !ctx.selectedExtra
    const item = ctx.selectedExtra
    const linked = Boolean(item?.publicAssetId)
    const music = musicTarget()
    form.assembly_music.disabled = ctx.locked || !musicLoaded || !music ||
      (music.frameCount < 2 && music.id !== musicChoice)
    form.assembly_publish.hidden = !item || Boolean(ctx.draft) ||
      (linked ? (!item.canManageVisibility || typeof api.setActionVisibility !== 'function')
        : typeof api.publishLocalAction !== 'function')
    form.assembly_publish.textContent = linked && !item?.publicHidden ? '隐藏' : '公开'
    form.assembly_publish.disabled = ctx.locked
    form.assembly_friends.disabled = ctx.locked || needsRefresh || !linked || Boolean(item?.publicHidden) || !pref?.ok
    form.friend_settings_reload.disabled = ctx.locked
    form.friend_settings_list.inert = ctx.locked
    form.friend_settings_save.disabled = ctx.locked || needsRefresh || !pref?.ok || !friendDirty
  }
  function renderAssembly() {
    const form = roleActionsUI
    const item = ctx.selectedExtra
    const show = Boolean(item && !ctx.draft)
    const music = musicTarget()
    const scope = show || music ? ctx.role?.id + ':' + (item || music).id : ''
    if (scope !== useScope) { useScope = scope; useStatus = undefined }
    $('purpose-music-row').hidden = !music || typeof api.saveMusicAction !== 'function'
    form.assembly_music.checked = Boolean(music && music.id === musicChoice)
    $('purpose-timer-row').hidden = form.assembly_friends.hidden = !show
    form.assembly_timer.checked = show && Boolean(assembly?.local.some(row => row.id === item.id && row.forTimer))
    form.assembly_friends.checked = show && readExtraAllowed()
    renderPurpose()
    useNote(show || music ? useStatus : '')
    updateAssemblyControls()
  }
  function renderFriendSettings(reset = false) {
    const form = roleActionsUI
    const result = assembly?.preferences
    if (reset) {
      friendDraft = prefItems(result?.data)
      friendDirty = false
    }
    const defaults = new Map(result?.data?.defaults?.map((item) => [item.id, item.label]))
    const extras = new Map(ctx.cached.filter((item) => item.publicAssetId)
      .map((item) => ['public-action-' + item.publicAssetId, item.name]))
    form.friend_settings_note.textContent = !assembly ? '无法读取角色设置。'
      : !result?.ok ? (result?.message || '此角色只支持本机装配。')
      : !friendDraft.length ? '这个角色没有可用的提醒动作。' : '勾选后，好友可用对应动作提醒你。'
    function moveRow(index, offset) {
      const target = index + offset
      if (ctx.locked || target < 0 || target >= friendDraft.length) return
      ;[friendDraft[index], friendDraft[target]] = [friendDraft[target], friendDraft[index]]
      friendDirty = true
      renderFriendSettings()
      form.friend_settings_list.children[target]?.querySelector('input')?.focus()
    }
    form.friend_settings_list.replaceChildren(...friendDraft.map((row, index) => {
      const line = document.createElement('div')
      line.className = 'friend-setting'
      const isPublic = /^public-action-[a-f0-9]{24}$/.test(row.id)
      const title = defaults.get(row.id) ?? friendNames.get(row.id) ?? extras.get(row.id) ??
        (isPublic ? unresolvedFriendName(row.id) : '旧提醒')
      line.dataset.actionKey = row.id
      if (isPublic) line.title = '动作编号：' + row.id.slice(14)
      const originalName = document.createElement('span')
      originalName.className = 'friend-original-name'
      originalName.textContent = title
      const name = document.createElement('label')
      name.className = 'friend-setting-name'
      const input = Object.assign(document.createElement('input'), { value: row.label ?? '', placeholder: title, maxLength: 24 })
      input.addEventListener('input', () => {
        row.label = input.value.trim() || undefined
        friendDirty = true
        updateAssemblyControls()
      })
      name.append(originalName, input)
      const controls = document.createElement('span')
      controls.className = 'friend-setting-buttons'
      const check = document.createElement('label')
      check.className = 'friend-setting-check'
      const shown = Object.assign(document.createElement('input'), {type: 'checkbox', checked: !row.hidden})
      shown.setAttribute('aria-label', '允许好友发送' + title)
      shown.addEventListener('change', () => { row.hidden = !shown.checked; friendDirty = true; updateAssemblyControls() })
      check.append(shown, '允许')
      const step = (label, offset) => {
        const b = Object.assign(document.createElement('button'), {type:'button', textContent: label,
          disabled: index + offset < 0 || index + offset >= friendDraft.length})
        b.setAttribute('aria-label', label + '「' + title + '」')
        b.addEventListener('click', () => moveRow(index, offset))
        return b
      }
      const media = document.createElement('span')
      media.className = 'friend-setting-media'
      controls.append(media)
      renderFriendMedia(media, row.id, title)
      controls.append(check, step('上移',-1), step('下移',1))
      line.append(name,controls)
      return line
    }))
    updateAssemblyControls()
  }
  function renderFriendMedia(slot, key, title) {
    const assetId = /^public-action-[a-f0-9]{24}$/.test(key) ? key.slice(14) : ''
    const local = assetId ? ctx.cached.find(item => item.publicAssetId === assetId) : undefined
    const motion = !assetId && builtIns().find(item => 'motion-' + item.id === key)
    const command = local || motion ? 'play' : assetId && friendDownloadable.has(key) && api.installPublic ? 'download' : ''
    if (slot.dataset.command === command && slot.dataset.title === title) return
    slot.dataset.command = command
    slot.dataset.title = title
    slot.replaceChildren()
    if (!command) return
    const download = command === 'download'
    const label = download ? '下载' : '试播'
    const button = Object.assign(document.createElement('button'), { type:'button', textContent:label })
    button.className = 'friend-preview-button'
    button.setAttribute('aria-label', (download ? '下载' : '试播') + '「' + title + '」')
    button.addEventListener('click', async () => {
      if (ctx.locked || ctx.draft || !ctx.role) return
      const target = ctx.role
      if (download) {
        button.setAttribute('aria-busy', 'true')
        button.textContent = '…'
      }
      busy(true)
      let downloaded = false
      try {
        if (download) {
          await api.installPublic(assetId)
          if (ctx.role !== target) return
          downloaded = true
          await refresh()
          petFeedback.toast('动作已下载，可离线使用。')
        } else {
          await api.tryOut(target.id, local?.id ?? key)
        }
      } catch (error) {
        if (downloaded) roleActionsUI.friend_settings_note.textContent = '动作已下载，但列表暂未刷新，请重新打开设置。'
        else petFeedback.toast(message(error, download ? '下载失败，请重试。' : '未能试播。'), 'danger')
      } finally {
        button.removeAttribute('aria-busy')
        button.textContent = label
        busy(false)
        if ($('standard-assembly').open) slot.querySelector('button')?.focus({preventScroll:true})
      }
    })
    slot.append(button)
  }

  function unresolvedFriendName(key) {
    if (friendNamesMissing.has(key)) return '原动作已不可用'
    if (friendNamesPending.has(key) || (!friendNamesTried.has(key) && api.reminderActionNames)) return '正在查找动作…'
    return '暂未读到原名'
  }
  async function loadFriendNames() {
    const panel = $('standard-assembly')
    if (!ctx.role || !panel.open || !api.reminderActionNames) return
    if (friendNamesLoading) { friendNamesFollowup = true; return }
    const target = ctx.role
    const known = new Set(ctx.cached.map(item => 'public-action-' + item.publicAssetId))
    let keys = [...new Set((friendDraft || []).map(row => row.id))].filter(id =>
      /^public-action-[a-f0-9]{24}$/.test(id) && !known.has(id) && !friendNames.has(id) && !friendNamesMissing.has(id))
    if (!keys.length) return
    friendNamesLoading = true
    friendNamesPending = new Set(keys)
    updateFriendNameLabels()
    const fetchNames = async () => {
      try {
        const items = await api.reminderActionNames(target.id, keys.map(id => id.slice(14)))
        if (ctx.role !== target) return
        for (const item of items || []) {
          const key = 'public-action-' + item.id
          if (!friendNamesPending.has(key)) continue
          if (typeof item.name === 'string' && item.name.trim()) {
            friendNames.set(key, item.name)
            if (item.downloadable === true) friendDownloadable.add(key)
          } else if (item.unavailable === true) {
            friendNamesMissing.add(key)
          }
        }
      } catch { /* A transport error does not mean any of the actions were deleted. */ }
    }
    try {
      await fetchNames()
      if (ctx.role !== target || !panel.open) return
      keys = keys.filter(key => !friendNames.has(key) && !friendNamesMissing.has(key))
      friendNamesPending = new Set(keys)
      updateFriendNameLabels()
      if (keys.length) {
        await new Promise(resolve => setTimeout(resolve, 500))
        if (ctx.role === target && panel.open) await fetchNames()
      }
    } finally {
      if (ctx.role === target) {
        for (const key of friendNamesPending) friendNamesTried.add(key)
        friendNamesLoading = false
        friendNamesPending.clear()
        if (panel.open) updateFriendNameLabels()
        if (friendNamesFollowup) { friendNamesFollowup = false; void loadFriendNames() }
      }
    }
  }
  function updateFriendNameLabels() {
    for (const line of roleActionsUI.friend_settings_list.querySelectorAll('[data-action-key]')) {
      const key = line.dataset.actionKey
      if (!/^public-action-[a-f0-9]{24}$/.test(key)) continue
      const local = ctx.cached.find(item => 'public-action-' + item.publicAssetId === key)
      const title = friendNames.get(key) ?? local?.name ?? unresolvedFriendName(key)
      line.querySelector('.friend-original-name').textContent = title
      line.querySelector('.friend-setting-name input').placeholder = title
      renderFriendMedia(line.querySelector('.friend-setting-media'), key, title)
      const labels = ['试播','允许好友发送','上移','下移']
      for (const control of line.querySelectorAll('[aria-label]')) {
        const prefix = labels.find(value => control.getAttribute('aria-label').startsWith(value))
        if (prefix) control.setAttribute('aria-label', prefix + '「' + title + '」')
      }
    }
  }
  function matchesDraft(items) {
    return items.length === friendDraft.length && items.every((item, index) => {
      const row = friendDraft[index]
      return item.id === row.id && item.label === row.label && Boolean(item.hidden) === Boolean(row.hidden)
    })
  }
  async function loadAssembly(saveError = '') {
    const target = ctx.role
    if (!target) return
    const epoch = ++assemblyEpoch
    if (!musicLoaded && typeof api.musicSetting === 'function') {
      void api.musicSetting(target.id).then(value => {
        if (target !== ctx.role || epoch !== assemblyEpoch) return
        musicChoice = value
        musicLoaded = true
        renderAssembly()
      }).catch(() => {})
    }
    if (typeof api.assembly !== 'function') return
    const note = roleActionsUI.friend_settings_note
    note.textContent = needsRefresh ? '正在核对保存结果…' : '正在读取设置…'
    let next
    try {
      next = await api.assembly(target.id)
    } catch {
      if (target !== ctx.role || epoch !== assemblyEpoch) return
      note.textContent = '读取失败，请点击刷新重试。'
      return
    }
    if (target !== ctx.role || epoch !== assemblyEpoch) return
    if (assembly?.preferences?.ok && !next.preferences?.ok) {
      note.textContent = needsRefresh ? '无法确认保存结果，请点击刷新重试。' : next.preferences?.message || '读取失败，请点击刷新重试。'
      return
    }
    const changed = next.preferences?.data?.revision !== assembly?.preferences?.data?.revision
    const confirmed = needsRefresh && matchesDraft(prefItems(next.preferences.data))
    if (friendDirty && changed && !confirmed) {
      if (saveError) {
        note.textContent = '远端设置已变化，已保留当前编辑。请刷新核对。'
        return
      }
      const replace = await petFeedback.confirm({
        title: '好友提醒已更新',
        message: '使用最新设置会丢弃未保存的名称、勾选和排序。取消可保留当前编辑。',
        confirmLabel: '使用最新设置', destructive: true,
      })
      if (target !== ctx.role || epoch !== assemblyEpoch) return
      if (!replace) {
        note.textContent = '已保留当前编辑。远端设置已变化，请刷新后再保存。'
        return
      }
    }
    needsRefresh = false
    assembly = next
    renderAssembly()
    renderFriendSettings(!friendDirty || changed || confirmed)
    if (confirmed) note.textContent = '已确认好友提醒设置与当前编辑一致。'
    else if (saveError) note.textContent = saveError
    if ($('standard-assembly').open) void loadFriendNames()
  }
  async function saveExtraFriend(target, item, enabled) {
    const pref = assembly?.preferences
    if (!item.publicAssetId || item.publicHidden || !pref?.ok) throw new Error('当前动作不能作为好友提醒。')
    const id = 'public-action-' + item.publicAssetId
    const rows = prefItems(pref.data)
    const existing = rows.find((row) => row.id === id)
    if (existing) existing.hidden = !enabled
    else if (enabled) rows.push({id})
    const outcome = await api.saveFriendSettings(target, rows, pref.data.revision)
    if (!outcome?.ok) throw new Error(outcome?.message || '好友提醒未保存，请刷新后重试。')
    assembly.preferences = outcome
    // Only commit this toggle. Keep unrelated unsaved captions/order in the advanced form.
    if (friendDirty) {
      const edited = friendDraft.find((row) => row.id === id)
      if (edited) edited.hidden = !enabled
      else if (enabled) friendDraft.push({id})
    }
    renderFriendSettings(!friendDirty)
  }

  async function saveExtraUse(which, enabled) {
    const form = roleActionsUI
    if (ctx.locked || !ctx.selectedExtra || !assembly || !ctx.role) {
      renderAssembly()
      return
    }
    const item = ctx.selectedExtra, target = ctx.role.id
    const control = which === 'friends' ? form.assembly_friends : form.assembly_timer
    if (control.disabled) { renderAssembly(); return }
    busy(true)
    useStatus = '正在保存…'
    useNote(useStatus)
    try {
      if (which === 'friends') await saveExtraFriend(target, item, enabled)
      else assembly.local = await api.saveLocalAssembly(target, item.id, enabled ? true : null)
      useStatus = undefined
    } catch (err) {
      useStatus = '没有保存：' + message(err)
    } finally {
      busy(false)
      renderAssembly()
      if (document.activeElement === document.body && !control.disabled) control.focus({preventScroll:true})
    }
  }
  roleActionsUI.assembly_music.addEventListener('change', async event => {
    const control = event.target
    const item = musicTarget(), target = ctx.role
    if (control.disabled || ctx.locked || !item || !target) { renderAssembly(); return }
    const enabled = control.checked
    busy(true)
    useStatus = undefined
    try {
      const saved = await api.saveMusicAction(target.id, item.id, enabled)
      if (target === ctx.role) musicChoice = saved
    } catch (error) {
      if (target === ctx.role) useStatus = '没有保存：' + message(error)
    } finally {
      busy(false)
      renderAssembly()
      if (document.activeElement === document.body && !control.disabled) control.focus({preventScroll:true})
    }
  })
  const publishDialog=$('publish-action-confirm')
  roleActionsUI.assembly_publish.addEventListener('click', async () => {
    if (ctx.locked || ctx.draft || !ctx.role || !ctx.selectedExtra) return
    const item = ctx.selectedExtra, target = ctx.role.id
    const linked = Boolean(item.publicAssetId)
    if (linked && !item.canManageVisibility) return
    const hide = linked && !item.publicHidden
    const label = hide ? '隐藏' : '公开'
    const accepted = await petFeedback.confirm({
      title: label + '此动作',
      message: hide
        ? '隐藏「' + item.name + '」后，别人不能再下载或用它提醒你。本机动作不会删除。'
        : '公开「' + item.name + '」后，所有用户都能在公开动作库看到它。' +
          (linked ? '此前的好友提醒设置保持不变。' : '不会自动允许好友提醒。'),
      confirmLabel: label, destructive: hide, dialog: publishDialog, trigger: roleActionsUI.assembly_publish,
    })
    if (!accepted || ctx.locked || ctx.role?.id !== target || ctx.selectedExtra !== item) return
    busy(true)
    try {
      const saved = linked ? await api.setActionVisibility(target,item.id,hide) : await api.publishLocalAction(target,item.id)
      if (!saved?.publicAssetId || Boolean(saved.publicHidden) !== hide) throw new Error('未能确认状态，请刷新后重试。')
      ctx.selectedExtra = saved
      ctx.cached = ctx.cached.map(row => row.id === saved.id ? saved : row)
      renderActions()
      renderAssembly()
      petFeedback.toast(hide ? '已隐藏，保留本机动作。' : '动作已公开。')
      if ($('community').open) void loadCommunity()
    } catch (error) {
      petFeedback.toast(message(error, label + '失败，请重试。'), 'danger')
    } finally {
      busy(false)
      if (!roleActionsUI.assembly_publish.hidden) roleActionsUI.assembly_publish.focus({preventScroll:true})
    }
  })
  roleActionsUI.assembly_friends.addEventListener('change', (event) => void saveExtraUse('friends', event.target.checked))
  roleActionsUI.assembly_timer.addEventListener('change', (event) => void saveExtraUse('timer', event.target.checked))
  roleActionsUI.friend_settings_reload.addEventListener('click', async () => {
    if (ctx.locked) return
    friendNamesMissing.clear()
    busy(true)
    try { await loadAssembly() }
    finally { busy(false) }
  })
  roleActionsUI.friend_settings.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (ctx.locked || needsRefresh || !friendDirty || !assembly?.preferences?.ok) return
    busy(true)
    try {
      const target = ctx.role
      const revision = assembly.preferences.data.revision
      let result
      try {
        result = await api.saveFriendSettings(target.id, friendDraft, revision)
      } catch (error) {
        result = { ok:false, message:message(error) }
      }
      if (target !== ctx.role) return
      if (!result?.ok) {
        needsRefresh = true
        await loadAssembly(result?.message || '好友设置未保存。')
        return
      }
      assembly.preferences = result
      renderAssembly()
      renderFriendSettings(true)
      roleActionsUI.friend_settings_note.textContent = ''
      petFeedback.toast('好友提醒设置已保存。')
    } catch (error) { roleActionsUI.friend_settings_note.textContent = message(error) }
    finally { busy(false) }
  })
  function reset() {
    assemblyEpoch++
    needsRefresh = false
    musicChoice = undefined
    musicLoaded = false
    assembly = undefined
    useScope = useStatus = undefined
    useNote()
    friendDraft = []
    friendDirty = false
    friendNames.clear()
    friendDownloadable.clear()
    friendNamesMissing.clear()
    friendNamesTried.clear()
    friendNamesPending = new Set()
    friendNamesLoading = false
    friendNamesFollowup = false
    renderFriendSettings()
  }

  return {
    reset, renderAssembly, renderFriendSettings, loadAssembly, updateAssemblyControls,
    loadFriendNames, updateFriendNameLabels,
    get configuration() { return assembly },
    set configuration(value) { assembly = value },
    get draft() { return friendDraft },
    set draft(value) { friendDraft = value },
    get dirty() { return friendDirty },
    set dirty(value) { friendDirty = value },
  }
}
