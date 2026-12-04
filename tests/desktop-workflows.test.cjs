const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const test = require('node:test')

test('desktop menu drives role picker and home hearts enforce zero, one and many recipient modes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-workflow-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(__dirname, '..')
  const listeners = new EventEmitter()
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, dock: { hide() {} }, setName() {}, getPath: () => dir, setPath() {},
    requestSingleInstanceLock: () => true, whenReady: async () => {}, setAppUserModelId() {}, focus() {}, quit() {},
  })
  const windows = [], handlers = new Map()
  const incomingActions = [], noticeMotions = [], localPlayback = [], saveDialogs = []
  let saveReference
  const referencePng = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(referencePng)
  referencePng.writeUInt32BE(192, 16)
  referencePng.writeUInt32BE(208, 20)
  let delayRole
  let finishRole
  let finishIncomingAction
  let tray, friends = [], dialogCalls = [], rendered = [], chatModes = []
  const aid = 'a'.repeat(24), bid = 'b'.repeat(24), cid = 'c'.repeat(24)
  const owner = { id: aid, username: 'fixture-owner', nickname: '测试用户', roleId: 'jingjing' }
  let currentAccount = owner
  const makeFriend = (id, nickname) => ({
    id: aid + ':' + id, conversationId: 'pet-friends:' + aid + ':' + id,
    status: 'active', canSend: true, peer: { id, nickname },
  })
  class Window extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.bounds = { x: 0, y: 0, width: opts.width, height: opts.height }
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, isDestroyed: () => false, isLoadingMainFrame: () => Boolean(this.loading), setWindowOpenHandler() {},
        executeJavaScript: async () => 'data:image/png;base64,' + referencePng.toString('base64'),
        send: (name, ...args) => {
          if (name === 'pet:check-role') {
            const finish = (ok = true) => {
              if (ok && args[2]) rendered.push(args[1].id)
              listeners.emit('pet:role-checked', this.event(), args[0], ok)
            }
            if (delayRole && args[2]) finishRole = finish
            else queueMicrotask(finish)
          }
          if (name === 'pet:chat-mode') chatModes.push(args[0])
          if (name === 'pet:motion') noticeMotions.push(args)
          if (name === 'pet:local-action') localPlayback.push(args[0])
          if (name === 'pet:incoming-text' || name === 'pet:incoming-heart') incomingActions.push([name, args[0]])
        },
      })
      windows.push(this)
    }
    event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
    loadFile(p) {
      this.name = path.basename(p)
      this.loading = true
      queueMicrotask(() => {
        this.webContents.emit('did-start-loading')
        this.webContents.emit('did-finish-load')
        this.emit('ready-to-show')
        // Match Electron 45: the main frame is still loading in did-finish-load.
        this.loading = false
        this.webContents.emit('did-stop-loading')
        this.webContents.emit('did-stop-loading')
      })
      return Promise.resolve()
    }
    loadURL() { return Promise.resolve() }
    isDestroyed() { return false }
    isVisible() { return Boolean(this.visible) }
    isFocused() { return true }
    getBounds() { return this.bounds }
    setPosition(x, y) { this.bounds = { ...this.bounds, x, y } }
    setSize() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} focus() {} moveTop() {}
    show() { this.showInactive() }
    showInactive() { this.visible = true; this.emit('show') }
    hide() { this.visible = false; this.emit('hide') }
    destroy() { this.emit('closed') }
    close() { this.destroy() }
  }
  class Tray {
    constructor() { tray = this }
    setToolTip() {} setImage() {}
    setContextMenu(menu) { this.menu = menu }
  }
  const sent = []
  const externalPages = []
  let chatOptions
  let cooldownResult
  const chat = {
    friends: async () => ({ ok: true, data: { friendships: friends, requests: [] } }),
    send: async (d) => { sent.push(d); return cooldownResult ?? { ok: true, data: { ...d } } },
    socialCapabilities: async () => ({ ok: false }),
    rolePreferences: async (role, update) => ({ ok:true, data:{ roleKey:role,items:update?.items || [],revision:0,defaults:[] } }),
    refresh() {}, resume() {}, pause() {}, accessChanged() {},
  }
  const electron = {
    app, BrowserWindow: Window, Tray,
    shell: { openExternal: async (url) => { externalPages.push(url) } },
    dialog: {
      async showMessageBox(_, opts) { dialogCalls.push(opts) },
      async showSaveDialog(window, opts) {
        saveDialogs.push({ window, opts })
        return saveReference?.() ?? { canceled: true }
      },
    },
    Menu: { buildFromTemplate: (m) => m }, nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    ipcMain: { on: listeners.on.bind(listeners), handle: (name, fn) => handlers.set(name, fn) },
    powerMonitor: new EventEmitter(),
    screen: Object.assign(new EventEmitter(), {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 900 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 900 } }),
    }),
  }
  function compileHelper(name) {
    const code = ts.transpileModule(fs.readFileSync(path.join(root,'src',name+'.ts'),'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const localModule = {exports:{}}
    vm.runInNewContext(code,{module:localModule,exports:localModule.exports,require:()=>({PRODUCTION_ORIGIN:'https://fixture.test'})})
    return localModule.exports
  }
  const { createTextMessageNudge, chatActionsForPoll, chatActionTimeLeft, createReceivedHeartQueue } = compileHelper('pet-chat')
  const roleReports = []
  const substitutes = {
    electron,
    './account-session': { createAccountSession: (_file, changed) => ({
      getToken: () => currentAccount ? 'fixture-token' : undefined,
      getAccount: () => currentAccount, verify: async () => {}, dispose() {},
      logout: () => { currentAccount = undefined; changed() },
      login: async (username) => { currentAccount = username === 'fixture-other' ? { ...owner, id: bid } : owner; changed(); return true },
    }) },
    './pet-lifecycle': { createPetLifecycle: () => ({ start: async () => false, stop() {}, menuItems: () => [] }) },
    './official-actions': { createOfficialActions: () => ({ reportRole: async (_token, id, _signal, source) => { roleReports.push([id, source]); return true }, clear() {} }) },
    './updates': { createWindowsUpdater: () => ({ menu() {}, dispose() {}, accessChanged() {} }) },
    './typing': { watchTyping: () => () => {} },
    './pet-chat': {
      chatPresets: { water: '喝水' }, createPetChat: (opts) => { chatOptions = opts; return chat }, createTextMessageNudge, chatActionsForPoll, isChatMessageId: () => true, isGroupChatId: (id) => typeof id === 'string' && /^pet-group:[a-f0-9]{24}$/.test(id), chatActionTimeLeft,
      createReceivedHeartQueue,
    },
  }
  const modules = new Map()
  function requireLocal(name) {
    if (name in substitutes) return substitutes[name]
    if (!name.startsWith('.')) return require(name)
    if (modules.has(name)) return modules.get(name).exports
    const file = path.resolve(root, 'src', name + '.ts')
    const s = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const module = { exports: {} }
    modules.set(name, module)
    vm.runInNewContext(s, {
      module, exports: module.exports, require: requireLocal, __dirname: path.join(root, 'src'),
      process: { ...process, env: {}, platform: 'darwin' }, URL, Buffer, AbortController, crypto: require('node:crypto'),
      setTimeout: (fn, ms) => ms === 1600 ? (finishIncomingAction = fn) : setTimeout(fn, ms),
      clearTimeout: (id) => { if (typeof id === 'function') finishIncomingAction = undefined; else clearTimeout(id) },
      setInterval: () => 0, clearInterval, console,
    })
    return module.exports
  }
  requireLocal('./main')
  const wait = async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)) }
  await wait()
  assert.deepEqual(rendered, ['jingjing'], 'cold startup must paint once after the main frame stops loading')
  assert.deepEqual(roleReports, [['jingjing','bootstrap']])
  tray.menu.find((item) => item.label === '角色选择…').click()
  await wait()
  const chooser = windows.find((w) => w.name === 'role-picker.html')
  assert.equal(handlers.get('pet:roles-list')(chooser.event()).length, 3)
  delayRole = true
  const pendingRole = handlers.get('pet:roles-select')(chooser.event(), 'xingjiuqi')
  assert.equal(rendered.at(-1), 'jingjing')
  assert.equal(handlers.get('pet:roles-list')(chooser.event()).find((entry) => entry.selected).id, 'jingjing')
  assert.ok(tray.menu.some((item) => item.label === '隐藏婧婧'))
  finishRole(false)
  await assert.rejects(pendingRole, /未能切换/)
  assert.equal(rendered.at(-1), 'jingjing')
  const validRole = handlers.get('pet:roles-select')(chooser.event(), 'xingjiuqi')
  finishRole()
  await validRole
  assert.deepEqual(roleReports, [['jingjing','bootstrap'], ['xingjiuqi','selection']])
  delayRole = false
  assert.equal(rendered.at(-1), 'xingjiuqi')
  assert.equal(handlers.get('pet:roles-list')(chooser.event()).find((entry) => entry.selected).id, 'xingjiuqi')
  assert.ok(tray.menu.some((item) => item.label === '隐藏醒酒器'))
  const pet = windows.find((w) => w.name === 'pet.html')
  listeners.emit('pet:chat-open', pet.event())
  await wait()
  const conversationWindow = windows.find((w) => w.name === 'chat.html')
  const conversationId = makeFriend(bid, '好友 B').conversationId
  const now = Date.now()
  const message = (id, kind, extra) => ({ id, conversationId, kind, sender: 'admin', createdAt: new Date(now).toISOString(), ...extra })
  const incoming = (messages) => chatOptions.onPoll({messages, unread:false, serverTime:now})
  incoming([message(aid, 'text')])
  assert.deepEqual(incomingActions, [['pet:incoming-text', 1]])
  listeners.emit('pet:incoming-action-result', pet.event(), 1, true)
  finishIncomingAction()

  const bubble = windows.find((w) => w.name === 'bubble.html')
  incoming([message(bid, 'reminder', { preset: 'water' })])
  // Cursor-only hearts arrive through the same recent-heart lane after client authorization.
  chatOptions.onPoll({ messages: [], recentHearts: [message(cid, 'heart')], unread: false, serverTime: now })
  assert.equal(bubble.isVisible(), true)
  assert.deepEqual(incomingActions.at(-1), ['pet:incoming-heart', 2])
  const played = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).accounts[aid].chatActions ?? []
  assert.equal(played().includes(cid), false)
  listeners.emit('pet:incoming-action-result', pet.event(), 2, false)
  listeners.emit('pet:incoming-action-ready', pet.event())
  assert.equal(bubble.isVisible(), true)
  assert.deepEqual(incomingActions.at(-1), ['pet:incoming-heart', 3])

  pet.hide()
  listeners.emit('pet:incoming-action-result', pet.event(), 3, false)
  incoming([message(cid, 'heart')])
  assert.equal(incomingActions.length, 3)
  assert.equal(played().includes(cid), false)
  pet.showInactive()
  assert.deepEqual(incomingActions.at(-1), ['pet:incoming-heart', 4])
  listeners.emit('pet:incoming-action-result', conversationWindow.event(), 4, true)
  listeners.emit('pet:incoming-action-result', pet.event(), 3, true)
  assert.equal(played().includes(cid), false)
  listeners.emit('pet:incoming-action-result', pet.event(), 4, true)
  finishIncomingAction()
  incoming([message(cid, 'heart')])
  assert.equal(incomingActions.length, 4)
  assert.equal(played().filter((id) => id === cid).length, 1)
  listeners.emit('pet:dismiss', bubble.event())
  const motionsBefore = noticeMotions.length
  incoming([message('d'.repeat(24), 'reminder', { text:'跨角色提醒', reminderId:'motion-water',
    reminderAction:{id:'motion-water',roleKey:'jingjing',motion:'water'} })])
  assert.equal(bubble.isVisible(), true,'role mismatch still shows text')
  assert.equal(noticeMotions.length,motionsBefore,'role mismatch cannot incorrectly play wave or water')
  listeners.emit('pet:dismiss', bubble.event())
  incoming([message('e'.repeat(24), 'reminder', { text:'喝水啦', reminderId:'motion-water',
    reminderAction:{id:'motion-water',roleKey:'xingjiuqi',motion:'water'} })])
  assert.equal(bubble.isVisible(),true)
  assert.deepEqual(noticeMotions.at(-1),['water',true])
  listeners.emit('pet:dismiss', bubble.event())
  const write = handlers.get('pet:chat-send')
  const heart = { kind: 'heart', clientId: '12345678-1234-1234-1234-123456789abc' }
  await write(pet.event(), heart); await wait()
  assert.equal(chatModes.at(-1), 'contacts')
  assert.equal(sent.length, 0)
  friends = [makeFriend(bid, '好友 B'), makeFriend(cid, '好友 C')]
  await write(pet.event(), heart)
  assert.equal(chatModes.at(-1), 'heart')
  assert.equal(sent.length, 0)
  friends = [makeFriend(bid, '好友 B')]
  const reply = await write(pet.event(), heart)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].conversationId, friends[0].conversationId)
  assert.equal(reply.ok, true)
  assert.equal(reply.message, undefined, 'desktop heart does not produce visible success prose')
  assert.equal(dialogCalls.length, 0)
  friends = [makeFriend(bid,'好友 B')]
  cooldownResult = {ok:false, message:'发送太快了，请等 3 秒再试。', retryAfterSeconds:3}
  const beforeDialogs = dialogCalls.length
  const limited = await write(pet.event(), heart)
  assert.equal(limited.ok,false)
  assert.match(limited.message,/3 秒/)
  assert.equal(dialogCalls.length,beforeDialogs)

  const savedChat = () => JSON.parse(fs.readFileSync(path.join(dir, 'chat-data', aid + '.json'), 'utf8'))
  let reopened = windows.findLast((window) => window.name === 'chat.html')
  for (const view of ['contacts', 'groups', conversationId, 'pet-group:' + cid, 'directory']) {
    listeners.emit('pet:chat-remember-view', reopened.event(), view)
    assert.equal(savedChat().view, view)
    listeners.emit('pet:chat-close', reopened.event())
    listeners.emit('pet:chat-open', pet.event())
    await wait()
    reopened = windows.findLast((window) => window.name === 'chat.html')
    assert.equal(chatModes.at(-1), view)
  }
  const reminderMenu = '我的定时提醒…'
  tray.menu.find((item) => item.label === reminderMenu).click()
  await wait()
  const personal = windows.findLast((window) => window.name === 'personal-reminders.html')
  const readLocal = handlers.get('pet:personal-reminders-list')
  const saveLocal = handlers.get('pet:personal-reminders-save')
  assert.equal((await readLocal(personal.event())).rules.length, 6)
  assert.equal(saveLocal(pet.event(), []).ok, false, 'other desktop windows cannot edit reminders')
  assert.equal(saveLocal(personal.event(), [null]).ok, false, 'invalid snapshots are rejected')
  assert.equal(saveLocal(personal.event(), []).ok, true)
  assert.equal((await readLocal(personal.event())).rules.length, 0, 'an empty list explicitly silences all personal reminders')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).accounts[aid].localReminderRules, [])
  // Publicly cached actions aren't considered equipped until enabled in this account/role.
  const { LocalActionLibrary } = requireLocal('./local-actions')
  const alpha = Buffer.from(fs.readFileSync(path.join(root,'tests','local-actions.test.cjs'),'utf8').match(/const alpha = Buffer.from\('([^']+)'/)[1], 'base64')
  const sample = {id:'5afb1b86-6651-471b-888a-e6c8454d758a',roleId:'xingjiuqi',name:'咖啡',
    frameWidth:192,frameHeight:208,frameCount:8,frameMs:90,publicAssetId:'9'.repeat(24)}
  await new LocalActionLibrary(dir).installPublic(sample,alpha)
  tray.menu.find((item)=>item.label === '动作').submenu.find((item)=>item.label === '打开动作库…').click()
  await wait()
  const actionsWindow = windows.findLast((window)=>window.name === 'local-actions.html')
  const beforeAi = windows.length
  listeners.emit('pet:actions-ai-preview', pet.event())
  assert.equal(windows.length, beforeAi, 'other windows cannot open the AI preview')
  listeners.emit('pet:actions-ai-preview', actionsWindow.event())
  await wait()
  const aiPreview = windows.findLast((window) => window.name === 'ai-studio.html')
  assert.ok(aiPreview?.isVisible())
  assert.equal(aiPreview.options.parent, actionsWindow)
  assert.equal(aiPreview.options.webPreferences.preload, undefined, 'static preview has no app bridge')
  assert.equal(aiPreview.options.webPreferences.sandbox, true)
  listeners.emit('pet:actions-ai-preview', actionsWindow.event())
  assert.equal(windows.length, beforeAi + 1, 'reopening focuses the existing preview')
  const aiMenu = tray.menu.find((item) => item.label === 'AI 创作…')
  assert.equal(typeof aiMenu?.click, 'function', 'AI creation is a top-level native menu item')
  aiPreview.close()
  aiMenu.click()
  await wait()
  const nativeAiPreview = windows.findLast((window) => window.name === 'ai-studio.html')
  assert.notEqual(nativeAiPreview, aiPreview)
  assert.equal(nativeAiPreview.options.parent, undefined, 'native entry does not need the action library')
  assert.ok(nativeAiPreview.isVisible())
  const downloadReference = handlers.get('pet:actions-reference-download')
  const downloadSkill = handlers.get('pet:actions-skill-download')
  assert.throws(() => downloadReference(pet.event(), sample.roleId), /重新打开动作库/)
  assert.throws(() => downloadSkill(actionsWindow.event(), 'unselected-role'), /重新打开动作库/)
  assert.equal((await downloadReference(actionsWindow.event(), sample.roleId)).canceled, true)
  assert.equal(saveDialogs.at(-1).window, actionsWindow)
  assert.match(saveDialogs.at(-1).opts.defaultPath, /醒酒器.*192x208.*png/)
  const roleId = (await handlers.get('pet:actions-role')(actionsWindow.event(), 'jingjing')).id
  const pngPath = path.join(dir, 'selected-role.png')
  saveReference = () => ({ canceled: false, filePath: pngPath })
  assert.equal((await downloadReference(actionsWindow.event(), roleId)).canceled, false)
  assert.match(saveDialogs.at(-1).opts.defaultPath, /婧婧/)
  assert.deepEqual(fs.readFileSync(pngPath), referencePng)
  const stalePng = path.join(dir, 'stale-role.png')
  saveReference = () => {
    handlers.get('pet:actions-role')(actionsWindow.event(), sample.roleId)
    return { canceled: false, filePath: stalePng }
  }
  assert.equal((await downloadReference(actionsWindow.event(), roleId)).canceled, true)
  assert.equal(fs.existsSync(stalePng), false, 'a pending dialog cannot write after the role has changed')
  assert.deepEqual(externalPages, [], 'opening the action library does not open the site')
  await downloadSkill(actionsWindow.event(), sample.roleId)
  assert.deepEqual(externalPages.splice(0), [
    'https://github.com/giovan110109-blip/generate-giovan-pet-action/raw/refs/heads/main/generate-giovan-pet-action.zip',
  ])
  const assemble = handlers.get('pet:actions-assembly-local')
  await assert.rejects(assemble(pet.event(),sample.roleId,sample.id,true),/重新打开动作库/)
  assert.equal((await readLocal(personal.event())).actions.length,0)
  const priorMessages = sent.length
  await handlers.get('pet:actions-try-out')(actionsWindow.event(),sample.roleId,sample.id)
  assert.equal(sent.length,priorMessages,'trial playback never sends a chat message')
  assert.equal(localPlayback.at(-1).name,'咖啡')
  await assemble(actionsWindow.event(),sample.roleId,sample.id,true)
  assert.equal((await readLocal(personal.event())).actions[0].id,sample.id)
  await assemble(actionsWindow.event(),sample.roleId,sample.id,null)
  assert.equal((await readLocal(personal.event())).actions.length,0)
  const features = ['桌宠聊天', '角色选择…', 'AI 创作…', '动作', reminderMenu]
  const labels = () => tray.menu.map((item) => item.label)
  assert.ok(features.every((label) => labels().includes(label)))
  const staleMenu = tray.menu
  staleMenu.find((item) => item.label?.startsWith('账号 · ')).submenu.find((item) => item.label === '退出登录').click()
  assert.ok(features.every((label) => !labels().includes(label)))
  listeners.emit('pet:actions-ai-preview', actionsWindow.event())
  assert.equal(windows.filter((window) => window.name === 'ai-studio.html').length, 2, 'logged-out users cannot reopen the preview')
  const menuLabels = labels()
  const aboutIndex = menuLabels.indexOf('关于醒酒器')
  assert.equal(aboutIndex, menuLabels.indexOf('退出') - 1)
  assert.deepEqual(externalPages, [], 'building menu does not open the site')
  tray.menu[aboutIndex].click()
  assert.deepEqual(externalPages, ['https://www.giovan.cn'])

  const beforeGuestClick = windows.length
  staleMenu.find((item) => item.label === '角色选择…').click()
  staleMenu.find((item) => item.label === '动作').submenu.find((item) => item.label === '打开动作库…').click()
  staleMenu.find((item) => item.label === '桌宠聊天').click()
  aiMenu.click()
  staleMenu.find((item) => item.label === reminderMenu).click()
  assert.throws(() => downloadReference(actionsWindow.event(), sample.roleId), /下载|重新打开动作库/)
  assert.throws(() => downloadSkill(actionsWindow.event(), sample.roleId), /重新打开动作库/)
  assert.equal((await readLocal(personal.event())).ok, false, 'logged-out windows lose access')
  assert.equal(windows.length, beforeGuestClick, 'old native menu items cannot reopen gated windows')
  tray.menu.find((item) => item.label === '登录桌宠账号…').click()
  await wait()
  const loginWindow = windows.findLast((window) => window.name === 'account.html')
  assert.equal((await handlers.get('pet:login')(loginWindow.event(), 'fixture', 'fixture-password')).ok, true)
  assert.ok(features.every((label) => labels().includes(label)), 'logged-in features return immediately')
  tray.menu.find((item) => item.label === reminderMenu).click()
  await wait()
  assert.equal((await readLocal(windows.findLast((window) => window.name === 'personal-reminders.html').event())).rules.length, 0)
  assert.equal((await handlers.get('pet:login')(loginWindow.event(), 'fixture-other', 'fixture-password')).ok, true)
  assert.equal(saveLocal(personal.event(), []).ok, false, 'the previous account window cannot submit after switching')
  tray.menu.find((item) => item.label === reminderMenu).click()
  await wait()
  assert.equal((await readLocal(windows.findLast((window) => window.name === 'personal-reminders.html').event())).rules.length, 6)


  app.emit('before-quit')

})
