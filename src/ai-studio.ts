import { Buffer } from 'node:buffer'

export type AiProvider = { base: string; model: string; key: string }
export type AiRequest = { title: string; description: string; frames: number; frameMs: number }

const validModel = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/

export function readAiConnection(base: unknown, key: unknown): Omit<AiProvider, 'model'> {
  const raw = typeof base === 'string' ? base.trim() : ''
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('请输入有效的 HTTPS 服务地址。') }
  if (raw.length > 350 || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      /\/(?:images\/edits|models)\/?$/.test(url.pathname)) throw new Error('请输入 HTTPS API Base URL，例如 https://api.openai.com/v1。')
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(key)) throw new Error('请输入有效的 API Key。')
  return { base: url.href.replace(/\/+$/, ''), key }
}

export function readAiProvider(input: unknown, key: unknown): AiProvider {
  const v = input as Partial<AiProvider> | null
  const connection = readAiConnection(v?.base, key)
  const model = typeof v?.model === 'string' ? v.model.trim() : ''
  if (!validModel.test(model)) throw new Error('请输入有效的图片模型名称。')
  return { ...connection, model }
}

export async function listAiModels(connection: Omit<AiProvider,'model'>, signal: AbortSignal, run = fetch,
  logResponse?: (details: {status: number; contentType: string; bodyPreview: string}) => void): Promise<string[]> {
  try {
    const response = await run(connection.base + '/models', {
      method: 'GET', headers: { Authorization: 'Bearer ' + connection.key },
      signal, redirect: 'manual', cache: 'no-store',
    })
    let payload: string | undefined
    if (logResponse) {
      try { payload = await readProviderText(response, 1024 * 1024, '模型列表') }
      catch (error) {
        if (response.ok) throw error
      }
      const redact = (value: string) => value.split(connection.key).join('[已隐藏]')
        .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer [已隐藏]')
        .replace(/\bsk-[a-z0-9_-]{8,}/gi, '[已隐藏]')
        .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
      logResponse({status:response.status,
        contentType:redact(response.headers.get('content-type') ?? '(无)').slice(0,120),
        bodyPreview:redact(payload ?? '(正文过大或无法读取)').slice(0,800)})
    }
    if (!response.ok) {
      if (!logResponse) await response.body?.cancel()
      if (response.status >= 300 && response.status < 400)
        throw new ProviderError('模型列表接口发生跳转（HTTP '+response.status+'）。为保护 Key，没有跟随跳转；请填写服务商提供的最终 API 地址。')
      if (response.status === 401) throw new ProviderError('鉴权失败（401），请核对 API Key。')
      if (response.status === 403) throw new ProviderError('服务拒绝访问（403），请核对令牌分组和权限。')
      if (response.status === 404) throw new ProviderError('找不到模型列表接口（404）。请核对 Base URL，或手动添加模型。')
      if (response.status === 429) throw new ProviderError('请求过于频繁，请稍后重试。')
      throw new ProviderError('模型列表接口返回 HTTP '+response.status+'。可以手动填写模型名称。')
    }
    const json = JSON.parse(payload ?? await readProviderText(response, 1024 * 1024, '模型列表'))
    if (!Array.isArray(json?.data)) throw new ProviderError('服务未返回兼容的模型列表，可以手动填写模型名称。')
    const models = new Set<string>()
    for (const entry of json.data) {
      const id = entry?.id
      if (typeof id !== 'string' || !validModel.test(id) || id === connection.key ||
          (connection.key.length >= 8 && id.includes(connection.key))) continue
      models.add(id)
    }
    return Array.from(models).sort((a,b) => a.localeCompare(b, 'en'))
  } catch (error) {
    if (signal.aborted) throw new Error('获取模型超时或已取消，可重试或手动添加。')
    if (error instanceof ProviderError) throw new Error(error.message)
    if (error instanceof SyntaxError) throw new Error('模型列表接口返回的不是 JSON，可能填了网页地址而不是 API 地址。')
    const code = (error as {cause?: {code?: unknown}} | null)?.cause?.code
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new Error('无法解析服务域名，请检查 API 地址或 DNS。')
    if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') throw new Error('连接模型服务超时，请检查网络或代理。')
    if (typeof code === 'string' && /^(ERR_TLS_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|DEPTH_ZERO_SELF_SIGNED_|SELF_SIGNED_CERT_)/.test(code))
      throw new Error('未能验证模型服务的 HTTPS 证书，请检查地址或网络代理。')
    throw new Error('未收到模型列表，请检查 API 地址和网络，或手动添加。')
  }
}

