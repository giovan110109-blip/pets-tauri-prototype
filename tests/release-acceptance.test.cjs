const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const yaml = require('js-yaml')
const ts = require('typescript')

const appRoot = path.join(__dirname, '..')
const oldVersion = '0.2.11'
const version = '0.2.12'
const token = 'fixture-desktop-session'
const installerBytes = Buffer.from('fixture installer bytes: never execute')
const sha512 = createHash('sha512').update(installerBytes).digest('base64')

async function waitFor(predicate, message) {
  const end = Date.now() + 3000
  while (!predicate()) {
    if (Date.now() >= end) assert.fail(message)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function fixture(t, platform, options = {}) {
  const windows = [], requests = [], revealed = [], marks = [], warnings = [], downloadErrors = []
  const downloads = await fsp.mkdtemp(path.join(os.tmpdir(), 'pets-upgrade-fixture-'))
  const ipcMain = new EventEmitter()
  const target = platform === 'windows' ? 'windows/x64' : 'macos/arm64'
  const name = 'Pets-Setup-' + version + (platform === 'windows' ? '-x64.exe' : '-arm64.dmg')
  const manifest = yaml.dump({ version, path: name, sha512, files: [{ url: name, size: installerBytes.length, sha512 }] })
  const feed = 'https://serve.giovan.cn/updates/pets/' + target + '/'
  const cloud = 'https://pets-updates.giovan.cn/pets/' + target + '/' +
    Buffer.from(sha512, 'base64').toString('hex') + '/' + name + '?e=1890000000&token=fixture_12345678:' + 'A'.repeat(27) + '='
  let loginRequests = 0
  let verifyRequests = 0

  class Window extends EventEmitter {
    constructor(opts) {
      super()
      this.options = opts
      this.actions = []
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler() {},
        send: (topic, detail) => { assert.equal(topic, 'pet:update-prompt'); this.detail = detail },
      })
      windows.push(this)
    }
    async loadFile(file) {
      assert.equal(file, path.join(appRoot, 'ui', 'update-prompt.html'))
      await fsp.access(file)
    }
    destroy() { this.destroyed = true; this.emit('closed') }
    isDestroyed() { return Boolean(this.destroyed) }
    isMinimized() { return false }
    showInactive() { this.actions.push('showInactive') }
    show() { this.actions.push('show') }
    moveTop() { this.actions.push('moveTop') }
    focus() { this.actions.push('focus') }
    choose(approved) {
      ipcMain.emit('pet:update-prompt-choice', {
        sender: this.webContents, senderFrame: this.webContents.mainFrame,
      }, approved)
    }
  }

  const electron = {
    app: {
      isPackaged: true, getVersion: () => options.installedVersion ?? oldVersion,
      getPath: key => { assert.equal(key, 'downloads'); return downloads },
    },
    BrowserWindow: Window, ipcMain,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    shell: {
      showItemInFolder: file => revealed.push(file),
      openPath: () => { throw Error('Updater must not run installer') },
      openExternal: () => { throw Error('Updater must not launch any external URL') },
    },
  }
  const cache = new Map()
  function load(moduleId) {
    if (moduleId === 'electron') return electron
    if (moduleId === 'node:child_process') return {
      execFile(file, args, options, callback) {
        assert.equal(platform, 'macos')
        assert.equal(file, '/usr/bin/xattr')
        assert.deepEqual(Array.from(args).slice(0, 2), ['-w', 'com.apple.quarantine'])
        assert.match(args[2], /^0081;[a-f0-9]+;XingjiuqiPets;[a-f0-9-]+$/)
        marks.push(args[3])
        callback(null, '', '')
      },
    }
    if (moduleId === 'node:fs/promises') return { ...fsp, async writeFile(file, contents, ...rest) {
      if (!String(file).endsWith(':Zone.Identifier')) return fsp.writeFile(file, contents, ...rest)
      assert.equal(platform, 'windows')
      assert.equal(contents, '[ZoneTransfer]\r\nZoneId=3\r\n')
      marks.push(String(file).slice(0, -':Zone.Identifier'.length))
    } }
    if (!moduleId.startsWith('.')) return require(moduleId)
    if (cache.has(moduleId)) return cache.get(moduleId).exports
    const file = path.join(appRoot, 'src', moduleId + '.ts')
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const module = { exports: {} }
    cache.set(moduleId, module)
    vm.runInNewContext(code, {
      module, exports: module.exports, require: load, __dirname: path.dirname(file),
      URL, Buffer, AbortController, AbortSignal, console: { warn: (...args) => warnings.push(args) },
      process: platform === 'windows' ? { platform: 'win32', arch: 'x64' } : { platform: 'darwin', arch: 'arm64' },
      setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), clearTimeout() {}, clearInterval() {},
      fetch: async (url, init) => {
        const method = init.method ?? 'GET'
        requests.push({ method, url, headers: init.headers })
        assert.equal(init.redirect, 'error')
        assert.ok(init.signal)
        if (url === feed + 'latest.yml') {
          assert.equal(method, 'GET')
          assert.equal(init.headers.Authorization, 'Bearer ' + token)
          return options.manifestStatus ? new Response(null, { status: options.manifestStatus }) : new Response(manifest)
        }
        if (url === feed + name && method === 'HEAD') {
          assert.equal(init.headers['X-Pets-Download'], 'qiniu')
          assert.equal(init.headers.Authorization, 'Bearer ' + token)
          return new Response(null, { headers: { 'X-Pets-Download-Url': cloud } })
        }
        if (url === cloud && method === 'GET') {
          assert.equal(init.headers.Authorization, undefined, 'never forward session to object storage')
          if (options.cloudFailure) return new Response(null, { status: 502 })
          return new Response(options.corrupt ? Buffer.alloc(installerBytes.length) : installerBytes)
        }
        if (url === feed + name && method === 'GET' && options.cloudFailure) {
          assert.equal(init.headers.Authorization, 'Bearer ' + token)
          return new Response(installerBytes)
        }
        throw Error('unexpected fixture fetch: ' + method + ' ' + url)
      },
    }, { filename: file })
    if (moduleId === './manual-update') {
      const download = module.exports.downloadManualRelease
      module.exports.downloadManualRelease = async (...args) => {
        try { return await download(...args) } catch (error) { downloadErrors.push(error); throw error }
      }
    }
    return module.exports
  }
  const updater = load('./updates').createWindowsUpdater({
    refreshMenu() {}, getToken: () => options.guest ? undefined : token,
    login() { loginRequests++ }, async verify() { verifyRequests++ }, anchor() {},
  })
  t.after(() => updater.dispose())
  t.after(() => fsp.rm(downloads, { recursive: true, force: true }))
  return { updater, downloads, windows, requests, revealed, marks, warnings, downloadErrors, name,
    get loginRequests() { return loginRequests }, get verifyRequests() { return verifyRequests } }
}

