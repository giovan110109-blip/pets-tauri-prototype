const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')
const vm = require('node:vm')

function loadSource(name, substitutions = {}, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', name + '.ts'), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => substitutions[id] ?? (['./backend-config', './pet-chat-push', './role-action-assembly', './quick-reminder-defaults'].includes(id) ? loadSource(id.slice(2), {}, globals) : require(id)),
    process, Buffer, URL, FormData, Blob, AbortController, AbortSignal, setTimeout, clearTimeout, console, ...globals })
  return module.exports
}
const ID_A = 'a'.repeat(24)
const ID_B = 'b'.repeat(24)
const account = (id, username, roleId) => ({ id, username, roleId })
const token = (suffix) => 'pets_' + suffix.repeat(40)
function reply(data, status = 200) { return Response.json({ success: status === 200, data, message: '权限失效' }, { status }) }

test('login uses the account endpoint, encrypted persistence restores it, and auth failure cleans the session', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-account-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const filename = path.join(dir,'session')
  let activeAuth = true
  const calls = []
  const secure = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'mock',
    encryptString: (s) => Buffer.from([...Buffer.from(s)].map((n)=> n ^ 141)),
    decryptString: (b) => Buffer.from([...b].map((n)=> n ^ 141)).toString() }
  const { createAccountSession } = loadSource('account-session', { electron: { safeStorage: secure } }, {
    fetch: async (url, req) => {
      calls.push({ url, req })
      if (url.endsWith('/login')) return reply({ account: account(ID_A, 'xiajq', 'jingjing'), token: token('a') })
      if (url.endsWith('/session')) return activeAuth ? reply({ account: account(ID_A, 'xiajq', 'jingjing') }) : reply(null, 403)
      return reply(null)
    },
  })
  let changed = 0
  const session = createAccountSession(filename, () => changed++)
  assert.equal(await session.login('xiajq', 'password-test', new AbortController().signal), true)
  assert.equal(session.getAccount().roleId, 'jingjing')
  assert.equal(calls[0].req.redirect, 'error')
  assert.equal(JSON.parse(calls[0].req.body).password, 'password-test')
  assert.equal(fs.readFileSync(filename).includes(Buffer.from(token('a'))), false)
  assert.equal(fs.readFileSync(filename).includes(Buffer.from('password-test')), false)
  assert.equal(createAccountSession(filename, ()=>{}).getAccount().id, ID_A)
  await session.verify()
  assert.equal(calls[1].req.headers.Authorization, 'Bearer ' + token('a'))
  assert.equal(changed, 1)
  activeAuth = false
  await session.verify()
  assert.equal(session.getAccount(), undefined)
  assert.equal(fs.existsSync(filename), false)
  assert.equal(changed, 2)
})

test('late account-login completion cannot replace a newly selected account', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-account-race-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let late
  const calls = []
  const { createAccountSession } = loadSource('account-session',{electron:{safeStorage:{isEncryptionAvailable:()=>false}}},{
    fetch: async (url,req) => {
      if (url.endsWith('/logout')) { calls.push(req.headers.Authorization); return reply(null) }
      if (JSON.parse(req.body).username === 'xiajq') return new Promise(resolve => { late=resolve })
      return reply({ account: account(ID_B, 'jingjing', 'chibi-glasses'), token: token('b') })
    },
  })
  const session = createAccountSession(path.join(dir,'session'),()=>{})
  const stale = session.login('xiajq','dummy',new AbortController().signal)
  assert.equal(await session.login('jingjing','dummy',new AbortController().signal), true)
  late(reply({ account: account(ID_A, 'xiajq', 'jingjing'), token: token('a') }))
  assert.equal(await stale, false)
  assert.equal(session.getAccount().id, ID_B)
  session.logout()
  assert.equal(session.getToken(), undefined)
  assert.deepEqual(calls, ['Bearer '+token('a'),'Bearer '+token('b')])
})

test('known assets use role manifests, malformed or unknown roles fall back to 阿强', () => {
  const { resolveRole, resolveAccountRole }=loadSource('roles')
  const root=path.join(__dirname,'..')
  const jingjing=resolveRole(root,'jingjing')
  assert.equal(jingjing.displayName, '婧婧')
  assert.equal(jingjing.cellWidth,192)
  assert.equal(jingjing.cellHeight,208)
  assert.equal(Object.keys(jingjing.motions).length,18)
  const guest = resolveAccountRole(root)
  assert.equal(guest.id, 'xingjiuqi')
  assert.equal(guest.displayName, '醒酒器')
  assert.deepEqual(Object.keys(guest.motions).sort(), Object.keys(jingjing.motions).sort())
  assert.equal(guest.effects, true)
  assert.equal(guest.motions.loveYou.effectFrames[2], 7)
  assert.equal(resolveAccountRole(root, {roleId:'jingjing'}).id, 'jingjing')
  assert.equal(resolveAccountRole(root, {roleId:'chibi-glasses'}).id, 'chibi-glasses')
  assert.equal(resolveAccountRole(root, {roleId:null}).id, 'chibi-glasses')
  assert.equal(resolveRole(root,'../jingjing').id,'chibi-glasses')
  assert.equal(resolveRole(root,'missing').id,'chibi-glasses')
})

