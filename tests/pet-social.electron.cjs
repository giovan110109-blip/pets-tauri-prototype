const {app, BrowserWindow} = require('electron')
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const root = join(__dirname, '..')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
  await win.loadFile(join(root, 'ui', 'pet-visitor.html'))
  await win.webContents.executeJavaScript(`
    globalThis.sent = []
    globalThis.pet = {
      socialList: async () => ({data: {canInteract: true, items: []}}),
      socialPhotoPreview: async (pose) => {
        const motions = Object.keys(petSocialArt.actionNames)
        const base = {ok: true, id: 'preview', name: '阿强', roleId: 'chibi-glasses', pose, motions,
          extras: [{id: 'rain', name: '撑伞'}]}
        return pose.startsWith('extra:') ? {...base, ...petSocialArt.legacyPose('wave')} : {...base, legacy: true}
      },
      socialPhotoInvite: async (...args) => {sent.push(args);return {data: {id: 'posted', status: 'pending', type:'photo', mine:true}}},
      onSocialChanged() {}
    }
    void 0
  `)
  for (const name of ['pet-motion-data.js', 'pet-social.js']) {
    await win.webContents.executeJavaScript(readFileSync(join(root, 'ui', name), 'utf8'))
  }
  const probe = await win.webContents.executeJavaScript(`(async () => {
    const wait = async (fn) => {
      for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)) }
      throw Error(document.body.innerText)
    }
    const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text)
    petSocial.open('friends', '好友', 2)
    await wait(() => button('双人合照'))
    button('双人合照').click()
    const select = document.querySelector('select')
    await wait(() => !button('发出邀请').disabled)
    const options = [...select.options].map(o => o.value)
    // Every legacy row can actually decode and render a non-empty representative frame.
    const legacyFrames = await Promise.all(options.filter(k => !k.startsWith('extra:')).map(k => petSocialArt.capture(petSocialArt.legacyPose(k))))
    const builtinWave = legacyFrames[options.indexOf('wave')]
    select.value = 'extra:rain'
    select.dispatchEvent(new Event('change'))
    await wait(() => !button('发出邀请').disabled)
    button('发出邀请').click()
    await wait(() => sent.length)
    return {options, outputs: new Set(legacyFrames).size, sent: sent[0], builtinWave}
  })()`)
  assert.equal(probe.options.length, 19)
  assert.equal(probe.outputs, 18)
  assert.equal(probe.sent[2], 'extra:rain')
  assert.equal(probe.sent[4], probe.builtinWave)
  const visit = await win.webContents.executeJavaScript(`(async () => {
    let callback, done = 0
    globalThis.pet = { onSocialVisit(fn) {callback = fn}, finishSocialVisit() {done++} }
    globalThis.petSocialArt = {...petSocialArt, load: async (src) => {
      window.sources.push(src)
      return Object.assign(document.createElement('canvas'), {width: 192, height: 208})
    }}
    window.sources = []
    window.matchMedia = () => ({matches: false})
    ${readFileSync(join(root, 'ui/pet-visitor.js'), 'utf8')}
    await callback({ roleId: 'local-custom', roleFrame: 'data:image/webp;base64,fixture', phase: 'enter' })
    await callback({ roleId: 'local-custom', phase: 'enter' })
    return {sources:window.sources, done}
  })()`)
  assert.deepEqual(visit, { sources: ['data:image/webp;base64,fixture'], done: 1 })
  console.log('PASS: all 18 built-in actions, imported pose sharing, and no visitor substitution')
  app.exit(0)
}).catch((error) => {console.error(error);app.exit(1)})
