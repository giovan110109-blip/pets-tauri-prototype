'use strict'

const icons = {
  close: '<path d="m6 6 8 8m0-8-8 8"/>',
  back: '<path d="m12.5 4.5-5.5 5.5 5.5 5.5"/>',
  next: '<path d="m7.5 4.5 5.5 5.5-5.5 5.5"/>',
  key: '<circle cx="7.5" cy="8" r="3.5"/><path d="m10 10.5 6 6m-3-3 2-2"/>',
  image: '<rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8" r="1"/><path d="m4 14 4-3 3.2 2.5 2.5-4L17 13"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  play: '<path d="m7 4 9 6-9 6z"/>',
  motions: '<path d="m10 2 1.7 5.9L17.5 10l-5.8 1.8L10 18l-1.8-6.2L2.5 10l5.7-2.1Z"/>',
  chat: '<path d="M4 13.5V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H8l-4 2.5v-3ZM7.5 9h5"/>',
  person: '<circle cx="10" cy="6.5" r="2.5"/><path d="M5 16v-1a5 5 0 0 1 10 0v1"/>',
  group: '<circle cx="8" cy="6.5" r="2.3"/><path d="M3.5 15.5v-.7a4.5 4.5 0 0 1 9 0v.7M14 4.5a2.3 2.3 0 0 1 0 4.5m.7 2a4 4 0 0 1 2.3 3.6v.9"/>',
  heart: '<path d="M10 16s-6.5-4-6.5-8a3.5 3.5 0 0 1 6.5-1.8A3.5 3.5 0 0 1 16.5 8c0 4-6.5 8-6.5 8Z"/>',
  bell: '<path d="M6 7.5a4 4 0 0 1 8 0c0 4.5 2 4.5 2 6H4c0-1.5 2-1.5 2-6Zm2.5 8.5a1.5 1.5 0 0 0 3 0"/>',
  search: '<circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4"/>',
  mail: '<path d="M3.5 6h13v9h-13zM4 6.5l6 4.5 6-4.5"/>',
  more: '<circle cx="4" cy="10" r=".9"/><circle cx="10" cy="10" r=".9"/><circle cx="16" cy="10" r=".9"/>',
  download: '<path d="M10 3.5v9m-4-4 4 4 4-4M4 13v3h12v-3"/>',
  copy: '<rect x="7" y="6" width="9" height="11" rx="2"/><path d="M13 3H6a2 2 0 0 0-2 2v8"/>',
  check: '<path d="m4.5 10 3.5 3.5 7.5-7.5"/>',
}
const artRoot = '../../assets'
const mark = `<img src="${artRoot}/icon.png" alt="" width="26" height="26">`
const people = {
  me: { name: 'Giovan', account: 'xiajq', initial: 'G', image: '' },
  onion: { name: '葱姜酱', initial: '葱', image: artRoot + '/icon.png' },
  yong: { name: '勇子', initial: '勇', tone: 'green' },
  lucian: { name: 'lucian', initial: 'L', tone: 'blue' },
  sam: { name: '小满', initial: '满', tone: 'green' },
  rain: { name: '小雨', initial: '雨', tone: 'blue' },
}
const messages = {
  onion: { time: '14:24', unread: 0, entries: [['onion', '忙完记得休息一下。'], ['me', '收到，等我收个尾！'], ['onion', '提醒你喝水啦 💧']] },
  yong: { time: '11:08', unread: 2, entries: [['yong', '午饭一起？']] },
  lucian: { time: '昨天', unread: 0, entries: [['lucian', '新的桌宠动作收到了！']] },
  break: { time: '14:26', unread: 3, entries: [['onion', '有人要休息五分钟吗？'], ['yong', '好，我马上来！'], ['lucian', '等我一下，也算我一个。']] },
  pets: { time: '12:05', unread: 0, entries: [['onion', '今天试了新的挥手动作。']] },
}
const groups = {
  break: { name: '摸鱼小分队', members: ['onion', 'yong', 'lucian', 'sam'], initial: '摸', tone: 'group' },
  pets: { name: '桌宠交流站', members: ['onion', 'yong', 'lucian'], initial: '桌', tone: 'group' },
}
const reminders = [
  { id: 1, name: '喝水', schedule: { mode:'interval', days:'weekdays', start:'09:00', end:'18:00', interval:'60' }, body: '喝几口水，休息一下。', source: '账号', enabled: true },
  { id: 2, name: '起来活动', schedule: { mode:'fixed', days:'weekdays', time:'15:00' }, body: '起来走一走，活动肩颈。', source: '本机', enabled: true },
  { id: 3, name: '休息眼睛', schedule: { mode:'fixed', days:'weekdays', time:'17:00' }, body: '看看远处，放松一下眼睛。', source: '本机', enabled: false },
]
const motionMeta = {
  wave: { name: '挥手', group: '互动' },
  loveYou: { name: '比心', group: '互动' },
  jump: { name: '跳一跳', group: '互动' },
  typing: { name: '打字', group: '互动' },
  water: { name: '喝水', group: '提醒' },
  stretch: { name: '伸展', group: '提醒' },
  lunch: { name: '吃饭', group: '提醒' },
  'look-away': { name: '休息眼睛', group: '提醒' },
}
const roles = {
  xingjiuqi: {
    ...{"name":"醒酒器","base":"/roles/xingjiuqi/","color":"sand","cellWidth":192,"cellHeight":208},
    motions: {
      "idle": {"sheet":"spritesheet.webp","row":0,"frames":[0,1,2,3,4,5],"delayMs":240,"loop":true},
      "wave": {"sheet":"spritesheet.webp","row":3,"frames":[0,1,2,1,2,1,2,1,3],"delayMs":145,"loop":false},
      "loveYou": {"sheet":"spritesheet.webp","row":6,"frames":[0,2,3,2,0],"delayMs":[150,230,840,180,110],"loop":false,"effectFrames":[-1,7,7,7,-1]},
      "jump": {"sheet":"spritesheet.webp","row":4,"frames":[0,1,2,3,4],"delayMs":115,"loop":false},
      "typing": {"sheet":"spritesheet.webp","row":6,"frames":[1,2,1,3,2,1],"delayMs":[95,145,145,145,120,240],"loop":true,"effectFrames":[0,0,0,0,0,0]},
      "water": {"sheet":"spritesheet.webp","row":6,"frames":[0,1,2,3,4,3,2,0],"delayMs":[220,300,220,550,270,550,360,440],"loop":false,"effectFrames":[-1,3,3,3,3,3,3,-1]},
      "stretch": {"sheet":"spritesheet.webp","row":4,"frames":[0,1,2,2,3,1,4],"delayMs":[230,300,350,720,240,400,360],"loop":false,"effectFrames":[-1,-1,4,4,4,-1,-1]},
      "lunch": {"sheet":"spritesheet.webp","row":6,"frames":[0,1,2,3,2,0],"delayMs":[350,350,380,560,500,360],"loop":false,"effectFrames":[-1,1,1,1,1,-1]},
      "look-away": {"sheet":"spritesheet.webp","row":8,"frames":[0,1,2,3,4,5],"delayMs":[300,420,650,650,320,380],"loop":false,"effectFrames":[-1,5,5,5,5,-1]},
    },
  },
  jingjing: {
    ...{"name":"婧婧","base":"/roles/jingjing/","color":"pink","cellWidth":192,"cellHeight":208},
    motions: {
      "idle": {"sheet":"spritesheet.webp","row":0,"frames":[0,1,2,3,4,5],"delayMs":240,"loop":true},
      "wave": {"sheet":"spritesheet.webp","row":3,"frames":[0,1,2,1,2,1,2,1,0],"delayMs":145,"loop":false},
      "loveYou": {"sheet":"reaction-sprites.webp","row":1,"frames":[0,1,2,1,0],"delayMs":[150,230,840,180,110],"loop":false},
      "jump": {"sheet":"spritesheet.webp","row":4,"frames":[0,1,2,3,4],"delayMs":115,"loop":false},
      "typing": {"sheet":"typing-sprites.webp","row":0,"frames":[0,1,2,1,2,0,1,2,1,2,0,3],"delayMs":[95,145,145,145,145,90,145,145,145,145,120,480],"loop":true},
      "water": {"sheet":"reminder-sprites.webp","row":2,"frames":[0,1,2,3,4,5,6,7],"delayMs":[220,300,220,550,270,550,360,440],"loop":false},
      "stretch": {"sheet":"reminder-sprites.webp","row":3,"frames":[0,1,2,3,2,4,5],"delayMs":[230,300,350,720,240,400,360],"loop":false},
      "lunch": {"sheet":"reminder-sprites.webp","row":0,"frames":[0,1,2,3,4,5],"delayMs":[350,350,380,560,500,360],"loop":false},
      "look-away": {"sheet":"reminder-sprites.webp","row":4,"frames":[0,1,2,3,4,5],"delayMs":[300,420,650,650,320,380],"loop":false},
    },
  },
  glasses: {
    ...{"name":"小眼镜","base":"/","color":"blue","cellWidth":192,"cellHeight":208},
    motions: {
      "idle": {"sheet":"spritesheet.webp","row":0,"frames":[0,1,2,3,4,5],"delayMs":240,"loop":true},
      "wave": {"sheet":"spritesheet.webp","row":3,"frames":[0,1,2,1,2,1,2,1,0],"delayMs":145},
      "jump": {"sheet":"spritesheet.webp","row":4,"frames":[0,1,2,3,4],"delayMs":115},
      "loveYou": {"sheet":"reaction-sprites.webp","row":1,"frames":[0,1,2,1,0],"delayMs":[150,230,840,180,110]},
      "water": {"sheet":"reminder-sprites.webp","row":2,"frames":[0,1,2,3,4,5,6,7],"delayMs":[220,300,220,550,270,550,360,440]},
      "stretch": {"sheet":"reminder-sprites.webp","row":3,"frames":[0,1,2,3,2,4,5],"delayMs":[230,300,350,720,240,400,360]},
      "lunch": {"sheet":"reminder-sprites.webp","row":0,"frames":[0,1,2,3,4,5],"delayMs":[350,350,380,560,360,360]},
      "look-away": {"sheet":"reminder-sprites.webp","row":4,"frames":[0,1,2,3,4,5],"delayMs":[300,420,650,650,320,380]},
    },
  },
}

