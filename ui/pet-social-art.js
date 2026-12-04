'use strict'

// Layout and local sprite snapshots are versioned together; keep v1 for old cards.
globalThis.petSocialArt = (() => {
  const roles = Object.freeze({ 'chibi-glasses': '阿强', jingjing: '婧婧', xingjiuqi: '醒酒器' })
  const poses = Object.freeze({ idle: '待机', cheer: '开心', loveYou: '比心', shy: '害羞' })
  const actionNames = Object.freeze({ ...poses, runRight: '向右跑', runLeft: '向左跑', wave: '挥手',
    jump: '跳一跳', think: '思考', lookAround: '四处看看', typing: '打字', lunch: '吃饭',
    'end-of-day': '下班', water: '喝水', stretch: '伸展', 'look-away': '休息眼睛', missYou: '想你', hug: '拥抱' })
  function legacyPose(pose) {
    const data = globalThis.petMotionData
    const [sheet, motion] = pose === 'typing' ? ['typing-sprites.webp', data.typingMotion]
      : [['reminder-sprites.webp', data.reminderMotions[pose]], ['reaction-sprites.webp', data.reactionMotions[pose]],
        ['spritesheet.webp', data.motions[pose]]].find(([, entry]) => entry) || []
    if (!motion) throw new Error('角色没有这个动作')
    return { sheet: '../assets/' + sheet, width: 192, height: 208, row: motion.row,
      column: motion.frames[pose === 'idle' ? 0 : Math.floor(motion.frames.length / 2)] }
  }
  const hasRole = (id) => Object.hasOwn(roles, id)
  const hasPose = (pose) => Object.hasOwn(poses, pose)
  const source = (role, pose) => hasRole(role) && hasPose(pose)
    ? '../assets/social-v1/' + role + '-' + pose + '.png' : ''
  const images = new Map()
  function load(url) {
    if (!url) return Promise.reject(new Error('素材版本暂不可用'))
    if (url.startsWith('data:')) return decode(url)
    if (!images.has(url)) {
      images.set(url, decode(url).catch((err) => { images.delete(url); throw err }))
    }
    return images.get(url)
  }
  function decode(url) {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('角色素材暂不可用'))
      img.src = url
    })
  }
  async function capture({ sheet, width, height, row, column, effect, roleId }) {
    const img = await load(sheet)
    if ((column + 1) * width > img.naturalWidth || (row + 1) * height > img.naturalHeight) {
      throw new Error('角色素材超出图集范围')
    }
    const cell = document.createElement('canvas')
    cell.width = width
    cell.height = height
    const ctx = cell.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(img, column * width, row * height, width, height, 0, 0, width, height)
    if (Number.isInteger(effect) && effect >= 0 && hasRole(roleId)) {
      const overlay = await load('../assets/roles/' + roleId + '/effects.svg')
      ctx.drawImage(overlay, effect * width, 0, width, height, 0, 0, width, height)
    }
    const { data } = ctx.getImageData(0, 0, width, height)
    let left = width, top = height, right = -1, bottom = -1
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue
      left = Math.min(x, left); right = Math.max(x, right)
      top = Math.min(y, top); bottom = Math.max(y, bottom)
    }
    if (right < left) throw new Error('这个表情没有可见画面，请换一个表情')
    const w = right - left + 1, h = bottom - top + 1
    const scale = Math.min(176 / w, 200 / h)
    const frame = document.createElement('canvas')
    frame.width = 192
    frame.height = 208
    frame.getContext('2d').drawImage(cell, left, top, w, h, (192 - w * scale) / 2, 203 - h * scale, w * scale, h * scale)
    return frame.toDataURL('image/png')
  }
  function flower(ctx, x, y, size) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(size / 40, size / 40)
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#3f7659'
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.quadraticCurveTo(5, 9, 1, 21)
    ctx.stroke()
    ctx.fillStyle = '#6ca77b'
    ctx.beginPath()
    ctx.ellipse(8, 10, 7, 3, -0.5, 0, Math.PI * 2)
    ctx.fill()
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5 - Math.PI / 2
      ctx.beginPath()
      ctx.fillStyle = i % 2 ? '#f69a9b' : '#eb767e'
      ctx.arc(Math.cos(a) * 8, Math.sin(a) * 8, 6, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.fillStyle = '#ffd389'
    ctx.beginPath()
    ctx.arc(0, 0, 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  function dateLabel(value) {
    const t = new Date(value)
    if (!value || !Number.isFinite(t.getTime())) throw new Error('合照时间暂不可用')
    const d = new Date(t.getTime() + 8 * 3600000)
    return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join('.')
  }
  const base = Object.freeze({
    'chibi-glasses': { idle: 203, cheer: 205, loveYou: 205, shy: 205 },
    jingjing: { idle: 202, cheer: 199, loveYou: 199, shy: 199 },
    xingjiuqi: { idle: 203, cheer: 189, loveYou: 203, shy: 203 },
  })
  // A tiny vector alphabet avoids platform font substitution in the saved card.
  const stencils = {
    T: [31, 4, 4, 4, 4, 4, 4], O: [14, 17, 17, 17, 17, 17, 14],
    G: [14, 17, 16, 23, 17, 17, 14], E: [31, 16, 16, 30, 16, 16, 31],
    H: [17, 17, 17, 31, 17, 17, 17], R: [30, 17, 17, 30, 20, 18, 17],
    0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14],
    2: [14, 17, 1, 2, 4, 8, 31], 3: [30, 1, 1, 14, 1, 1, 30],
    4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 16, 30, 1, 1, 30],
    6: [14, 16, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8],
    8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 1, 14],
    '.': [0, 0, 0, 0, 0, 0, 4],
  }
  function lettering(ctx, value, x, y, size, spacing) {
    for (const [i, letter] of [...value].entries()) {
      stencils[letter]?.forEach((line, row) => {
        for (let j = 0; j < 5; j++) {
          if (line & (1 << (4 - j))) ctx.fillRect(x + i * spacing + j * size, y + row * size, size, size)
        }
      })
    }
  }
  async function compose(canvas, record, preview = false) {
    if (![1, 2].includes(record.layoutVersion)) throw new Error('当前版本不支持这张合照')
    const date = dateLabel(record.finishedAt)
    const asset = (role, pose, frame) => role === 'local-custom' && record.layoutVersion === 2 &&
      typeof frame === 'string' && frame.startsWith('data:image/webp;base64,') ? frame : source(role, pose)
    const actors = await Promise.all([
      load(asset(record.roleId, record.pose, record.roleFrame)),
      load(asset(record.partnerRoleId, record.partnerPose, record.partnerFrame)),
    ])
    canvas.width = preview ? 384 : 1024
    canvas.height = preview ? 288 : 768
    const ctx = canvas.getContext('2d')
    ctx.scale(canvas.width / 1024, canvas.height / 768)
    ctx.fillStyle = '#fbefe4'; ctx.fillRect(0, 0, 1024, 768)
    ctx.fillStyle = '#fff9f1'; ctx.beginPath(); ctx.roundRect(38, 38, 948, 692, 50); ctx.fill()
    ctx.strokeStyle = '#ebc8b4'; ctx.lineWidth = 3; ctx.stroke()
    ctx.fillStyle = '#ad614e'
    lettering(ctx, 'TOGETHER', 406, 104, 4, 27)
    ctx.fillStyle = '#cf9d8a';
    for (const [x, y] of [[187, 186], [821, 191], [512, 212], [222, 346], [800, 304], [500, 368]]) {
      ctx.fillRect(x - 1, y - 8, 2, 16); ctx.fillRect(x - 8, y - 1, 16, 2)
    }
    actors.forEach((img, index) => {
      const x = index ? 697 : 327
      ctx.fillStyle = '#eed8cb'
      ctx.beginPath()
      ctx.ellipse(x, 584, 136, 20, 0, 0, Math.PI * 2); ctx.fill()
      const floor = index ? (base[record.partnerRoleId]?.[record.partnerPose] ?? 203) : (base[record.roleId]?.[record.pose] ?? 203)
      ctx.drawImage(img, x - 192, 584 - floor * 2, 384, 416)
    })
    flower(ctx, 512, 551, 45)
    ctx.fillStyle = '#956851'
    lettering(ctx, date, 756, 649, 2, 16)
    return canvas
  }
  return { roles, poses, actionNames, legacyPose, hasRole, hasPose, source, load, capture, flower, compose }
})()
