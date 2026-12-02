import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, autoUpdater as nativeUpdater, dialog, type MenuItemConstructorOptions } from 'electron'
import { NsisUpdater } from 'electron-updater'

const { load, JSON_SCHEMA } = require('js-yaml') as {
  load: (source: string, options: { schema: unknown }) => unknown
  JSON_SCHEMA: unknown
}

type ReleaseState = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing'
type UpdateHooks = {
  refreshMenu: () => void
  saveBeforeInstall: () => boolean
  allowWindowClose: () => void
}

// 旧版 electron-updater 在没有发布者配置时会跳过签名验证，因此无签名配置的包只运行桌宠本身。
export function verifyPackagedUpdateConfig(source: string) {
  const config = load(source, { schema: JSON_SCHEMA }) as {
    provider?: unknown; url?: unknown; publisherName?: unknown
  } | null
  if (config?.provider !== 'generic' || typeof config.url !== 'string') {
    throw new Error('安装包未配置更新服务器')
  }

  const url = new URL(config.url)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith('/updates/pets/windows/x64/')) {
    throw new Error('安装包未配置有效的 HTTPS 更新地址')
  }

  const publishers = Array.isArray(config.publisherName) ? config.publisherName : [config.publisherName]
  if (publishers.length === 0 || !publishers.every((name) => typeof name === 'string' && name.trim())) {
    throw new Error('此安装包没有配置代码签名发布者，在线更新已停用')
  }
}

export function createWindowsUpdater(hooks: UpdateHooks) {
  if (!app.isPackaged || process.platform !== 'win32' || process.arch !== 'x64') return undefined

  let updater: NsisUpdater
  try {
    verifyPackagedUpdateConfig(readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8'))
    updater = new NsisUpdater()
  } catch (error) {
    const reason = error instanceof Error ? error.message : '无法读取更新配置'
    console.warn('桌宠更新未启用:', reason)
    return {
      menu: (): MenuItemConstructorOptions => ({
        label: '检查更新…',
        click: () => {
          void dialog.showMessageBox({ type: 'info', title: '桌宠更新', message: '此安装包无法在线更新', detail: reason }).catch(console.error)
        },
      }),
      dispose: () => {},
    }
  }

  // 单 Range 与服务端协议一致；不在普通退出时静默安装。
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.autoRunAppAfterInstall = true

  let state: ReleaseState = 'idle'
  let nextVersion = ''
  let progress = 0
  let disposed = false
  let confirming = false
  let installTimer: ReturnType<typeof setTimeout> | undefined
  let installError = ''

  function setState(value: ReleaseState) {
    state = value
    if (!disposed) hooks.refreshMenu()
  }

  const onBeforeUpdateQuit = () => hooks.allowWindowClose()
  nativeUpdater.on('before-quit-for-update', onBeforeUpdateQuit)
  updater.on('error', (error) => {
    console.warn('桌宠更新失败:', error.message)
    if (state === 'installing') installError = '无法启动安装程序，请稍后重试。'
  })
  updater.on('download-progress', ({ percent }) => {
    if (state !== 'downloading' || !Number.isFinite(percent)) return
    const value = Math.min(100, Math.max(0, Math.floor(percent / 5) * 5))
    if (value === progress) return
    progress = value
    hooks.refreshMenu()
  })

  async function message(detail: string, type: 'info' | 'warning' = 'info') {
    if (disposed) return
    try {
      await dialog.showMessageBox({ type, title: '桌宠更新', message: detail })
    } catch (error) {
      console.warn('无法显示更新提示', error)
    }
  }

  async function check(manual: boolean) {
    if (disposed || state !== 'idle') return
    setState('checking')
    try {
      const result = await updater.checkForUpdates()
      if (disposed) return
      if (!result?.isUpdateAvailable) {
        setState('idle')
        if (manual) await message('已经是最新版本（' + app.getVersion() + '）。')
        return
      }
      nextVersion = result.updateInfo.version
      progress = 0
      setState('downloading')
      const files = await updater.downloadUpdate()
      if (disposed) return
      if (!files.length) throw new Error('更新未下载完成')
      setState('ready')
      if (manual) await message('已下载 ' + nextVersion + '。准备好后，在托盘点「重启并更新」。')
    } catch (error) {
      console.warn('检查或下载更新失败', error)
      setState('idle')
      if (!manual) return
      const status = (error as { statusCode?: unknown } | null)?.statusCode
      if (status === 404) {
        await message('更新服务器暂时没有可下载的版本。桌宠和提醒可照常使用。')
        return
      }
      await message('暂时无法检查或下载更新。桌宠和提醒可照常使用，请稍后重试。', 'warning')
    }
  }

  async function install() {
    if (disposed || confirming || state !== 'ready') return
    confirming = true
    try {
      const answer = await dialog.showMessageBox({
        type: 'question',
        title: '桌宠更新',
        message: '现在重启并安装 ' + nextVersion + ' 吗？',
        detail: '桌宠会暂时关闭，安装后重新打开。位置和提醒记录会保留。',
        buttons: ['稍后', '重启并更新'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      if (!hooks.saveBeforeInstall()) {
        await message('无法保存桌宠位置和提醒记录，本次未安装更新。', 'warning')
        return
      }
      setState('installing')
      installError = ''
      updater.quitAndInstall()
      if (installError) throw new Error(installError)
      // 正常退出会清掉此计时器；启动安装器失败时恢复重试入口。
      installTimer = setTimeout(() => {
        if (disposed) return
        setState('ready')
        void message('安装程序没有启动，请稍后重试。', 'warning')
      }, 8_000)
    } catch (error) {
      console.warn('启动桌宠更新安装失败', error)
      setState('ready')
      await message('无法启动安装程序，请稍后重试。', 'warning')
    } finally {
      confirming = false
    }
  }

  const firstCheck = setTimeout(() => void check(false), 8_000)
  const checkInterval = setInterval(() => void check(false), 4 * 60 * 60 * 1000)
  firstCheck.unref()
  checkInterval.unref()

  return {
    menu: (): MenuItemConstructorOptions => {
      if (state === 'ready') return { label: '重启并更新至 ' + nextVersion + '…', click: () => void install() }
      if (state === 'checking') return { label: '正在检查更新…', enabled: false }
      if (state === 'downloading') return { label: '正在下载更新 ' + progress + '%', enabled: false }
      if (state === 'installing') return { label: '正在启动更新安装…', enabled: false }
      return { label: '检查更新…', click: () => void check(true) }
    },
    dispose() {
      disposed = true
      clearTimeout(firstCheck)
      clearInterval(checkInterval)
      clearTimeout(installTimer)
      nativeUpdater.removeListener('before-quit-for-update', onBeforeUpdateQuit)
    },
  }
}
