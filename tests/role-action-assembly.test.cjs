const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const root = process.env.PETS_ROLE_ASSEMBLY_BUILD || path.join(__dirname, '../build')
const { createLocalAssemblies, isRoleReminderId, roleAssemblyKey } = require(path.join(root, 'role-action-assembly'))
const { createPetChat } = require(path.join(root, 'pet-chat'))
const { readReminderRules, readReminderConfig } = require(path.join(root, 'reminder-config'))
const { getDueReminders } = require(path.join(root, 'schedule'))
const [a, b] = ['a'.repeat(24), 'b'.repeat(24)]
const id = '5afb1b86-6651-471b-888a-e6c8454d758a'
const asset = 'public-action-' + 'e'.repeat(24)

test('local assembly settings belong to the current account AND role, with separate timer use', async (t) => {
  const data = await fsp.mkdtemp(path.join(os.tmpdir(), 'pet-action-tests-'))
  t.after(() => fsp.rm(data, { recursive: true, force: true }))
  let saved = createLocalAssemblies(data)
  saved.set(a, 'jingjing', id, false) // 收藏，不开放定时
  assert.deepEqual(saved.read(a, 'jingjing'), [{id, forTimer:false}])
  assert.equal(saved.forTimer(a, 'jingjing', id), false)
  saved.set(a,'jingjing',id,true)
  saved = createLocalAssemblies(data)
  assert.equal(saved.forTimer(a,'jingjing',id),true)
  assert.equal(saved.forTimer(a,'xingjiuqi',id),false)
  assert.equal(saved.forTimer(b,'jingjing',id),false)
  assert.deepEqual(saved.set(a,'jingjing',id,null),[])
  assert.equal(saved.forTimer(a,'jingjing',id),false)
  assert.throws(() => saved.read(a,'../jingjing'))
})

test('saved local timers preserve day/time when a role action is removed or replaced', () => {
  const date = new Date(2026,11,2,9,30)
  const schedule = {kind:'fixed',days:[date.getDay()],times:['09:30']}
  const action = {roleId:'jingjing', id}
  const rule = {id:'coffee',title:'咖啡',body:'休息一下',motion:null,localAction:action,enabled:true,schedule}
  const validated = readReminderRules([rule])
  assert.deepEqual(validated,[rule])
  assert.equal(readReminderConfig({revision:2,rules:[rule]}),undefined)
  assert.equal(readReminderRules([{...rule,motion:'stretch'}]),undefined)
  const now = date.getTime()
  const due = (rules) => getDueReminders(now, now-1000, [], {rules,lastCheck:now-1000,effectiveAt:0,replaceBuiltins:true})
  assert.deepEqual(due(validated)[0].reminder.localAction,action)
  const without = due(readReminderRules([{...rule,localAction:undefined}]))[0]
  assert.equal(without.reminder.localAction,undefined)
  assert.equal(without.reminder.time, '09:30')
  assert.equal(without.reminder.motion, null)
  assert.equal(without.key, due(validated)[0].key)
})

test('v2 transport keeps role actions scoped to a conversation; writes only friend preferences', async (t) => {
  const calls = []
  const defaults = [{id:'motion-water',label:'喝水',text:'喝水啦',order:0}]
  t.mock.method(globalThis,'fetch',async (url, options) => {
    const u = new URL(url), body = options.body ? JSON.parse(options.body) : undefined
    calls.push([u.pathname,u.searchParams.get('conversationId'),options.method,body])
    if (u.searchParams.get('roleActions')) return Response.json({success:true,data:{roleKey:'jingjing',motions:defaults,extensions:[]}})
    if (options.method === 'PUT' && body.revision !== 2)
      return Response.json({success:false,message:'角色提醒设置已在另一台设备更新，请刷新后重试'},{status:409})
    return Response.json({success:true,data:{roleKey:'jingjing',items:body?.items || [],revision:body ? 3 : 2,defaults}})
  })
  const chat = createPetChat({origin:'https://test.invalid',getToken:()=> 'fixture',verifyAccess:async()=>{},isOpen:()=>false,onPoll(){},onUnread(){}})
  const conversation = 'pet-friends:' + a + ':' + b
  const menu = await chat.roleReminders(conversation)
  assert.deepEqual(menu.data.motions,defaults)
  assert.equal(menu.data.extensions.length,0)
  const initial = await chat.rolePreferences('jingjing')
  assert.equal(initial.data.revision,2)
  const update = {revision:2, items:[{id:asset,label:'咖啡'}]}
  const prefs = await chat.rolePreferences('jingjing',update)
  assert.equal(prefs.data.revision,3)
  assert.deepEqual(calls[2],['/api/pets/quick-reminders/role-preferences/jingjing',null,'PUT',update])
  assert.equal(calls[0][1],conversation)
  assert.equal((await chat.rolePreferences('jingjing',{...update,revision:1})).ok,false)
  assert.equal(isRoleReminderId('motion-idle'),false)
  assert.equal(isRoleReminderId('motion-shy'),false)
  assert.ok(isRoleReminderId(asset))
  assert.equal(roleAssemblyKey('some-local-character'),'local-custom')
})
