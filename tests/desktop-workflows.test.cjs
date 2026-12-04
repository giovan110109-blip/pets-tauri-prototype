const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const test = require('node:test')

for (const platform of ['darwin','win32']) {
test('desktop menu, local MCP and messaging on ' + platform, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-workflow-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const mcpInbox = path.join(dir, 'inbox')
  fs.mkdirSync(mcpInbox)
  const root = path.join(__dirname, '..')
  const listeners = new EventEmitter()
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, dock: { hide() {} }, setName() {}, getPath: () => dir, setPath() {},
    requestSingleInstanceLock: () => true, whenReady: async () => {}, setAppUserModelId() {}, focus() {}, quit() {},
  })
  const windows = [], handlers = new Map()
  const incomingActions = [], noticeMotions = [], localPlayback = [], saveDialogs = [], studioConfirmations = []
  const mcpDialogs = [], desktopToasts = [], actionChanges = []
  let saveReference, confirmStudio = 0, providerCalls = 0
  let confirmMcp = () => 0, mcpActionBytes = Buffer.alloc(0), mcpDecodeResult = ''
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
        executeJavaScript: async (code) => code.includes('帧没有透明背景') ? mcpDecodeResult : 'data:image/png;base64,' + referencePng.toString('base64'),
        send: (name, ...args) => {
          if (name === 'pet:ai-studio-confirmation') {
            studioConfirmations.push(args[0])
            queueMicrotask(()=>{
              listeners.emit('pet:ai-studio-confirmation-reply', this.event(), 'stale-id', true)
              listeners.emit('pet:ai-studio-confirmation-reply', windows[0].event(), args[0].id, true)
              listeners.emit('pet:ai-studio-confirmation-reply', this.event(), args[0].id, confirmStudio===1)
            })
          }
          if (name === 'pet:update-prompt' && this.name === 'feedback-window.html') {
            mcpDialogs.push(args[0])
            queueMicrotask(() => {
              listeners.emit('pet:update-prompt-choice', windows[0].event(), true)
              listeners.emit('pet:update-prompt-choice', this.event(), confirmMcp() === 1)
            })
          }
          if (name === 'pet:check-role') {
            const finish = (ok = true) => {
              if (ok && args[2]) rendered.push(args[1].id)
              listeners.emit('pet:role-checked', this.event(), args[0], ok)
            }
            if (delayRole && args[2]) finishRole = finish
            else queueMicrotask(finish)
          }
          if (name === 'pet:chat-mode') chatModes.push(args[0])
          if (name === 'pet:desktop-toast') desktopToasts.push(args)
          if (name === 'pet:motion') noticeMotions.push(args)
          if (name === 'pet:local-action') localPlayback.push(args[0])
          if (name === 'pet:actions-local-changed') actionChanges.push(args[0])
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
    isMinimized() { return false }
    isFocused() { return true }
    getBounds() { return this.bounds }
    setPosition(x, y) { this.bounds = { ...this.bounds, x, y } }
    hookWindowMessage() {}
    setIgnoreMouseEvents(value) { this.ignoresMouse = value }
    setSize() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} focus() {} moveTop() {}
    show() { this.showInactive() }
    showInactive() { this.visible = true; this.emit('show') }
    hide() { this.visible = false; this.emit('hide') }
    destroy() { this.emit('closed') }
    close() { this.destroy() }
  }
  class Tray extends EventEmitter {
    constructor() { super(); tray = this }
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
    rolePreferences: async (role, update) => {if(update)friendPreferenceWrites++; return {ok:true,data:{roleKey:role,items:update?.items || [],revision:0,defaults:[]}}},
    refresh() {}, resume() {}, pause() {}, accessChanged() {},
  }
  const electron = {
    app, BrowserWindow: Window, Tray,
    clipboard: { writeText: text => { mcpClipboard=text } },
    safeStorage: {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'fixture',
      encryptString: (str) => Buffer.from([...str].reverse().join('')),
      decryptString: (bytes) => [...bytes.toString()].reverse().join(''),
    },
    shell: { openExternal: async (url) => { externalPages.push(url) } },
    dialog: {
      async showMessageBox(_, opts) {
        dialogCalls.push(opts)
        return { response: confirmStudio }
      },
      async showSaveDialog(window, opts) {
        saveDialogs.push({ window, opts })
        return saveReference?.() ?? { canceled: true }
      },
    },
    Menu: { buildFromTemplate: (m) => m }, nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    ipcMain: { on: listeners.on.bind(listeners), removeListener: listeners.removeListener.bind(listeners), handle: (name, fn) => handlers.set(name, fn) },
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
    vm.runInNewContext(code,{module:localModule,exports:localModule.exports,require:id=>id==='./quick-reminder-defaults'?compileHelper('quick-reminder-defaults'):({PRODUCTION_ORIGIN:'https://fixture.test'})})
    return localModule.exports
  }
  const { createTextMessageNudge, chatActionsForPoll, chatActionTimeLeft, createReceivedHeartQueue } = compileHelper('pet-chat')
  const roleReports = []
  let actionPublications=0, friendPreferenceWrites=0
  const alienId = '8'.repeat(24)
  const alien = {id:alienId,roleId:'jingjing',kind:'action',name:'上厕所',frameWidth:192,frameHeight:208,frameCount:8,frameMs:90}
  let mcpCall, mcpStarts=0, mcpStops=0, mcpClipboard, codexTargets=[]
  const substitutes = {
    electron,
    './pets-mcp': {
      mcpRoot: () => dir,
      mcpInbox: () => mcpInbox,
      startDesktopMcp: call => { mcpStarts++; mcpCall = call; return { ready: Promise.resolve(), close() { mcpStops++ } } },
      codexMcpCommand: (_executable, adapter, target) => 'fixture-command ' + target + ' ' + adapter,
      readMcpAction: async () => mcpActionBytes,
    },
    './codex-mcp-registration': { registerCodexMcp: async (target,signal) => { codexTargets.push({target,signal}); return 'registered' } },
    './public-assets': {
      publicActionLocalId: id => id===alienId ? '95f7ba03-fc47-4507-b3c4-79649224cbed' : '86c0bc36-b614-4ee3-98e4-a6fa493ad701',
      createPublicAssets: () => ({
        list: async () => ({items:[alien]}),
        manifest: async id => {assert.equal(id,alienId);return alien},
        download: async () => {throw new Error('cross-role action must not download')},
        publish: async (_token,metadata,files)=>{
          actionPublications++
          assert.equal(metadata.roleId,'xingjiuqi')
          assert.equal(metadata.name,'本机 AI 动作')
          assert.ok(files.get('sheet.webp').length>0)
          return {...metadata,id:'6'.repeat(24)}
        },
      }),
    },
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
      process: { ...process, env: { PETS_ENABLE_AI_STUDIO: '1' }, platform }, URL, Buffer, AbortController, AbortSignal, crypto: require('node:crypto'),
      setTimeout: (fn, ms) => ms === 1600 ? (finishIncomingAction = fn) : setTimeout(fn, ms),
      clearTimeout: (id) => { if (typeof id === 'function') finishIncomingAction = undefined; else clearTimeout(id) },
      setInterval: () => 0, clearInterval, console,
    })
    return module.exports
  }
  requireLocal('./main')
  const wait = async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)) }
  await wait()
  assert.equal(mcpStarts,0,'no MCP listener until explicitly enabled')
  tray.menu.find(item=>item.label==='本机 MCP…').click()
  await wait()
  const settingsMcp=windows.find(w=>w.name==='mcp-settings.html')
  assert.ok(settingsMcp.isVisible())
  assert.equal(settingsMcp.options.alwaysOnTop,false)
  const settingsGet=handlers.get('pet:mcp-get'), settingsSet=handlers.get('pet:mcp-set'), settingsCopy=handlers.get('pet:mcp-copy')
  const settingsEvent=settingsMcp.event()
  assert.equal(settingsGet(settingsEvent).status,'off')
  assert.equal(settingsGet(settingsEvent).shell,platform==='win32'?'PowerShell':'终端')
  assert.throws(()=>settingsSet(windows[0].event(),true), /重新登录/)
  assert.throws(()=>settingsCopy(settingsEvent), /先启用/)
  assert.equal(settingsSet(settingsEvent,true).status,'starting')
  await wait()
  assert.equal(settingsGet(settingsEvent).status,'ready')
  const settingsConnect=handlers.get('pet:mcp-connect')
  await assert.rejects(settingsConnect(windows[0].event()),/重新登录/)
  assert.equal(await settingsConnect(settingsEvent),'registered')
  assert.equal(codexTargets.length,1)
  assert.equal(codexTargets[0].target.platform,platform)
  assert.match(codexTargets[0].target.adapter,/pets-mcp\.js$/)
  settingsCopy(settingsEvent)
  assert.match(mcpClipboard,/fixture-command .*pets-mcp\.js$/)
  assert.ok(mcpClipboard.startsWith('fixture-command '+platform+' '))
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'state.json'))).accounts[aid].mcpEnabled,true)
  const oldMcp=mcpCall
  assert.equal(settingsSet(settingsEvent,false).status,'off')
  assert.equal(mcpStops,1)
  await assert.rejects(oldMcp('pets_list_roles',{},new AbortController().signal),/请先登录/)
  settingsSet(settingsEvent,true)
  await wait()
  assert.equal(mcpStarts,2)
  const listedMcp=(await mcpCall('pets_list_roles',{},new AbortController().signal)).roles
  assert.equal(listedMcp.find(r=>r.selected).id,'jingjing')
  assert.equal(listedMcp.length,3)
  const referenceMcp=await mcpCall('pets_get_role_reference',{roleId:'xingjiuqi'},new AbortController().signal)
  assert.equal(referenceMcp.frameWidth,192)
  assert.equal(referenceMcp.frameHeight,208)
  assert.equal(referenceMcp.exported,false)
  assert.equal('imageUrl' in referenceMcp,false)
  await assert.rejects(mcpCall('pets_get_role_reference',{roleId:'not-a-role'},new AbortController().signal),/未安装/)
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
  const removeLocalRole=handlers.get('pet:roles-remove-local')
  assert.throws(()=>removeLocalRole(windows[0].event(),'jingjing'),/重新登录/)
  assert.throws(()=>removeLocalRole(chooser.event(),'xingjiuqi'),/正在使用|内置角色/)
  assert.throws(()=>removeLocalRole(chooser.event(),'jingjing'),/内置角色/)
  const testRoleSource=path.join(mcpInbox,'fixture-removable-role')
  fs.cpSync(path.join(root,'assets','roles','jingjing'),testRoleSource,{recursive:true})
  const testRoleFile=path.join(testRoleSource,'pet.json')
  const testRole=JSON.parse(fs.readFileSync(testRoleFile))
  testRole.id='fixture-removable-role'
  fs.writeFileSync(testRoleFile,JSON.stringify(testRole))
  const importRole=()=>mcpCall('pets_import_role',{folderName:testRole.id},new AbortController().signal)
  assert.equal((await importRole()).imported,false)
  assert.ok(!handlers.get('pet:roles-list')(chooser.event()).some(r=>r.id===testRole.id))
  const reportedBeforeImport=roleReports.length
  confirmMcp=()=>1
  assert.equal((await importRole()).roleId,testRole.id)
  confirmMcp=()=>0
  assert.match(mcpDialogs.at(-1).message,new RegExp(testRole.displayName))
  assert.ok(handlers.get('pet:roles-list')(chooser.event()).some(r=>r.id===testRole.id))
  assert.equal(handlers.get('pet:roles-list')(chooser.event()).find(r=>r.selected).id,'xingjiuqi')
  assert.equal(roleReports.length,reportedBeforeImport,'a private role import never selects or reports the role')
  await assert.rejects(importRole(),/角色 ID 已存在/)
  const reportedBeforeRemoval=roleReports.length
  assert.equal(removeLocalRole(chooser.event(),testRole.id).cleanupPending,false)
  assert.ok(!handlers.get('pet:roles-list')(chooser.event()).some(r=>r.id===testRole.id))
  assert.ok(fs.existsSync(testRoleFile),'original import source is not removed')
  assert.equal(roleReports.length,reportedBeforeRemoval,'removing a local role never sends a cloud update')
  const pet = windows.find((w) => w.name === 'pet.html')
  listeners.emit('pet:chat-open', pet.event())
  await wait()
  const conversationWindow = windows.find((w) => w.name === 'chat.html')
  const conversationId = makeFriend(bid, '好友 B').conversationId
  const now = Date.now()
  const message = (id, kind, extra) => ({ id, conversationId, kind, sender: 'admin', createdAt: new Date(now).toISOString(), ...extra })
  const incoming = (messages) => chatOptions.onPoll({messages, unread:false, serverTime:now}, messages)
  incoming([message(aid, 'text')])
  assert.deepEqual(incomingActions, [['pet:incoming-text', 1]])
  listeners.emit('pet:incoming-action-result', pet.event(), 1, true)
  finishIncomingAction()

  const bubble = windows.find((w) => w.name === 'bubble.html')
  incoming([message(bid, 'reminder', { preset: 'water' })])
  // Cursor-only hearts arrive through the same recent-heart lane after client authorization.
  chatOptions.onPoll({ messages: [], recentHearts: [message(cid, 'heart')], unread: false, serverTime: now }, [])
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
  incoming([message('1'.repeat(24),'reminder',{text:'只是文字提醒'})])
  assert.deepEqual(noticeMotions.at(-1),['wave'],'a basic text reminder still waves')
  listeners.emit('pet:dismiss',bubble.event())
  incoming([message('2'.repeat(24),'text',{interaction:'knock'})])
  assert.deepEqual(noticeMotions.at(-1),['lookAround'],'knocking still peeks, never draws from the random pool')
  listeners.emit('pet:dismiss',bubble.event())

  const write = handlers.get('pet:chat-send')
  const heart = { kind: 'heart', clientId: '12345678-1234-1234-1234-123456789abc' }
  await write(pet.event(), heart); await wait()
  assert.equal(chatModes.at(-1), 'contacts')
  assert.equal(sent.length, 0)
  friends = [makeFriend(bid, '好友 B'), makeFriend(cid, '好友 C')]
  await write(pet.event(), heart)
  assert.equal(chatModes.at(-1), 'heart')
  assert.equal(sent.length, 0)
  assert.equal(desktopToasts.length, 0, 'choosing a recipient is handled in chat')
  friends = [makeFriend(bid, '好友 B')]
  const reply = await write(pet.event(), heart)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].conversationId, friends[0].conversationId)
  assert.equal(reply.ok, true)
  await wait()
  assert.deepEqual(desktopToasts.at(-1), ['已发送爱心。', 'success'])
  const desktopToastWindow = windows.find(w => w.options.title === '醒酒器桌宠提示')
  assert.equal(desktopToastWindow.options.focusable, false)
  assert.equal(desktopToastWindow.options.skipTaskbar, true)
  assert.equal(desktopToastWindow.ignoresMouse, true)
  assert.equal(desktopToastWindow.isVisible(), true)
  assert.equal(dialogCalls.length, 0)
  friends = [makeFriend(bid,'好友 B')]
  cooldownResult = {ok:false, message:'发送太快了，请等 3 秒再试。', retryAfterSeconds:3}
  const beforeDialogs = dialogCalls.length
  const limited = await write(pet.event(), heart)
  assert.equal(limited.ok,false)
  assert.match(limited.message,/3 秒/)
  await wait()
  assert.deepEqual(desktopToasts.at(-1), ['发送太快了，请等 3 秒再试。', 'warning'])
  assert.equal(windows.filter(w => w.options.title === '醒酒器桌宠提示').length, 1)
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
    assert.equal(chatModes.at(-1), 'directory', 'ordinary open ignores the previously viewed conversation or tab')
  }
  const beforeAlreadyOpen = chatModes.length
  listeners.emit('pet:chat-open', pet.event())
  assert.equal(chatModes.length, beforeAlreadyOpen + 1, 'ordinary open resets an already open chat window')
  assert.equal(chatModes.at(-1), 'directory')
  cooldownResult = undefined
  const reminderId = 'public-action-' + '8'.repeat(24)
  const actionReminder = {kind:'reminder', text:'去上厕所', reminderId, reminderRole:'chibi-glasses',
    conversationId, clientId:'23456789-1234-1234-1234-123456789abc'}
  const actionResult = await write(reopened.event(),actionReminder)
  assert.equal(actionResult.ok,true)
  assert.equal(sent.at(-1).reminderId,reminderId,'the validated action ID must survive the desktop IPC handler')
  assert.equal(sent.at(-1).reminderRole,'chibi-glasses','the recipient role must survive the desktop IPC handler')
  const {reminderId:_id,reminderRole:_role,...textReminder}=actionReminder
  await write(reopened.event(),{...textReminder,clientId:'3456789a-1234-1234-1234-123456789abc'})
  assert.equal(sent.at(-1).reminderId,undefined,'an ordinary text reminder must not pick an action by name')
  assert.equal(sent.at(-1).reminderRole,undefined)
  const priorWrites=sent.length
  const denied=await write(reopened.event(),{...actionReminder,reminderRole:undefined})
  assert.equal(denied.ok,false)
  assert.equal(sent.length,priorWrites,'do not silently send a malformed action as text')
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
    frameWidth:192,frameHeight:208,frameCount:8,frameMs:90,publicAssetId:'9'.repeat(24),sourceRoleId:'xingjiuqi'}
  await new LocalActionLibrary(dir).installPublic(sample,alpha)
  tray.menu.find((item)=>item.label === '动作').submenu.find((item)=>item.label === '打开动作库…').click()
  await wait()
  const actionsWindow = windows.findLast((window)=>window.name === 'local-actions.html')
  const staleId = '95f7ba03-fc47-4507-b3c4-79649224cbed'
  await new LocalActionLibrary(dir).installPublic({...sample,id:staleId,name:alien.name,sourceRoleId:undefined,publicAssetId:alienId},alpha)
  assert.deepEqual(Array.from(await handlers.get('pet:actions-list')(actionsWindow.event(),sample.roleId), x=>x.id),[sample.id])
  await assert.rejects(handlers.get('pet:actions-load')(actionsWindow.event(),sample.roleId,staleId),/不.*当前角色|无法确认/)
  const crossRolePage = await handlers.get('pet:actions-cloud-list')(actionsWindow.event())
  assert.equal(crossRolePage.items[0].compatible,false)
  assert.equal(crossRolePage.items[0].incompatibility,'其他角色')
  await assert.rejects(handlers.get('pet:actions-cloud-install')(actionsWindow.event(),alienId),/未绑定/)
  assert.ok((await new LocalActionLibrary(dir).list(sample.roleId)).some(x=>x.id===staleId),'old cache is preserved')
  const privateLib=new LocalActionLibrary(dir,()=>aid)
  mcpActionBytes=alpha
  const mcpAction={roleId:sample.roleId,fileName:'tea.webp',name:'抿茶',frameMs:150}
  const importAction=(signal=new AbortController().signal)=>mcpCall('pets_import_action',mcpAction,signal)
  const beforeMcpDialogs=mcpDialogs.length
  mcpDecodeResult='第 2 帧没有透明背景。'
  await assert.rejects(importAction(),/第 2 帧没有透明背景/)
  assert.equal(mcpDialogs.length,beforeMcpDialogs)
  mcpDecodeResult=''
  assert.equal((await importAction()).imported,false)
  const canceledImport=new AbortController()
  confirmMcp=()=>{ canceledImport.abort(); return 1 }
  assert.equal((await importAction(canceledImport.signal)).imported,false)
  assert.ok(!(await privateLib.list(sample.roleId)).some(x=>x.name===mcpAction.name))
  confirmMcp=()=>1
  const imported=await importAction()
  confirmMcp=()=>0
  assert.equal(imported.imported,true)
  assert.equal(imported.action.frameMs,150)
  assert.equal(imported.action.frameCount,8)
  assert.match(mcpDialogs.at(-1).message,/抿茶.*醒酒器/)
  assert.deepEqual(actionChanges,[sample.roleId])
  assert.ok((await handlers.get('pet:actions-list')(actionsWindow.event(),sample.roleId)).some(x=>x.id===imported.action.id))
  assert.ok(!(await new LocalActionLibrary(dir,()=>bid).list(sample.roleId)).some(x=>x.id===imported.action.id))
  assert.equal(actionPublications,0)
  const unpublished=await privateLib.saveGenerated({id:sample.roleId,frameWidth:192,frameHeight:208},'本机 AI 动作',90,alpha,aid,()=>true)
  const publish=handlers.get('pet:actions-publish-local')
  await assert.rejects(publish(pet.event(),sample.roleId,unpublished.id),/账号或角色/)
  assert.equal(actionPublications,0)
  const shared=await publish(actionsWindow.event(),sample.roleId,unpublished.id)
  assert.equal(shared.id,unpublished.id)
  assert.equal(shared.publicAssetId,'6'.repeat(24))
  assert.equal(shared.sourceRoleId,unpublished.roleId)
  assert.equal(friendPreferenceWrites,0,'publishing never enables friend reminders')
  assert.equal((await publish(actionsWindow.event(),sample.roleId,unpublished.id)).publicAssetId,shared.publicAssetId)
  assert.equal(actionPublications,1)
  assert.equal((await new LocalActionLibrary(dir,()=>bid).list(sample.roleId)).some(x=>x.id===shared.id),false)
  const enabled=await handlers.get('pet:actions-assembly-friends')(actionsWindow.event(),sample.roleId,[{id:'public-action-'+shared.publicAssetId}],0)
  assert.equal(enabled.ok,true)
  assert.equal(friendPreferenceWrites,1)
  const autoPublicId = '7'.repeat(24), cacheDir=path.join(dir,'random-public-actions',sample.roleId)
  const digest=require('node:crypto').createHash('sha256').update(alpha).digest('hex')
  fs.mkdirSync(cacheDir,{recursive:true})
  const cachedPublic=(id,roleId=sample.roleId)=>({id,roleId,kind:'action',name:'公开抱花',frameWidth:192,frameHeight:208,
    frameCount:8,frameMs:90,bytes:alpha.length,sha256:digest})
  // This action was warmed in the public cache, not imported/equipped by the user.
  fs.writeFileSync(path.join(cacheDir,autoPublicId+'.webp'),alpha)
  fs.writeFileSync(path.join(cacheDir,'index.json'),JSON.stringify({
    items:[cachedPublic(autoPublicId),cachedPublic(sample.publicAssetId),cachedPublic(alienId,'jingjing')],
    available:[autoPublicId,sample.publicAssetId],
  }))
  const preview=handlers.get('pet:social-photo-preview')
  assert.equal((await preview(pet.event(),'idle')).ok,false,'only the chat window can preview photos')
  const photo=await preview(reopened.event(),'idle')
  assert.ok(photo.ok)
  assert.ok(photo.motions.includes('runRight'),'system motions remain selectable for a photo')
  const photoIds=Array.from(photo.extras,x=>x.id)
  assert.ok(photoIds.includes(imported.action.id),'private current-role action is selectable')
  assert.ok(photoIds.includes('public:'+autoPublicId),'background-cached public action is selectable')
  assert.equal(photoIds.filter(x=>x==='public:'+sample.publicAssetId).length,1,'manual and background caches are deduplicated')
  assert.ok(!photoIds.includes('public:'+alienId),'other roles do not leak into the selector')
  assert.ok(Array.from(await handlers.get('pet:idle-action-ids')(pet.event(),sample.roleId)).includes('public:'+autoPublicId))
  const publicPose=await preview(reopened.event(),'extra:public:'+autoPublicId)
  assert.equal(publicPose.sheet,'data:image/webp;base64,'+alpha.toString('base64'))
  assert.equal(publicPose.width,192)
  assert.equal(publicPose.column,4)
  assert.equal((await preview(reopened.event(),'extra:public:'+alienId)).ok,false)
  assert.equal(friendPreferenceWrites,1,'previewing does not write any permissions')
  const beforeAi = windows.length
  listeners.emit('pet:actions-ai-preview', pet.event())
  assert.equal(windows.length, beforeAi, 'other windows cannot open the AI preview')
  listeners.emit('pet:actions-ai-preview', actionsWindow.event())
  await wait()
  const aiPreview = windows.findLast((window) => window.name === 'ai-studio.html')
  assert.ok(aiPreview?.isVisible())
  assert.equal(aiPreview.options.parent, undefined, 'the floating action library is not the native parent')
  assert.equal(aiPreview.options.alwaysOnTop, false)
  assert.equal(actionsWindow.isVisible(), false, 'the floating launcher does not cover the workbench')
  assert.match(aiPreview.options.webPreferences.preload, /ai-studio-preload\.js$/, 'uses a dedicated and limited bridge')
  assert.equal(aiPreview.options.webPreferences.sandbox, true)
  listeners.emit('pet:actions-ai-preview', actionsWindow.event())
  assert.equal(windows.length, beforeAi + 1, 'reopening focuses the existing preview')
  const aiMenu = tray.menu.find((item) => item.label === 'AI 创作…')
  assert.equal(typeof aiMenu?.click, 'function', 'AI creation is a top-level native menu item')
  aiPreview.close()
  assert.equal(actionsWindow.isVisible(), true, 'closing the workbench restores the action library')
  aiMenu.click()
  await wait()
  const nativeAiPreview = windows.findLast((window) => window.name === 'ai-studio.html')
  assert.notEqual(nativeAiPreview, aiPreview)
  assert.equal(nativeAiPreview.options.parent, undefined, 'native entry does not need the action library')
  assert.equal(nativeAiPreview.options.alwaysOnTop, false)
  assert.ok(nativeAiPreview.isVisible())
  const studioModule = requireLocal('./ai-studio')
  studioModule.callImageProvider = async (_cfg, _signal, ref) => { providerCalls++; return ref && referencePng }
  studioModule.packAiSheet = async () => alpha
  const studioRoles = handlers.get('pet:ai-studio-roles')
  const studioReference = handlers.get('pet:ai-studio-reference')
  assert.throws(() => studioRoles(pet.event()), /重新打开 AI 创作/)
  assert.equal(studioRoles(nativeAiPreview.event()).initialRoleId, 'xingjiuqi')
  assert.ok(studioRoles(nativeAiPreview.event()).roles.some((entry) => entry.id === 'jingjing'))
  await assert.rejects(studioReference(nativeAiPreview.event(), '../bad'), /角色不可用/)
  await assert.rejects(studioReference(pet.event(), 'jingjing'), /角色不可用/)
  const studioPng = await studioReference(nativeAiPreview.event(), 'jingjing')
  assert.equal(studioPng.id, 'jingjing')
  assert.equal(studioPng.width, 192)
  assert.equal(studioPng.height, 208)
  assert.equal(studioPng.imageUrl, 'data:image/png;base64,'+referencePng.toString('base64'))
  const studioCall = (action,...args) => handlers.get('pet:ai-studio-'+action)(nativeAiPreview.event(),...args)
  const nativeDialogCount = dialogCalls.length
  const config = {base:'https://picture.fixture/v1', model:'fixture-image', key:'fixture secret'.replace(' ','-')}
  await assert.rejects(handlers.get('pet:ai-studio-settings-save')(pet.event(),config),/重新登录/)
  let modelCalls = 0
  studioModule.listAiModels = async (connection) => {
    modelCalls++
    assert.deepEqual({...connection}, {base:config.base,key:config.key})
    return ['fixture-image','other-image']
  }
  assert.throws(()=>handlers.get('pet:ai-studio-models')(pet.event(),config),/重新登录/)
  assert.equal(await studioCall('models',config),null)
  assert.equal(modelCalls,0,'cancelled model lookup makes no request')
  confirmStudio = 1
  assert.deepEqual(await studioCall('models',{base:config.base,key:config.key}),['fixture-image','other-image'])
  assert.equal(studioCall('settings').hasKey,false,'listing models does not save credentials')
  confirmStudio = 0
  assert.equal(await studioCall('settings-save',config),false)
  assert.equal(studioCall('settings').hasKey,false)
  confirmStudio = 1
  assert.equal(await studioCall('settings-save',config),true)
  assert.equal(studioCall('settings').hasKey,true)
  assert.equal(studioCall('settings').key,undefined)
  assert.deepEqual(await studioCall('models',{base:config.base,key:''}),['fixture-image','other-image'])
  assert.throws(()=>studioCall('models',{base:'https://different.fixture/v1',key:''}),/Key/)
  assert.equal(modelCalls,2,'saved keys may not be forwarded to a different address')
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'ai-provider-'+aid+'.json'),'utf8'),/fixture-secret/)
  confirmStudio = 0
  const job = {title:'喝奶茶',description:'举起杯子',frames:8,frameMs:130}
  assert.equal(await studioCall('generate','jingjing',job),undefined)
  assert.equal(providerCalls,0,'rejecting upload consent must make no request')
  confirmStudio = 1
  const aiDraft = await studioCall('generate','jingjing',job)
  assert.equal(providerCalls,1)
  assert.equal(aiDraft.frames,8)
  const aiFile = path.join(dir,'generated.webp')
  saveReference = () => ({filePath:aiFile})
  assert.equal(await studioCall('export',aiDraft.id),true)
  assert.deepEqual(fs.readFileSync(aiFile),alpha)
  saveReference = undefined
  confirmStudio = 0
  assert.equal(await studioCall('import',aiDraft.id),false)
  assert.equal((await new LocalActionLibrary(dir,()=>aid).list('jingjing')).length,0)
  confirmStudio = 1
  assert.equal(await studioCall('import',aiDraft.id),true)
  assert.equal((await new LocalActionLibrary(dir,()=>aid).list('jingjing'))[0].name,'喝奶茶')
  assert.equal((await new LocalActionLibrary(dir,()=>bid).list('jingjing')).length,0)
  confirmStudio = 0
  const charGenerate=handlers.get('pet:ai-character-generate'), charExport=handlers.get('pet:ai-character-export')
  const character={name:'栗栗',description:'圆脸小橘虎',useReference:false}
  let paid=0
  studioModule.generateAiCharacter=async(_provider,_signal,spec,reference)=>{
    assert.equal(spec.name,'栗栗'); assert.equal(reference,undefined)
    paid++;return referencePng
  }
  studioModule.prepareCharacterPng=async(bytes,_mime,candidate)=>{
    assert.equal(candidate,true); assert.deepEqual(bytes,referencePng); return bytes
  }
  assert.throws(()=>charGenerate(pet.event(),character),/重新登录/)
  assert.throws(()=>charGenerate(nativeAiPreview.event(),{...character,useReference:true},'missing'),/重新选择/)
  assert.equal(await charGenerate(nativeAiPreview.event(),character),undefined)
  assert.equal(paid,0)
  confirmStudio=1
  const candidates=[]
  for(let i=0;i<4;i++) candidates.push(await charGenerate(nativeAiPreview.event(),character))
  assert.equal(paid,4)
  await assert.rejects(charExport(nativeAiPreview.event(),candidates[0].id),/有效候选/)
  assert.equal(await charExport(nativeAiPreview.event(),candidates[3].id),false)
  const characterPng=path.join(dir,'character.png')
  saveReference=()=>({filePath:characterPng})
  assert.equal(await charExport(nativeAiPreview.event(),candidates[3].id),true)
  assert.deepEqual(fs.readFileSync(characterPng),referencePng)
  saveReference=undefined
  const batchRun=handlers.get('pet:ai-role-batch-run')
  const batchPreview=handlers.get('pet:ai-role-batch-preview')
  const batchImport=handlers.get('pet:ai-role-batch-import')
  const currentCandidate=candidates[3].id
  function makeWebp(width,height) {
    const b=Buffer.alloc(26)
    b.write('RIFF',0); b.writeUInt32LE(18,4); b.write('WEBPVP8L',8)
    b.writeUInt32LE(6,16); b[20]=0x2f; b.writeUInt32LE((width-1)|((height-1)<<14),21)
    return b
  }
  let batchCalls=0
  studioModule.callImageProvider=async (_provider,_signal,ref,job,_fetch,standard)=>{
    assert.equal(standard,true);assert.deepEqual(ref,referencePng);assert.ok(job.title)
    batchCalls++; return referencePng
  }
  studioModule.packAiSheet=async (_png,w,h,frames,_run,strict)=>{
    assert.equal(strict,true);assert.equal(w,192);assert.equal(h,208)
    return makeWebp(w*frames,h)
  }
  assert.throws(()=>batchRun(pet.event(),currentCandidate),/重新登录/)
  assert.throws(()=>batchRun(nativeAiPreview.event(),candidates[0].id),/重新选择角色定稿/)
  assert.throws(()=>batchRun(nativeAiPreview.event(),currentCandidate,'bad'),/失效/)
  confirmStudio=0
  assert.equal(await batchRun(nativeAiPreview.event(),currentCandidate),undefined)
  assert.equal(batchCalls,0)
  confirmStudio=1
  const madeBatch=await batchRun(nativeAiPreview.event(),currentCandidate)
  assert.equal(batchCalls,18)
  assert.ok(madeBatch.actions.every(row=>row.hasPreview))
  assert.match(studioConfirmations.at(-1).detail,/最多 18 次图片请求/)
  assert.throws(()=>batchPreview(pet.event(),madeBatch.id,'wave'),/重新登录/)
  assert.equal(batchPreview(nativeAiPreview.event(),madeBatch.id,'wave').frames.length,9)
  const repeated=await batchRun(nativeAiPreview.event(),currentCandidate,madeBatch.id,'wave')
  assert.equal(repeated.id,madeBatch.id)
  assert.equal(batchCalls,19,'redo requests exactly one action')
  confirmStudio=0
  assert.equal(await batchImport(nativeAiPreview.event(),madeBatch.id),undefined)
  assert.equal(actionPublications,1,'batch generation and cancelled import never publish')
  confirmStudio=0
  assert.equal(await studioCall('settings-clear'),false)
  assert.equal(studioCall('settings').hasKey,true)
  confirmStudio = 1
  assert.equal(await studioCall('settings-clear'),true)
  assert.equal(studioCall('settings').hasKey,false)
  confirmStudio = 0
  assert.ok(studioConfirmations.length >= 7)
  assert.ok(studioConfirmations.some(x=>x.confirmLabel==='发送并生成' && x.detail.includes('可能计费')))
  assert.doesNotMatch(JSON.stringify(studioConfirmations), /fixture-secret/)
  assert.equal(dialogCalls.length,nativeDialogCount,'AI confirmations do not open native message boxes')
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
  await assert.rejects(mcpCall('pets_list_roles',{},new AbortController().signal),/请先登录/)
  assert.equal(mcpStops,2,'logout closes the listener')
  assert.ok(!labels().includes('本机 MCP…'))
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
}