export function readAiRequest(input: unknown): AiRequest {
  const v = input as Partial<AiRequest> | null
  const title = typeof v?.title === 'string' ? v.title.trim() : ''
  const description = typeof v?.description === 'string' ? v.description.trim() : ''
  const frames = v?.frames, frameMs = v?.frameMs
  if (!title || title.length > 24 || /[\u0000-\u001f\u007f]/.test(title)) throw new Error('请输入 1–24 个字符的动作名称。')
  if (!description || description.length > 500) throw new Error('请输入 1–500 个字符的动作描述。')
  if (typeof frames !== 'number' || ![6,8,10].includes(frames)) throw new Error('只支持 6、8 或 10 帧。')
  if (typeof frameMs !== 'number' || !Number.isInteger(frameMs) || frameMs < 40 || frameMs > 1000) throw new Error('帧间隔须为 40–1000 毫秒。')
  return { title, description, frames, frameMs }
}

// Adapted from the single-action Skill; contact-sheet layout is specific to this app.
function layout(frames: number, standardRole = false) {
  if (standardRole) return frames <= 4 ? {cols:2,rows:2} : {cols:3,rows:frames===8?3:2}
  return { cols: frames / 2, rows: 2 }
}
export function buildActionPrompt(job: AiRequest, reference: Buffer, standardRole = false): string {
  const {cols, rows} = layout(job.frames, standardRole)
  const sourceSize = reference.length >= 24 && reference.toString('ascii',12,16)==='IHDR'
    ? {width:reference.readUInt32BE(16),height:reference.readUInt32BE(20)} : undefined
  const standard = sourceSize?.width === 192 && sourceSize.height === 208
  const framing = sourceSize
    ? 'Match the framing of the full ' + sourceSize.width + ' × ' + sourceSize.height +
      ' reference canvas in each output cell. Read spatial constraints proportionally within the larger grid cell.'
    : 'Match framing from the original full reference canvas in each output cell.'
  const unused = cols * rows - job.frames
  return [
    'Edit the supplied character PNG into an animation sprite sheet. The attached idle image is the exact visual master, not a loose style reference. Animate that same character; do not redesign or reinterpret it.',
    'IDENTITY LOCK (highest priority, every frame): Preserve the character silhouette and head-to-body ratio, face shape, eyes, nose, glasses or other signature features, hair shape, outfit cut, textures, materials, outline and rendering style. Keep the same camera, character scale, perspective and facing. Preserve asymmetrical details on their original side; never mirror a character merely to fill a pose. Preserve the appearance of any part that is not moving, as closely as possible to the source pixels.',
    'COLOR LOCK (every frame): Sample and match the reference colors separately for skin or fur, hair, face details, each garment and accessories. Preserve hue, saturation, brightness, highlight and shadow contrast and the original lighting and white balance. No palette substitution, color cast, relighting, filters or style changes. A white shirt in the source must stay the same white, not turn gray, cream or yellow.',
    'ACTION: Change pose and expression only as needed for the requested movement. Action-related props, effects, speech bubbles and brief lettering are allowed; treat them as separate elements. They must not recolor, replace, reshape, cover the defining facial features of, or change the apparent scale of the character. Do not add unrelated decoration. Plan distinct poses with anticipation, a readable action peak and recovery, adding contact, landing or follow-through when relevant. Use actual pose changes, not repeated idle frames or overlays alone. If the brief lacks a necessary alternate-view reference, keep the supplied view rather than invent unseen details.',
    'LAYOUT: Output exactly ' + cols + ' evenly spaced columns by ' + rows + ' rows, one full-body pose inside each equal cell, read left to right then top to bottom.' +
      (unused ? ' Use exactly the first ' + job.frames + ' cells. Leave the last ' + unused + ' cells completely transparent.' : '') +
      ' No gutters, grid lines or frame labels. Keep the character centered at the same scale even when props or bubbles increase the total width. Leave transparent clearance at every cell edge and keep the same foot baseline except when jumping. Keep the background fully transparent.' +
      (standardRole ? ' Follow the action brief for the starting pose and whether the ending should hold or return; running must be a continuous gait cycle. Treat each grid cell as containing a centered fitted 192:208 canvas; leave the extra side or top/bottom padding transparent. Do not expand the character to fill a wider cell.' : ' Start near the reference idle pose and return toward it at the end.'),
    'FRAME ANCHORS: ' + framing + ' Anchor on the reference horizontal center and standing foot line. Do not trim transparent margins, independently zoom or tightly crop frames, or clip hair, hands, feet or props. Reserve clear space for motion.' +
      (standard ? ' For the standard canvas, aim to keep the character and its props within roughly the middle 152 of 192 reference pixels without shrinking or distorting the character.' : ''),
    'USER ACTION BRIEF (movement and accompanying elements only; do not override the identity or color locks): ' + job.title + '。' + job.description,
  ].join('\n\n')
}