test('a late chat response after session switch is discarded and quick reminders carry the account bearer',async () => {
  const calls = []
  let bearer = token('a')
  let resolveA
  const { createPetChat } = loadSource('pet-chat',{},{
    fetch: async (url,req) => {
      calls.push({url,req})
      if (req.headers.Authorization === 'Bearer '+token('a')) return new Promise(resolve=>{resolveA=resolve})
      return reply({ id: ID_B, sender:'pet', kind:'reminder', preset:'water', senderName:'X' })
    },
  })
  const chat = createPetChat({ getToken:()=>bearer, verifyAccess:async()=>{},isOpen:()=>false,onUnread:()=>{},onDelivered:()=>{},onPoll:()=>{} })
  chat.pause()
  const late = chat.history()
  bearer = token('b')
  chat.accessChanged()
  resolveA(reply({messages:[],more:false}))
  assert.equal((await late).ok, false)
  const result = await chat.send({ kind:'reminder', preset:'water', clientId:'123' })
  assert.equal(result.ok, true)
  assert.equal(calls[1].req.headers.Authorization,'Bearer '+token('b'))
  assert.equal(JSON.parse(calls[1].req.body).preset,'water')
})



test('private installer download uses the current account and only exposes checked executables', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-update-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sha = require('node:crypto').createHash('sha512')
  const artifact = Buffer.from([77, 90, 1, 2, 3, 4])
  const release = { version:'0.2.0',fileName:'Pets-Setup-0.2.0-x64.exe',size:artifact.length,
    sha512:sha.update(artifact).digest('base64'),notes:'' }
  const requests = []
  let corrupt = false
  const { downloadManualRelease } = loadSource('manual-update',{},{
    fetch: async (url,req) => {
      requests.push({url,req})
      if (req.method === 'HEAD') return new Response(null)
      return new Response(corrupt ? Buffer.from([77, 90, 1, 2, 3, 5]) : artifact)
    },
  })
  const controller = new AbortController()
  const mark = []
  const output = await downloadManualRelease(release,token('a'),dir,controller.signal,()=>{},async file=>{ mark.push(file) })
  assert.equal(path.basename(output),release.fileName)
  assert.deepEqual(fs.readFileSync(output),artifact)
  assert.equal(path.basename(mark[0]),'download.part')
  assert.equal(requests[0].req.headers.Authorization,'Bearer '+token('a'))
  assert.equal(requests[0].req.redirect,'error')
  assert.ok(Number(requests[0].req.headers['x-request-timestamp'])>0)
  corrupt = true
  await assert.rejects(() => downloadManualRelease(release,token('b'),dir,controller.signal,()=>{},async file=>{ mark.push(file) }),/完整性校验失败/)
  assert.equal(mark.length,1)
  assert.equal(fs.readdirSync(path.dirname(path.dirname(output))).length,1)
  assert.equal(requests[2].req.headers.Authorization,'Bearer '+token('b'))
})

test('cloud installer requires the fixed origin and expected content path and never receives account headers', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-cloud-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const artifact = Buffer.from([77, 90, 1, 2, 3, 4])
  const sha512 = require('node:crypto').createHash('sha512').update(artifact).digest('base64')
  const release = { version: '0.2.0', fileName: 'Pets-Setup-0.2.0-x64.exe', size: artifact.length, sha512, notes: '' }
  const signedUrl = 'https://pets-updates.giovan.cn/pets/windows/x64/' + Buffer.from(sha512, 'base64').toString('hex') +
    '/' + release.fileName + '?e=2000000000&token=example-access:' + 'a'.repeat(27) + '='
  let header = signedUrl, cloudFails = false, unauthenticated = false
  const calls = []
  const { downloadManualRelease } = loadSource('manual-update', {}, {
    fetch: async (url, options) => {
      calls.push({ url, options })
      if (options.method === 'HEAD') return new Response(null, { status: unauthenticated ? 401 : 200, headers: { 'X-Pets-Download-Url': header } })
      if (url.startsWith('https://pets-updates.')) return new Response(cloudFails ? null : artifact, { status: cloudFails ? 503 : 200 })
      return new Response(artifact)
    },
  })
  const run = () => downloadManualRelease(release, token('a'), dir, new AbortController().signal, () => {}, async () => {})
  assert.deepEqual(fs.readFileSync(await run()), artifact)
  assert.equal(calls[1].url, signedUrl)
  assert.deepEqual(Object.keys(calls[1].options.headers), ['Accept-Encoding'])
  assert.equal(calls[1].options.redirect, 'error')
  for (const bad of [signedUrl.replace('pets-updates.giovan.cn', 'evil.example'), signedUrl.replace(release.fileName, 'other.exe'), signedUrl + '&untrusted=1']) {
    calls.length = 0
    header = bad
    await run()
    assert.equal(calls.length, 2)
    assert.ok(calls[1].url.startsWith('https://serve.giovan.cn/'))
  }
  calls.length = 0
  header = signedUrl
  cloudFails = true
  await run()
  assert.equal(calls.length, 3)
  assert.ok(calls[2].url.startsWith('https://serve.giovan.cn/'))
  calls.length = 0
  unauthenticated = true
  await assert.rejects(run, /HTTP 401/)
  assert.equal(calls.length, 1)
})

