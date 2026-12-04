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
    petQuickReminderPresets: require('../build/quick-reminder-defaults').QUICK_REMINDER_PRESETS,
    roleReminderCatalog: catalog, friends:{ roleReminderVersion:modern ? 2 : 0, personalReminderVersion:canPost ? 1 : 0 },
    selected:{conversationId:'friend'}, canSend:()=>true, isGroup:()=>false, mode:undefined, sending:false, quickReminders:{hidden:false},
    roleReminderLoading:false, roleReminderFailed:!catalog,
    presetOptions:{contains:()=>false,replaceChildren(...children){this.children=children}},
    quickSettings:{}, presetEmpty:{}, roleReminderId:id=>id.startsWith('motion-'),
    toggleReminders(){}, sendCurrent:value=>messages.push({...value}),
    document:{activeElement:null,querySelector:selector=>nodes[selector],createElement:()=>({dataset:{},addEventListener(_,run){this.click=run}})},
  }
  const extract = (a,b) => source.slice(source.indexOf(a),source.indexOf(b))
  vm.runInNewContext(extract('const builtinPresets =','const quickDialog =') +
    'const quickPreference = defaultQuickPrefs();\n' +
    extract('function defaultQuickPrefs()', 'async function loadRoleReminders()') +
    extract('function renderQuickSelection()', 'function setQuickFeedback(') +
    'renderQuickSelection()', ctx)
  return {...ctx,nodes,messages}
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
  assert.equal(boot(undefined).presetOptions.children.length,0)
  assert.match(boot(undefined).presetEmpty.textContent,/读不到/)
  const legacy=boot(undefined,false,false)
  legacy.presetOptions.children[0].click()
  assert.deepEqual(legacy.messages,[{kind:'reminder',label:'喝水',preset:'water'}])
})
