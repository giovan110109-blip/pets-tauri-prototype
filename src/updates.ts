import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, autoUpdater as nativeUpdater, clipboard, dialog, safeStorage, type MenuItemConstructorOptions } from 'electron'
import { NsisUpdater } from 'electron-updater'
import { clearSetupAccess, importSetupAccess, UPDATE_TOKEN as TOKEN } from './setup-access'

const { load, JSON_SCHEMA } = require('js-yaml') as {
  load: (source: string, options: { schema: unknown }) => unknown
  JSON_SCHEMA: unknown
}

const PRIVATE_FEED = 'https://serve.giovan.cn/updates/pets/windows/x64/'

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
  if (url.href !== PRIVATE_FEED) {
    throw new Error('安装包未配置有效的 HTTPS 更新地址')
  }

  const publishers = Array.isArray(config.publisherName) ? config.publisherName : [config.publisherName]
  if (publishers.length === 0 || !publishers.every((name) => typeof name === 'string' && name.trim())) {
    throw new Error('此安装包没有配置代码签名发布者，在线更新已停用')
  }
}

// 更新密钥绝不能跟随清单指向第三方包；正式 feed 只提供单一同源安装包。
export function assertPrivateUpdatePackage(info: { version: string; path?: string; files?: Array<{url: string}>; packages?: unknown }) {
  const name = 'Pets-Setup-' + info.version + '-x64.exe'
  if (!/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(info.version) ||
      info.path !== name || info.files?.length !== 1 || info.files[0].url !== name || info.packages != null) {
    throw new Error('更新清单的安装包路径不符合私有更新规则')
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
  let binding = false
  const accessFile = join(app.getPath('userData'), 'update-access.bin')
  function saveAccess(value: string) {
    const protectedValue = safeStorage.encryptString(value)
    mkdirSync(dirname(accessFile), { recursive: true })
    const temp = accessFile + '.tmp'
    try {
      writeFileSync(temp, protectedValue, { mode: 0o600 })
      renameSync(temp, accessFile)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  let token: string | undefined
  if (safeStorage.isEncryptionAvailable()) {
    try {
      const saved = safeStorage.decryptString(readFileSync(accessFile))
      if (TOKEN.test(saved)) token = saved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法读取本机更新密钥，请重新绑定')
    }
    try {
      token = importSetupAccess(saveAccess) ?? token
    } catch {
      console.warn('无法导入安装时保存的更新密钥，请从托盘重新绑定')
    }
  }

  // 仅在用户主动点导入后读取剪贴板；密钥只保存在当前 Windows 用户的加密存储中。
  async function bind() {
    if (disposed || binding || confirming || state !== 'idle') return
    binding = true
    try {
      const answer = await dialog.showMessageBox({
        type: 'question',
        title: '绑定更新密钥',
        message: '请先复制后台为这台电脑生成的更新密钥。',
        detail: '点击「从剪贴板绑定」后，桌宠只读取这一次，并用 Windows 加密保存在本机。',
        buttons: ['取消', '从剪贴板绑定'],
        defaultId: 0, cancelId: 0, noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      if (!safeStorage.isEncryptionAvailable()) {
        await message('Windows 加密存储不可用，未保存更新密钥。', 'warning')
        return
      }
      const value = (await clipboard.readText()).trim()
      if (!TOKEN.test(value)) {
        await message('剪贴板里不是有效的桌宠更新密钥。请重新从后台复制。', 'warning')
        return
      }
      saveAccess(value)
      token = value
      hooks.refreshMenu()
      binding = false
      await check(true)
    } catch {
      await message('无法绑定更新密钥，原有桌宠功能不受影响。', 'warning')
    } finally {
      binding = false
    }
  }

  async function forget() {
    if (disposed || binding || confirming || (state !== 'idle' && state !== 'ready') || !token) return
    binding = true
    try {
      const answer = await dialog.showMessageBox({
        type: 'question', title: '移除更新密钥', message: '停止这台电脑的在线更新？',
        detail: '仅移除本机保存的密钥。如需撤销服务器端权限，请在后台操作。',
        buttons: ['取消', '移除'], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      clearSetupAccess()
      rmSync(accessFile, { force: true })
      token = undefined
      updater.requestHeaders = null
      setState('idle')
    } catch {
      await message('无法移除本机更新密钥。', 'warning')
    } finally {
      binding = false
    }
  }


  function setState(value: ReleaseState) {
    state = value
    if (!disposed) hooks.refreshMenu()
  }

  const onBeforeUpdateQuit = () => hooks.allowWindowClose()
  nativeUpdater.on('before-quit-for-update', onBeforeUpdateQuit)
  updater.on('error', (error) => {
    console.warn('桌宠更新失败:', (error as { code?: string }).code || error.name)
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
    if (disposed || binding || state !== 'idle') return
    if (!token) {
      if (manual) await bind()
      return
    }
    updater.requestHeaders = { authorization: 'Bearer ' + token }
    setState('checking')
    try {
      const result = await updater.checkForUpdates()
      if (disposed) return
      if (!result?.isUpdateAvailable) {
        setState('idle')
        if (manual) await message('已经是最新版本（' + app.getVersion() + '）。')
        return
      }
      assertPrivateUpdatePackage(result.updateInfo)
      nextVersion = result.updateInfo.version
      progress = 0
      setState('downloading')
      const files = await updater.downloadUpdate()
      if (disposed) return
      if (!files.length) throw new Error('更新未下载完成')
      setState('ready')
      if (manual) await message('已下载 ' + nextVersion + '。准备好后，在托盘点「重启并更新」。')
    } catch (error) {
      console.warn('检查或下载更新失败', (error as { code?: string } | null)?.code || 'unknown')
      setState('idle')
      if (!manual) return
      const status = (error as { statusCode?: unknown } | null)?.statusCode
      if (status === 401 || status === 403) {
        await message('本机密钥无效或已被撤销，请在后台生成新的密钥再绑定。', 'warning')
        return
      }
      if (status === 404) {
        await message('更新服务器暂时没有可下载的版本。桌宠和提醒可照常使用。')
        return
      }
      await message('暂时无法检查或下载更新。桌宠和提醒可照常使用，请稍后重试。', 'warning')
    }
  }

  async function install() {
    if (disposed || binding || confirming || state !== 'ready') return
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
      if (state === 'ready') return { label: '桌宠更新', submenu: [
        { label: '重启并更新至 ' + nextVersion + '…', click: () => void install() },
        { label: '移除本机密钥…', click: () => void forget() },
      ] }
      if (state === 'checking') return { label: '正在检查更新…', enabled: false }
      if (state === 'downloading') return { label: '正在下载更新 ' + progress + '%', enabled: false }
      if (state === 'installing') return { label: '正在启动更新安装…', enabled: false }
      if (!token) return { label: '绑定更新密钥…', click: () => void bind() }
      return { label: '桌宠更新', submenu: [
        { label: '检查更新…', click: () => void check(true) },
        { label: '更换更新密钥…', click: () => void bind() },
        { label: '移除本机密钥…', click: () => void forget() },
      ] }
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