for (const platform of ['windows', 'macos']) {
  test(platform + ': previous version discovers upgrade, prompts, checks bytes and only reveals a manual installer', async t => {
    const f = await fixture(t, platform, { cloudFailure: platform === 'windows' })
    f.updater.menu().click()
    await waitFor(() => f.windows[0]?.actions.includes('focus'), 'custom update window did not open')
    assert.match(f.windows[0].detail.message, /0\.2\.12/)
    assert.deepEqual(f.requests.map(r => r.method), ['GET'], 'no installer download before confirmation')
    f.windows[0].choose(false)
    await waitFor(() => f.updater.menu().label === '检查更新…', 'cannot reopen after decline')
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.revealed, [])
    f.updater.menu().click()
    await waitFor(() => f.windows[1]?.actions.includes('focus'), 'update window did not reopen')
    f.windows[1].choose(true)
    if (platform === 'macos') {
      await waitFor(() => f.windows[2]?.actions.includes('focus'), 'Finder confirmation missing')
      assert.equal(f.windows[2].detail.confirmLabel, '在 Finder 中查看')
      assert.deepEqual(f.revealed, [], 'Finder requires separate confirmation')
      f.windows[2].choose(true)
    }
    await waitFor(() => f.revealed.length === 1, 'verified installer was not revealed')
    assert.deepEqual(f.downloadErrors, [])
    assert.deepEqual(f.requests.map(r => r.method), platform === 'windows' ? ['GET', 'GET', 'HEAD', 'GET', 'GET'] : ['GET', 'GET', 'HEAD', 'GET'])
    assert.equal(path.basename(f.revealed[0]), f.name)
    assert.deepEqual(await fsp.readFile(f.revealed[0]), installerBytes)
    assert.deepEqual(f.marks, [path.join(path.dirname(f.revealed[0]), 'download.part')])
    assert.deepEqual(await fsp.readdir(path.dirname(f.revealed[0])), [f.name], 'partial files must not remain')
  })

  test(platform + ': same version and unauthenticated check never start installation', async t => {
    const f = await fixture(t, platform, { installedVersion: version })
    f.updater.menu().click()
    await waitFor(() => f.windows[0]?.actions.includes('focus'), 'no-new-version prompt missing')
    assert.match(f.windows[0].detail.message, /当前没有可用的新版本/)
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.revealed, [])
    f.windows[0].choose(false)
    const guest = await fixture(t, platform, { guest: true })
    guest.updater.menu().click()
    assert.equal(guest.loginRequests, 1)
    assert.equal(guest.requests.length, 0)
    assert.deepEqual(guest.windows, [])
  })

  test(platform + ': rejects wrong bytes without exposing an installer and allows retry', async t => {
    const f = await fixture(t, platform, { corrupt: true })
    f.updater.menu().click()
    await waitFor(() => f.windows[0]?.actions.includes('focus'), 'update prompt missing')
    f.windows[0].choose(true)
    await waitFor(() => f.windows[1]?.actions.includes('focus'), 'download error feedback missing')
    assert.equal(f.windows[1].detail.type, 'warning')
    assert.deepEqual(f.revealed, [])
    assert.deepEqual(f.marks, [])
    assert.deepEqual(await fsp.readdir(path.join(f.downloads, '醒酒器桌宠更新')), [])
    assert.equal(f.warnings.length, 1)
    assert.match(f.downloadErrors[0]?.message, /完整性校验失败/)
    f.windows[1].choose(false)
    await waitFor(() => f.updater.menu().label === '检查更新…', 'cannot retry after a corrupt download')
  })

  test(platform + ': authorization error revalidates session and shows no installer', async t => {
    const f = await fixture(t, platform, { manifestStatus: 403 })
    f.updater.menu().click()
    await waitFor(() => f.windows[0]?.actions.includes('focus'), 'authorization feedback missing')
    assert.match(f.windows[0].detail.message, /权限/)
    assert.equal(f.verifyRequests, 1)
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.revealed, [])
    f.windows[0].choose(false)
  })
}
