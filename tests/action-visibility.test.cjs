const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const vm = require('node:vm')

const source = readFileSync(join(__dirname,'../ui/local-actions-reminders.js'),'utf8')
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)))
test('the action detail offers publish, hide or republish; never lets a downloader hide', async () => {
  const calls = []
  const button = { addEventListener: (_, cb) => handler = cb, focus() {} }
  let handler, accept = true
  const make = () => ({})
  const form = { assembly_publish:button }
  for (const key of ['assembly_timer','assembly_music','assembly_friends','assembly_remove','assembly_try',
    'friend_settings_reload','friend_settings_list','friend_settings_save']) form[key] = make()
  const ctx = { role:{id:'jingjing'},cached:[],locked:false }
  const api = {
    publishLocalAction:async (role,id) => {
      calls.push(['publish',role,id])
      return {...ctx.selectedExtra,publicAssetId:'a'.repeat(24),canManageVisibility:true}
    },
    setActionVisibility:async (role,id,hidden) => {
      calls.push(['visibility',role,id,hidden])
      return {...ctx.selectedExtra,publicHidden:hidden}
    },
  }
  const scope = vm.createContext({ roleActionsUI:form,ctx, api,$:make, readExtraAllowed:() => false,friendDirty:false,needsRefresh:false,musicLoaded:false,
    assembly:{active:true,local:[],preferences:{ok:true}}, busy:value=>ctx.locked=value,
    renderActions(){},renderAssembly(){}, loadCommunity(){},message:err=>err.message,
    petFeedback:{confirm:async()=>accept,toast(){}},
  })
  vm.runInContext(section('  function musicTarget()', '  function renderAssembly()')+
    section("  const publishDialog=", "  roleActionsUI.assembly_friends.addEventListener"),scope)
  const draw = () => scope.updateAssemblyControls()
  ctx.selectedExtra={id:'local-1',name:'午休一下'}
  ctx.cached=[ctx.selectedExtra]
  draw()
  assert.equal(button.hidden,false)
  assert.equal(button.textContent,'公开')
  await handler(); draw()
  assert.equal(button.textContent,'隐藏')
  accept=false
  await handler()
  assert.equal(calls.length,1)
  accept=true
  await handler(); draw()
  assert.equal(ctx.selectedExtra.id,'local-1')
  assert.equal(ctx.cached[0].publicHidden,true)
  assert.equal(form.assembly_friends.disabled,true)
  assert.equal(button.textContent,'公开')
  await handler(); draw()
  assert.equal(button.textContent,'隐藏')
  ctx.selectedExtra={...ctx.selectedExtra,canManageVisibility:false}
  draw()
  assert.equal(button.hidden,true)
  await handler()
  assert.deepEqual(calls,[['publish','jingjing','local-1'],['visibility','jingjing','local-1',true],
    ['visibility','jingjing','local-1',false]])
})