const sections = {
  overview: ['profile', 'roles', 'actions'],
  account: ['profile', 'login'],
  assets: ['roles', 'actions'],
  messages: ['chat', 'friends', 'groups'],
  desktop: ['desktop', 'reminders', 'notice'],
  update: ['update'],
}
const panelNames = {
  profile: '个人资料', login: '登录', roles: '角色选择', actions: '动作库',
  chat: '私聊', friends: '好友', groups: '群聊', desktop: '桌宠桌面', reminders: '提醒管理',
  notice: '桌面提醒', update: '版本更新',
}
const panels = Object.fromEntries(Object.keys(panelNames).map(id => [id, { id, view: '', active: '', status: '' }]))
panels.chat.active = 'onion'
let roleId = 'xingjiuqi'
let libraryRoleId = roleId
let actionId = 'wave'
let filter = '全部'
let section = 'overview'
let desktopVisible = true
let desktopMenu = false
let desktopMotion = 'idle'
let notice = reminders[0]
let noticeStatus = ''
let update = 'ready'
let progress = 0
let editReminder
let avatarDraft
let roleDraft
let actionDraft
let importError = ''
let friendRequest = 'incoming'
let requestSent = false
let friends = ['onion', 'yong', 'lucian']
const composerDrafts = new Map()
const board = document.querySelector('#board')
const navigation = document.querySelector('#sections')
const dialog = document.querySelector('#confirm')
const spriteImages = new Map()
const timers = new WeakMap()

const escapeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]))
const icon = name => `<svg class="pet-icon" viewBox="0 0 20 20" aria-hidden="true">${icons[name]}</svg>`
const badge = (text, tone = '') => `<span class="pet-badge" data-tone="${tone}">${escapeText(text)}</span>`
const note = (text, tone = '') => `<p class="callout" data-tone="${tone}">${escapeText(text)}</p>`
const button = (label, action, options = {}) => {
  const { value = '', tone = '', glyph, iconOnly = false, disabled = false } = options
  return `<button type="button" class="pet-button" data-action="${action}" data-value="${escapeText(value)}" data-tone="${tone}"${iconOnly ? ' data-icon aria-label="' + escapeText(label) + '"' : ''}${disabled ? ' disabled' : ''}>${glyph ? icon(glyph) : ''}${iconOnly ? '' : escapeText(label)}</button>`
}
const submit = (label, disabled = false) => `<button type="submit" class="pet-button" data-tone="primary"${disabled ? ' disabled' : ''}>${label}</button>`
const status = (panel, tone = 'success') => `<p class="field-${tone}" role="status" data-status ${panel.status ? '' : 'hidden'}>${escapeText(panel.status)}</p>`
const controls = (...items) => `<div class="button-row">${items.join('')}</div>`
const content = markup => `<div class="pet-window-body content">${markup}</div>`
const back = () => button('返回', 'back', { glyph: 'back', iconOnly: true })

function avatar(person, big = false) {
  return `<span class="avatar ${person.tone || ''}${big ? ' big' : ''}" aria-hidden="true">${escapeText(person.initial)}
    ${person.image ? `<img src="${escapeText(person.image)}" alt="">` : ''}</span>`
}
function miniIcon(name) { return `<span class="mini-icon">${icon(name)}</span>` }
function field(label, name, attrs = '') {
  return `<label class="field-group"><span class="pet-label">${label}</span><input class="pet-field" name="${name}" ${attrs}></label>`
}
function search(what) {
  return `<label class="search">${icon('search')}<input class="pet-field" type="search" data-search aria-label="搜索${what}" placeholder="搜索${what}"></label>`
}
function select(label, name, options, selected) {
  return `<label class="field-group"><span class="pet-label">${label}</span><select class="pet-field pet-select" name="${name}">${options.map(([value, title]) =>
    `<option value="${escapeText(value)}"${value === selected ? ' selected' : ''}>${escapeText(title)}</option>`).join('')}</select></label>`
}
function sprite(id, motion = 'idle') {
  const role = roles[id]
  return `<canvas width="${role.cellWidth}" height="${role.cellHeight}" data-role="${id}" data-motion="${motion}" aria-hidden="true"></canvas>`
}
function stage(id, motion, label, command = '', variant = '') {
  return `<div class="stage ${variant}" data-color="${roles[id].color}">${sprite(id, motion)}
    ${label ? `<span class="pet-badge stage-label">${label}</span>` : ''}${command}</div>`
}
function loadImage(src) {
  if (!spriteImages.has(src)) {
    const image = new Image()
    image.src = src
    spriteImages.set(src, image.decode().then(() => image).catch(() => null))
  }
  return spriteImages.get(src)
}
async function drawSprite(canvas, play = false) {
  const request = {}
  const previous = timers.get(canvas)
  if (previous) clearTimeout(previous.timer)
  timers.set(canvas, request)
  const role = roles[canvas.dataset.role]
  const motion = canvas.dataset.motion === 'import' ? actionDraft : role.motions[canvas.dataset.motion] || role.motions.idle
  if (!motion) return
  const image = await loadImage(motion.url || artRoot + role.base + motion.sheet)
  const effect = motion.effectFrames ? await loadImage(artRoot + role.base + 'effects.svg') : null
  if (!image || !canvas.isConnected || timers.get(canvas) !== request) return
  const ctx = canvas.getContext('2d')
  const { width, height } = canvas
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
  const still = canvas.closest('.action-stage') && canvas.dataset.motion !== 'idle' ? Math.min(2, motion.frames.length - 1) : 0
  function frame(index) {
    if (!canvas.isConnected || timers.get(canvas) !== request) return
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(image, motion.frames[index] * width, motion.row * height, width, height, 0, 0, width, height)
    const overlay = motion.effectFrames?.[index]
    if (effect && overlay >= 0) ctx.drawImage(effect, overlay * width, 0, width, height, 0, 0, width, height)
    if (!play || reducedMotion) return
    const delay = Array.isArray(motion.delayMs) ? motion.delayMs[index] : motion.delayMs
    if (index < motion.frames.length - 1) request.timer = setTimeout(() => frame(index + 1), delay)
    else request.timer = setTimeout(() => frame(still), delay)
    if (index === motion.frames.length - 1) play = false
  }
  frame(play && !reducedMotion ? 0 : still)
}

