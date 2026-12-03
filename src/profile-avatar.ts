import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'

const MAX_BYTES = 3 * 1024 * 1024

export async function readProfileAvatar(file: string, maxBytes = MAX_BYTES) {
  const ext = extname(file).toLowerCase()
  const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ''
  if (!mime) throw new Error('请选择 PNG、JPG 或 WebP 图片。')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size < 12 || info.size > maxBytes) throw new Error('请选择不超过 3 MB 的图片。')
    const bytes = new Uint8Array(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!result.bytesRead) throw new Error('图片读取不完整。')
      offset += result.bytesRead
    }
    if ((await handle.stat()).size !== info.size) throw new Error('图片已变化，请重新选择。')
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const valid = mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) :
      mime === 'image/jpeg' ? data[0] === 255 && data[1] === 216 && data[2] === 255 :
      data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
    if (!valid) throw new Error('图像格式与所选文件不一致。')
    return { bytes, mime }
  } finally { await handle.close() }
}
