import { randomUUID } from 'node:crypto'
import { readWebpDimensions } from './role-library'
import { parseRole, ROLE_MOTIONS, type RoleMotion } from './roles'
import type { AiRequest } from './ai-studio'

export const ROLE_FRAME_WIDTH = 192
export const ROLE_FRAME_HEIGHT = 208
const MAX_ROW = 8 * 1024 * 1024
const MAX_ROLE = 16 * 1024 * 1024
const descriptions: Record<string, [string, string]> = {
  idle: ['待机眨眼', '保持原图站姿和脚底不动，先睁眼，缓慢眨一次，回到自然睁眼。只有轻微呼吸和眼皮变化，不跳跃。'],
  runRight: ['向右跑', '向画面右方原地循环跑。交替双脚着地、支撑、腾空、换步，手脚自然对摆。不要整张图平移或镜像。'],
  runLeft: ['向左跑', '向画面左方原地循环跑，左右腿交替接触、腾空、落地；不是右跑的镜像贴图。保持不对称配饰始终在身体原来一侧。'],
  wave: ['打招呼', '第 1 格自然待机，第 2 格举手往一侧挥，第 3 格举同一只手往另一侧挥。第 2、3 格要适合交替循环。'],
  jump: ['跳跃', '站立、屈身蓄力、腾空最高点、落地缓冲、恢复站立。只有跳跃阶段改变脚底高度。'],
  think: ['思考', '自然站立、略抬眼、手靠近下巴、思考停顿、手放下、回到站立。'],
  lookAround: ['探头看看', '自然站立，偏头向一边探看，再向另一边看看，最后回到正中。'],
  typing: ['打字', '第 1 格准备，第 2、3 格两只手交替敲小键盘，第 4 格短暂停手。身体基本不动，键盘保持同一位置。'],
  lunch: ['吃饭', '拿起小碗和餐具，夹食物、送到嘴边、轻轻咀嚼，再放下餐具。'],
  'end-of-day': ['下班', '从站立到舒展，拿起小包，举手作告别，第 4、5 格手左右摆，最后轻松站好。'],
  water: ['喝水', '看向小水杯、抬手拿杯、举杯、杯口靠近嘴、喝水、放下杯子、恢复站立。'],
  stretch: ['伸展', '站稳，双臂上举伸直，左右轻拉，缓慢放下双手。不要拉长身体比例。'],
  'look-away': ['休息眼睛', '向远处抬眼，放松肩膀，缓慢闭眼，再睁眼回到自然站姿，不添加道具。'],
  missYou: ['想你', '第 1 格自然站立，第 2 格手放胸口，第 3 格身体轻向前倾、温柔地表达想念，可加小气泡。'],
  loveYou: ['比爱心', '第 1 格自然站立，第 2 格手移到胸前，第 3 格双手明确组成爱心，手部姿势而不是只加一个图标。'],
  hug: ['抱抱', '第 1 格自然站立，第 2 格双臂打开迎接，第 3 格双臂自然向内作拥抱动作。'],
  cheer: ['欢呼', '第 1 格自然站立，第 2 格屈肘握拳，第 3 格双手上举庆祝，可加一点小星星。'],
  shy: ['害羞', '第 1 格自然站立，第 2 格微微缩肩移开眼神，第 3 格害羞低头、捂脸或脸颊微红，不改变角色整体肤色。'],
}

type MotionSpec = { key: string; label: string; motion: RoleMotion; job: AiRequest }
type RecordState = { bytes?: Buffer; status: 'pending' | 'running' | 'done' | 'failed'; error?: string }
export function readRoleBatchSpecs(input: unknown): MotionSpec[] {
  const role = parseRole(input, true)
  if (role.cellWidth !== ROLE_FRAME_WIDTH || role.cellHeight !== ROLE_FRAME_HEIGHT) throw new Error('标准角色帧尺寸不可用。')
  return ROLE_MOTIONS.map(key => {
    const motion = role.motions?.[key]
    const [label, description] = descriptions[key]
    if (!motion || motion.effectFrames) throw new Error('缺少标准动作：' + label)
    const frames = Math.max(...motion.frames) + 1
    if (![3,4,5,6,8].includes(frames) || new Set(motion.frames).size !== frames) throw new Error('标准动作帧序无效：' + label)
    return { key, label, motion, job: { title: label, description, frames,
      frameMs: typeof motion.delayMs === 'number' ? motion.delayMs : motion.delayMs[0] } }
  })
}