function profile(panel) {
  if (panel.view === 'password') {
    return content(`<form data-form="password" class="form-fields">
      <p class="muted">登录账号 · ${escapeText(people.me.account)}</p>
      <input type="text" name="account" autocomplete="username" value="${escapeText(people.me.account)}" readonly hidden>
      ${field('当前密码', 'current', 'type="password" autocomplete="current-password" required')}
      ${field('新密码', 'next', 'type="password" autocomplete="new-password" required')}
      ${field('确认新密码', 'confirm', 'type="password" autocomplete="new-password" required aria-describedby="password-error"')}
      <p id="password-error" class="field-error" role="alert" hidden></p>
      ${controls(button('取消', 'back'), submit('更新密码'))}
    </form>`)
  }
  if (panel.view === 'avatar') {
    return content(`<form data-form="avatar" class="stack">
      <div class="identity">${avatar({...people.me, image: avatarDraft || people.me.image}, true)}
        <div class="identity-copy"><h4>头像预览</h4><p class="muted">保存后用于好友和聊天列表</p></div></div>
      <label class="file-card"><span class="pet-label">选择头像图片</span><input type="file" accept="image/png,image/jpeg,image/webp" name="avatar"></label>
      ${importError ? note(importError, 'danger') : ''}
      ${controls(button('取消', 'back'), submit('保存头像', !avatarDraft))}
    </form>`)
  }
  return content(`<div class="section-stack">
    <div class="identity">
      ${avatar(people.me, true)}
      <div class="identity-copy"><h4 class="ellipsis">${escapeText(people.me.name)}</h4><span class="subtle">登录账号 · ${escapeText(people.me.account)}</span></div>
      ${button('更换头像', 'view', { value: 'avatar', tone: 'soft', glyph: 'image' })}
    </div>
    <section><h4 class="subheading">基本资料</h4>
      <form class="form-fields" data-form="nickname">
        <label class="pet-label" for="nickname">昵称</label>
        <div class="inline"><input class="pet-field grow" id="nickname" name="nickname" maxlength="32" value="${escapeText(people.me.name)}" required>${submit('保存昵称', true)}</div>
        ${status(panel)}
      </form>
    </section>
    <hr class="separator">
    <section><h4 class="subheading">账号安全</h4>
      <button type="button" class="security" data-action="view" data-value="password">${miniIcon('key')}<span class="row-text">修改密码</span>${icon('next')}</button>
    </section>
  </div>`)
}

function login(panel) {
  return content(`<form data-form="login" class="form-fields">
    ${field('账号', 'account', 'autocomplete="username" required spellcheck="false"')}
    ${field('密码', 'password', 'type="password" autocomplete="current-password" required')}
    ${status(panel)}
    ${controls(button('暂不登录', 'close'), submit('登录桌宠'))}
  </form>`)
}

function roleScreen(panel) {
  if (panel.view === 'role-import') {
    return content(`<form data-form="role-import" class="stack">
      <label class="file-card"><span class="pet-label">选择角色文件夹</span><input type="file" name="role-folder" webkitdirectory multiple>
      <span class="muted">文件夹需要包含 pet.json 和配置引用的 WebP 图集。</span></label>
      ${importError ? note(importError, 'danger') : roleDraft ? note('已识别角色 · ' + roleDraft.name, 'success') : ''}
      ${controls(button('取消', 'back'), submit('导入角色', !roleDraft))}
    </form>`)
  }
  return content(`<div class="stack">
    ${stage(roleId, 'idle', '正在使用', `<span class="stage-caption">${escapeText(roles[roleId].name)}</span>`)}
    <div class="inline"><h4 class="section-title grow">选择角色</h4>${button('导入角色', 'view', { value: 'role-import', tone: 'soft', glyph: 'plus' })}</div>
    <div class="role-set">${Object.entries(roles).map(([id, role]) => `<button class="role-tile" type="button" data-action="role" data-value="${id}" aria-pressed="${roleId === id}">
      ${sprite(id)}<strong>${escapeText(role.name)}</strong><span class="subtle">${role.base ? '内置' : '本机导入'}</span>
    </button>`).join('')}</div>
    ${controls(button('查看动作库', 'jump-panel', { value: 'actions', glyph: 'motions' }))}
    ${status(panel)}
  </div>`)
}

function actionScreen(panel) {
  if (panel.view === 'action-import') {
    return content(`<form data-form="action-import" class="stack">
      <div class="inline">${miniIcon('motions')}<div><h4 class="section-title">${escapeText(roles[libraryRoleId].name)}的动作</h4><p class="subtle">透明 WebP · 横向单行 · 每帧 ${roles[libraryRoleId].cellWidth} × ${roles[libraryRoleId].cellHeight}</p></div></div>
      <label class="file-card"><span class="pet-label">选择动作图集</span><input type="file" name="action-file" accept="image/webp"></label>
      ${importError ? note(importError, 'danger') : ''}
      ${actionDraft ? `<p class="muted">已选择 ${escapeText(actionDraft.filename)}</p>${field('动作名称', 'motion-name', 'maxlength="24" required')}
        ${field('每帧间隔（毫秒）', 'delay', 'type="number" min="20" max="5000" value="145" required')}
        ${stage(libraryRoleId, 'import', actionDraft.frames.length + ' 帧', button('预览', 'play-import', { glyph: 'play' }), 'action-stage')}` : ''}
      ${controls(button('取消', 'back'), submit('保存动作', !actionDraft))}
    </form>`)
  }
  const role = roles[libraryRoleId]
  const active = motionMeta[actionId]
  const entries = Object.keys(role.motions).filter(id => motionMeta[id] && (filter === '全部' || motionMeta[id].group === filter))
  return content(`<div class="stack">
    <div class="inline">
      <label class="inline grow"><span class="visually-hidden">动作库角色</span><select class="pet-field pet-select inline-select" name="action-role">${Object.entries(roles).map(([id, item]) =>
        `<option value="${id}"${id === libraryRoleId ? ' selected' : ''}>${escapeText(item.name)}</option>`).join('')}</select></label>
      ${button('导入动作', 'view', { value: 'action-import', tone: 'soft', glyph: 'plus' })}
    </div>
    ${stage(libraryRoleId, actionId, escapeText(active?.name || '待机'), button('播放预览', 'play', { glyph: 'play' }), 'action-stage')}
    <div class="segments" role="group" aria-label="动作分类">${['全部', '互动', '提醒', '自定义'].map(name =>
      `<button type="button" data-action="filter" data-value="${name}" aria-pressed="${filter === name}">${name}</button>`).join('')}</div>
    ${entries.length ? `<div class="action-grid">${entries.map(id => `<button type="button" class="action-tile" data-action="motion" data-value="${id}" aria-pressed="${actionId === id}">
      ${icon('play')}<strong class="ellipsis">${escapeText(motionMeta[id].name)}</strong><span class="subtle">${role.motions[id].frames.length} 帧</span></button>`).join('')}</div>` : '<p class="empty">暂无自定义动作，可以导入一张动作图集。</p>'}
    ${status(panel)}
  </div>`)
}

