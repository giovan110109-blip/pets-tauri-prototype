import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

export const PRODUCTION_ORIGIN = 'https://pets-api.giovan.cn'

export function resolveBackendConfig(options: { packaged: boolean; root: string; override?: string }) {
  if (options.packaged) return { origin: PRODUCTION_ORIGIN }
  let value = options.override
  if (value === undefined) {
    try {
      value = parseEnv(readFileSync(join(options.root, '.env'), 'utf8')).PETS_API_ORIGIN
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  if (value === undefined) return { origin: PRODUCTION_ORIGIN }
  let url: URL | undefined
  try { url = new URL(value.trim()) } catch { /* Display a safe configuration error below. */ }
  const loopback = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.href !== url.origin + '/') {
    throw new Error('PETS_API_ORIGIN 无效：请填写完整的后端源地址，不要加 /api；HTTP 仅允许本机回环地址。')
  }
  if (url.origin === PRODUCTION_ORIGIN) return { origin: PRODUCTION_ORIGIN }
  // 每个开发后端使用独立目录，避免误读线上会话或覆盖已有桌宠设置。
  return { origin: url.origin, profile: createHash('sha256').update(url.origin).digest('hex').slice(0, 16) }
}
