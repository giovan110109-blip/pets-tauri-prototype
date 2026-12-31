'use strict'

function createActionPreview(ui, api) {
  const context = ui.preview.getContext('2d')
  let current, previewHandle
  async function decode(url) {
    const image = new Image()
    image.src = url
    try { await image.decode() } catch { throw new Error('图集无法解码，请检查素材') }
    return image
  }
  const timing = (value, frames) => Array.isArray(value) ? value : frames.map(() => value)
  async function builtInPreview(item, role) {
    const m = item.motion
    const width = role.cellWidth || 192, height = role.cellHeight || 208
    const url = role.motions
      ? (await api.motionAsset(role.id, item.id)) || '../assets/roles/' + role.id + '/' + m.sheet
      : '../assets/' + m.sheet
    const image = await decode(url)
    if ((m.row+1)*height > image.naturalHeight || m.frames.some((column) => (column+1)*width > image.naturalWidth)) throw new Error('动作帧超出图集')
    const effects = m.effectFrames && role.effects ? await decode('../assets/roles/' + role.id + '/effects.svg').catch(() => undefined) : undefined
    return { name: item.name, width, height, image, row: m.row, frames: m.frames, delays: timing(m.delayMs,m.frames), effects, effectFrames: m.effectFrames, offsets: m.offsets }
  }
  async function straightPreview(sheet,name) {
    const image = await decode(sheet.imageUrl)
    if (image.naturalWidth !== sheet.frameWidth * sheet.frameCount || image.naturalHeight !== sheet.frameHeight) throw new Error('图集尺寸与动作帧数不一致')
    const frames = Array.from({length:sheet.frameCount}, (_,i) => i)
    return { name, width: sheet.frameWidth, height: sheet.frameHeight, image, row:0, frames, delays:timing(sheet.frameMs,frames) }
  }
  function display(preview, autoplay = true) {
    cancelAnimationFrame(previewHandle)
    current = preview
    const { name,width,height,image,row,frames,delays,effects,effectFrames } = preview
    ui.stage.hidden = ui.replay.hidden = ui['preview-label'].hidden = false
    ui['preview-label'].textContent = name
    ui.placeholder.hidden = true
    ui.preview.width = width
    ui.preview.height = height
    const draw = (i) => {
      const [dx,dy] = preview.offsets?.[frames[i]] ?? [0,0]
      context.clearRect(0,0,width,height)
      context.drawImage(image,frames[i]*width,row*height,width,height,dx,dy,width,height)
      if (effects && effectFrames[i] >= 0 && (effectFrames[i]+1)*width <= effects.naturalWidth)
        context.drawImage(effects,effectFrames[i]*width,0,width,height,dx,dy,width,height)
    }
    draw(0)
    if (!autoplay || frames.length < 2) return
    let deadline = performance.now() + delays[0], index = 0
    const tick = (now) => {
      const previous = index
      while (now >= deadline && index < frames.length-1) deadline += delays[++index]
      if (index !== previous) draw(index)
      if (index < frames.length-1) previewHandle = requestAnimationFrame(tick)
    }
    previewHandle = requestAnimationFrame(tick)
  }
  function clear() {
    cancelAnimationFrame(previewHandle)
    current = undefined
    ui.stage.hidden = ui.replay.hidden = ui['preview-label'].hidden = true
    ui.placeholder.hidden = false
  }
  function replay(frameMs) {
    if (current) display(frameMs === undefined ? current : {...current,delays:timing(frameMs,current.frames)})
  }
  function rename(name, frameMs) {
    if (current) display({...current,name,delays:timing(frameMs,current.frames)},false)
  }
  return { decode, builtInPreview, straightPreview, display, clear, replay, rename }
}