export class AiRoleBatch {
  readonly id = randomUUID()
  readonly roleId = 'ai-' + randomUUID()
  readonly records = new Map<string,RecordState>()
  imported = false
  constructor(readonly candidateId: string, readonly name: string, readonly reference: Buffer, readonly specs: MotionSpec[]) {
    for (const {key} of specs) this.records.set(key,{status:'pending'})
  }
  snapshot() {
    return { id:this.id, candidateId:this.candidateId, imported:this.imported, actions:this.specs.map(({key,label}) => {
      const r = this.records.get(key)!
      return {key,label,status:r.status,error:r.error,hasPreview:Boolean(r.bytes)}
    }) }
  }
  remaining() { return this.specs.filter(({key}) => !this.records.get(key)?.bytes).map(({key})=>key) }
  has(key: string) { return this.records.has(key) }
  preview(key: string) {
    const spec = this.specs.find(item => item.key===key)
    const bytes = this.records.get(key)?.bytes
    if (!spec || !bytes) return
    return { width:ROLE_FRAME_WIDTH, height:ROLE_FRAME_HEIGHT, frames:spec.motion.frames, delayMs:spec.motion.delayMs,
      loop:spec.motion.loop, imageUrl:'data:image/webp;base64,'+bytes.toString('base64') }
  }
  async run(keys: string[], signal: AbortSignal, generate: (spec: MotionSpec) => Promise<Buffer>, notify: ()=>void) {
    let stopReason: string | undefined
    for(const key of keys) {
      if(signal.aborted) break
      const spec=this.specs.find(item=>item.key===key)
      if(!spec) throw new Error('不是标准动作。')
      const previous=this.records.get(key)!
      this.records.set(key,{...previous,status:'running',error:undefined})
      notify()
      try {
        const bytes=await generate(spec)
        signal.throwIfAborted()
        const actual=readWebpDimensions(bytes)
        if(actual.width!==spec.job.frames*ROLE_FRAME_WIDTH || actual.height!==ROLE_FRAME_HEIGHT || bytes.length>MAX_ROW)
          throw new Error('生成动作的图集规格不符。')
        const total = [...this.records].reduce((n,[k, record])=>n + (k===key ? 0 : record.bytes?.length ?? 0), bytes.length)
        if(total>MAX_ROLE) throw new Error('角色动作图集超出 16 MiB。')
        this.records.set(key,{status:'done',bytes})
      } catch (error) {
        if(signal.aborted) this.records.set(key,previous)
        else {
          stopReason=error instanceof Error ? error.message.slice(0,250) : '动作生成失败。'
          this.records.set(key,{bytes:previous.bytes,status:previous.bytes?'done':'failed',error:stopReason})
        }
        notify()
        break  // 不继续计费或自动重试；始终保留已经完成的动作。
      }
      notify()
    }
    return { ...this.snapshot(), cancelled:signal.aborted, stopReason }
  }
  async makePackage(run: (code: string)=>Promise<unknown>) {
    if(this.remaining().length) throw new Error('18 个动作生成并校验完成后才能导入。')
    const groups = new Map<string, {row:number; frames:number; b64:string}[]>()
    for(const {key,motion,job} of this.specs){
      const rows=groups.get(motion.sheet) ?? []
      rows.push({row:motion.row,frames:job.frames,b64:this.records.get(key)!.bytes!.toString('base64')})
      groups.set(motion.sheet,rows)
    }
    const parts = new Map<string,Buffer>()
    let size=0
    for(const [name,rows] of groups){
      const code='('+(async (input: {row:number;frames:number;b64:string}[], w:number,h:number)=>{
        const target=document.createElement('canvas')
        target.width=8*w; target.height=(Math.max(...input.map(row=>row.row))+1)*h
        const ctx=target.getContext('2d')!
        for(const row of input){
          const image=new Image()
          image.src='data:image/webp;base64,'+row.b64
          await image.decode()
          if(image.naturalWidth!==row.frames*w || image.naturalHeight!==h) throw new Error('动作图集不匹配。')
          ctx.drawImage(image,0,row.row*h)
        }
        return target.toDataURL('image/webp',1)
      }).toString()+')('+JSON.stringify(rows)+','+ROLE_FRAME_WIDTH+','+ROLE_FRAME_HEIGHT+')'
      const result=await run(code)
      const prefix='data:image/webp;base64,'
      if(typeof result!=='string'||!result.startsWith(prefix)||result.length>12*1024*1024) throw new Error('角色图集合成失败。')
      const bytes=Buffer.from(result.slice(prefix.length),'base64')
      const dims=readWebpDimensions(bytes)
      if(dims.width!==8*ROLE_FRAME_WIDTH || dims.height!==(Math.max(...rows.map(r=>r.row))+1)*ROLE_FRAME_HEIGHT) throw new Error('角色图集尺寸不符。')
      size+=bytes.length
      if(bytes.length>MAX_ROW || size>MAX_ROLE) throw new Error('角色包图集超过大小限制。')
      parts.set(name,bytes)
    }
    const manifest=parseRole({id:this.roleId, displayName:this.name,cellWidth:ROLE_FRAME_WIDTH,cellHeight:ROLE_FRAME_HEIGHT,
      motions:Object.fromEntries(this.specs.map(({key,motion})=>[key,motion]))},true)
    return {manifest,parts}
  }
}