test('development .env routes login and chat requests to one loopback backend', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-backend-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = []
  const server = require('node:http').createServer((req, res) => {
    paths.push(new URL(req.url, 'http://localhost').pathname)
    req.resume()
    const data = req.url === '/api/pets/auth/login'
      ? { account: account(ID_A, 'test-user', 'jingjing'), token: token('a') }
      : { messages: [], more: false }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ success: true, data }))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const local = 'http://127.0.0.1:' + server.address().port
  const { resolveBackendConfig, PRODUCTION_ORIGIN } = loadSource('backend-config', {}, { URL })
  assert.equal(resolveBackendConfig({ packaged: false, root: dir }).origin, PRODUCTION_ORIGIN)
  fs.writeFileSync(path.join(dir, '.env'), 'PETS_API_ORIGIN=' + local + '/\n')
  const { origin, profile } = resolveBackendConfig({ packaged: false, root: dir })
  assert.equal(origin, local)
  assert.ok(profile)
  assert.notEqual(resolveBackendConfig({ packaged: false, root: dir, override: 'http://localhost:3000' }).profile, profile)
  assert.equal(resolveBackendConfig({ packaged: true, root: dir, override: local }).origin, PRODUCTION_ORIGIN)
  assert.equal(resolveBackendConfig({ packaged: true, root: dir, override: local }).profile, undefined)
  for (const bad of ['', local + '/api', 'http://192.168.1.1:8998', 'https://user:pass@localhost', local + '?bad']) {
    assert.throws(() => resolveBackendConfig({ packaged: false, root: dir, override: bad }), /PETS_API_ORIGIN/)
  }
  const { createAccountSession } = loadSource('account-session', { electron: { safeStorage: { isEncryptionAvailable: () => false } } }, { fetch })
  const session = createAccountSession(path.join(dir, 'session'), () => {}, origin)
  assert.equal(await session.login('test-user', 'fixture-only', new AbortController().signal), true)
  const { createPetChat } = loadSource('pet-chat', {}, { fetch })
  const chat = createPetChat({ origin, getToken: session.getToken, verifyAccess: async () => {},
    isOpen: () => false, onUnread: () => {}, onDelivered: () => {}, onPoll: () => {} })
  chat.pause()
  assert.equal((await chat.history()).ok, true)
  assert.deepEqual(paths, ['/api/pets/auth/login', '/api/pets/chat/messages'])
})

test('the offline guest can play every action used by the built-in reminder schedule', () => {
  const { getDueReminders } = loadSource('schedule')
  const { resolveAccountRole } = loadSource('roles')
  const guest = resolveAccountRole(path.join(__dirname, '..'))
  const offline = new Set()
  const day = new Date(2026, 11, 2, 8, 0)
  for (let minute = 0; minute <= 10 * 60; minute++) {
    const now = +day + minute * 60_000
    const due = getDueReminders(now, now - 1_000, [], { rules: null, lastCheck: now - 1_000, effectiveAt: 0 })
    for (const {reminder} of due) offline.add(reminder.motion)
  }
  assert.deepEqual([...offline].sort(), ['end-of-day', 'look-away', 'lunch', 'stretch', 'water', 'wave'])
  for (const motion of offline) assert.ok(guest.motions[motion])
})

