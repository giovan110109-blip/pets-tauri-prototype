'use strict'

function createCommunityActions({ $, ui, api, getRole, isBlocked, busy, setStatus, message, refresh, onCacheRemoved }) {
  const cloud = ui['community-list'], note = ui['community-note'], more = ui['community-more']
  const filters = [...$('community-filters').querySelectorAll('button')]
  const search = $('community-search')
  const thumbCache = new Map()
  let cloudNext, activeRequest, desktopRole, desktopName, loadError, busyId, previewUntil, previewTimer
  let scope = 'active', entries = new Map(), thumbObserver
  const roleName = item => item.roleName ||
    (item.roleId === 'unbound' ? '未绑定角色' : (item.roleId || getRole()?.id || ''))
  const roleMatches = item => item.roleId === desktopRole
  const canPlay = item => (item.playable ?? item.compatible) && roleMatches(item)
  const canDownload = item => item.compatible && roleMatches(item)
  const cacheState = item => item.cacheState || (item.cachedId ? 'offline' : 'missing')
  const cacheLabel = item => ({missing:'未下载',offline:'已下载',outdated:'有新版'})[cacheState(item)]
  const visibleEntries = () => {
    const query = search.value.trim().toLocaleLowerCase()
    return [...entries.values()].filter(item => (scope === 'all' || roleMatches(item)) &&
      (!query || (item.name + ' ' + roleName(item)).toLocaleLowerCase().includes(query)))
  }
  function button(label, cls, cb) {
    const value = Object.assign(document.createElement('button'), { type:'button', textContent:label, className:cls })
    value.addEventListener('click', cb)
    return value
  }
  function avatar(item) {
    const box = document.createElement('span')
    box.className = 'community-avatar'
    box.setAttribute('aria-hidden','true')
    box.textContent = [...roleName(item)][0] ?? '宠'
    const cover = src => {
      if (!src) return
      const img = Object.assign(document.createElement('img'),{src,alt:''})
      img.addEventListener('load',()=>{ if (box.isConnected) box.replaceChildren(img) },{once:true})
    }
    if (item.roleBuiltin && ['chibi-glasses','jingjing','xingjiuqi'].includes(item.roleId)){
      cover('../assets/social-v1/' + item.roleId + '-idle.png')
    } else if (item.roleAvatarId && api.communityRoleThumbnail && typeof IntersectionObserver === 'function') {
      box.loadCover = () => {
        let request = thumbCache.get(item.roleAvatarId)
        if (!request) {
          if (thumbCache.size >= 90) thumbCache.delete(thumbCache.keys().next().value)
          request = api.communityRoleThumbnail(item.roleAvatarId).catch(() => null)
          thumbCache.set(item.roleAvatarId,request)
        }
        void request.then(cover)
      }
    }
    return box
  }
  function announce() {
    note.textContent = loadError || (activeRequest ? '正在获取公开动作…' : cloud.children.length
      ? '' : cloudNext ? '本页没有匹配动作，可以加载更多。' : '没有找到匹配的动作。')
    more.hidden = !cloudNext
  }
  function updateControls() {
    for (const label of filters) label.disabled = isBlocked()
    search.disabled = isBlocked()
    for (const value of cloud.querySelectorAll('button')) value.disabled = isBlocked() || value.dataset.available === 'false'
    more.disabled = Boolean(activeRequest) || isBlocked()
  }
  function render() {
    thumbObserver?.disconnect()
    if (typeof IntersectionObserver === 'function') {
      thumbObserver = new IntersectionObserver(records => {
        for (const {target,isIntersecting} of records) if(isIntersecting){thumbObserver.unobserve(target);target.loadCover?.()}
      },{root:$('community').querySelector('.pet-window-body'),rootMargin:'30px'})
    }
    for (const value of filters) value.setAttribute('aria-pressed',String(value.dataset.scope === scope))
    filters[0].textContent = '当前角色' + (desktopName ? ' · ' + desktopName : '')
    cloud.replaceChildren(...visibleEntries().map(item => {
      const li = document.createElement('li')
      li.className = 'community-asset-card'
      const row = document.createElement('div')
      row.className = 'community-row'
      const picture = avatar(item)
      row.append(picture)
      if(picture.loadCover)thumbObserver?.observe(picture)
      const info = document.createElement('span')
      info.className = 'community-asset-meta'
      const title = Object.assign(document.createElement('strong'),{textContent:item.name})
      const label = Object.assign(document.createElement('small'),{className:'count',textContent:roleName(item)+' · '+cacheLabel(item)})
      info.append(title,label)
      row.append(info)
      const controls = document.createElement('span')
      controls.className = 'community-asset-controls'
      if (canPlay(item)) {
        const preview = button(busyId===item.id ? '载入中' : previewUntil===item.id ? '试播中' : '试播','community-play',
          () => void tryAction(item))
        preview.dataset.asset = item.id
        preview.setAttribute('aria-label','试播「'+roleName(item)+' · '+item.name+'」')
        controls.append(preview)
      } else {
        const reason = roleMatches(item) ? '尺寸不符'
          : item.roleId === 'unbound' ? '未绑定角色' : (item.roleName ? '切到'+item.roleName+'后可试播' : '非当前角色')
        controls.append(Object.assign(document.createElement('small'),{className:'community-unavailable',textContent:reason}))
      }
      if (canDownload(item) && cacheState(item) !== 'offline') {
        const install = button(cacheState(item)==='outdated' ? '更新' : '下载','community-download',() => void installAction(item))
        install.dataset.asset=item.id
        install.setAttribute('aria-label',(cacheState(item)==='outdated' ? '更新' : '下载')+'「'+roleName(item)+' · '+item.name+'」')
        controls.append(install)
      }
      row.append(controls)
      li.append(row)
      if (item.cacheRemovable && item.cacheBytes > 0 && api.clearPublicCache && item.compatible) {
        const clear = button('清理缓存','cache-clear-button',()=>void clearCache(item,clear))
        clear.dataset.asset=item.id
        li.append(clear)
      }
      return li
    }))
    announce()
    updateControls()
  }
  function restoreFocus(className,id) {
    if (!$('community').open) return
    const target = [...cloud.querySelectorAll('button')].find(value=>value.classList.contains(className) && value.dataset.asset===id)
    target?.focus({preventScroll:true})
  }
  async function loadCommunity(append = false) {
    const requestRole = getRole()
    if (!requestRole || activeRequest || (append && !cloudNext)) return
    const request = {}
    const current = () => activeRequest === request && getRole() === requestRole
    activeRequest = request
    loadError = ''
    announce()
    updateControls()
    try {
      let cursor = append ? cloudNext : undefined
      // The public API paginates globally; when a page misses a filter, look ahead a few pages.
      for (let attempt=0;attempt<4;attempt++) {
        const page = await api.listPublic(cursor)
        if (!current()) return
        if (!append && attempt===0) entries = new Map()
        desktopRole = page.activeRoleId || requestRole.id
        desktopName = page.activeRoleName || requestRole.displayName
        for (const entry of page.items) {
          if (!entry.roleId) entry.roleId = requestRole.id
          entries.set(entry.id,entry)
        }
        cloudNext = page.next
        cursor = page.next
        if (!cursor || visibleEntries().length) break
      }
    } catch {
      if (!current()) return
      loadError = '公开动作库暂不可用，已缓存的动作仍可使用。'
    } finally {
      if (current()) { activeRequest=undefined; render() }
    }
  }
  async function tryAction(item) {
    if(isBlocked() || !canPlay(item))return
    const role=getRole()
    busyId=item.id
    busy(true)
    setStatus()
    render()
    try {
      const duration = await api.tryPublic(item.roleId,item.id,cacheState(item)==='offline')
      if (role!==getRole()) return
      clearTimeout(previewTimer)
      previewUntil=item.id
      previewTimer=setTimeout(()=>{
        previewUntil=undefined
        const focused=document.activeElement?.dataset.asset===item.id && document.activeElement.classList.contains('community-play')
        render()
        if(focused)restoreFocus('community-play',item.id)
      },Math.min(60_000,Math.max(150,Number(duration)||0)))
    } catch (error) { petFeedback.toast(message(error,'无法试播。'),'danger') }
    finally {busyId=undefined;busy(false);render();restoreFocus('community-play',item.id)}
  }
  async function installAction(item) {
    if(isBlocked() || !canDownload(item))return
    const role=getRole()
    busy(true)
    note.textContent='正在下载「'+item.name+'」…'
    let saved
    try {
      saved=await api.installPublic(item.id)
      if(role!==getRole())return
      Object.assign(item,{cachedId:saved.id,cacheState:'offline',cacheBytes:saved.cacheBytes,cacheRemovable:saved.cacheDownloaded===true})
      await refresh()
      petFeedback.toast('动作已下载，可离线使用。')
    } catch(error) {
      petFeedback.toast(saved?'动作已下载，列表暂未刷新。':message(error,'未能下载动作。'),'danger')
    } finally {busy(false);render();restoreFocus('community-play',item.id)}
  }
  async function clearCache(item,trigger) {
    if(isBlocked() || !item.cacheRemovable || !(item.cacheBytes>0))return
    const role=getRole()
    const size=item.cacheBytes<1024*1024 ? Math.ceil(item.cacheBytes/1024)+' KB' : (item.cacheBytes/1024/1024).toFixed(1)+' MB'
    const accepted=await petFeedback.confirm({
      title:'清理下载缓存',message:'清理「'+item.name+'」下载副本（约 '+size+
        '）。此下载副本将不能离线预览，可以重新下载；已有提醒配置、公开素材和你自己导入的动作不变。',
      confirmLabel:'确认清理',destructive:true,dialog:$('clear-action-cache'),trigger
    })
    if(!accepted||role!==getRole()||isBlocked()||!trigger.isConnected)return
    busy(true)
    try {
      const old=item.cachedId
      const result=await api.clearPublicCache(item.id,item.cacheBytes)
      Object.assign(item,{cacheState:'missing',cachedId:undefined,cacheRemovable:false})
      onCacheRemoved(old)
      await refresh()
      if(result?.cleanupPending)loadError='缓存已移除，但部分本机文件暂未回收。'
      else petFeedback.toast('下载缓存已清理。')
    } catch(error) {petFeedback.toast(message(error,'未能清理下载缓存。'),'danger')}
    finally {busy(false);render();restoreFocus('community-play',item.id)}
  }
  function changeFilter() {
    $('community').querySelector('.pet-window-body').scrollTop=0
    render()
    if(!cloud.children.length && cloudNext && !activeRequest)void loadCommunity(true)
  }
  for (const value of filters)value.addEventListener('click',()=>{scope=value.dataset.scope;changeFilter()})
  search.addEventListener('input',changeFilter)
  function reset() {
    activeRequest=cloudNext=desktopRole=desktopName=busyId=previewUntil=loadError=undefined
    clearTimeout(previewTimer)
    entries.clear()
    search.value=''
    scope='active'
    render()
  }
  return { load:loadCommunity, reset, updateControls }
}