const messageTabs = { chat: ['聊天', 'chat'], friends: ['好友', 'person'], groups: ['群聊', 'group'] }
const presets = ['喝水', '伸展', '休息眼睛', '吃饭', '下班']

function messageList(panel, tab) {
  const isGroup = tab === 'groups'
  const ids = isGroup ? Object.keys(groups) : Object.keys(messages).filter(id => !groups[id])
  return `<div class="message-directory-header stack">
    <div class="inline"><h4 class="section-title grow">${isGroup ? '我的群聊' : '最近聊天'}</h4>
    ${isGroup ? button('创建群聊', 'view', {value: 'group-create', tone: 'soft', glyph: 'plus'}) : ''}</div>
    ${search(isGroup ? '群聊' : '聊天')}
  </div><div class="pet-window-body message-directory-body stack">
    <div>${ids.map(id => {
      const entry = messages[id].entries.at(-1)
      const title = people[id]?.name || groups[id].name
      const preview = entry ? (isGroup ? people[entry[0]].name + '：' : '') + entry[1] : '还没有消息'
      return `<div class="row" data-keywords="${escapeText(title.toLowerCase())}"><button type="button" class="row-main" data-action="conversation" data-value="${id}">
        ${avatar(people[id] || groups[id])}<span class="row-text"><strong>${escapeText(title)}</strong><small>${escapeText(preview)}</small></span>
        <span class="row-tail"><time class="subtle">${messages[id].time}</time>${messages[id].unread ? badge(messages[id].unread) : ''}</span>
      </button></div>`
    }).join('')}</div><p class="empty" data-no-results hidden>没有匹配结果</p>
    ${status(panel)}
  </div>`
}
function directory(panel) {
  return `<div class="message-directory-header stack">
    <div class="inline"><h4 class="section-title grow">我的好友</h4>${button('添加好友', 'view', {value:'friend-add', tone:'soft', glyph:'plus'})}</div>
    ${search('好友')}
  </div><div class="pet-window-body message-directory-body stack">
    <button type="button" class="security" data-action="view" data-value="requests">${miniIcon('mail')}<span class="row-text">好友申请</span>
    ${friendRequest === 'incoming' ? badge('1') : ''}${icon('next')}</button>
    <div>${friends.map(id => `<div class="row" data-keywords="${escapeText(people[id].name.toLowerCase())}">
      <button type="button" class="row-main" data-action="conversation" data-value="${id}" aria-label="与${escapeText(people[id].name)}聊天">
        ${avatar(people[id])}<span class="row-text"><strong>${escapeText(people[id].name)}</strong></span>${icon('chat')}
      </button>${button(people[id].name + '的好友操作', 'friend-menu', {value:id, glyph:'more', iconOnly:true})}</div>`).join('')}
      ${friends.length ? '' : '<p class="empty">暂无好友，可使用好友码添加。</p>'}</div>
    <p class="empty" data-no-results hidden>没有匹配结果</p>
    ${status(panel)}
  </div>`
}
function messageDetail(panel) {
  const id = panel.active
  const group = groups[id]
  const draft = composerDrafts.get(id) || ''
  return `<div class="inline message-heading">${button('返回列表', 'message-back', {glyph:'back', iconOnly:true})}
    ${avatar(group || people[id])}<div class="grow"><p class="strong ellipsis">${escapeText((group || people[id]).name)}</p><p class="subtle">${group ? group.members.length + 1 + ' 位成员' : '私聊'}</p></div>
    ${group ? button('群成员', 'view', {value:'members', glyph:'group'}) : ''}</div>
    <div class="timeline" role="log" aria-label="聊天记录">${messages[id].entries.length ? '<p class="timestamp subtle">今天</p>' : '<p class="empty">还没有消息</p>'}
      ${messages[id].entries.map(([sender, line]) => `<div class="line-message${sender === 'me' ? ' mine' : ''}">
        ${sender === 'me' ? '' : avatar(people[sender])}<div class="bubble-wrap">
        ${group && sender !== 'me' ? '<p class="subtle">' + escapeText(people[sender].name) + '</p>' : ''}
        <div class="bubble">${escapeText(line)}</div></div></div>`).join('')}
    </div>
    ${group || friends.includes(id) ? `<form class="composer" data-form="message"><textarea name="message" aria-label="消息内容" maxlength="500" placeholder="写条消息…">${escapeText(draft)}</textarea>
      <div class="inline">${group ? '' : button('爱心', 'send-heart', {glyph:'heart'}) + button('提醒', 'view', {value:'presets', glyph:'bell'})}
      ${submit('发送', !draft.trim())}</div></form>` : '<p class="empty">好友关系已解除，可查看历史消息。</p>'}`
}
function messageScreen(panel) {
  const tab = panel.tab || panel.id
  if (panel.view === 'members') {
    return content(`<div>${['me', ...groups[panel.active].members].map(id =>
      `<div class="row"><div class="row-main">${avatar(people[id])}<span>${id === 'me' ? '我' : escapeText(people[id].name)}</span></div></div>`).join('')}</div>`)
  }
  if (panel.view === 'group-create') {
    return content(`<form class="form-fields" data-form="group-create">
      ${field('群名称', 'group-name', 'required maxlength="24"')}
      <h4 class="section-title">邀请好友</h4>
      ${friends.map(id => `<label class="inline row"><input type="checkbox" name="members" value="${id}">${avatar(people[id])}${escapeText(people[id].name)}</label>`).join('')}
      <p class="field-error" role="alert" hidden>至少邀请两位好友。</p>${controls(button('取消', 'back'), submit('创建群聊'))}
    </form>`)
  }
  if (panel.view === 'friend-add') {
    return content(`<div class="stack"><div class="identity">
      <div class="identity-copy"><p class="pet-label">我的好友码</p><code>7EB3CACD1F8286A9</code></div>${button('复制', 'copy', {glyph:'copy', tone:'soft'})}
      </div><form data-form="lookup" class="form-fields">
      <label class="pet-label" for="friend-code">对方的好友码</label>
      <div class="inline"><input id="friend-code" name="code" class="pet-field grow" required autocomplete="off">${submit('查找')}</div>
      <p class="subtle">可试用好友码 6A01E52FB83C4D90</p><div data-result aria-live="polite"></div>
      </form>${status(panel)}</div>`)
  }
  if (panel.view === 'requests') {
    return content(`<div class="stack">${friendRequest === 'incoming' ? `<div class="row"><div class="row-main">${avatar(people.sam)}
      <div class="row-text"><strong>小满</strong><small>请求添加你为好友</small></div></div></div>
      ${controls(button('拒绝', 'friend-reply', {value:'reject'}), button('同意', 'friend-reply', {value:'accept', tone:'primary'}))}` : '<p class="empty">暂无待处理申请。</p>'}
      ${requestSent ? note('已向小雨发送申请 · 等待对方同意') : ''}</div>`)
  }
  if (panel.view === 'friend-options') {
    return content(`<div class="stack">
      <div class="identity">${avatar(people[panel.target])}<h4 class="strong">${escapeText(people[panel.target].name)}</h4></div>
      ${button('发消息', 'conversation', { value:panel.target, tone:'soft', glyph:'chat' })}
      ${button('解除好友', 'friend-remove', { value:'remove', tone:'danger' })}
      ${button('拉黑', 'friend-remove', { value:'block', tone:'danger' })}
    </div>`)
  }
  if (panel.view === 'presets') {
    return content(`<div class="stack">${presets.map(item => button(item, 'send-reminder', { value:item, glyph:'bell', tone:'soft' })).join('')}</div>`)
  }
  return `<div class="panel-stack">
    <nav class="message-nav" aria-label="消息导航"><div class="segments">${Object.entries(messageTabs).map(([id, [label, glyph]]) =>
      `<button type="button" data-action="message-tab" data-value="${id}"${tab === id ? ' aria-current="page"' : ''}>${icon(glyph)}${label}</button>`).join('')}</div></nav>
    ${panel.active ? messageDetail(panel) : tab === 'friends' ? directory(panel) : messageList(panel, tab)}
  </div>`
}
function reminderScreen(panel) {
  if (panel.view === 'reminder-edit') {
    const schedule = editReminder?.schedule || {mode:'fixed'}
    return content(`<form class="form-fields" data-form="reminder-edit">
      ${field('提醒名称', 'title', `maxlength="24" value="${escapeText(editReminder?.name)}" required`)}
      ${field('提醒文案', 'body', `maxlength="100" value="${escapeText(editReminder?.body)}" required`)}
      ${select('触发方式', 'frequency', [['fixed','固定时间'], ['interval','按间隔'], ['once','仅一次']], schedule.mode)}
      <div class="stack" data-schedule>${scheduleFields(schedule.mode, schedule)}</div>
      ${controls(button('取消', 'back'), submit('保存提醒'))}
    </form>`)
  }
  return content(`<div class="stack">
    <div class="inline"><h4 class="section-title grow">提醒规则</h4>${button('新建提醒', 'reminder-edit', {tone:'soft', glyph:'plus'})}</div>
    <div>${reminders.map(item => `<div class="row">
      <button type="button" class="row-main" data-action="reminder-preview" data-value="${item.id}" aria-label="预览${escapeText(item.name)}提醒">
        ${miniIcon('bell')}<span class="row-text"><strong>${escapeText(item.name)}</strong><small>${escapeText(describeSchedule(item.schedule))}</small></span></button>
      <div class="row-tail">${badge(item.source, 'info')}<label class="subtle"><input type="checkbox" name="reminder-toggle" value="${item.id}" aria-label="启用${escapeText(item.name)}"${item.enabled ? ' checked' : ''} ${item.source === '账号' ? 'disabled' : ''}>${item.enabled ? '已启用' : '已停用'}</label></div>
      ${item.source === '本机' ? button('编辑' + item.name, 'reminder-edit', {value:item.id, glyph:'more', iconOnly:true}) : ''}
    </div>`).join('')}</div>
    ${status(panel)}
  </div>`)
}
function scheduleFields(mode, values = {}) {
  const date = values.at || ''
  if (mode === 'once') return field('本地日期和时间', 'at', `type="datetime-local" value="${date}" required`)
  const days = select('重复', 'days', [['weekdays','周一至周五'], ['daily','每天']], values.days || 'weekdays')
  if (mode === 'interval') return days + `<div class="inline">${field('开始', 'start', `type="time" value="${values.start || '09:00'}" required`)}
    ${field('结束', 'end', `type="time" value="${values.end || '18:00'}" required`)}</div>` +
    field('间隔分钟数', 'interval', `type="number" value="${values.interval || '60'}" min="15" max="720" required`)
  return days + field('时间', 'time', `type="time" value="${values.time || '15:00'}" required`)
}
function describeSchedule(schedule) {
  if (schedule.mode === 'once') return schedule.at.replace('T', ' ')
  const days = schedule.days === 'daily' ? '每天' : '周一至周五'
  return schedule.mode === 'fixed' ? days + ' · ' + schedule.time
    : days + ' · ' + schedule.start + '–' + schedule.end + ' · 每 ' + schedule.interval + ' 分钟'
}
function desktopScreen(panel) {
  if (panel.view === 'heart-recipient') {
    return content(`<div class="stack">${friends.map(id => `<div class="row">
      <button type="button" class="row-main" data-action="desktop-send-heart" data-value="${id}">
      ${avatar(people[id])}<span class="row-text"><strong>${escapeText(people[id].name)}</strong></span>${icon('heart')}</button></div>`).join('')}</div>`)
  }
  return `<div class="pet-window-body content desktop-demo">
    ${desktopVisible ? stage(roleId, desktopMotion, '') : '<p class="empty">桌宠已隐藏</p>'}
    ${controls(button('聊天', 'jump-panel', {value:'chat', glyph:'chat', tone:'soft'}), button('爱心', 'desktop-heart', {glyph:'heart'}), button('更多', 'desktop-menu', {glyph:'more', tone:'outline'}))}
    ${desktopMenu ? `<div class="desktop-menu" aria-label="桌宠操作">
      ${button('个人资料', 'jump-panel', {value:'profile', glyph:'person'})}
      ${button('切换账号', 'jump-panel', {value:'login'})}
      ${button('退出登录', 'logout')}
      <hr class="separator">
      ${button('选择角色', 'jump-panel', {value:'roles', glyph:'image'})}
      ${button('打开动作库', 'jump-panel', {value:'actions', glyph:'motions'})}
      ${button('播放挥手', 'desktop-wave', {glyph:'play'})}
      <hr class="separator">
      ${button('提醒管理', 'jump-panel', {value:'reminders', glyph:'bell'})}
      ${button('检查更新', 'jump-panel', {value:'update', glyph:'download'})}
      ${button(desktopVisible ? '隐藏桌宠' : '显示桌宠', 'desktop-visible')}
      ${button('退出应用', 'desktop-exit')}
    </div>` : ''}
    ${status(panel)}
  </div>`
}
function noticeScreen() {
  return `<div class="pet-window-body content desktop-demo">
    ${notice ? `<article class="notice-preview" aria-live="polite">
      <div class="inline">${miniIcon('bell')}<div class="grow"><h4>${escapeText(notice.name)}</h4><span class="subtle">${escapeText(notice.source)}提醒 · 14:30</span></div></div>
      <p>${escapeText(notice.body)}</p>${controls(notice.source === '本机' ? button('稍后 10 分钟', 'notice-dismiss', {value:'snooze'}) : '', button('知道了', 'notice-dismiss', {tone:'primary'}))}
    </article>` : (noticeStatus ? note(noticeStatus, 'success') : '') + controls(button('再次预览提醒', 'notice-restore', {tone:'soft', glyph:'bell'}))}
    ${sprite(roleId)}
  </div>`
}
function updateScreen() {
  const states = {
    ready: '<h4 class="section-title">可下载新版本 v0.1.8</h4><p class="muted">当前版本 v0.1.7 · Windows x64</p><p>更新内容包括桌宠动作和消息体验。</p>',
    checking: '<h4 class="section-title">正在检查更新…</h4><p class="muted">正在查询可用版本。</p>',
    downloading: `<h4 class="section-title">正在下载 v0.1.8</h4><progress value="${progress}" max="100" aria-label="下载进度">${progress}%</progress><p class="muted">${progress}%</p>`,
    complete: '<h4 class="section-title">安装包下载完成</h4><p class="muted">打开文件夹后，双击安装包开始安装。</p>',
    later: '<h4 class="section-title">当前版本 v0.1.7</h4><p class="muted">可以随时重新检查更新。</p>',
  }
  const buttons = {
    ready: controls(button('稍后', 'update-later'), button('下载更新', 'download', {tone:'primary', glyph:'download'})),
    complete: controls(button('打开安装包所在文件夹', 'update-reveal', {tone:'primary'})),
    later: controls(button('检查更新', 'update-check', {tone:'primary'})),
  }
  return content(`<div class="stack"><div class="identity">${miniIcon('download')}<div class="identity-copy"><p class="strong">醒酒器桌宠</p><p class="subtle">版本更新</p></div></div>
    ${states[update]}${buttons[update] || ''}${status(panels.update)}</div>`)
}