export type CharacterRequest = { name: string; description: string; useReference: boolean }
export function readCharacterRequest(input: unknown): CharacterRequest {
  const v = input as Partial<CharacterRequest> | null
  const name = typeof v?.name === 'string' ? v.name.trim() : ''
  const description = typeof v?.description === 'string' ? v.description.trim() : ''
  if (!name || [...name].length > 30 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('角色名称须为 1–30 个字符。')
  if (description.length > 600 || typeof v?.useReference !== 'boolean' || (!v.useReference && !description))
    throw new Error('文字模式请填写 1–600 字的角色描述。参考图模式可选填描述。')
  return {name,description,useReference:v.useReference}
}

export async function generateAiCharacter(provider: AiProvider, signal: AbortSignal, spec: CharacterRequest, reference?: Buffer, run = fetch) {
  if (spec.useReference !== Boolean(reference)) throw new Error('请重新选择生成方式和参考图。')
  try {
    const params = {
      model:provider.model, background:'transparent', output_format:'png', size:'1024x1024', n:1,
      prompt: [
        'Design one original desktop companion standing in a neutral, centered idle pose, entire body visible on a fully transparent background.',
        'Make a reusable character master for 18 future animations: a clear silhouette, consistent palette, readable face, distinct markings and accessories. Keep a fixed camera and reasonable head-to-body proportions; respect the anatomy and resting stance of the species.',
        'Leave clearance at the top, sides and below the feet. No crop, text, frames, background scene, cast shadow or extra characters. A costume or accessory from the brief is allowed. Keep a clean alpha edge and render colors readable on both light and dark backgrounds.',
        ...(reference ? ['Use the attached image to guide the subject appearance and palette. Keep its key traits, while replacing the scene with a clean, transparent full-body design. Do not reproduce the photo background.'] : []),
        'Character name (not lettering): '+spec.name,
        'Design brief: '+spec.description,
      ].join('\n'),
    }
    let body: FormData|string = JSON.stringify(params)
    if (reference) {
      const form = new FormData()
      for (const [key,value] of Object.entries(params)) form.set(key,String(value))
      form.append('image[]',new Blob([Uint8Array.from(reference)],{type:'image/png'}),'reference.png')
      body = form
    }
    const response = await run(provider.base + (reference ? '/images/edits' : '/images/generations'), {
      method:'POST',body,signal,redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+provider.key,...(!reference ? {'Content-Type':'application/json'} : {})},
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status===401 || response.status===403) throw new ProviderError('鉴权失败，请核对 Key 和图片模型权限。')
      if (response.status===429) throw new ProviderError('请求过多或额度不足，请稍后再试。')
      throw new ProviderError('图片服务返回 HTTP '+response.status+'。请确认所选模型支持'+(reference?'参考图编辑':'文生图')+'和透明 PNG。')
    }
    return responsePng(JSON.parse(await readProviderText(response, 20 * 1024 * 1024, '图片响应')),1024,1024)
  } catch (error) {
    if (signal.aborted) throw new Error('已取消或超时。服务方可能已开始处理，不会自动重试。')
    if (error instanceof ProviderError) throw new Error(error.message)
    throw new Error('无法读取图片服务的响应，请核对地址、网络和模型兼容性。')
  }
}

