const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

function settings() {
  const controls = {}
  const element = () => ({
    dataset: {}, addEventListener(type, handler) { this[type] = handler },
    replaceChildren() {}, append() {}, setAttribute() {}
  })
  const $ = id => controls[id] ??= element()
  const ctx = { role: { id: 'pets' }, cached: [] }
  const api = {}, petFeedback = { toast() {} }
  const create = vm.runInNewContext(fs.readFileSync(require.resolve('../ui/local-actions-reminders.js'), 'utf8') +
    '\ncreateActionReminders', { petFeedback, document: { createElement: element } })
  const reminders = create({ $, api, ctx, message: error => error.message, busy: value => { ctx.locked = value }, builtIns: () => [] })
  const remote = revision => ({ preferences: { ok: true, data: { revision, items: [{ id:'motion-water' }] } } })
  reminders.configuration = remote(1)
  reminders.draft = [{ id:'motion-stretch', hidden:true }, { id:'motion-water', label:'喝水啦' }]
  reminders.dirty = true
  return { reminders, api, petFeedback, remote, save: () => $('friend-settings').submit({ preventDefault() {} }), reload: $('friend-settings-reload').click }
}

test('好友提醒刷新异常、远端失败及同版本重试均保留草稿', async () => {
  const { reminders, api, remote, reload } = settings()
  const draft = reminders.draft
  for (const read of [async () => { throw Error('offline') },
    async () => ({ preferences: { ok:false } }), async () => remote(1)]) {
    api.assembly = read
    await reload()
    assert.equal(reminders.draft, draft)
    assert.equal(reminders.dirty, true)
    assert.equal(reminders.configuration.preferences.data.revision, 1)
  }
})

test('远端版本变化时只有确认才替换草稿和保存版本', async () => {
  const { reminders, api, petFeedback, remote, reload } = settings()
  api.assembly = async () => remote(2)
  petFeedback.confirm = async () => false
  await reload()
  assert.equal(reminders.dirty, true)
  assert.equal(reminders.configuration.preferences.data.revision, 1)
  petFeedback.confirm = async () => true
  await reload()
  assert.equal(reminders.dirty, false)
  assert.equal(reminders.configuration.preferences.data.revision, 2)
  assert.equal(reminders.draft.length, 1)
})

test('保存响应丢失后回查一致，更新版本且不重复提交', async () => {
  const { reminders, api, remote, save } = settings()
  let writes = 0
  api.saveFriendSettings = async () => { writes++; throw Error('timeout') }
  const latest = remote(2)
  latest.preferences.data.items = reminders.draft.map(row => ({ hidden:false, ...row }))
  api.assembly = async () => latest
  await save()
  await save()
  assert.equal(writes, 1)
  assert.equal(reminders.dirty, false)
  assert.equal(reminders.configuration.preferences.data.revision, 2)
})

test('保存及回查均失败时保留草稿，刷新确认原版本后才能再提交', async () => {
  const { reminders, api, remote, save, reload } = settings()
  const draft = reminders.draft
  let writes = 0
  api.saveFriendSettings = async () => { writes++; return { ok:false } }
  api.assembly = async () => { throw Error('offline') }
  await save()
  await save()
  assert.equal(writes, 1)
  assert.equal(reminders.draft, draft)
  api.assembly = async () => remote(1)
  await reload()
  await save()
  assert.equal(writes, 2)
  assert.equal(reminders.dirty, true)
})

test('远端排序、名称或勾选不一致时不覆盖草稿或误判保存成功', async () => {
  for (const change of [
    rows => rows.reverse(),
    rows => { rows[1].label = '另一名称' },
    rows => { rows[0].hidden = false },
  ]) {
    const { reminders, api, remote, save } = settings()
    const draft = reminders.draft
    const latest = remote(2)
    latest.preferences.data.items = structuredClone(draft)
    change(latest.preferences.data.items)
    api.saveFriendSettings = async () => ({ ok:false })
    api.assembly = async () => latest
    await save()
    assert.equal(reminders.dirty, true)
    assert.equal(reminders.draft, draft)
    assert.equal(reminders.configuration.preferences.data.revision, 1)
  }
})