const renderers = {
  profile, login, roles: roleScreen, actions: actionScreen, chat: messageScreen,
  friends: messageScreen, groups: messageScreen, desktop: desktopScreen,
  reminders: reminderScreen, notice: noticeScreen, update: updateScreen,
}
const flowTitles = {
  password: '修改密码', avatar: '更换头像', 'role-import': '导入角色', 'action-import': '导入动作',
  members: '群成员', 'group-create': '创建群聊', 'friend-add': '添加好友', requests: '好友申请',
  'friend-options': '好友操作', presets: '发送提醒', 'reminder-edit': '编辑提醒', 'heart-recipient': '发爱心给谁？',
}
function drawPanel(panel, focus = '') {
  const region = board.querySelector(`[data-panel="${panel.id}"]`)
  if (!region) return
  const box = region.querySelector('.preview-window')
  if (panel.closed) {
    box.innerHTML = `<div class="pet-titlebar"><h3>${panelNames[panel.id]}</h3></div>${content(button('重新打开窗口', 'restore', {tone:'soft'}))}`
    return
  }
  const title = flowTitles[panel.view] || (messageTabs[panel.id] ? '醒酒器 · 消息' : panelNames[panel.id])
  box.innerHTML = `<header class="pet-titlebar">${panel.view ? back() : mark}<h3 tabindex="-1">${title}</h3>
    ${button('关闭窗口', 'close', {glyph:'close', iconOnly:true})}</header>${renderers[panel.id](panel)}`
  box.querySelectorAll('canvas[data-role]').forEach(canvas => void drawSprite(canvas))
  const timeline = box.querySelector('.timeline')
  if (timeline) timeline.scrollTop = timeline.scrollHeight
  if (focus) box.querySelector(focus)?.focus({preventScroll:true})
}
function showSection(next) {
  section = next
  navigation.querySelectorAll('button').forEach(item => {
    if (item.dataset.section === next) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  })
  board.innerHTML = sections[next].map(id => `<section data-panel="${id}" aria-labelledby="label-${id}"><h2 class="preview-label" id="label-${id}">${panelNames[id]}</h2>
    <div class="pet-window preview-window${messageTabs[id] ? ' compact' : id === 'login' || id === 'update' ? ' short' : ''}"></div></section>`).join('')
  sections[next].forEach(id => drawPanel(panels[id]))
}
function setStatus(panel, message) {
  panel.status = message
  const region = board.querySelector(`[data-panel="${panel.id}"] [data-status]`)
  if (region) {
    region.hidden = false
    region.textContent = message
  }
  document.querySelector('#board-status').textContent = message
}
function setView(panel, name) {
  panel.view = name
  panel.status = ''
  importError = ''
  drawPanel(panel, '.pet-titlebar h3')
}
function jumpTo(id) {
  const groupsByPanel = {
    chat:'messages', friends:'messages', profile:'account', login:'account', roles:'assets', actions:'assets', reminders:'desktop', notice:'desktop', update:'update',
  }
  if (!sections[section].includes(id)) showSection(groupsByPanel[id])
  const region = board.querySelector(`[data-panel="${id}"]`)
  region.scrollIntoView({block:'nearest'})
  region.querySelector('.pet-titlebar h3')?.focus({preventScroll:true})
}
function chooseRole(id) {
  roleId = id
  drawPanel(panels.roles, '.role-tile[aria-pressed="true"]')
  selectLibraryRole(id)
}
function selectLibraryRole(id, focus = '') {
  libraryRoleId = id
  actionId = roles[id].motions.wave ? 'wave' : 'idle'
  filter = '全部'
  drawPanel(panels.actions, focus)
}
function openConversation(panel, id) {
  panel.active = id
  panel.tab = groups[id] ? 'groups' : 'chat'
  messages[id] ??= { time:'', unread:0, entries:[] }
  messages[id].unread = 0
  setView(panel, '')
}
function sendMessage(panel, text) {
  messages[panel.active].entries.push(['me', text])
  messages[panel.active].time = '刚刚'
  setView(panel, '')
  board.querySelector(`[data-panel="${panel.id}"] textarea`)?.focus({preventScroll:true})
}
function ask(title, body, label, onConfirm) {
  dialog.querySelector('h2').textContent = title
  dialog.querySelector('p').textContent = body
  dialog.querySelector('[value="confirm"]').textContent = label
  dialog.returnValue = ''
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'confirm') onConfirm()
  }, { once:true })
  dialog.showModal()
}

