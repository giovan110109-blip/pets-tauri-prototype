import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, clipboard, dialog, safeStorage, shell, type MenuItemConstructorOptions } from 'electron'
import { downloadManualRelease, fetchManualRelease, isNewerRelease, UpdateHttpError } from './manual-update'
import { clearSetupAccess, importSetupAccess, UPDATE_TOKEN as TOKEN } from './setup-access'

type ReleaseState = 'idle' | 'checking' | 'prompting' | 'downloading'

export function createWindowsUpdater(hooks: { refreshMenu: () => void; accessChanged: () => void }) {
  const canUpdate = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
  const hasSecureStorage = () => safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')

  let state: ReleaseState = 'idle'
  let progress = 0
  let disposed = false
  let promptedVersion = ''
  let active: AbortController | undefined
  let downloaded: { version: string; path: string } | undefined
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
  if (hasSecureStorage()) {
    try {
      const saved = safeStorage.decryptString(readFileSync(accessFile))
      if (TOKEN.test(saved)) token = saved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法读取本机更新密钥，请重新绑定')
    }
    try {
      if (canUpdate) token = importSetupAccess(saveAccess) ?? token
    } catch {
      console.warn('无法导入安装时保存的更新密钥，请从托盘重新绑定')
    }
  }

  // 仅在用户主动点导入后读取剪贴板，密钥使用系统加密存储。
  async function bind() {
    if (disposed || binding || state !== 'idle') return
    binding = true
    try {
      const answer = await dialog.showMessageBox({
        type: 'question',
        title: '绑定桌宠设备密钥',
        message: '请先复制后台为这台电脑生成的设备密钥。',
        detail: '点击「从剪贴板绑定」后，桌宠只读取这一次，并加密保存在本机。',
        buttons: ['取消', '从剪贴板绑定'],
        defaultId: 0, cancelId: 0, noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      if (!hasSecureStorage()) {
        await message('系统加密存储不可用，设备密钥未保存。', 'warning')
        return
      }
      const value = (await clipboard.readText()).trim()
      if (!TOKEN.test(value)) {
        await message('剪贴板里不是有效的桌宠设备密钥。请重新从后台复制。', 'warning')
        return
      }
      saveAccess(value)
      if (token !== value) {
        token = value
        hooks.accessChanged()
      }
      hooks.refreshMenu()
      binding = false
      if (canUpdate) await check(true)
    } catch {
      await message('无法绑定更新密钥，原有桌宠功能不受影响。', 'warning')
    } finally {
      binding = false
    }
  }

  async function forget() {
    if (disposed || binding || state !== 'idle' || !token) return
    binding = true
    try {
      const answer = await dialog.showMessageBox({
        type: 'question', title: '移除桌宠设备密钥', message: '停止这台电脑的桌宠聊天、提醒同步和在线更新？',
        detail: '仅移除本机保存的密钥。如需撤销服务器端权限，请在后台操作。',
        buttons: ['取消', '移除'], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      if (canUpdate) clearSetupAccess()
      rmSync(accessFile, { force: true })
      token = undefined
      hooks.accessChanged()
      promptedVersion = ''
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

  async function message(detail: string, type: 'info' | 'warning' = 'info') {
    if (disposed) return
    try {
      await dialog.showMessageBox({ type, title: '桌宠更新', message: detail })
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
    if (disposed || binding || state !== 'idle') return
    if (!token) {
      if (manual) await bind()
      return
    }
    const activeToken = token
    const request = new AbortController()
    active = request
    let approved = false
    setState('checking')
    try {
      const release = await fetchManualRelease(activeToken, request.signal)
      if (disposed) return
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
      const answer = await dialog.showMessageBox({
        type: 'question', title: '发现桌宠新版',
        message: '发现新版 ' + release.version + '，要现在下载吗？',
        detail: [
          '下载完成后会打开文件夹。需要你自己双击安装包，桌宠不会自动安装或重启。',
          release.notes,
        ].filter(Boolean).join('\n\n'),
        buttons: ['稍后', '下载更新'], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (answer.response !== 1 || disposed) return
      approved = true
      progress = 0
      setState('downloading')
      const file = await downloadManualRelease(release, activeToken, app.getPath('downloads'), request.signal, (percent) => {
        const rounded = Math.floor(percent / 5) * 5
        if (disposed || progress === rounded) return
        progress = rounded
        hooks.refreshMenu()
      })
      if (disposed) return
      downloaded = { version: release.version, path: file }
      revealDownload()
    } catch (error) {
      if (disposed) return
      const status = error instanceof UpdateHttpError ? error.status : undefined
      console.warn('桌宠更新失败：', status ?? (error as { code?: string } | null)?.code ?? '下载或校验失败')
      if (!manual && !approved) return
      if (status === 401 || status === 403) {
        await message('本机密钥无效或已被撤销，请在后台生成新的密钥再绑定。', 'warning')
      } else if (status === 429) {
        await message('更新请求太频繁，请稍等一会儿再试。', 'warning')
      } else {
        await message('暂时无法检查或下载更新。桌宠和提醒可照常使用。', 'warning')
      }
    } finally {
      active = undefined
      setState('idle')
    }
  }

  const firstCheck = canUpdate ? setTimeout(() => void check(false), 8_000) : undefined
  const checkInterval = canUpdate ? setInterval(() => void check(false), 4 * 60 * 60 * 1000) : undefined
  firstCheck?.unref()
  checkInterval?.unref()

  return {
    getAccessToken: () => token,
    menu: (): MenuItemConstructorOptions => {
      if (state === 'checking') return { label: '正在检查更新…', enabled: false }
      if (state === 'prompting') return { label: '有可用更新…', enabled: false }
      if (state === 'downloading') return { label: '正在下载更新 ' + progress + '%', enabled: false }
      if (!token) return { label: '绑定桌宠设备密钥…', click: () => void bind() }
      return { label: canUpdate ? '桌宠更新与设备密钥' : '桌宠设备密钥', submenu: [
        ...(canUpdate ? [{ label: '检查更新…', click: () => void check(true) }] : []),
        ...(downloaded ? [{ label: '打开 ' + downloaded.version + ' 安装包所在文件夹', click: revealDownload }] : []),
        { label: '更换设备密钥…', click: () => void bind() },
        { label: '移除本机密钥…', click: () => void forget() },
      ] }
    },
    dispose() {
      disposed = true
      clearTimeout(firstCheck)
      clearInterval(checkInterval)
      active?.abort()
    },
  }
}