test('chat avatar cache survives restart, rejects unrelated URLs and refreshes changes per account', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-avatar-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq+YAAAAASUVORK5CYII=', 'base64')
  const base = 'https://serve.giovan.cn'
  const first = base + '/uploads/one.png'
  const next = base + '/uploads/two.png'
  let requests = 0
  const { createChatAvatarCache } = loadSource('chat-avatar-cache', {}, {
    fetch: async (url, options) => {
      requests++
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      if (url.pathname.endsWith('/large.png')) return new Response(image, { headers: { 'content-length': String(2 * 1024 * 1024) } })
      if (url.pathname.endsWith('/wrong.png')) return new Response('<svg>not a raster image</svg>')
      return new Response(image)
    },
  })
  const cache = createChatAvatarCache(dir, base)
  const pair = await Promise.all([cache.get(ID_A, 'admin', first), cache.get(ID_A, 'admin', first)])
  assert.equal(requests, 1)
  assert.equal(pair[0], 'data:image/png;base64,' + image.toString('base64'))
  assert.equal(pair[0], pair[1])
  const restarted = createChatAvatarCache(dir, base)
  assert.equal(await restarted.get(ID_A, 'admin', first), pair[0])
  assert.equal(requests, 1)
  await restarted.get(ID_A, 'admin', next)
  assert.equal(requests, 2)
  await restarted.get(ID_B, 'admin', next)
  assert.equal(requests, 3)
  assert.equal(await restarted.get(ID_A, 'admin', 'https://unrelated.invalid/uploads/one.png'), undefined)
  assert.equal(await restarted.get(ID_A, 'admin', base + '/api/pets/auth/session'), undefined)
  assert.equal(requests, 3)
  assert.equal(await restarted.get(ID_A, 'pet', base + '/uploads/large.png'), undefined)
  assert.equal(await restarted.get(ID_A, 'pet', base + '/uploads/wrong.png'), undefined)
  assert.equal(fs.existsSync(path.join(dir, ID_A, 'pet.json')), false)
  assert.equal(await restarted.get(ID_A, 'admin', next), pair[0])
  assert.equal(requests, 5)
})

test('fresh inbound quick reminders show on first poll without replaying old messages', async () => {
  const now = Date.now()
  const item = (id, kind, sender, age) => ({ id, kind, sender, createdAt: new Date(now - age).toISOString() })
  const reminder = item(ID_A, 'reminder', 'admin', 15_000)
  const old = item(ID_B, 'reminder', 'admin', 120_001)
  const heart = item('c'.repeat(24), 'heart', 'admin', 500)
  const own = item('d'.repeat(24), 'reminder', 'pet', 500)
  const text = item('e'.repeat(24), 'text', 'admin', 500)
  const displayed = [], delivered = []
  let scheduled, complete
  const done = new Promise(resolve => { complete = resolve })
  const { createPetChat, shouldPlayChatAction } = loadSource('pet-chat', {}, {
    Date, clearTimeout() {}, setTimeout(fn) { scheduled = fn },
    fetch: async (url, req) => {
      if (url.endsWith('/poll')) return reply({ messages: [reminder, old, heart, own, text], unread: true, more: false, serverTime: now })
      assert.ok(url.endsWith('/ack'))
      assert.equal(JSON.parse(req.body).received[0], ID_A)
      return reply({ unread: true })
    },
  })
  const chat = createPetChat({
    getToken: () => token('b'), verifyAccess: async () => {}, isOpen: () => false, onUnread() {},
    onPoll(data) {
      displayed.push(...data.messages.filter(msg => shouldPlayChatAction(msg, data.serverTime)))
    },
    onDelivered(ids) { delivered.push(...ids); complete() },
  })
  chat.resume(); scheduled(); await done
  assert.deepEqual(displayed.map(x => x.id), [ID_A, heart.id])
  assert.equal(delivered.length, 5)
  assert.equal(shouldPlayChatAction(heart, now), true)
  assert.equal(shouldPlayChatAction({ ...reminder, createdAt: 'invalid' }, now), false)
  chat.pause()
})

test('a reminder already delivered on another computer is still a local action, once per poll', () => {
  const { chatActionsForPoll } = loadSource('pet-chat')
  const now = Date.now()
  const message = (id, age, kind = 'reminder') => ({
    id, sender: 'admin', kind, createdAt: new Date(now - age).toISOString(),
  })
  const fresh = message(ID_A, 500)
  const stale = message(ID_B, 120_001)
  const text = message('c'.repeat(24), 100, 'text')
  const empty = { messages: [], recentReminders: [fresh, stale, text], unread: false, serverTime: now }
  assert.deepEqual(Array.from(chatActionsForPoll(empty), x => x.id), [ID_A])
  assert.deepEqual(Array.from(chatActionsForPoll({ ...empty, messages: [fresh] }), x => x.id), [ID_A])
  assert.deepEqual(Array.from(chatActionsForPoll({ ...empty, messages: [fresh], recentReminders: undefined }), x => x.id), [ID_A])
})