function previewDesktop(panel, motion) {
  desktopVisible = true
  desktopMotion = motion
  drawPanel(panel)
  const canvas = board.querySelector('[data-panel="desktop"] canvas')
  if (canvas) void drawSprite(canvas, true)
}
const commands = {
  view(panel, value) {
    if (value === 'avatar') avatarDraft = ''
    if (value === 'role-import') roleDraft = undefined
    if (value === 'action-import') actionDraft = undefined
    setView(panel, value)
  },
  back(panel) { setView(panel, '') },
  close(panel) {
    panel.closed = true
    drawPanel(panel)
    board.querySelector(`[data-panel="${panel.id}"] [data-action="restore"]`)?.focus()
  },
  restore(panel) { panel.closed = false; drawPanel(panel, '.pet-titlebar h3') },
  'jump-panel'(panel, value) { jumpTo(value) },
  role(panel, id) {
    chooseRole(id)
    setStatus(panel, '已切换为' + roles[id].name)
  },
  filter(panel, value) {
    filter = value
    drawPanel(panel, '[aria-pressed="true"]')
  },
  motion(panel, value) {
    actionId = value
    drawPanel(panel, '.action-tile[aria-pressed="true"]')
    commands.play(panel)
  },
  play(panel) {
    const canvas = board.querySelector('[data-panel="actions"] .stage canvas')
    if (canvas) void drawSprite(canvas, true)
  },
  'play-import'(panel) {
    const form = board.querySelector('[data-form="action-import"]')
    if (!form.elements.delay.reportValidity()) return
    actionDraft.delayMs = Number(form.elements.delay.value)
    commands.play(panel)
  },
  'message-tab'(panel, value) {
    panel.active = ''
    panel.tab = value
    panel.view = ''
    panel.status = ''
    drawPanel(panel, '.message-nav [aria-current]')
  },
  'message-back'(panel) { commands['message-tab'](panel, groups[panel.active] ? 'groups' : 'chat') },
  conversation(panel, value) { openConversation(panel, value) },
  'send-heart'(panel) { sendMessage(panel, '送出一颗爱心 ♡') },
  'send-reminder'(panel, value) { sendMessage(panel, '提醒你' + value + '啦') },
  'friend-menu'(panel, id) {
    panel.target = id
    setView(panel, 'friend-options')
  },
  'friend-reply'(panel, value) {
    friendRequest = value
    if (value === 'accept') {
      friends.push('sam')
      messages.sam = { time:'', unread:0, entries:[] }
    }
    setView(panel, '')
    setStatus(panel, value === 'accept' ? '已添加小满' : '已拒绝申请')
  },
  'friend-remove'(panel, value) {
    const block = value === 'block'
    const label = block ? '拉黑' : '解除好友'
    ask(label, block ? '拉黑后，对方无法发来消息和好友申请。' : '解除好友后仍能查看历史消息。', label, () => {
      friends = friends.filter(id => id !== panel.target)
      setView(panel, '')
      setStatus(panel, '已' + label)
    })
  },
  'request-send'(panel) {
    requestSent = true
    board.querySelector('[data-result]').innerHTML = note('申请已发送，等待对方同意。', 'success')
  },
  async copy(panel) {
    try {
      await navigator.clipboard.writeText('7EB3CACD1F8286A9')
      setStatus(panel, '已复制好友码')
    } catch {
      const code = board.querySelector('[data-panel="' + panel.id + '"] code')
      if (!code) return
      const range = document.createRange()
      range.selectNodeContents(code)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      setStatus(panel, '好友码已选中，可手动复制')
    }
  },
  'reminder-preview'(panel, value) {
    noticeStatus = ''
    notice = reminders.find(item => item.id === Number(value))
    drawPanel(panels.notice)
    jumpTo('notice')
  },
  'reminder-edit'(panel, value) {
    editReminder = reminders.find(item => item.id === Number(value))
    setView(panel, 'reminder-edit')
  },
  'notice-dismiss'(panel, value) {
    notice = undefined
    noticeStatus = value === 'snooze' ? '已演示稍后 10 分钟提醒' : '已关闭提醒'
    drawPanel(panel)
  },
  'notice-restore'() { notice = reminders[0]; drawPanel(panels.notice) },
  'desktop-menu'(panel) {
    desktopMenu = !desktopMenu
    drawPanel(panel, '[data-action="desktop-menu"]')
  },
  'desktop-visible'(panel) {
    desktopVisible = !desktopVisible
    desktopMotion = 'idle'
    drawPanel(panel, '[data-action="desktop-visible"]')
  },
  'desktop-wave'(panel) { previewDesktop(panel, 'wave') },
  'desktop-heart'(panel) {
    if (friends.length === 0) jumpTo('friends')
    else if (friends.length === 1) commands['desktop-send-heart'](panel, friends[0])
    else setView(panel, 'heart-recipient')
  },
  'desktop-send-heart'(panel, id) {
    messages[id] ??= { time:'', unread:0, entries:[] }
    messages[id].entries.push(['me', '送出一颗爱心 ♡'])
    messages[id].time = '刚刚'
    setView(panel, '')
    setStatus(panel, '已发给' + people[id].name)
  },
  logout() {
    ask('退出登录', '退出后需要重新登录才能收发账号消息。', '退出登录', () => jumpTo('login'))
  },
  'desktop-exit'(panel) {
    ask('退出桌宠', '退出后，桌宠将停止接收消息和提醒。', '退出桌宠', () => {
      desktopVisible = false
      desktopMenu = false
      drawPanel(panel)
      setStatus(panel, '已退出预览中的桌宠')
    })
  },
  'update-later'() { update = 'later'; drawPanel(panels.update, '[data-action="update-check"]') },
  'update-check'() {
    update = 'checking'
    drawPanel(panels.update)
    setTimeout(() => { update = 'ready'; drawPanel(panels.update) }, 700)
  },
  download() {
    update = 'downloading'
    progress = 0
    drawPanel(panels.update)
    const timer = setInterval(() => {
      progress += 25
      if (progress === 100) { update = 'complete'; clearInterval(timer) }
      drawPanel(panels.update)
    }, 420)
  },
  'update-reveal'(panel) { setStatus(panel, '已演示打开安装包所在文件夹。') },
}