export async function prepareCharacterPng(bytes: Uint8Array, mime: string, isCandidate: boolean, run: (code: string)=>Promise<unknown>, preserveCanvas = false) {
  const code = '('+(async (src: string, candidate: boolean, preserve: boolean) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const w = img.naturalWidth, h = img.naturalHeight
    if (!w || !h || w>4096 || h>4096 || w*h>12*1024*1024) return null
    const canvas = document.createElement('canvas')
    if (candidate) {
      canvas.width=w; canvas.height=h
      const ctx = canvas.getContext('2d',{willReadFrequently:true})!
      ctx.drawImage(img,0,0)
      const rgba=ctx.getImageData(0,0,w,h).data
      let left=w, top=h, right=-1, bottom=-1, clear=0, visible=0
      for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
        const alpha=rgba[(y*w+x)*4+3]
        if (alpha===0) clear++
        if (alpha>24) {
          visible++; left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y)
        }
      }
      if (clear<w*h*.12 || visible<w*h*.015 || left<2 || top<2 || right>w-3 || bottom>h-3) return null
      if (preserve) return w===192 && h===208 ? canvas.toDataURL('image/png') : null
      const bw=right-left+1,bh=bottom-top+1, scale=Math.min(152/bw,186/bh)
      canvas.width=192; canvas.height=208
      ctx.imageSmoothingQuality='high'
      ctx.drawImage(img,left,top,bw,bh,(192-bw*scale)/2,193-bh*scale,bw*scale,bh*scale)
    } else {
      const scale=Math.min(1,768/w,768/h)
      canvas.width=Math.max(1,Math.round(w*scale)); canvas.height=Math.max(1,Math.round(h*scale))
      const ctx=canvas.getContext('2d')!
      ctx.imageSmoothingQuality='high'
      ctx.drawImage(img,0,0,canvas.width,canvas.height)
    }
    return canvas.toDataURL('image/png')
  }).toString()+')('+JSON.stringify('data:'+mime+';base64,'+Buffer.from(bytes).toString('base64'))+','+isCandidate+','+preserveCanvas+')'
  let result: unknown
  try { result = await run(code) } catch { /* untrusted image could not be decoded */ }
  if (typeof result!=='string' || !result.startsWith('data:image/png;base64,') || result.length > 5*1024*1024)
    throw new Error(preserveCanvas ? '请选择 192×208 且角色完整的透明 PNG 定稿。' : isCandidate ? '候选缺少透明背景、角色不完整或贴近画布边缘，未保留。' : '无法读取参考图，请选择不超过 3 MB 且边长不超过 4096 像素的 PNG、JPG 或 WebP。')
  return Buffer.from(result.slice('data:image/png;base64,'.length),'base64')
}

export async function callImageProvider(provider: AiProvider, signal: AbortSignal, image?: Buffer, job?: AiRequest, run = fetch, standardRole = false) {
  try {
    let body: FormData | undefined
    if (image && job) {
      body = new FormData()
      for (const [key, value] of Object.entries({
        model: provider.model, background:'transparent', output_format:'png', size:standardRole?'1024x1024':'1536x1024', n:'1',
        prompt: buildActionPrompt(job, image, standardRole),
      })) body.set(key, value)
      body.append('image[]', new Blob([Uint8Array.from(image)], { type:'image/png' }), 'reference.png')
    }
    const path = body ? '/images/edits' : '/models/' + encodeURIComponent(provider.model)
    const response = await run(provider.base + path, { method:body?'POST':'GET', body,
      headers:{ Authorization:'Bearer '+provider.key }, signal, redirect:'error', cache:'no-store' })
    if (!response.ok) {
      throw new ProviderError(await actionProviderError(response,provider.key))
    }
    const json = JSON.parse(await readProviderText(response, body ? 20 * 1024 * 1024 : 64 * 1024, '图片响应'))
    if (!body) {
      if (json?.id !== provider.model) throw new ProviderError('模型查询没有确认所选模型，请核对模型名与接口。')
      return
    }
    return responsePng(json,standardRole?1024:1536,1024)
  } catch (error) {
    if (signal.aborted) throw new Error('请求已取消或超时。服务方可能已开始处理，本应用不会自动重试。')
    if (error instanceof ProviderError) throw new Error(error.message)
    throw new Error('无法读取图片服务的响应，请核对地址、兼容性和网络。')
  }
}
class ProviderError extends Error {}

