import { readWebpDimensions } from './role-library'
import { localRoleReferenceSheet, roleReferenceFrame, type ReferenceFrame } from './role-reference'
import { DEFAULT_ROLE, type RoleMotion, type RoleVisual } from './roles'
import type { LocalActionVisual } from './local-actions'

const PREFIX = 'data:image/webp;base64,'
const MAX_ENCODED = 240_000
const MAX_SOURCE = 8 * 1024 * 1024
const CELL_W = 192, CELL_H = 208, COLS = 4, ROWS = 3
// Match only the role's explicitly named offering action; don't pick a random extra.
export const flowerOfferName = (key: string) => /^(献花|递花|送花|献花动作|递花动作|送花动作|offerflower|giveflower|floweroffer)$/i.test(key.normalize('NFKC').replace(/[\s_-]+/g, ''))
export function isVisitArt(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith(PREFIX) || value.length > PREFIX.length + MAX_ENCODED) return false
  const encoded = value.slice(PREFIX.length)
  const bytes = Buffer.from(encoded, 'base64')
  if (!bytes.length || bytes.toString('base64') !== encoded) return false
  try {
    const { width, height } = readWebpDimensions(bytes)
    return width === CELL_W * COLS && height === CELL_H * ROWS
  } catch { return false }
}
const oldMotion = (row: number, frames: number[]): RoleMotion => ({sheet:'spritesheet.webp',row,frames,delayMs:90})
const legacy: Record<string, RoleMotion> = {
  runRight: oldMotion(1,[0,1,2,3,4,5,6,7]),
  runLeft: oldMotion(2,[0,1,2,3,4,5,6,7]),
  wave: oldMotion(3,[0,1,2,1,2,1,2,1,0]),
}

export async function buildVisitArt(root: string, role: RoleVisual, render: (script: string) => Promise<unknown>, offer?: LocalActionVisual) {
  const fallback = roleReferenceFrame(role)
  type Source = { data: string; width: number; height: number }
  type Cell = ReferenceFrame & { flip?: boolean }
  const sources = new Map<string, Promise<Source | undefined>>()
  const load = (frame: ReferenceFrame) => {
    let job = sources.get(frame.sheet)
    if (job) return job
    job = (async () => {
      const bytes = frame.sheet === ':offer' && offer
        ? Buffer.from(offer.imageUrl.slice(PREFIX.length), 'base64') : await localRoleReferenceSheet(root,role,frame)
      if (!bytes.length || bytes.length > MAX_SOURCE) return
      const {width,height} = readWebpDimensions(bytes)
      if (width * height > 32 * 1024 * 1024) return
      return {data:PREFIX+bytes.toString('base64'),width,height}
    })().catch(() => undefined)
    sources.set(frame.sheet,job)
    return job
  }
  // Preserve the role's native whole-frame alignment across motions; sample each
  // subclip to four frames so two stock frames and the tile never exceed JSON limits.
  const motions = role.motions ?? (role.id === DEFAULT_ROLE.id ? legacy : {})
  async function sample(m: RoleMotion | undefined, count: number, width = fallback.width, height = fallback.height) {
    if (!m?.frames.length) return
    const frames = Array.from({length:count}, (_,i): Cell => {
      const index = Math.min(m.frames.length - 1, Math.floor(i * m.frames.length / count))
      return {sheet:m.sheet, x:m.frames[index] * width, y:m.row * height,width,height}
    })
    const source = await load(frames[0])
    if (source && frames.every(f => f.x + width <= source.width && f.y + height <= source.height)) return frames
  }
  const offering = offer?.roleId === role.id && offer.imageUrl.startsWith(PREFIX) && offer.frameCount > 0
    ? {sheet:':offer',row:0,frames:Array.from({length:offer.frameCount},(_,i)=>i),delayMs:offer.frameMs} : undefined
  const [right,left,customGesture,wave,idleSource] = await Promise.all([
    sample(motions.runRight,COLS), sample(motions.runLeft,COLS),
    sample(offering,COLS-1,offer?.frameWidth,offer?.frameHeight),
    sample(motions.wave,COLS-1), load(fallback),
  ])
  if (!idleSource || fallback.x + fallback.width > idleSource.width || fallback.y + fallback.height > idleSource.height) return
  // Some old roles have only one usable directional asset; mirror it rather than using a different role.
  const idle = Array<Cell>(COLS).fill(fallback)
  const flipped = (cells?: Cell[]) => cells?.map(cell => ({...cell,flip:true}))
  const cells = [
    ...(right ?? flipped(left) ?? idle),
    ...(left ?? flipped(right) ?? idle),
    fallback, ...(customGesture ?? wave ?? idle.slice(0,COLS-1)),
  ]
  const used = [...new Set(cells.map(c=>c.sheet))]
  const assets = await Promise.all(used.map(async (key)=>[key, await sources.get(key)] as const))
  const value = await render('('+draw.toString()+')('+JSON.stringify(cells)+','+JSON.stringify(assets)+')')
  return isVisitArt(value) ? value : undefined
}

// Run only in the sandboxed Chromium canvas worker. All source and frame
// bounds were checked before constructing this script.
async function draw(cells: Array<{sheet:string;x:number;y:number;width:number;height:number;flip?:boolean}>,
  sources: Array<[string,{data:string;width:number;height:number}]>) {
  const images = new Map<string, HTMLImageElement>()
  await Promise.all(sources.map(async ([key,source]) => {
    try {
      const img=new Image(); img.src=source.data; await img.decode()
      if(img.naturalWidth===source.width && img.naturalHeight===source.height)images.set(key,img)
    } catch { /* A broken optional motion can fall back to the same role's idle. */ }
  }))
  const canvas=document.createElement('canvas'); canvas.width=768; canvas.height=624
  const context=canvas.getContext('2d',{willReadFrequently:true})
  if(!context)return null
  const ctx:CanvasRenderingContext2D=context
  const idle=cells[8]
  function paint(i:number,c:typeof idle){
    const image=images.get(c.sheet)
    if(!image)return false
    const x=(i%4)*192,y=Math.floor(i/4)*208
    ctx.clearRect(x,y,192,208)
    const scale=Math.min(192/c.width,208/c.height)
    const w=c.width*scale,h=c.height*scale
    ctx.save()
    ctx.translate(x+96,y+208)
    if(c.flip)ctx.scale(-1,1)
    ctx.drawImage(image,c.x,c.y,c.width,c.height,-w/2,-h,w,h)
    ctx.restore()
    const pixels=ctx.getImageData(x,y,192,208).data
    let visible=false,transparent=false
    for(let j=3;j<pixels.length&&!(visible&&transparent);j+=4) {
      transparent ||= pixels[j]===0
      visible ||= pixels[j]>24
    }
    return visible&&transparent
  }
  for(let i=0;i<cells.length;i++)if(!paint(i,cells[i])&&!paint(i,idle))return null
  for(const q of [0.88,0.73,0.58,0.44]){
    const output=canvas.toDataURL('image/webp',q)
    if(output.startsWith('data:image/webp;base64,')&&output.length<=240_023)return output
  }
  return null
}