const submissions = {
  nickname(panel, form, data) {
    const name = data.get('nickname').trim()
    if (!name || name === people.me.name) return
    people.me.name = name
    people.me.initial = Array.from(name)[0]
    drawPanel(panel, '#nickname')
    setStatus(panel, '昵称已保存')
  },
  password(panel, form, data) {
    const error = form.querySelector('.field-error')
    if (data.get('next') !== data.get('confirm')) {
      error.textContent = '两次输入的新密码不一致。'
      error.hidden = false
      form.elements.confirm.setAttribute('aria-invalid', 'true')
      form.elements.confirm.focus()
      return
    }
    setView(panel, '')
    setStatus(panel, '已演示修改密码成功')
  },
  avatar(panel) {
    if (!avatarDraft) return
    people.me.image = avatarDraft
    setView(panel, '')
    setStatus(panel, '头像已保存')
  },
  login(panel) { setStatus(panel, '已演示登录成功') },
  'role-import'(panel) {
    if (!roleDraft) return
    roles[roleDraft.id] = roleDraft
    roleDraft = undefined
    setView(panel, '')
    setStatus(panel, '角色已导入，可以点选使用')
  },
  'action-import'(panel, form, data) {
    const name = data.get('motion-name').trim()
    if (!name || !actionDraft) return
    const id = 'motion-' + Object.keys(motionMeta).length
    roles[libraryRoleId].motions[id] = { ...actionDraft, delayMs:Number(data.get('delay')) }
    motionMeta[id] = { name, group:'自定义' }
    actionId = id
    filter = '自定义'
    actionDraft = undefined
    setView(panel, '')
    setStatus(panel, '动作已保存到当前角色')
  },
  message(panel, form, data) {
    const text = data.get('message').trim()
    if (!text) return
    composerDrafts.delete(panel.active)
    sendMessage(panel, text)
  },
  lookup(panel, form, data) {
    const match = data.get('code').trim().toUpperCase() === '6A01E52FB83C4D90'
    form.querySelector('[data-result]').innerHTML = match ? `<div class="row"><div class="row-main">${avatar(people.rain)}<strong>小雨</strong></div>
      ${requestSent ? badge('已申请') : button('发送申请', 'request-send', {tone:'primary'})}</div>` : note('未找到此好友码，请检查后重试。', 'danger')
  },
  'group-create'(panel, form, data) {
    const name = data.get('group-name').trim()
    const members = data.getAll('members')
    if (!name || members.length < 2) {
      form.querySelector('.field-error').hidden = false
      return
    }
    const id = 'group-' + Object.keys(groups).length
    groups[id] = { name, members, initial:Array.from(name)[0], tone:'group' }
    openConversation(panel, id)
  },
  'reminder-edit'(panel, form, data) {
    const title = data.get('title').trim()
    const body = data.get('body').trim()
    if (!title || !body) return
    const mode = data.get('frequency')
    if (mode === 'interval' && data.get('start') >= data.get('end')) {
      form.elements.end.setCustomValidity('结束时间须晚于开始时间。')
      form.elements.end.reportValidity()
      return
    }
    const schedule = { mode }
    for (const key of ['at','days','time','start','end','interval']) if (data.has(key)) schedule[key] = data.get(key)
    const item = { name:title, body, schedule, source:'本机', enabled:editReminder?.enabled ?? true }
    if (editReminder) Object.assign(editReminder, item)
    else reminders.push({ ...item, id:reminders.length + 1 })
    setView(panel, '')
    setStatus(panel, '提醒已保存')
  },
}