async function actionProviderError(response: Response, secret: string) {
  if (response.status !== 400 && response.status !== 422) {
    await response.body?.cancel().catch(()=>{})
    if ([401,403].includes(response.status)) return '鉴权失败，请检查 Key 或模型权限。'
    if (response.status===429) return '服务请求过多或额度不足，请稍后再试。'
    return '图片服务返回 HTTP '+response.status+'，请检查模型及图片编辑兼容性。'
  }
  const prefix='图片编辑请求被拒绝（HTTP '+response.status+'）'
  let error: {message?:unknown;param?:unknown;code?:unknown} | undefined
  try {
    if (!/\bjson\b/i.test(response.headers.get('content-type')||'')) {
      await response.body?.cancel().catch(()=>{})
    } else {
      const payload=JSON.parse(await readProviderText(response,16*1024,'错误响应'))
      error=typeof payload?.error==='string'?{message:payload.error}:payload?.error??payload
    }
  } catch { /* Do not display arbitrary gateway HTML or oversized errors. */ }
  const param=typeof error?.param==='string' && /^(size|background|output_format|model|image(?:\[\])?|n|prompt)$/.test(error.param)?error.param:''
  const message=typeof error?.message==='string' ? error.message.slice(0,2000) : ''
  const clean=(secret?message.split(secret).join('[已隐藏]'):message)
    .replace(/https?:\/\/[^\s"'<>]+/gi,'[已隐藏的链接]')
    .replace(/Bearer\s+[^\s"'<>]+/gi,'Bearer [已隐藏]')
    .replace(/(?:sk[-_]|AIza|gh[pousr]_)[A-Za-z0-9_-]{8,}/g,'[已隐藏的密钥]')
    .replace(/[A-Za-z0-9_+/-]{45,}={0,2}/g,'[已隐藏的长字符串]')
    .replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,155)
  return prefix+(param?'，参数：'+param:'')+(clean?'。服务端说明：'+clean:'。服务端未提供可读的原因，请检查该模型是否支持参考图编辑和透明 PNG。')
}

function responsePng(json: {data?: {b64_json?: unknown}[]}, width: number, height: number) {
  const encoded = json?.data?.[0]?.b64_json
  if (typeof encoded !== 'string' || encoded.length > 19 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw new ProviderError('未收到内嵌 PNG；首版不下载服务返回的图片链接。')
  const png = Buffer.from(encoded,'base64')
  if (png.length < 33 || !png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
      png.toString('ascii',12,16) !== 'IHDR' || png.readUInt32BE(16)!==width || png.readUInt32BE(20)!==height)
    throw new ProviderError('模型没有返回 '+width+' × '+height+' 的 PNG，请换支持该规格的模型。')
  return png
}


async function readProviderText(response: Response, limit: number, label: string) {
  const reader = response.body?.getReader()
  if (!reader) throw new ProviderError(label + '没有返回内容。')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) throw new ProviderError(label + '过大。')
      chunks.push(part.value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  return Buffer.concat(chunks).toString('utf8')
}

/** Inject a sandboxed, network-disabled browser for image decoding and WebP encoding. */
export async function packAiSheet(png: Buffer, width: number, height: number, frames: number,
  run: (code: string) => Promise<unknown>, standardRole = false) {
  if (!(standardRole ? [3,4,5,6,8] : [6,8,10]).includes(frames) || ![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=512))
    throw new Error('角色帧规格无效。')
  const {cols,rows} = layout(frames,standardRole)
  const code = '(' + (async (b64: string, w: number, h: number, count: number, cols: number, rows: number, strict: boolean) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + b64
    await image.decode()
    const source = document.createElement('canvas')
    source.width = image.naturalWidth; source.height = image.naturalHeight
    const ctx = source.getContext('2d',{willReadFrequently:true})!
    ctx.drawImage(image,0,0)
    const result = document.createElement('canvas')
    result.width = w * count; result.height = h
    const out = result.getContext('2d')!
    out.imageSmoothingQuality = 'high'
    const cells: { x:number; y:number; cw:number; ch:number; scale:number }[] = []
    let fit = 1
    for(let i=0;i<count;i++){
      const col = i % cols, row = Math.floor(i/cols)
      const x = Math.floor(col*source.width/cols), y = Math.floor(row*source.height/rows)
      const cw = Math.floor((col+1)*source.width/cols)-x, ch = Math.floor((row+1)*source.height/rows)-y
      const rgba = ctx.getImageData(x,y,cw,ch).data
      const lineX = strict ? new Uint16Array(cw) : undefined
      const lineY = strict ? new Uint16Array(ch) : undefined
      let clear=0, visible=0, edgeL=0, edgeR=0, edgeT=0, edgeB=0
      for(let a=3;a<rgba.length;a+=4){
        if(rgba[a] <= (strict?8:0)) clear++
        else if(rgba[a]>32){
          visible++
          if(lineX && lineY){
            const pixel=(a-3)/4, px=pixel%cw, py=Math.floor(pixel/cw)
            lineX[px]++; lineY[py]++
            if(px===0)edgeL++; if(px===cw-1)edgeR++
            if(py===0)edgeT++; if(py===ch-1)edgeB++
          }
        }
      }
      if(visible<cw*ch*.003) return { invalid:i+1, reason:'empty' }
      if(clear<cw*ch*.05) return { invalid:i+1, reason:'opaque' }
      const scale = strict ? Math.max(w/cw,h/ch) : Math.min(w/cw,h/ch)
      if(lineX && lineY){
        // Check the model's real grid border, not the edge of an artificial center crop.
        if (Math.max(edgeL,edgeR)>Math.max(12,ch*.065) || Math.max(edgeT,edgeB)>Math.max(12,cw*.065))
          return { invalid:i+1, reason:'clipped' }
        // Ignore isolated edge specks. Keep one common correction for the entire action
        // so individual frames do not zoom, stretch, or jump around their shared center.
        const left=lineX.findIndex(n=>n>=3),top=lineY.findIndex(n=>n>=3)
        let right=cw-1,bottom=ch-1
        while(right>=0&&lineX[right]<3)right--
        while(bottom>=0&&lineY[bottom]<3)bottom--
        if(left<0||top<0||right<left||bottom<top) return { invalid:i+1, reason:'empty' }
        const reachX=Math.max(cw/2-left,right+1-cw/2)*scale
        const reachY=Math.max(ch/2-top,bottom+1-ch/2)*scale
        const size=Math.max(reachX/Math.max(1,w/2-3),reachY/Math.max(1,h/2-3),1)
        if(size>1.30) return { invalid:i+1, reason:'layout' }
        fit=Math.max(fit,size)
      }
      cells.push({x,y,cw,ch,scale})
    }
    for(const [i,{x,y,cw,ch,scale}] of cells.entries()){
      const dw=cw*scale/fit,dh=ch*scale/fit
      if(strict) {
        out.save()
        out.beginPath()
        out.rect(i*w,0,w,h)
        out.clip()
      }
      out.drawImage(source,x,y,cw,ch,i*w+(w-dw)/2,(h-dh)/2,dw,dh)
      if(strict)out.restore()
    }
    return result.toDataURL('image/webp',1)
  }).toString() + ')(' + [JSON.stringify(png.toString('base64')),width,height,frames,cols,rows,standardRole].join(',') + ')'
  const out = await run(code)
  if (out && typeof out === 'object' && 'invalid' in out && typeof out.invalid === 'number') {
    const reason = 'reason' in out ? out.reason : undefined
    const message = reason==='empty' ? '没有检测到角色' : reason==='opaque' ? '没有透明背景' :
      reason==='clipped' ? '角色碰到原图分格边界，可能被截断' : reason==='layout' ? '角色偏离分格中心太多，调整后会明显缩小' : '不符合图集规范'
    throw new Error('第 '+out.invalid+' 帧'+message+'，请只重做这个动作。')
  }
  if (typeof out !== 'string' || !out.startsWith('data:image/webp;base64,') || out.length > 12*1024*1024)
    throw new Error('无法整理为透明 WebP。')
  return Buffer.from(out.slice('data:image/webp;base64,'.length),'base64')
}