test('chat reuses persisted directory and history and saves new messages before acknowledging delivery', { timeout: 5000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-chat-data-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { createChatDataCache } = loadSource('chat-data-cache')
  let accountId = ID_A
  let online = true
  let now = Date.now()
  const conversationId = 'pet-friends:' + ID_A + ':' + ID_B
  const message = (digit, sender = 'admin') => ({
    id: digit.repeat(24), conversationId, sender, kind: 'text', text: '消息 ' + digit,
    createdAt: new Date(now + 1000 * Number(digit)).toISOString(),
  })
  const [older, first, sent, received] = [message('1'), message('2'), message('3', 'pet'), message('4')]
  let latest = [first]
  const calls = []
  const { createPetChat } = loadSource('pet-chat', {}, {
    Date: class extends Date { static now() { return now } },
    fetch: async (url, request) => {
      const { pathname, searchParams } = new URL(url)
      calls.push([pathname.split('/').at(-1), request.method])
      if (!online) throw new Error('offline')
      if (pathname.endsWith('/friends')) return reply({
        code: 'fixture', friendships: [{ conversationId, canSend: true, peer: { id: ID_B, avatar: '/uploads/peer.png' } }], requests: [],
      })
      if (pathname.endsWith('/poll')) return reply({ messages: [received], unread: true, more: false, serverTime: now })
      if (pathname.endsWith('/ack')) return reply({ unread: false })
      if (request.method === 'POST') return reply(sent)
      return reply(searchParams.has('before') ? { messages: [older], more: false } : { messages: latest, more: true })
    },
  })
  let delivered
  const finished = new Promise((resolve) => { delivered = resolve })
  const open = () => createPetChat({
    origin: 'https://fixture.test', cache: createChatDataCache(dir, () => accountId), getToken: () => accountId && token('a'),
    verifyAccess: async () => {}, isOpen: () => false, onPoll() {}, onUnread() {}, onDelivered: delivered,
  })
  const chat = open()
  t.after(() => chat.pause())
  assert.equal((await chat.friends()).data.friendships[0].peer.avatar, 'https://fixture.test/uploads/peer.png')
  await chat.friends()
  const page = await Promise.all([chat.history(undefined, conversationId), chat.history(undefined, conversationId)])
  assert.equal(page[0].data.messages[0].id, first.id)
  await chat.history(first.id, conversationId)
  assert.deepEqual(calls, [['friends', 'GET'], ['messages', 'GET'], ['messages', 'GET']])
  await chat.send({ kind: 'text', clientId: 'test', conversationId, text: sent.text })
  chat.resume()
  await finished
  chat.pause()

  online = false
  const restarted = open()
  const requests = calls.length
  assert.equal((await restarted.friends()).data.previews[0].id, received.id)
  assert.deepEqual(Array.from((await restarted.history(undefined, conversationId)).data.messages, (row) => row.id),
    [first.id, sent.id, received.id])
  assert.equal((await restarted.history(first.id, conversationId)).data.messages[0].id, older.id)
  assert.equal(calls.length, requests)

  now += 60_001
  assert.equal((await restarted.history(undefined, conversationId)).data.stale, true)
  assert.equal((await restarted.history(undefined, conversationId, true)).ok, false)
  assert.equal((await restarted.history(undefined, conversationId)).data.messages.at(-1).id, received.id)
  online = true
  latest = [sent, received]
  assert.equal((await restarted.history(undefined, conversationId, true)).ok, true)
  assert.equal((await restarted.history(undefined, conversationId)).data.stale, false)

  online = false
  accountId = ID_B
  restarted.accessChanged()
  restarted.pause()
  assert.equal((await restarted.friends()).ok, false)
  assert.equal((await restarted.history(undefined, conversationId)).ok, false)
})

test('visible chat rows are only marked read while the window is focused', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'chat.js'), 'utf8')
  let focus = false, top = 130
  const read = [], node = { textContent: '对方', addEventListener() {}, querySelector: () => null, contains: () => false, replaceChildren() {}, getBoundingClientRect: () => ({ top: 30, bottom: 130 }) }
  const ctx = vm.createContext({
    document: { querySelector: () => node, createElement: () => ({ dataset: {}, addEventListener() {} }), visibilityState: 'visible', hasFocus: () => focus, addEventListener() {} },
    window: { addEventListener() {}, pet: { onChatMessages() {}, chatHistory: () => new Promise(() => {}), readChat: async id => { read.push(id); return {ok:true} } } },
    getBounds: () => ({ top, bottom: top + 26, height: 26 }),
  })
  vm.runInContext(source, ctx)
  vm.runInContext(`mode = undefined; messages.set('${ID_A}', { message: { id: '${ID_A}', sender: 'admin' }, row: { getBoundingClientRect: getBounds } })`, ctx)
  const mark = () => vm.runInContext('markRead()', ctx)
  await mark()
  focus = true
  await mark()
  assert.deepEqual(read, [])
  top = 90
  await mark()
  assert.deepEqual(read, [ID_A])
  await mark()
  assert.deepEqual(read, [ID_A])
})

