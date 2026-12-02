import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const UPDATE_TOKEN = /^pet_[a-f0-9]{64}$/

function unprotect(encrypted: Buffer): string {
  const koffi: typeof import('koffi') = require('koffi')
  const crypt32 = koffi.load('crypt32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const blob = koffi.struct({ size: 'uint32_t', data: 'void *' })
  const decode = crypt32.func('__stdcall', 'CryptUnprotectData', 'int', [
    koffi.pointer(blob), 'void *', 'void *', 'void *', 'void *', 'uint32_t', koffi.out(koffi.pointer(blob)),
  ])
  const free = kernel32.func('__stdcall', 'LocalFree', 'void *', ['void *'])
  const output = {} as { size: number; data: unknown }
  if (!decode({ size: encrypted.length, data: encrypted }, null, null, null, null, 1, output)) {
    throw new Error('无法解密安装程序保存的密钥')
  }
  try {
    if (output.size !== 68 || !output.data) throw new Error('安装密钥格式不正确')
    // 按长度复制 DPAPI 数据，避免 Electron 不支持的外部 ArrayBuffer。
    const bytes = koffi.decode(output.data, 'uint8_t', output.size) as Uint8Array
    try {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    } finally {
      bytes.fill(0)
    }
  } finally {
    if (output.data) {
      try {
        if (output.size === 68) koffi.encode(output.data, 'uint8_t', Buffer.alloc(output.size), output.size)
      } finally {
        free(output.data)
      }
    }
  }
}

function setupAccessPath() {
  const data = process.env.LOCALAPPDATA
  return data ? join(data, 'GiovanPets', 'setup-access.dpapi') : undefined
}

export function clearSetupAccess() {
  const file = setupAccessPath()
  if (file) rmSync(file, { force: true })
}

// Migrate the installer's CurrentUser DPAPI blob to the existing Electron safeStorage file.
export function importSetupAccess(save: (token: string) => void, decrypt = unprotect): string | undefined {
  const file = setupAccessPath()
  if (!file) return undefined
  let encrypted: Buffer
  try {
    encrypted = readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (!encrypted.length || encrypted.length > 4096) throw new Error('安装密钥数据不正确')
  const token = decrypt(encrypted)
  if (!UPDATE_TOKEN.test(token)) throw new Error('安装密钥格式不正确')
  save(token)
  try {
    rmSync(file, { force: true })
  } catch {
    console.warn('无法清理安装密钥暂存文件')
  }
  return token
}
