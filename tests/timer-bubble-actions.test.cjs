const {test}=require('node:test')
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const source=fs.readFileSync(path.join(__dirname,'../ui/bubble.js'),'utf8')
test('the current one-time reminder supports preset and custom postpone, validates range and can skip or finish',async()=>{
  const elements=new Map(),calls=[]
  const get=id=>{
    if(!elements.has(id))elements.set(id,{addEventListener(n,fn){this[n]=fn},setAttribute(){},toggleAttribute(){},dataset:{},getBoundingClientRect:()=>({bottom:98})})
    return elements.get(id)
  }
  let render
  vm.runInNewContext(source,{document:{querySelector:get,addEventListener(){}},window:{pet:{
    onReminder:f=>{render=f},resizeBubble(){},snooze:async m=>{calls.push(['snooze',m]);return {ok:true}},
    finishTimer:async()=>{calls.push(['done']);return {ok:true}},skipTimer:async()=>{calls.push(['skip']);return {ok:true}},
  }}})
  const tick=()=>new Promise(r=>setImmediate(r))
  const reminder={kind:'scheduled',title:'喝水',body:'休息一下',snoozeMinutes:17}
  render(reminder)
  get('#snooze').click()
  assert.equal(get('#timer-snooze-options').hidden,false)
  assert.equal(get('#snooze-default').textContent,'默认 17 分钟')
  get('#tile-5').click();get('#tile-30').click();await tick()
  assert.deepEqual(calls,[['snooze',5]])
  render(reminder);get('#timer-minutes').valueAsNumber=0;get('#timer-custom').click()
  assert.match(get('#receipt-status').textContent,/1–1440/)
  get('#timer-minutes').valueAsNumber=25;get('#timer-custom').click();await tick()
  render(reminder);get('#timer-skip').click();await tick()
  render(reminder);get('#timer-done').click();await tick()
  assert.deepEqual(calls,[['snooze',5],['snooze',25],['skip'],['done']])
  render(reminder);get('#snooze-default').click();await tick()
  assert.deepEqual(calls.at(-1),['snooze',undefined])
  render({kind:'daily'})
  assert.equal(get('#snooze').hidden,true)
  assert.equal(get('#timer-done').hidden,true)
})