test('chat restores the selected conversation and falls back to the matching list if it is gone', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'chat.js'), 'utf8')
  const privateId = 'pet-friends:' + ID_A + ':' + ID_B
  const groupId = 'pet-group:' + ID_A
  const avatarUrl = 'https://serve.giovan.cn/uploads/peer.png'
  const opened = [], remembered = [], avatars = []
  const element = () => ({
    value: '', textContent: '', dataset: {}, children: [],
    classList: { toggle() {}, remove() {} },
    get firstElementChild() { return this.children[0] },
    append(...nodes) { this.children.push(...nodes) },
    replaceChildren(...nodes) { this.children = nodes },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, querySelector: () => null, contains: () => false,
  })
  const nodes = new Map()
  let restore
  const ctx = vm.createContext({
    clearTimeout,
    document: {
      querySelector(selector) {
        if (!nodes.has(selector)) nodes.set(selector, element())
        return nodes.get(selector)
      },
      createElement: element, addEventListener() {},
    },
    window: {
      addEventListener() {},
      pet: {
        onChatMessages() {}, onChatMode(callback) { restore = callback },
        chatFriends: async () => ({ ok: true, data: {
          friendships: [{ conversationId: privateId, canSend: true, peer: { nickname: '好友', avatar: avatarUrl } }],
          groups: [{ conversationId: groupId, name: '测试群' }], requests: [],
        } }),
        chatHistory(_before, id) { opened.push(id); return new Promise(() => {}) },
        rememberChatView(view) { remembered.push(view) },
        chatAvatar: async (url) => { avatars.push(url); return 'data:image/png;base64,local' },
      },
    },
  })
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ui', 'feedback.js'), 'utf8'), ctx)
  vm.runInContext(source, ctx)
  for (const view of [privateId, groupId, 'pet-group:' + ID_B, 'directory']) {
    restore(view)
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.deepEqual(opened, [privateId, groupId])
  assert.deepEqual(remembered, [privateId, groupId, 'groups', 'directory'])
  assert.deepEqual(avatars, [avatarUrl])
})

test('opening a writable private chat recovers fresh incoming hearts even before polling', async () => {
  const current = new Date()
  const date = current.toUTCString()
  const heart = (id, sender, age, conversationId = 'private-a') => ({
    id, sender, kind: 'heart', conversationId, createdAt: new Date(current - age).toISOString(),
  })
  const recovered = []
  let writable = true
  const { createPetChat } = loadSource('pet-chat', {}, {
    fetch: async (url) => {
      const pathname = new URL(url).pathname
      if (pathname.endsWith('/friends')) return reply({friendships: [
        { conversationId: 'private-a', canSend: writable, peer: {avatar:''} },
      ], requests: []})
      assert.ok(pathname.endsWith('/messages'))
      return Response.json({success:true, data:{more:false,messages:[
        heart(ID_A, 'admin', 0), heart(ID_B, 'admin', 125_000),
        heart('c'.repeat(24), 'pet', 100), heart('d'.repeat(24),'admin',100,'private-b'),
      ]}}, {headers:{Date:date}})
    },
  })
  const chat = createPetChat({getToken:()=>token('a'), verifyAccess:async()=>{}, isOpen:()=>true,
    onPoll(){}, onUnread(){}, onHistoryActions:(messages)=>recovered.push(...messages.map(x=>x.id))})
  chat.pause()
  assert.equal((await chat.friends()).ok, true)
  assert.equal((await chat.history(undefined,'private-a')).ok, true)
  assert.deepEqual(recovered,[ID_A])
  await chat.history(ID_A,'private-a')
  await chat.history(undefined,'private-b')
  writable = false
  await chat.friends()
  await chat.history(undefined,'private-a')
  assert.deepEqual(recovered,[ID_A])
})

test('new incoming text coalesces until it can play regardless of unread state', () => {
  const { createTextMessageNudge } = loadSource('pet-chat')
  const nudge = createTextMessageNudge()
  const t = Date.now()
  const group = 'pet-group:' + 'd'.repeat(24)
  const row = (id, conversationId, age = 0, kind = 'text', sender = 'admin') => ({
    id: id.repeat(24), conversationId, kind, sender, createdAt: new Date(t - age).toISOString(),
  })
  const poll = (messages) => ({messages, unread:false, serverTime:t})
  const batch = poll([row('a','a',-20),row('b',group),row('c',group),row('d','c',0,'heart')])
  nudge.receive(batch, t)
  assert.equal(nudge.ready(t + 30_000), true, 'waits beyond the reminder bubble duration')
  nudge.started(t + 30_000)
  nudge.receive(poll([row('e',group)]), t + 34_000)
  assert.equal(nudge.ready(t + 34_000), false)
  assert.equal(nudge.ready(t + 38_000), true, 'a message arriving during cooldown is kept')
  nudge.started(t + 38_000)
  nudge.receive(batch, t + 46_000)
  nudge.receive(poll([row('f',group,0,'text','pet'),row('9',group,120_001),row('8',group,-6_001)]), t + 46_000)
  assert.equal(nudge.ready(t + 46_000), false)
  nudge.receive(poll([row('7','pending',119_000)]), t + 46_000)
  assert.equal(nudge.ready(t + 47_001), false)
})

