'use strict'

function createActionReminders({ $, api, ctx, busy, message, builtIns, renderActions, loadCommunity, refresh }) {
  const reservedRandomMotions = new Set(['idle','runLeft','runRight','typing'])
  const purpose = Object.fromEntries(['random','photo','friend'].map(key => [key,$('purpose-' + key)]))
  let assembly, friendDraft = [], friendDirty = false, assemblyEpoch = 0
  const friendNames = new Map(), friendDownloadable = new Set(), friendNamesMissing = new Set(), friendNamesTried = new Set()
  let friendNamesPending = new Set(), friendNamesLoading = false, friendNamesFollowup = false
  const roleActionsUI = Object.fromEntries(['assembly','assembly-note','assembly-friends','assembly-timer',
    'assembly-remove','assembly-try','assembly-publish','friend-settings','friend-settings-note',
    'friend-settings-list','friend-settings-save','friend-settings-reload'].map(id=>[id.replaceAll('-', '_'),$(id)]))
  function prefItems(prefs = assembly?.preferences?.data) {
    // 先采用服务端保存的顺序，再接上还没有配置过的默认项。
    return prefs ? [...prefs.items.map((item) => ({...item})), ...(prefs.defaults || []).filter(({id}) => !prefs.items.some((row) => row.id === id))
      .map(({id}) => ({id}))] : []
  }
  function readExtraAllowed() {
    return ctx.selectedExtra?.publicAssetId && assembly?.preferences?.data?.items
      .some(({id, hidden}) => id === 'public-action-' + ctx.selectedExtra.publicAssetId && !hidden) || false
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
    const random = extra || !reservedRandomMotions.has(action.id)
    set('random', random ? '可随机播放' : '系统专用', random)
    set('photo', '合照可用', true)
    const pref = assembly?.preferences
    const standardId = !extra && action.group === 'reminder' ? 'motion-' + action.id : ''
    const id = extra && action.publicAssetId ? 'public-action-' + action.publicAssetId : standardId
    if (!id) { set('friend', extra ? '未公开 · 不可触发' : '非提醒动作', false); return }
    if (!pref?.ok) { set('friend', assembly ? '当前不可用' : '尚未确认', false); return }
    const row = pref.data.items.find(item => item.id === id)
    const allowed = extra ? Boolean(row && !row.hidden) :
      Boolean(pref.data.defaults?.some(item => item.id === id) && !row?.hidden)
    set('friend', allowed ? (assembly.active ? '可由好友触发' : '已授权 · 角色启用后生效') : '未开启', allowed)
  }

  function updateAssemblyControls() {
    const form = roleActionsUI
    const pref = assembly?.preferences
    const local = ctx.selectedExtra && assembly?.local.some((item) => item.id === ctx.selectedExtra.id)
    form.assembly_timer.disabled = ctx.locked || !assembly || !ctx.selectedExtra
    form.assembly_publish.hidden=Boolean(ctx.selectedExtra?.publicAssetId)||!ctx.selectedExtra||typeof api.publishLocalAction!=='function';
    form.assembly_publish.disabled=ctx.locked||!pref?.ok;
    form.assembly_friends.disabled = ctx.locked || !ctx.selectedExtra?.publicAssetId || !pref?.ok
    form.assembly_remove.disabled = ctx.locked || !assembly || !ctx.selectedExtra
    form.assembly_remove.hidden = !local && !readExtraAllowed()
    form.assembly_try.disabled = ctx.locked || !assembly?.active || !ctx.selectedExtra
    $('open-assembly').disabled = ctx.locked || !ctx.selectedExtra || Boolean(ctx.draft)
    form.friend_settings_reload.disabled = ctx.locked
    form.friend_settings_list.inert = ctx.locked
    form.friend_settings_save.disabled = ctx.locked || !pref?.ok || !friendDirty
  }
  function renderAssembly() {
    renderPurpose()
    const form = roleActionsUI
    const unavailable = !ctx.selectedExtra || Boolean(ctx.draft)
    if (unavailable && form.assembly.open) form.assembly.close()
    form.assembly.hidden = $('open-assembly').hidden = unavailable
    if (unavailable) return
    $('assembly-action-name').textContent = ctx.selectedExtra.name ?? ''
    const local = assembly?.local.find((item) => item.id === ctx.selectedExtra.id)
    const allowed = readExtraAllowed()
    form.assembly_timer.checked = local?.forTimer ?? false
    form.assembly_friends.checked = allowed
    form.assembly_note.textContent = !assembly ? '装配设置暂不可用。'
      : !assembly.preferences?.ok ? (assembly.preferences?.message || '这个角色只支持本机装配。')
      : !ctx.selectedExtra.publicAssetId ? '公开后才可以允许好友发送。'
      : ''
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
    button.setAttribute('aria-label', (download ? '下载' : '在桌面试播') + '「' + title + '」')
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
        else petFeedback.toast(message(error, download ? '下载失败，请重试。' : '未能在桌面试播。'), 'danger')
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
      const labels = ['在桌面试播','允许好友发送','上移','下移']
      for (const control of line.querySelectorAll('[aria-label]')) {
        const prefix = labels.find(value => control.getAttribute('aria-label').startsWith(value))
        if (prefix) control.setAttribute('aria-label', prefix + '「' + title + '」')
      }
    }
  }
  async function loadAssembly() {
    const target = ctx.role
    if (!target || typeof api.assembly !== 'function') return
    const epoch = ++assemblyEpoch
    roleActionsUI.friend_settings_note.textContent = '正在读取设置…'
    try {
      const next = await api.assembly(target.id)
      if (target !== ctx.role || epoch !== assemblyEpoch) return
      assembly = next
    } catch {
      if (target !== ctx.role || epoch !== assemblyEpoch) return
      assembly = undefined
    }
    renderAssembly()
    renderFriendSettings(true)
    if ($('standard-assembly').open) void loadFriendNames()
  }
  async function saveExtraFriend(target, item, enabled) {
    const pref = assembly?.preferences
    if (!item.publicAssetId || !pref?.ok) throw new Error('当前动作不能作为好友提醒。')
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
    busy(true)
    form.assembly_note.textContent = '正在保存…'
    try {
      if (which === 'friends') await saveExtraFriend(target, item, enabled)
      else assembly.local = await api.saveLocalAssembly(target, item.id, enabled)
      renderAssembly()
      petFeedback.toast(which === 'friends'
        ? enabled ? '已允许好友发送这个提醒。' : '好友已不能发送这个提醒。'
        : enabled ? '已加入我的定时提醒动作。' : '已移出我的定时提醒动作。')
    } catch (err) {
      renderAssembly()
      form.assembly_note.textContent = '没有保存：' + message(err)
    } finally {
      busy(false)
      if (document.activeElement === document.body && !control.disabled) control.focus({preventScroll:true})
    }
  }

  async function removeExtraAssembly() {
    if (ctx.locked || !ctx.selectedExtra || !assembly || !ctx.role) return
    const item = ctx.selectedExtra, target = ctx.role.id, form = roleActionsUI
    const revoke = readExtraAllowed()
    const accepted = await petFeedback.confirm({
      title: '移除动作装配', message: '移除「' + item.name + '」的装配？',
      detail: '使用此动作的定时提醒会保留文字。' + (revoke ? '好友也将无法再发送这个提醒。' : ''),
      confirmLabel: '移除装配', destructive: true,
    })
    if (!accepted || ctx.locked || ctx.role?.id !== target || ctx.selectedExtra !== item) return
    busy(true)
    form.assembly_note.textContent = '正在移除…'
    let localSaved = false
    try {
      assembly.local = await api.saveLocalAssembly(target, item.id, null)
      localSaved = true
      if (revoke) await saveExtraFriend(target, item, false)
      renderAssembly()
      petFeedback.toast('已移除装配。')
    } catch (err) {
      renderAssembly()
      form.assembly_note.textContent = (localSaved ? '已移除本机装配。好友提醒未修改：' : '没有移除：') + message(err)
    } finally { busy(false) }
  }
  const publishDialog=$('publish-action-confirm')
  roleActionsUI.assembly_publish.addEventListener('click', async () => {
    if (ctx.locked || !ctx.role || !ctx.selectedExtra || ctx.selectedExtra.publicAssetId || !assembly?.preferences?.ok) return
    const item = ctx.selectedExtra, target = ctx.role.id
    const accepted = await petFeedback.confirm({
      title: '公开此动作',
      message: '公开「' + item.name + '」后，所有用户都能在公开动作库看到它。公开不会自动开放好友提醒。',
      confirmLabel: '确认公开', dialog: publishDialog,
    })
    if (!accepted || ctx.locked || ctx.role?.id !== target || ctx.selectedExtra !== item) return
    busy(true)
    roleActionsUI.assembly_note.textContent='正在上传并公开…'
    try{
      const saved=await api.publishLocalAction(target,item.id)
      if(!saved?.publicAssetId)throw new Error('未能确认公开结果，可重试。')
      ctx.selectedExtra=saved
      ctx.cached=ctx.cached.map(row=>row.id===saved.id?saved:row)
      renderActions()
      renderAssembly()
      petFeedback.toast('动作已公开入库。')
      void loadCommunity()
    }catch(error){roleActionsUI.assembly_note.textContent=message(error,'未能公开，可重试。')}
    finally{
      busy(false)
      const next=ctx.selectedExtra?.publicAssetId?roleActionsUI.assembly_friends:roleActionsUI.assembly_publish
      next.focus({preventScroll:true})
    }
  })
  roleActionsUI.assembly_friends.addEventListener('change', (event) => void saveExtraUse('friends', event.target.checked))
  roleActionsUI.assembly_timer.addEventListener('change', (event) => void saveExtraUse('timer', event.target.checked))
  roleActionsUI.assembly_remove.addEventListener('click', () => void removeExtraAssembly())
  roleActionsUI.assembly_try.addEventListener('click', async () => {
    if (ctx.locked || !ctx.selectedExtra) return
    busy(true)
    try {
      await api.tryOut(ctx.role.id, ctx.selectedExtra.id)
    } catch (error) { petFeedback.toast(message(error, '未能在桌面试播。'), 'danger') }
    finally { busy(false) }
  })
  roleActionsUI.friend_settings_reload.addEventListener('click', async () => {
    if (ctx.locked) return
    friendNamesMissing.clear()
    busy(true)
    try { await loadAssembly() }
    finally { busy(false) }
  })
  roleActionsUI.friend_settings.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (ctx.locked || !friendDirty || !assembly?.preferences?.ok) return
    busy(true)
    try {
      const data = assembly.preferences.data
      const result = await api.saveFriendSettings(ctx.role.id, friendDraft, data.revision)
      if (!result?.ok) throw new Error(result?.message || '好友设置未保存。')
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
    assembly = undefined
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
