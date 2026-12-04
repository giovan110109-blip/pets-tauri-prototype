const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const root = join(__dirname, '..')
const profile = mkdtempSync(join(tmpdir(), 'pets-photo-e2e-'))
app.setPath('userData', profile)
let window

app.whenReady().then(async () => {
  window = new BrowserWindow({ width: 350, height: 406, show: false, webPreferences: { backgroundThrottling: false } })
  await window.loadFile(join(root, 'ui', 'pet-visitor.html'))
  await window.webContents.executeJavaScript(readFileSync(join(root, 'ui', 'pet-motion-data.js'), 'utf8'))
  await window.webContents.executeJavaScript(`(async () => {
    const css = document.createElement('link')
    css.rel = 'stylesheet'
    css.href = 'pet-social.css'
    document.head.append(css)
    const snapshot = async pose => {
      const frame = await petSocialArt.capture(petSocialArt.legacyPose(pose))
      const canvas = document.createElement('canvas')
      canvas.width = 192
      canvas.height = 208
      canvas.getContext('2d').drawImage(await petSocialArt.load(frame), 0, 0)
      return canvas.toDataURL('image/webp')
    }
    const time = '2026-12-04T12:00:00Z'
    const pending = { id: 'photo-1', type: 'photo', status: 'pending', roleId: 'local-custom', createdAt: time,
      senderName: '好友', layoutVersion: 2, pose: 'wave', mine: false, canExport: false }
    const accepted = { ...pending, status: 'accepted', finishedAt: time, canExport: true, partnerRoleId: 'local-custom', partnerPose: 'hug' }
    const full = { ...accepted, roleFrame: await snapshot('wave'), partnerFrame: await snapshot('hug') }
    const state = { item: pending, complete: accepted, allow: true, canRead: false, currentRole: 'chibi-glasses', saved: [], replies: [], toasts: [] }
    globalThis.fixture = state
    globalThis.petFeedback = { toast: message => state.toasts.push(message) }
    globalThis.pet = {
      socialList: async () => ({ data: { canInteract: state.allow, items: [state.item] } }),
      socialRecord: async (_conversation, id) => {
        if (id !== full.id) throw Error('wrong record')
        return !state.canRead ? { ok: false, message: '模拟快照暂不可用' }
          : { data: { ...full, canExport: state.allow } }
      },
      socialPhotoPreview: async pose => ({ ok: true, id: 'preview', roleId: state.currentRole, name: '当前角色', pose,
        motions: ['idle', 'hug'], legacy: true }),
      socialPhotoRespond: async (...args) => {
        state.replies.push(args)
        state.item = state.complete
        return { data: state.complete }
      },
      socialSavePhoto: async (...args) => { state.saved.push(args); return { ok: true } },
      onSocialChanged(callback) { state.onChanged = callback },
    }
  })()`)
  await window.webContents.executeJavaScript(readFileSync(join(root, 'ui', 'pet-social.js'), 'utf8'))
  const result = await window.webContents.executeJavaScript(`(async () => {
    const testAssert = (ok, message) => { if (!ok) throw Error(message) }
    const byText = value => [...document.querySelectorAll('.pet-social-dialog button')]
      .find(button => button.textContent === value && !button.hidden)
    const visibleCanvas = () => document.querySelector('.pet-social-photo:not([hidden])')
    const wait = async fn => {
      for (let i = 0; i < 120; i++) { const value = fn(); if (value) return value; await new Promise(r => setTimeout(r, 20)) }
      throw Error(document.body.innerText)
    }
    petSocial.open('friends', '好友', 2)
    ;(await wait(() => byText('全部记录'))).click()
    byText('合照').click()
    ;(await wait(() => byText('一起拍'))).click()
    await wait(() => byText('确认合照') && !byText('确认合照').disabled)
    testAssert(!byText('保存 PNG'), 'no saving before both poses are confirmed')
    byText('确认合照').click()
    const retry = await wait(() => byText('重试生成预览'))
    testAssert(!byText('保存 PNG') && fixture.saved.length === 0, 'no saving on failed preview')
    fixture.canRead = true
    retry.click()
    const canvas = await wait(visibleCanvas)
    testAssert(fixture.saved.length === 0 && fixture.replies.length === 1, 'accept does not auto-save')
    const preview = canvas.toDataURL('image/png')
    testAssert(canvas.width === 1024 && canvas.height === 768, 'preview uses final dimensions')
    testAssert(canvas.getBoundingClientRect().width <= 350 && canvas.getBoundingClientRect().height < 406, 'preview fits dialog')
    byText('保存 PNG').click()
    await wait(() => fixture.saved.length === 1)
    testAssert(fixture.saved[0][2] === preview, 'export must save the very same preview bytes')
    testAssert(fixture.toasts.join() === '合照已保存。', 'confirmed save uses the shared toast')
    fixture.currentRole = 'xingjiuqi'
    byText('返回记录').click()
    byText('预览合照').click()
    testAssert((await wait(visibleCanvas)).toDataURL('image/png') === preview, 'changing role must not change historical photos')
    petSocial.openRecord('friends', 'photo-1', '好友', 2)
    testAssert((await wait(visibleCanvas)).toDataURL('image/png') === preview, 'opening the accepted message shows the same pixels')
    testAssert(fixture.saved.length === 1, 'opening a historical photo does not save again')
    fixture.allow = false
    fixture.item = { ...fixture.complete, canExport: false }
    fixture.onChanged()
    await wait(() => !visibleCanvas() && !byText('保存 PNG'))
    return { saved: fixture.saved.length, replies: fixture.replies.length, previewBytes: preview.length }
  })()`)
  assert.equal(result.saved, 1)
  assert.equal(result.replies, 1)
  assert.ok(result.previewBytes > 10000)
  console.log('PASS: both poses → exact preview → explicit PNG save, frozen history and permission revocation')
}).then(() => finish(0)).catch(error => { console.error(error); finish(1) })
function finish(code) {
  if (window && !window.isDestroyed()) window.destroy()
  // The Chromium network service may still be closing its temporary files.
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }) }
  catch (error) { if (error.code !== 'ENOTEMPTY') console.warn(error) }
  app.exit(code)
}