test('sending preserves server cooldown seconds without changing other chat errors', async () => {
  const { createPetChat } = loadSource('pet-chat', {}, {
    fetch: async (url, options) => Response.json({success:false, message:'操作过快',
      ...(options.method==='POST'?{details:{retryAfterSeconds:4}}:{})},
    {status:429,headers:{'Retry-After':'7'}}),
  })
  const chat = createPetChat({getToken:()=>token('a'),verifyAccess:async()=>{},isOpen:()=>true,onPoll(){},onUnread(){}})
  chat.pause()
  const send = await chat.send({kind:'heart',clientId:'same-id'})
  assert.equal(send.ok,false)
  assert.equal(send.retryAfterSeconds,4)
  assert.match(send.message,/4 秒/)
  const fetchHistory = await chat.history()
  assert.equal(fetchHistory.retryAfterSeconds,undefined)
  assert.equal(fetchHistory.message,'操作过快')
})

test('received hearts are recovered across devices and kept in order until playback or expiration', () => {
  const now = Date.now()
  const { chatActionsForPoll, createReceivedHeartQueue } = loadSource('pet-chat')
  const fresh = { id: ID_A, sender: 'admin', kind: 'heart', createdAt: new Date(now + 20).toISOString() }
  const old = { ...fresh, id: ID_B, createdAt: new Date(now - 120_001).toISOString() }
  const poll = { messages: [fresh], recentHearts: [fresh, old], unread: false, serverTime: now }
  assert.deepEqual(Array.from(chatActionsForPoll(poll), x => x.id), [ID_A])
  assert.deepEqual(Array.from(chatActionsForPoll({ ...poll, messages: [] }), x => x.id), [ID_A])
  const queue = createReceivedHeartQueue()
  queue.enqueue(ID_A, now + 5000)
  queue.enqueue(ID_A, now + 1000)
  queue.enqueue(ID_B, now + 10000)
  assert.equal(queue.next(now), ID_A)
  assert.equal(queue.next(now + 1600), ID_A)
  queue.remove(ID_A)
  assert.equal(queue.next(now + 1600), ID_B)
  assert.equal(queue.next(now + 10_001), undefined)
  queue.enqueue(ID_A, now + 5000)
  queue.clear()
  assert.equal(queue.next(now), undefined)
})

test('profile updates reuse the desktop credential, preserve the active chat account, and clear it after changing the password', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-profile-session-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'session')
  const profile = account(ID_A, 'fixture-user', 'chibi-glasses')
  const secure = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'mock',
    encryptString: (value) => Buffer.from(value, 'utf8'), decryptString: (value) => value.toString('utf8') }
  let accountChanges = 0, metadataChanges = 0
  const { createAccountSession } = loadSource('account-session', { electron: { safeStorage: secure } }, {
    fetch: async (url, req) => {
      if (url.endsWith('/login')) return reply({ account: profile, token: token('p') })
      assert.equal(req.headers.Authorization, 'Bearer ' + token('p'))
      if (url.endsWith('/upload')) {
        assert.match(url, /\/api\/upload$/)
        assert.equal(req.method, 'POST')
        assert.equal(req.headers['x-pets-avatar'], '1')
        assert.equal(req.body.get('file').type, 'image/png')
        assert.equal(new Uint8Array(await req.body.get('file').arrayBuffer())[0], 137)
        profile.avatar = '/uploads/files/fixture.webp'
      } else if (url.endsWith('/profile')) {
        assert.match(url, /\/api\/admin\/profile$/)
        assert.equal(req.method, 'PUT')
        const update = JSON.parse(req.body)
        if (update.oldPassword) {
          assert.deepEqual(update, { oldPassword: 'old-fixture', newPassword: 'new-fixture' })
          return reply({ signedOut: true })
        }
        assert.deepEqual(update, { nickname: '阿强' })
        profile.nickname = '阿强'
      }
      return reply({ account: profile })
    },
  })
  const session = createAccountSession(file, () => accountChanges++, undefined, () => metadataChanges++)
  await session.login('fixture-user', 'old-fixture', new AbortController().signal)
  await session.saveNickname('阿强')
  await session.saveAvatar({ bytes: Uint8Array.from([137, 80, 78]), mime: 'image/png' })
  assert.equal(session.getAccount().nickname, '阿强')
  assert.equal(session.getAccount().avatar, '/uploads/files/fixture.webp')
  assert.equal(accountChanges, 1)
  assert.equal(metadataChanges, 2)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /old-fixture|new-fixture/)
  await session.changePassword('old-fixture', 'new-fixture')
  assert.equal(session.getToken(), undefined)
  assert.equal(accountChanges, 2)
  assert.equal(fs.existsSync(file), false)
})

