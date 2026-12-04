import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readWebpDimensions } from './role-library'
import { BUILTIN_ROLE_IDS, DEFAULT_ROLE, SHEET_NAME, parseRole, type RoleVisual } from './roles'

const MAX_SHEET = 8 * 1024 * 1024
const PNG_PREFIX = 'data:image/png;base64,'
const WEBP_PREFIX = 'data:image/webp;base64,'
export type ReferenceFrame = { sheet: string; x: number; y: number; width: number; height: number }

export function roleReferenceFrame(role: RoleVisual): ReferenceFrame {
  // Legacy 阿强 lives at assets/spritesheet.webp; its first idle cell is row 0, column 0.
  if (role.id === DEFAULT_ROLE.id && !role.motions) return { sheet: 'spritesheet.webp', x: 0, y: 0, width: 192, height: 208 }
  const idle = role.motions?.idle, width = role.cellWidth, height = role.cellHeight
  const isValid = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
  if (!idle || !SHEET_NAME.test(idle.sheet) || !isValid(width, 1, 512) || !isValid(height, 1, 512) ||
      !isValid(idle.row, 0, 31) || !isValid(idle.frames[0], 0, 31)) throw new Error('角色缺少有效的待机素材。')
  return { sheet: idle.sheet, width, height, x: idle.frames[0] * width, y: idle.row * height }
}

export async function localRoleReferenceSheet(root: string, role: RoleVisual, frame: ReferenceFrame): Promise<Buffer> {
  const inline = role.assetUrls?.[frame.sheet]
  if (inline?.startsWith(WEBP_PREFIX) && inline.length <= WEBP_PREFIX.length + Math.ceil(MAX_SHEET / 3) * 4) {
    return Buffer.from(inline.slice(WEBP_PREFIX.length), 'base64')
  }
  // Imported roles must come through RoleLibrary.candidate's verified assets. Never read renderer-specified paths.
  if (!BUILTIN_ROLE_IDS.includes(role.id) || !SHEET_NAME.test(frame.sheet)) throw new Error('找不到角色待机图集。')
  const file = role.id === DEFAULT_ROLE.id ? join(root, 'assets', frame.sheet) : join(root, 'assets', 'roles', role.id, frame.sheet)
  if ((await stat(file)).size > MAX_SHEET) throw new Error('角色待机图集过大。')
  return readFile(file)
}

type PublicRoleSource = { roleId: string; name: string; manifest?: unknown; frameWidth: number; frameHeight: number }
export function publicRoleReference(entry: PublicRoleSource) {
  const role = parseRole(entry.manifest, true)
  if (role.id !== entry.roleId || !/^public-[a-f0-9]{32}$/.test(role.id) ||
      role.cellWidth !== entry.frameWidth || role.cellHeight !== entry.frameHeight) throw new Error('公开角色素材配置不匹配。')
  return { role: { ...role, displayName: entry.name }, frame: roleReferenceFrame(role) }
}

export function roleReferenceName(name: string, { width, height }: ReferenceFrame) {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ').trim().replace(/[ .]+$/, '').slice(0, 40)
  return (safe || '桌宠') + '-角色参考图-' + width + 'x' + height + '.png'
}

type RenderScript = (code: string) => Promise<unknown>
export async function encodeRoleReference(frame: ReferenceFrame, sheet: Buffer, render: RenderScript, normalize = false): Promise<Buffer> {
  if (!sheet.length || sheet.length > MAX_SHEET) throw new Error('角色待机图集不可用。')
  const { width: imageWidth, height: imageHeight } = readWebpDimensions(sheet)
  const { x, y, width, height } = frame
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > imageWidth || y + height > imageHeight ||
      imageWidth % width || imageHeight % height) throw new Error('待机帧超出角色图集范围。')
  // Same Chromium decoder as role playback. Copies one grid cell at 1:1, without clip-box fitting, effects or filters.
  const source = JSON.stringify(WEBP_PREFIX + sheet.toString('base64'))
  const encoded = await render(`(async () => {
    const image = new Image()
    image.src = ${source}
    await image.decode()
    if (image.naturalWidth !== ${imageWidth} || image.naturalHeight !== ${imageHeight}) throw new Error('图集尺寸不一致')
    const canvas = document.createElement('canvas')
    canvas.width = ${width}; canvas.height = ${height}
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(image, ${x}, ${y}, ${width}, ${height}, 0, 0, ${width}, ${height})
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let transparent = false, visible = false
    for (let i = 3; i < pixels.length && !(visible && transparent); i += 4) {
      transparent ||= pixels[i] === 0
      visible ||= pixels[i] !== 0
    }
    if (!visible || !transparent) return null
    if (!${normalize}) return canvas.toDataURL('image/png')
    let l = canvas.width, t = canvas.height, r = 0, b = 0
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (!pixels[(y * canvas.width + x) * 4 + 3]) continue
      l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x); b = Math.max(b, y)
    }
    const w = r - l + 1, h = b - t + 1, scale = Math.min(176 / w, 200 / h)
    const frame = document.createElement('canvas')
    frame.width = 192; frame.height = 208
    frame.getContext('2d').drawImage(canvas, l, t, w, h, (192 - w * scale) / 2, 203 - h * scale, w * scale, h * scale)
    return frame.toDataURL('image/png')
  })()`)
  if (typeof encoded !== 'string' || !encoded.startsWith(PNG_PREFIX) || encoded.length > 2_000_000) {
    throw new Error('待机帧为空或没有透明背景，无法生成参考图。')
  }
  const png = Buffer.from(encoded.slice(PNG_PREFIX.length), 'base64')
  if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      png.readUInt32BE(16) !== (normalize ? 192 : width) || png.readUInt32BE(20) !== (normalize ? 208 : height)) throw new Error('未能导出原尺寸 PNG。')
  return png
}
