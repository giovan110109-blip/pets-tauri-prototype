const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const tick = () => new Promise(resolve => setImmediate(resolve))
const ready = { enabled: true, status: 'ready', name: 'pets' }
const fail = async () => { throw Error('offline') }

function settings(get) {
  const html = fs.readFileSync(require.resolve('../ui/mcp-settings.html'), 'utf8')
  const elements = {}
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
    elements[id] = { dataset: {}, addEventListener(type, handler) { this[type] = handler } }
  }
  const petMcp = { get, set: fail, onState(handler) { this.push = handler } }
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/mcp-settings.js'), 'utf8'), {
    window: { petMcp }, petFeedback: { callout(el, text) { el.textContent = text } },
    document: { getElementById: id => elements[id], addEventListener() {} }
  })
  return { ...elements, petMcp }
}

test('读取失败后可原地重试，后到的失败不会覆盖推送', async () => {
  const page = settings(fail)
  await tick()
  assert.equal(page.retry.hidden, false)
  assert.equal(page.enabled.disabled, true)
  const request = Promise.withResolvers()
  page.petMcp.get = () => request.promise
  page.retry.click()
  assert.equal(page.retry.hidden, true)
  page.petMcp.push(ready)
  request.reject(Error('timeout'))
  await tick()
  assert.equal(page.service.dataset.status, 'ready')
  assert.equal(page.retry.hidden, true)
  assert.equal(page.enabled.disabled, false)
})

test('保存结果未知时只查询状态，查询失败后允许继续重试', async () => {
  const page = settings(async () => ({ enabled: false, status: 'off' }))
  await tick()
  page.petMcp.get = fail
  page.enabled.checked = true
  await page.enabled.change()
  assert.equal(page.retry.hidden, false)
  page.petMcp.get = async () => ready
  await page.retry.click()
  assert.equal(page.enabled.checked, true)
  assert.equal(page.retry.hidden, true)
  assert.equal(page.setup.hidden, false)
})

test('保存响应丢失但实际已生效时不重复保存或误报失败', async () => {
  const page = settings(async () => ({ enabled: false, status: 'off' }))
  await tick()
  let writes = 0
  page.petMcp.set = () => { writes++; return fail() }
  page.petMcp.get = async () => ready
  page.enabled.checked = true
  await page.enabled.change()
  assert.equal(writes, 1)
  assert.equal(page.enabled.checked, true)
  assert.equal(page.feedback.textContent, '')
})

test('连续读取失败后仍可恢复到关闭状态，不会自动开启服务', async () => {
  const page = settings(fail)
  await tick()
  await page.retry.click()
  assert.equal(page.retry.hidden, false)
  assert.equal(page.enabled.disabled, true)
  page.petMcp.get = async () => ({ enabled:false, status:'off' })
  await page.retry.click()
  assert.equal(page.retry.hidden, true)
  assert.equal(page.enabled.checked, false)
  assert.equal(page.enabled.disabled, false)
  assert.equal(page.setup.hidden, true)
})
