import { existsSync } from 'node:fs'
import { app, shell, type MenuItemConstructorOptions, type Rectangle } from 'electron'
import { downloadManualRelease, fetchManualRelease, isNewerRelease, UpdateHttpError, type UpdatePlatform } from './manual-update'
import { createUpdateWindow } from './update-window'

type ReleaseState = 'idle' | 'checking' | 'prompting' | 'downloading'

export function createWindowsUpdater(hooks: { refreshMenu: () => void; getToken: () => string | undefined; login: () => void; verify: () => Promise<void>; anchor: () => Rectangle | undefined }) {
  const platform: UpdatePlatform | undefined = process.platform === 'win32' && process.arch === 'x64'
    ? 'windows' : process.platform === 'darwin' && process.arch === 'arm64' ? 'macos' : undefined
  const canUpdate = app.isPackaged && Boolean(platform)
  const prompt = canUpdate ? createUpdateWindow(hooks.anchor) : undefined
  let state: ReleaseState = 'idle'
  let progress = 0
  let disposed = false
  let promptedVersion = ''
  let active: AbortController | undefined
  let downloaded: { version: string; path: string } | undefined

  function setState(value: ReleaseState) {
    state = value
    if (!disposed) hooks.refreshMenu()
  }

  async function message(detail: string, type: 'info' | 'warning' = 'info') {
    if (disposed) return
    try {
      await prompt?.show({ title: '桌宠更新', message: detail, type }, true)
    } catch {
      console.warn('无法显示更新提示')
    }
  }

  function revealDownload() {
    if (!downloaded || !existsSync(downloaded.path)) {
      downloaded = undefined
      hooks.refreshMenu()
      void message('安装包已移动或删除，请重新检查更新。', 'warning')
      return
    }
    shell.showItemInFolder(downloaded.path)
  }

  async function check(manual: boolean) {
    if (disposed || !canUpdate || !platform || state !== 'idle') return
    const activeToken = hooks.getToken()
    if (!activeToken) {
      if (manual) hooks.login()
      return
    }
    const request = new AbortController()
    active = request
    const current = () => !disposed && !request.signal.aborted && hooks.getToken() === activeToken
    let approved = false
    setState('checking')
    try {
      const release = await fetchManualRelease(activeToken, request.signal, platform)
      if (!current()) return
      if (!isNewerRelease(release.version, app.getVersion())) {
        if (manual) await message('当前没有可用的新版本（' + app.getVersion() + '）。')
        return
      }
      if (downloaded?.version === release.version && existsSync(downloaded.path)) {
        if (manual) revealDownload()
        return
      }
      if (!manual && promptedVersion === release.version) return
      promptedVersion = release.version
      setState('prompting')
      const answer = await prompt?.show({
        type: 'question', title: '发现桌宠新版',
        message: '发现新版 ' + release.version + '，要现在下载吗？',
        detail: platform === 'macos'
          ? '下载后会在 Finder 中定位安装包。请退出桌宠，打开 .dmg 并把新版拖到「应用程序」。'
          : '下载完成后会打开安装包所在文件夹，由你双击安装。桌宠不会自动安装或重启。',
        notes: release.notes,
      }, manual)
      if (!answer || !current()) return
      approved = true
      progress = 0
      setState('downloading')
      const file = await downloadManualRelease(release, activeToken, app.getPath('downloads'), request.signal, (percent) => {
        const rounded = Math.floor(percent / 5) * 5
        if (!current() || progress === rounded) return
        progress = rounded
        hooks.refreshMenu()
      }, undefined, platform)
      if (!current()) return
      downloaded = { version: release.version, path: file }
      if (platform === 'macos') {
        setState('prompting')
        const answer = await prompt?.show({
          type: 'question', title: '安装包已下载', confirmLabel: '在 Finder 中查看',
          message: '新版 ' + release.version + ' 已准备好，要在 Finder 中查看吗？',
          detail: '请先退出桌宠，再打开 .dmg 并替换「应用程序」里的旧版。也可以稍后从菜单找到安装包。',
        }, true)
        if (answer && current()) revealDownload()
      } else {
        revealDownload()
      }
    } catch (error) {
      if (!current()) return
      const status = error instanceof UpdateHttpError ? error.status : undefined
      console.warn('桌宠更新失败：', status ?? (error as { code?: string } | null)?.code ?? '下载或校验失败')
      if (status === 401 || status === 403) void hooks.verify()
      if (!manual && !approved) return
      if (status === 401 || status === 403) {
        await message('当前会话无法使用更新服务，请重新登录或检查桌宠权限。', 'warning')
      } else if (platform === 'macos' && status === 404 && !approved) {
        await message('暂时没有可用的 Mac 更新。')
      } else if (status === 429) {
        await message('更新请求太频繁，请稍等一会儿再试。', 'warning')
      } else {
        await message('暂时无法检查或下载更新。桌宠和提醒可照常使用。', 'warning')
      }
    } finally {
      if (active === request) {
        active = undefined
        setState('idle')
      }
    }
  }

  const firstCheck = canUpdate ? setTimeout(() => void check(false), 8_000) : undefined
  const checkInterval = canUpdate ? setInterval(() => void check(false), 4 * 60 * 60 * 1000) : undefined
  firstCheck?.unref()
  checkInterval?.unref()

  return {
    accessChanged() {
      active?.abort()
      prompt?.close()
      active = undefined
      promptedVersion = ''
      downloaded = undefined
      setState('idle')
      if (hooks.getToken() && canUpdate) void check(false)
    },
    menu: (): MenuItemConstructorOptions | undefined => {
      if (!canUpdate) return undefined
      if (state === 'checking') return { label: '正在检查更新…', enabled: false }
      if (state === 'prompting') return { label: '有可用更新…', click: () => prompt?.focus() }
      if (state === 'downloading') return { label: '正在下载更新 ' + progress + '%', enabled: false }
      if (!downloaded) return { label: '检查更新…', click: () => void check(true) }
      return { label: '桌宠更新', submenu: [
        { label: '检查更新…', click: () => void check(true) },
        { label: '打开 ' + downloaded.version + ' 安装包所在文件夹', click: revealDownload },
      ] }
    },
    dispose() {
      disposed = true
      clearTimeout(firstCheck)
      clearInterval(checkInterval)
      active?.abort()
      prompt?.dispose()
    },
  }
}
