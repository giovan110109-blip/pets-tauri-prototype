'use strict'

function createCommunityActions({ $, ui, api, getRole, getCached, isBlocked, busy, setStatus, message, tile, refresh, onCacheRemoved }) {
  let cloudNext, activeRequest
  async function loadCommunity(append = false) {
    const requestRole = getRole()
    if (!requestRole || activeRequest || (append && !cloudNext)) return
    const target = requestRole.id
    const request = {}
    const isCurrent = () => activeRequest === request && getRole() === requestRole
    const cloud = ui['community-list'], note = ui['community-note'], more = ui['community-more']
    activeRequest = request
    more.disabled = true
    note.textContent = '正在获取公开动作…'
    try {
      const page = await api.listPublic(append ? cloudNext : undefined)
      if (!isCurrent()) return
      if (!append) cloud.replaceChildren()
      for (const entry of page.items) {
        const cacheState = () => entry.cacheState || (entry.cachedId ? 'offline' : 'missing')
        const cacheLabel = () => ({missing:'未下载',offline:'可离线',outdated:'有新版'})[cacheState()]
        const detail = !entry.compatible ? (entry.incompatibility || '尺寸不符') : cacheLabel()
        const describe = () => !entry.compatible ? entry.name + ' · ' + (entry.incompatibility || '尺寸不符')
          : (cacheState() === 'offline' ? '在桌面试播' : cacheState() === 'outdated' ? '更新' : '下载') + '「' + entry.name + '」'
        const {li,button,indicator,count} = tile(entry,cacheState() === 'offline' ? '▷' : '↓',detail)
        button.dataset.compatible = String(entry.compatible)
        button.disabled = isBlocked() || !entry.compatible
        button.title = describe()
        button.setAttribute('aria-label', describe())
        button.addEventListener('click', async () => {
          if (isBlocked() || getRole() !== requestRole || !entry.compatible) return
          busy(true)
          setStatus()
          let downloaded = false
          try {
            if (cacheState() !== 'offline' || !entry.cachedId || !getCached().find((item) => item.id === entry.cachedId)?.publicAssetId) {
              note.textContent = '正在下载「' + entry.name + '」…'
              const saved = await api.installPublic(entry.id)
              downloaded = true
              entry.cachedId = saved.id
              entry.cacheState = 'offline'
              entry.cacheBytes = saved.cacheBytes
              entry.cacheRemovable = saved.cacheDownloaded === true
              clear.hidden = !(entry.cacheRemovable && entry.cacheBytes > 0 && api.clearPublicCache)
              indicator.textContent = '▷'
              count.textContent = cacheLabel()
              button.title = describe()
              button.setAttribute('aria-label', describe())
              await refresh()
              note.textContent = ''
              petFeedback.toast('动作已下载，可离线使用。')
              return
            }
            await api.tryOut(target, entry.cachedId)
          } catch (error) {
            const reason = message(error, '无法下载或在桌面试播。')
            if (downloaded) { note.textContent = ''; petFeedback.toast('动作已下载，列表暂未刷新。', 'danger') }
            else if (cacheState() === 'outdated' && entry.cachedId) note.textContent = '仍可在自定义动作中使用旧版。' + reason
            else { note.textContent = ''; petFeedback.toast(reason, 'danger') }
          }
          finally {
            busy(false)
            if ($('community').open && button.isConnected) button.focus({preventScroll:true})
          }
        })
        const clear = document.createElement('button')
        clear.type = 'button'
        clear.className = 'cache-clear-button'
        clear.textContent = '清理缓存'
        clear.hidden = !(entry.cacheRemovable && entry.cacheBytes > 0 && api.clearPublicCache)
        clear.disabled = isBlocked()
        clear.addEventListener('click', async () => {
          if (isBlocked() || getRole() !== requestRole || !entry.cacheRemovable || !(entry.cacheBytes > 0)) return
          const prompt = $('clear-action-cache')
          const size = entry.cacheBytes < 1024 * 1024 ? Math.ceil(entry.cacheBytes / 1024) + ' KB' : (entry.cacheBytes / 1024 / 1024).toFixed(1) + ' MB'
          const accepted = await petFeedback.confirm({
            title: '清理下载缓存',
            message: '清理「' + entry.name + '」下载副本（约 ' + size +
              '）。此下载副本将不能离线预览，可以重新下载；已有提醒配置、公开素材和你自己导入的动作不变。',
            confirmLabel: '确认清理', destructive: true, dialog: prompt, trigger: clear,
          })
          if (!accepted || getRole() !== requestRole || isBlocked() || !clear.isConnected) return
          busy(true)
          try {
            const old = entry.cachedId
            const result = await api.clearPublicCache(entry.id,entry.cacheBytes)
            entry.cacheState = 'missing'
            entry.cachedId = undefined
            entry.cacheRemovable = false
            clear.hidden = true
            indicator.textContent = '↓'
            count.textContent = cacheLabel()
            button.title = describe()
            button.setAttribute('aria-label', describe())
            onCacheRemoved(old)
            await refresh()
            if (result?.cleanupPending) note.textContent = '缓存已移除，但部分本机文件暂未回收。'
            else { note.textContent = ''; petFeedback.toast('下载缓存已清理。') }
            button.focus({preventScroll:true})
          } catch (error) { petFeedback.toast(message(error,'未能清理下载缓存。'), 'danger') }
          finally { busy(false) }
        })
        li.classList.add('community-asset-card')
        li.append(clear)
        cloud.append(li)
      }
      cloudNext = page.next
      note.textContent = cloud.children.length ? '' : '还没有公开动作。'
    } catch {
      if (!isCurrent()) return
      cloudNext = undefined
      note.textContent = '公开动作库暂不可用，已缓存的动作仍可使用。'
    } finally {
      if (isCurrent()) {
        activeRequest = undefined
        more.hidden = !cloudNext
        more.disabled = isBlocked()
      }
    }
  }
  function reset() {
    activeRequest = undefined
    cloudNext = undefined
    ui['community-list'].replaceChildren()
    ui['community-more'].hidden = true
    ui['community-note'].textContent = ''
  }

  function updateControls() {
    for (const button of ui['community-list'].querySelectorAll('button')) {
      button.disabled = isBlocked() || button.dataset.compatible === 'false'
    }
    ui['community-more'].disabled = Boolean(activeRequest) || isBlocked()
  }
  return { load: loadCommunity, reset, updateControls }
}
