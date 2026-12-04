import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'

const { load, JSON_SCHEMA } = require('js-yaml') as {
  load: (source: string, options: { schema: unknown }) => unknown
  JSON_SCHEMA: unknown
}
export type UpdatePlatform = 'windows' | 'macos'
const channel = (platform: UpdatePlatform) => platform === 'macos' ? 'macos/arm64' : 'windows/x64'
const feed = (platform: UpdatePlatform) => 'https://serve.giovan.cn/updates/pets/' + channel(platform) + '/'
const installerName = (version: string, platform: UpdatePlatform) =>
  'Pets-Setup-' + version + (platform === 'macos' ? '-arm64.dmg' : '-x64.exe')
const setMacQuarantine = async (file: string) => {
  const timestamp = Math.floor(Date.now() / 1000).toString(16)
  await promisify(execFile)('/usr/bin/xattr', [
    '-w', 'com.apple.quarantine', '0081;' + timestamp + ';XingjiuqiPets;' + randomUUID(), file,
  ], { timeout: 5000 })
}
const CLOUD_ORIGIN = 'https://pets-updates.giovan.cn'
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const SHA512 = /^[A-Za-z0-9+/]{86}==$/
const MANIFEST_LIMIT = 128 * 1024
const INSTALLER_LIMIT = 250 * 1024 * 1024

export type ManualRelease = { version: string; fileName: string; sha512: string; size: number; notes: string }

export class UpdateHttpError extends Error {
  constructor(readonly status: number) { super('更新服务器返回 HTTP ' + status) }
}

export function parseManualRelease(source: string, platform: UpdatePlatform = 'windows'): ManualRelease {
  const info = load(source, { schema: JSON_SCHEMA }) as {
    version?: unknown; path?: unknown; sha512?: unknown; releaseNotes?: unknown; packages?: unknown
    files?: Array<{ url?: unknown; sha512?: unknown; size?: unknown } | null>
  } | null
  if (typeof info?.version !== 'string' || !VERSION.test(info.version)) throw new Error('更新清单版本无效')
  const fileName = installerName(info.version, platform)
  const file = Array.isArray(info.files) && info.files.length === 1 ? info.files[0] : null
  if (info.path !== fileName || file?.url !== fileName || info.packages != null ||
      typeof info.sha512 !== 'string' || !SHA512.test(info.sha512) || file.sha512 !== info.sha512 ||
      typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > INSTALLER_LIMIT) {
    throw new Error('更新清单的安装包信息无效')
  }
  return { version: info.version, fileName, sha512: info.sha512, size: file.size,
    notes: typeof info.releaseNotes === 'string' ? info.releaseNotes.slice(0, 600) : '' }
}

export function isNewerRelease(version: string, current: string): boolean {
  if (!VERSION.test(version) || !VERSION.test(current)) return false
  const a = version.split('.').map(Number)
  const b = current.split('.').map(Number)
  const difference = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  return difference > 0
}

async function request(fileName: string, token: string, signal: AbortSignal, timeoutMs: number, platform: UpdatePlatform) {
  // 不跟随任何重定向，账号会话仅发往固定的 HTTPS 更新域名。
  const response = await fetch(feed(platform) + fileName, {
    redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'identity', 'x-request-timestamp': String(Date.now()) },
  })
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {})
    throw new UpdateHttpError(response.status)
  }
  if (!response.body) throw new Error('服务器返回空更新文件')
  return response.body
}

export function readCloudInstallerUrl(value: string | null, release: ManualRelease, platform: UpdatePlatform = 'windows'): URL | undefined {
  if (!value || value.length > 800) return
  const url = URL.parse(value)
  const expected = '/pets/' + channel(platform) + '/' + Buffer.from(release.sha512, 'base64').toString('hex') + '/' + release.fileName
  if (!url || url.origin !== CLOUD_ORIGIN || url.username || url.password || url.hash || url.pathname !== expected) return
  if (!/^\?e=\d{9,12}&token=[A-Za-z0-9_-]{12,128}:[A-Za-z0-9_-]{27}=$/.test(url.search)) return
  return url
}

async function requestInstaller(release: ManualRelease, token: string, signal: AbortSignal, platform: UpdatePlatform) {
  let ticket: Response | undefined
  try {
    // Older servers simply respond with their normal HEAD and have no cloud header.
    ticket = await fetch(feed(platform) + release.fileName, {
      method: 'HEAD', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
      headers: { Authorization: 'Bearer ' + token, 'X-Pets-Download': 'qiniu', 'x-request-timestamp': String(Date.now()) },
    })
  } catch {
    signal.throwIfAborted()
  }
  await ticket?.body?.cancel().catch(() => {})
  if (ticket?.status === 401 || ticket?.status === 403) throw new UpdateHttpError(ticket.status)
  const url = ticket?.ok ? readCloudInstallerUrl(ticket.headers.get('X-Pets-Download-Url'), release, platform) : undefined
  if (url) {
    try {
      // The signed URL itself authorizes only this file; never forward the user's session.
      const response = await fetch(url.href, {
        redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]),
        headers: { 'Accept-Encoding': 'identity' },
      })
      if (response.status === 200 && response.body) return response.body
      await response.body?.cancel().catch(() => {})
    } catch {
      signal.throwIfAborted()
    }
  }
  return request(release.fileName, token, signal, 10 * 60_000, platform)
}

export async function fetchManualRelease(token: string, signal: AbortSignal, platform: UpdatePlatform = 'windows'): Promise<ManualRelease> {
  const stream = await request('latest.yml', token, signal, 20_000, platform)
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let count = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.byteLength
      if (count > MANIFEST_LIMIT) throw new Error('更新清单超过大小限制')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return parseManualRelease(Buffer.concat(chunks, count).toString('utf8'), platform)
}

export async function downloadManualRelease(
  release: ManualRelease, token: string, downloads: string, signal: AbortSignal,
  onProgress: (percent: number) => void,
  markDownloaded?: (file: string) => Promise<void>,
  platform: UpdatePlatform = 'windows',
): Promise<string> {
  // 即使调用端传来错误对象，也不能拿它拼出任意 URL 或本地路径。
  if (!VERSION.test(release.version) || release.fileName !== installerName(release.version, platform) ||
      !SHA512.test(release.sha512) || !Number.isSafeInteger(release.size) || release.size < 1 || release.size > INSTALLER_LIMIT) {
    throw new Error('更新文件信息无效')
  }
  const root = join(downloads, '醒酒器桌宠更新')
  await mkdir(root, { recursive: true })
  const folder = await mkdtemp(join(root, release.version + '-'))
  const temporary = join(folder, 'download.part')
  const destination = join(folder, release.fileName)
  try {
    const body = await requestInstaller(release, token, signal, platform)
    const digest = createHash('sha512')
    let received = 0
    await pipeline(
      Readable.fromWeb(body as ReadableStream<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _encoding, next) {
          received += chunk.length
          if (received > release.size) return next(new Error('安装包超过清单大小'))
          digest.update(chunk)
          onProgress(Math.min(99, Math.floor(received * 100 / release.size)))
          next(null, chunk)
        },
      }),
      createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
      { signal },
    )
    if (received !== release.size || digest.digest('base64') !== release.sha512) {
      throw new Error('安装包完整性校验失败，请重新下载')
    }
    // Preserve the native downloaded-file safety checks on both platforms.
    const mark = markDownloaded ?? (platform === 'macos' ? setMacQuarantine
      : (file: string) => writeFile(file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n'))
    await mark(temporary)
    signal.throwIfAborted()
    await rename(temporary, destination)
    return destination
  } catch (error) {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
