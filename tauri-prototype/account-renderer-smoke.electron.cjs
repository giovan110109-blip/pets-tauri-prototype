const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')

const temp = mkdtempSync(join(tmpdir(), 'pets-tauri-account-'))
app.setPath('userData', temp)
const preload = join(temp, 'preload.cjs')
writeFileSync(preload, `
  window.calls = []
  window.__TAURI__ = { core: { invoke: async (action, input) => {
    window.calls.push([action, input])
    if (action === 'account_login') return { ok: false, message: '账号或密码不正确。' }
    if (action === 'account_register') return { ok: true }
    if (action === 'profile_get') return { ok: true, username: 'fixture', nickname: '测试昵称', bio: '测试简介' }
    if (action === 'profile_update') return { ok: true, username: 'fixture', nickname: '新昵称', bio: '测试简介' }
    return undefined
  } } }
`)

const turn = '(test) => new Promise((resolve, reject) => { let n = 50; const t = setInterval(() => { if (test()) {clearInterval(t);resolve()} else if (--n < 0) {clearInterval(t);reject(Error("render timeout"))} }, 25) })'

app.whenReady().then(async () => {
  const create = (width, height) => new BrowserWindow({ width, height, useContentSize:true, show:false,
    webPreferences:{ preload, contextIsolation:false, backgroundThrottling:false } })
  const path = name => join(__dirname, 'dist/ui', name)
  const original = name => join(__dirname, '../ui', name)
  for (const name of ['theme.css','account.css','account.js','profile.css','profile.js','feedback.css'])
    assert.deepEqual(readFileSync(path(name)), readFileSync(original(name)), name + ' must be byte-identical')
  for (const name of ['account','profile']) {
    const staged = readFileSync(path(name + '.html'), 'utf8')
    const expected = readFileSync(original(name + '.html'), 'utf8')
      .replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/, '')
    assert.equal(staged.replace('  <script src="account-bridge.js" defer></script>\n', ''), expected)
  }
  const login = create(382, 326)
  await login.loadFile(path('account.html'))
  const loginResult = await login.webContents.executeJavaScript(`
    (async () => {
      const form = document.querySelector('#login')
      form.elements.username.value = 'fixture'
      form.elements.password.value = 'password1'
      form.dispatchEvent(new Event('submit', { cancelable:true }))
      await (${turn})(() => !document.querySelector('#result').hidden)
      const message = document.querySelector('#result').textContent
      const sent = window.calls.find(([name]) => name === 'account_login')
      document.querySelector('#open-register').click()
      HTMLInputElement.prototype.click = function() {
        if (this.type !== 'file') return
        const transfer = new DataTransfer()
        transfer.items.add(new File([new Uint8Array(16)], 'fixture.png', { type:'image/png' }))
        this.files = transfer.files
        this.dispatchEvent(new Event('change'))
      }
      document.querySelector('#registration-avatar').click()
      await (${turn})(() => !document.querySelector('#registration-preview').hidden)
      const register = document.querySelector('#register')
      register.elements.username.value = 'Fixture'
      register.elements.nickname.value = '测试昵称'
      register.elements.password.value = 'password1'
      register.dispatchEvent(new Event('submit', {cancelable:true}))
      await (${turn})(() => !form.hidden)
      const registration = window.calls.find(([name]) => name === 'account_register')
      document.querySelector('#close').click()
      return { message, sent, registration, width:document.documentElement.scrollWidth, closed:window.calls.at(-1) }
    })()
  `)
  assert.equal(loginResult.message, '账号或密码不正确。')
  assert.deepEqual(loginResult.sent[1], { username:'fixture', password:'password1' })
  assert.equal(loginResult.registration[1].avatar.mime, 'image/png')
  assert.equal(loginResult.width, 382)
  assert.deepEqual(loginResult.closed, ['account_window', { action:'close' }])
  const profile = create(398, 500)
  login.destroy()
  await profile.loadFile(path('profile.html'))
  const profileResult = await profile.webContents.executeJavaScript(`
    (async () => {
      const name = document.querySelector('#nickname')
      await (${turn})(() => name.value === '测试昵称')
      name.value = '新昵称'
      name.dispatchEvent(new Event('input'))
      document.querySelector('#nickname-form').dispatchEvent(new Event('submit', {cancelable:true}))
      await (${turn})(() => !name.disabled)
      return { name: name.value, bio: document.querySelector('#bio').value, calls: window.calls,
        width: document.documentElement.scrollWidth }
    })()
  `)
  assert.equal(profileResult.name,'新昵称')
  assert.equal(profileResult.bio,'测试简介')
  assert.equal(profileResult.width,398)
  assert.deepEqual(profileResult.calls[1], ['profile_update', {field:'nickname',value:'新昵称'}])
  profile.destroy()
  console.log('PASS: original account/profile markup, assets and styles; isolated login, registration, avatar picker and profile bridge')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
process.on('exit', () => rmSync(temp, { recursive:true, force:true }))