test('signup sends a bounded image and credentials without changing the active session', async () => {
  const { createAccountSession } = loadSource('account-session', { electron: { safeStorage: { isEncryptionAvailable: () => false } } }, {
    fetch: async (url, req) => {
      assert.match(url, /\/api\/admin\/register$/)
      assert.equal(req.headers['x-pets-registration'], '1')
      assert.equal(req.method, 'POST')
      assert.equal(req.headers.Authorization, undefined)
      assert.deepEqual(JSON.parse(req.body), { username: 'new-fixture', nickname: '昵称', password: 'fixture-password',
        avatar: { mime: 'image/png', base64: 'iVBORw==' } })
      return Response.json({ success: true, data: { account: account(ID_A, 'new-fixture', null) } }, { status: 201 })
    },
  })
  const session = createAccountSession('/unused-test-session', () => { throw Error('Registration should not log in') })
  const result = await session.register('new-fixture','昵称','fixture-password',
    { mime:'image/png', bytes:Uint8Array.from([137,80,78,71]) }, new AbortController().signal)
  assert.equal(result.id, ID_A)
  assert.equal(session.getToken(), undefined)
})


test('push authenticates in a frame and stops or reconnects cleanly when the heartbeat goes away', () => {
  const timers = new Map()
  let now = 0, nextId = 0
  function tick(ms) {
    const target = now + ms
    while (true) {
      const next = [...timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      now = next[1].at
      timers.delete(next[0])
      next[1].fn()
    }
    now = target
  }
  const created = [], sent = [], changes = []
  class Socket {
    constructor(url) { this.url = url.href; this.events = new Map(); created.push(this) }
    addEventListener(name, fn) { this.events.set(name, fn) }
    send(data) { sent.push(JSON.parse(data)) }
    close() { this.closed = true; this.fire('close') }
    fire(name, data) { this.events.get(name)?.(data) }
  }
  const { createPetChatPush } = loadSource('pet-chat-push', {}, {
    WebSocket: Socket,
    setTimeout: (fn, ms) => { timers.set(++nextId, { fn, at: now + ms }); return nextId },
    clearTimeout: (id) => timers.delete(id),
  })
  const key = 'pets_' + '1'.repeat(64)
  const push = createPetChatPush({ origin: 'https://fixture.test', getToken: () => key,
    onReady: () => changes.push('ready'), onChange: (id) => changes.push(id), onDisconnect: () => changes.push('offline') })
  push.start()
  push.start()
  assert.equal(created.length, 1)
  const ws = created[0]
  assert.equal(ws.url, 'wss://fixture.test/api/pets/chat/push')
  ws.fire('open')
  assert.deepEqual(sent[0], { type:'auth', token:key })
  ws.fire('message', { data:'{"type":"ready"}' })
  assert.equal(push.ready, true)
  tick(25_000)
  ws.fire('message', { data:'{"type":"revision","revision":42}' })
  tick(69_000)
  assert.equal(push.ready, true)
  tick(1_000)
  assert.equal(push.ready, false)
  assert.deepEqual(changes, ['ready',42,'offline'])
  tick(2_100)
  assert.equal(created.length, 2)
  push.stop()
  tick(120_000)
  assert.equal(created.length, 2)
})

test('Mac checks its own channel, rejects cross-platform manifests and verifies DMG bytes before marking', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pets-update-mac-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const artifact = Buffer.from('fake disk image')
  const sha512 = require('node:crypto').createHash('sha512').update(artifact).digest('base64')
  const fileName = 'Pets-Setup-0.3.1-arm64.dmg'
  const manifest = JSON.stringify({ version: '0.3.1', path: fileName, sha512,
    files: [{ url: fileName, sha512, size: artifact.length }] })
  const cloud = 'https://pets-updates.giovan.cn/pets/macos/arm64/' + Buffer.from(sha512, 'base64').toString('hex') +
    '/' + fileName + '?e=2000000000&token=example-access:' + 'a'.repeat(27) + '='
  const calls = []
  let corrupt = false
  const { parseManualRelease, fetchManualRelease, isNewerRelease, downloadManualRelease } = loadSource('manual-update', {}, {
    fetch: async (url, options) => {
      calls.push({ url, options })
      if (url.endsWith('latest.yml')) return new Response(manifest)
      if (options.method === 'HEAD') return new Response(null, { headers: { 'X-Pets-Download-Url': cloud } })
      assert.equal(url, cloud)
      assert.equal(options.headers.Authorization, undefined)
      return new Response(corrupt ? Buffer.alloc(artifact.length) : artifact)
    },
  })
  assert.throws(() => parseManualRelease(manifest), /安装包信息无效/)
  const signal = new AbortController().signal
  const release = await fetchManualRelease('test-session', signal, 'macos')
  assert.equal(isNewerRelease(release.version, '0.3.0'), true)
  assert.equal(isNewerRelease('0.3.0', release.version), false)
  assert.ok(calls[0].url.endsWith('/macos/arm64/latest.yml'))
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-session')
  let marking = 0
  const run = () => downloadManualRelease(release, 'test-session', dir, signal, () => {}, async () => { marking++ }, 'macos')
  assert.deepEqual(fs.readFileSync(await run()), artifact)
  corrupt = true
  await assert.rejects(run, /完整性校验失败/)
  assert.equal(marking, 1)
})
