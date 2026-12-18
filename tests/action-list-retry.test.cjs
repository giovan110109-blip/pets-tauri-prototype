const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const source = require('node:fs').readFileSync(require.resolve('../ui/local-actions.js'), 'utf8')
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))

test('动作公开后刷新失败，只重读列表，不重复上传或清空筛选', async () => {
  let submit, retry, uploads = 0, reads = 0
  const saved = { id:'custom', name:'挥手', frameMs:90 }
  const status = { classList:{ toggle() {} }, append(button) { retry = button } }
  const ctx = vm.createContext({
    ui:{ status, editor:{ addEventListener(_, fn) { submit = fn }, reportValidity:()=>true },
      name:{ value:saved.name }, speed:{ value:90 }, save:{} },
    document:{ createElement:()=>({ addEventListener(_, fn) { this.click = fn } }) },
    api:{ async save() { uploads++; return saved }, async list() {
      if (++reads < 3) throw Error('offline')
      return [saved]
    } },
    role:{ id:'pets' }, draft:{ draftId:'one' }, locked:false, search:{ value:'挥' }, category:'custom',
    busy(value) { ctx.locked = value }, player:{ rename() {} }, petFeedback:{ confirm:async()=>true, toast() {} },
    renderActions() {}, renderAssembly() {}, receivePanel:{ render() {} }, $:()=>({}), loadCommunity() {},
  })
  vm.runInContext(section('function setStatus','function busy') + section('function hideDraft','function frameSpeed') +
    section('async function refresh()', 'api?.onLocalChanged') + section("ui.editor.addEventListener", "ui.close.addEventListener"), ctx)
  await submit({ preventDefault() {} })
  assert.match(status.textContent, /已公开/)
  assert.ok(retry)
  await retry.click()
  assert.match(status.textContent, /已公开/)
  await retry.click()
  assert.equal(uploads, 1)
  assert.equal(reads, 3)
  assert.equal(status.hidden, true)
  assert.equal(ctx.selectedExtra, saved)
  assert.equal(ctx.search.value, '挥')
  assert.equal(ctx.category, 'custom')
})

test('首次列表读取失败仍加载提醒设置，重试只查询当前角色动作', async () => {
  let retry, reads = 0, roles = 0, settings = 0
  const status = { classList:{ toggle() {} }, append(button) { retry = button } }
  const ctx = vm.createContext({
    ui:{ status, list:{ parentElement:{} }, placeholder:{}, roles:{} },
    document:{ createElement:()=>({ addEventListener(_, fn) { this.click = fn } }) },
    api:{ async role(id) { roles++; return { id } }, async list(id) {
      if (++reads === 1) throw Error('offline')
      return [{ id }]
    } },
    categories:[], search:{}, locked:false, selectedExtra:null,
    busy(value) { ctx.locked = value }, clearPreview() {}, hideDraft() {},
    community:{ reset() {} }, reminders:{ reset() {} }, builtIns:()=>[],
    renderActions() {}, receivePanel:{ close() {}, render() {} }, $:()=>({}),
    loadAssembly() { settings++ },
  })
  vm.runInContext(section('function setStatus','function busy') +
    section('async function refresh()', 'api?.onLocalChanged') +
    section('async function chooseRole', 'for (const button of categories)'), ctx)
  await ctx.chooseRole('pets')
  assert.equal(settings, 1)
  ctx.search.value = '转圈'
  await retry.click()
  assert.equal(ctx.cached[0].id, 'pets')
  assert.equal(ctx.search.value, '转圈')
  assert.equal(roles, 1)
  assert.equal(settings, 1)
})

test('角色列表和角色资料先后失败时分步重试，不重复添加选项', async () => {
  let retry, lists = 0, roles = 0
  const status = { classList:{ toggle() {} }, append(button) { retry = button } }
  const ctx = vm.createContext({
    ui:{ status, list:{ parentElement:{} }, placeholder:{}, roles:{ options:[], append(option) { this.options.push(option) } } },
    document:{ createElement:()=>({ addEventListener(_, fn) { this.click = fn } }) },
    query:new URLSearchParams('roleId=pets'), role:undefined,
    api:{ async listRoles() { if (++lists === 1) throw Error('offline'); return [{id:'pets'}] },
      async role(id) { if (++roles === 1) throw Error('timeout'); return { id } }, async list() { return [] } },
    categories:[], search:{}, locked:false, selectedExtra:null,
    busy(value) { ctx.locked = value }, clearPreview() {}, hideDraft() {},
    community:{ reset() {} }, reminders:{ reset() {} }, builtIns:()=>[],
    renderActions() {}, receivePanel:{ close() {}, render() {} }, $:()=>({}), loadAssembly() {},
  })
  vm.runInContext(section('function setStatus','function busy') +
    section('async function refresh()', 'api?.onLocalChanged') +
    section('async function chooseRole', 'for (const button of categories)') +
    section('async function init()', 'void init()'), ctx)
  await ctx.init()
  await retry.click()
  await retry.click()
  assert.equal(ctx.role.id, 'pets')
  assert.equal(ctx.ui.roles.options.length, 1)
  assert.equal(lists, 2)
  assert.equal(roles, 2)
  assert.equal(ctx.locked, false)
})
