const { test }=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const read=p=>fs.readFileSync(new URL('../'+p,'file://'+__filename),'utf8')
test('clicking a timer reminder opens Today with the exact occurrence, not a completion',()=>{
  const native=read('tauri-prototype/src/notifications.rs'), app=read('tauri-prototype/src/timers.rs'), js=read('ui/personal-reminders.js')
  assert.match(native,/strip_prefix\("reminder\/"\).*open_occurrence\(app,key\)/)
  assert.match(app,/set_fragment\(Some\(key\)\)/)
  assert.match(app,/personal-reminders.html#\{k\}/)
  const calls=[]
  const ctx={ location:{hash:'#fixed%2Fwater%2F1',pathname:'/ui/personal-reminders.html',search:''},
    history:{replaceState:()=>calls.push('remove-hash')},selectReminderTab:tab=>calls.push(tab),renderToday:()=>calls.push('paint') }
  vm.createContext(ctx)
  const begin=js.indexOf('let requestedOccurrence'),end=js.indexOf("window.addEventListener('hashchange'",begin)
  vm.runInContext(js.slice(begin,end)+'\nopenOccurrenceFromHash();final=requestedOccurrence;',ctx)
  assert.equal(ctx.final,'fixed/water/1');assert.deepEqual(calls,['remove-hash','today','paint'])
  assert.match(js,/requestedOccurrence===entry.key/)
  assert.match(js,/row.scrollIntoView/)
})
