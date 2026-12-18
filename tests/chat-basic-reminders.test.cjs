const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const assert = require('node:assert/strict')
const test = require('node:test')
const vm = require('node:vm')
const source = readFileSync(join(__dirname, '../ui/chat.js'), 'utf8')

function boot(catalog, modern = true, canPost = true) {
  const nodes = {'#preset-limited': {}}
  const messages = []
  const ctx = {
    petQuickReminderPresets: require('../ui/quick-reminder-defaults.json'),
    roleReminderCatalog: catalog, friends:{ roleReminderVersion:modern ? 2 : 0, personalReminderVersion:canPost ? 1 : 0 },
    window:{pet:{chatRoleReminders:async()=>({ok:false})}}, roleReminderRequest:0, selected:{conversationId:'friend',canSend:true}, canSend:()=>true, isGroup:()=>false, mode:undefined, sending:false, quickReminders:{hidden:false},
    roleReminderLoading:false, roleReminderFailed:!catalog,
    presetOptions:{contains:()=>false,replaceChildren(...children){this.children=children}},
    quickSettings:{focus(){}}, presetEmpty:{}, roleReminderId:id=>id.startsWith('motion-'),
    toggleReminders(){}, sendCurrent:value=>messages.push({...value}),
    document:{activeElement:null,querySelector:selector=>nodes[selector],createElement:()=>({dataset:{},addEventListener(_,run){this.click=run}})},
  }
  const extract = (a,b) => source.slice(source.indexOf(a),source.indexOf(b))
  vm.runInNewContext(extract('const builtinPresets =','const quickDialog =') +
    'const quickPreference = defaultQuickPrefs();\n' +
    extract('function defaultQuickPrefs()', 'function setQuickFeedback(') +
    'renderQuickSelection()', ctx)
  return Object.assign(ctx,{nodes,messages})
}

test('an empty verified role catalog retains five text-only reminders; no role is invented',()=>{
  for (const roleKey of [null,'public-catalog']) {
    const state = boot({roleKey,motions:[],extensions:[]})
    assert.deepEqual(state.presetOptions.children.map(x=>x.textContent),['喝水','伸展','休息眼睛','吃饭','下班'])
    assert.equal(state.presetOptions.children[0].title,'喝水啦')
    assert.doesNotMatch(readFileSync(join(__dirname, '../ui/chat.html'), 'utf8'), /基础文字提醒/)
    state.presetOptions.children[0].click()
    assert.deepEqual(state.messages,[{kind:'reminder',label:'喝水',text:'喝水啦'}])
  }
})
test('when role actions exist they take priority; errors and older servers keep their own states',()=>{
  const state=boot({roleKey:'jingjing',motions:[{id:'motion-water',label:'先喝口水',text:'喝水啦',order:0}],extensions:[]})
  state.presetOptions.children[0].click()
  assert.deepEqual(state.messages,[{kind:'reminder',label:'先喝口水',text:'喝水啦',reminderId:'motion-water',reminderRole:'jingjing'}])
  assert.equal(boot(undefined).presetOptions.children[0].textContent,'重试读取')
  assert.match(boot(undefined).presetEmpty.textContent,/读不到/)
  const legacy=boot(undefined,false,false)
  legacy.presetOptions.children[0].click()
  assert.deepEqual(legacy.messages,[{kind:'reminder',label:'喝水',preset:'water'}])
})

test('快捷提醒重试只读当前好友，重复点击只请求一次，不自动发送', async () => {
  const state = boot(undefined)
  const requests = []
  state.window.pet.chatRoleReminders = async id => {
    requests.push(id)
    return {ok:true,data:{roleKey:'pets',motions:[{id:'motion-water',label:'喝水',text:'喝水啦'}],extensions:[]}}
  }
  const retry = state.presetOptions.children[0]
  await Promise.all([retry.click(), retry.click()])
  assert.deepEqual(requests, ['friend'])
  assert.equal(state.presetOptions.children[0].textContent, '喝水')
  assert.equal(state.quickReminders.hidden, false)
  assert.deepEqual(state.messages, [])
})

test('重试期间切换好友，旧响应不能覆盖新好友的提醒', async () => {
  const state = boot(undefined)
  const old = Promise.withResolvers()
  state.window.pet.chatRoleReminders = id => id === 'friend' ? old.promise :
    Promise.resolve({ok:true,data:{roleKey:'new',motions:[],extensions:[]}})
  const pending = state.presetOptions.children[0].click()
  state.selected = {conversationId:'new',canSend:true}
  await state.loadRoleReminders()
  old.resolve({ok:false})
  await pending
  assert.equal(state.roleReminderCatalog.roleKey,'new')
  assert.equal(state.presetOptions.children.length,5)
})

test('快捷提醒连续断网和服务失败后仍可重试，确认空目录后才显示文字提醒', async () => {
  const state = boot(undefined)
  for (const read of [async () => { throw Error('offline') }, async () => ({ok:false})]) {
    state.window.pet.chatRoleReminders = read
    await state.presetOptions.children[0].click()
    assert.equal(state.presetOptions.children.length, 1)
    assert.equal(state.presetOptions.children[0].textContent, '重试读取')
    assert.equal(state.roleReminderLoading, false)
  }
  state.window.pet.chatRoleReminders = async () => ({ok:true,data:{motions:[],extensions:[]}})
  await state.presetOptions.children[0].click()
  assert.equal(state.presetOptions.children.length, 5)
  assert.equal(state.presetEmpty.hidden, true)
  assert.deepEqual(state.messages, [])
})