async function importRole(files) {
  const config = files.find(file => file.name === 'pet.json')
  if (!config) throw new Error('文件夹缺少 pet.json。')
  const info = await config.text().then(JSON.parse).catch(() => null)
  if (!info || !/^[a-z0-9-]{1,50}$/.test(info.id) || !info.displayName ||
    !Number.isInteger(info.cellWidth) || info.cellWidth < 1 || !Number.isInteger(info.cellHeight) || info.cellHeight < 1) {
    throw new Error('角色配置无效，请核对角色 ID、名称和帧尺寸。')
  }
  if (Object.hasOwn(roles, info.id)) throw new Error('此角色 ID 已存在。')
  const required = ['idle', 'runLeft', 'runRight']
  for (const name of required) {
    if (!info.motions?.[name]) throw new Error('缺少要求的动作：' + name)
  }
  const motions = {}
  for (const name of [...required, ...Object.keys(motionMeta)]) {
    const motion = info.motions[name]
    if (!motion) continue
    const source = files.find(file => file.name === motion.sheet)
    if (!source || !Array.isArray(motion.frames) || !motion.frames.length) throw new Error('图集缺失或帧配置无效：' + name)
    const url = URL.createObjectURL(source)
    const image = await loadImage(url)
    if (!image || !Number.isInteger(motion.row) || motion.row < 0 || (motion.row + 1) * info.cellHeight > image.naturalHeight ||
      motion.frames.some(frame => !Number.isInteger(frame) || frame < 0 || (frame + 1) * info.cellWidth > image.naturalWidth)) {
      throw new Error('素材读取失败或帧超出图集范围：' + name)
    }
    motions[name] = { row:motion.row, frames:motion.frames, delayMs:motion.delayMs || 145, url }
  }
  return { id:info.id, name:info.displayName, color:'blue', cellWidth:info.cellWidth, cellHeight:info.cellHeight, motions }
}

async function loadSelection(panel, field) {
  const files = Array.from(field.files)
  const view = panel.view
  importError = ''
  if (!files.length) return
  try {
    if (field.name === 'role-folder') {
      roleDraft = await importRole(files)
    } else if (field.name === 'avatar') {
      avatarDraft = ''
      const url = URL.createObjectURL(files[0])
      if (!await loadImage(url)) throw new Error('无法读取这张图片，请换一张试试。')
      avatarDraft = url
    } else {
      actionDraft = undefined
      const role = roles[libraryRoleId]
      const url = URL.createObjectURL(files[0])
      const image = await loadImage(url)
      if (!image || !/\.webp$/i.test(files[0].name)) throw new Error('请选择可读取的 WebP 图集。')
      if (image.naturalHeight !== role.cellHeight || !image.naturalWidth || image.naturalWidth % role.cellWidth) {
        throw new Error('图集须为横向单行，宽度为单帧宽度的整数倍。')
      }
      const count = image.naturalWidth / role.cellWidth
      if (count > 32) throw new Error('预览支持最多 32 帧。')
      actionDraft = { filename:files[0].name, row:0, frames:Array.from({length:count}, (_, index) => index), delayMs:145, url }
    }
  } catch (error) {
    if (field.name === 'role-folder') roleDraft = undefined
    importError = error.message
  }
  if (panel.view === view) drawPanel(panel)
}

navigation.addEventListener('click', event => {
  const tab = event.target.closest('[data-section]')
  if (tab) showSection(tab.dataset.section)
})
board.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (!target) return
  const panel = panels[target.closest('[data-panel]').dataset.panel]
  commands[target.dataset.action](panel, target.dataset.value)
})
board.addEventListener('submit', event => {
  event.preventDefault()
  const form = event.target
  const panel = panels[form.closest('[data-panel]').dataset.panel]
  submissions[form.dataset.form](panel, form, new FormData(form))
})
board.addEventListener('input', event => {
  const field = event.target
  const region = field.closest('[data-panel]')
  if (field.hasAttribute('data-search')) {
    const query = field.value.trim().toLowerCase()
    const rows = [...region.querySelectorAll('[data-keywords]')]
    rows.forEach(row => { row.hidden = !row.dataset.keywords.includes(query) })
    region.querySelector('[data-no-results]').hidden = rows.some(row => !row.hidden) || !query
  } else if (field.name === 'message') {
    composerDrafts.set(panels[region.dataset.panel].active, field.value)
    field.form.querySelector('[type="submit"]').disabled = !field.value.trim()
  } else if (field.name === 'nickname') {
    field.form.querySelector('[type="submit"]').disabled = !field.value.trim() || field.value.trim() === people.me.name
    field.form.querySelector('[data-status]').hidden = true
  } else if (field.name === 'confirm') {
    field.removeAttribute('aria-invalid')
  } else if (field.name === 'end' || field.name === 'start') {
    field.form.elements.end.setCustomValidity('')
  }
})
board.addEventListener('change', event => {
  const field = event.target
  const region = field.closest('[data-panel]')
  const panel = panels[region.dataset.panel]
  if (field.type === 'file') void loadSelection(panel, field)
  if (field.name === 'action-role') selectLibraryRole(field.value, '[name="action-role"]')
  if (field.name === 'frequency') field.form.querySelector('[data-schedule]').innerHTML = scheduleFields(field.value)
  if (field.name === 'reminder-toggle') {
    const item = reminders.find(item => item.id === Number(field.value))
    item.enabled = field.checked
    drawPanel(panel, `[name="reminder-toggle"][value="${item.id}"]`)
  }
})
board.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey && event.target.name === 'message') {
    event.preventDefault()
    if (event.target.value.trim()) event.target.form.requestSubmit()
  }
  const panel = panels[event.target.closest('[data-panel]')?.dataset.panel]
  if (event.key === 'Escape' && panel?.view) setView(panel, '')
})
board.addEventListener('contextmenu', event => {
  if (!event.target.closest('[data-panel="desktop"] .stage')) return
  event.preventDefault()
  commands['desktop-menu'](panels.desktop)
})

showSection(section)

const feedbackPreview = document.querySelector('#feedback-preview')
if (globalThis.petFeedback) {
  feedbackPreview.hidden = false
  feedbackPreview.addEventListener('click', async (event) => {
    const button = event.target.closest('button')
    if (!button) return
    const feedback = globalThis.petFeedback
    const callout = feedbackPreview.querySelector('wa-callout')
    switch (button.dataset.feedbackPreview) {
      case 'toast': feedback.toast('角色已导入。'); break
      case 'confirm':
        if (await feedback.confirm({
          title: '删除提醒', message: '删除「喝水」提醒？', detail: '这台电脑将不再弹出这条提醒。',
          confirmLabel: '删除提醒', destructive: true,
        })) feedback.toast('提醒已删除。')
        break
      case 'error': feedback.callout(callout, '暂时无法读取提醒，请重试。'); break
      default: feedback.callout(callout); feedbackPreview.open = false
    }
  })
}
