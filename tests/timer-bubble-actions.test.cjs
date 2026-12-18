const {test}=require('node:test')
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const fromUI=name=>fs.readFileSync(path.join(__dirname,'../ui',name),'utf8')
const source=fromUI('bubble.js')
const tick=()=>new Promise(r=>setImmediate(r))
const reminder={kind:'scheduled',title:'该喝水了',body:'休息一下',snoozeMinutes:17}
function fixture({finish}={}){
  const elements=new Map(),calls=[],handlers={},writes=[]
  const get=id=>{
    if(!elements.has(id))elements.set(id,{addEventListener(n,fn){this[n]=fn},setAttribute(k,v){this.attrs[k]=v},
      toggleAttribute(){},attrs:{},dataset:{},focus(){this.focused=true},getBoundingClientRect:()=>({bottom:98})})
    return elements.get(id)
  }
  let render
  vm.runInNewContext(source,{document:{querySelector:get,addEventListener(k,v){handlers[k]=v}},window:{pet:{
    onReminder:f=>{render=f},resizeBubble(){},snooze:async m=>{calls.push(['snooze',m]);return {ok:true}},
    finishTimer:async()=>{calls.push(['done']);return finish?finish():{ok:true}},
    skipTimer:async()=>{writes.push('skip');return {ok:true}},dismiss:()=>calls.push(['dismiss']),
  }}})
  return {get,calls,writes,key:(props={})=>handlers.keydown({key:'Escape',preventDefault(){},...props}),render}
}
test('scheduled timer defaults to only 推迟 and 完成; header dismissal and Escape do not change reminder state',async()=>{
  const {get,calls,writes,render,key}=fixture()
  render(reminder)
  for(const id of ['#snooze','#timer-done','#timer-close'])assert.equal(get(id).hidden,false,id)
  for(const id of ['#dismiss-reminder','#timer-snooze-options','#confirm-reminder','#decline'])assert.equal(get(id).hidden,true,id)
  key({isComposing:true});key({keyCode:229});key({repeat:true});assert.deepEqual(calls,[])
  get('#timer-close').click();key();get('#timer-close').click()
  assert.deepEqual(calls,[['dismiss']]);assert.deepEqual(writes,[])
  render(reminder);get('#snooze').click()
  assert.equal(get('#snooze-default').focused,true)
  key();assert.equal(get('#timer-snooze-options').hidden,true)
  assert.equal(get('#snooze').focused,true);assert.deepEqual(calls,[['dismiss']])
  key();assert.deepEqual(calls,[['dismiss'],['dismiss']])
  render({kind:'daily'})
  assert.equal(get('#timer-close').hidden,true)
  assert.equal(get('#snooze').hidden,true)
  assert.equal(get('#timer-done').hidden,true)
  assert.equal(get('#dismiss-reminder').hidden,false)
  assert.equal(get('#dismiss-reminder').textContent,'知道了')
})
test('postpone still honors default, preset and custom minutes; only one request per bubbled action',async()=>{
  const {get,calls,render}=fixture()
  render(reminder);get('#snooze').click()
  assert.equal(get('#timer-snooze-options').hidden,false)
  assert.equal(get('#snooze').attrs['aria-expanded'],'true')
  assert.equal(get('#snooze-default').textContent,'默认 17 分钟')
  get('#tile-5').click();get('#tile-30').click();await tick()
  get('#timer-done').click();assert.deepEqual(calls,[['snooze',5]])
  render(reminder);get('#snooze').click();get('#timer-minutes').valueAsNumber=0;get('#timer-custom').click()
  assert.match(get('#receipt-status').textContent,/1–1440/)
  get('#timer-minutes').valueAsNumber=25;get('#timer-minutes').keydown({key:'Enter',preventDefault(){}});await tick()
  render(reminder);get('#snooze-default').click();await tick()
  assert.deepEqual(calls,[['snooze',5],['snooze',25],['snooze',undefined]])
})
test('complete is single flight with explicit retry; a delayed response never settles the next reminder',async()=>{
  const finishers=[]
  const {get,calls,render,key}=fixture({finish:()=>new Promise(resolve=>finishers.push(resolve))})
  render(reminder);get('#timer-done').click();get('#timer-done').click();key()
  assert.deepEqual(calls,[['done']])
  finishers.shift()({ok:false,message:'未保存，请重试'});await tick()
  assert.equal(get('#timer-done').disabled,false);assert.equal(get('#receipt-status').textContent,'未保存，请重试')
  get('#timer-done').click()
  render({...reminder,title:'该起来了'})
  finishers.shift()({ok:true});await tick()
  assert.equal(get('#timer-done').disabled,false);assert.equal(get('#receipt-status').hidden,true)
  get('#timer-done').click();finishers.shift()({ok:true});await tick()
  assert.equal(get('#timer-done').disabled,true)
  get('#timer-done').click();assert.deepEqual(calls,[['done'],['done'],['done']])
})
test('the Tauri-served bubble defines one no-wrap action row and an accessible close, without a visible skip control',()=>{
  const html=fromUI('bubble.html')
  assert.match(html,/id="timer-close"[^>]+data-pet-close[^>]+aria-label="关闭定时提醒"[^>]+title="关闭定时提醒"/)
  assert.match(html,/id="snooze"[^>]+aria-controls="timer-snooze-options"/)
  assert.match(html,/bubble-main-actions[\s\S]+id="snooze"[\s\S]+id="timer-done"/)
  assert.doesNotMatch(html,/timer-skip|今天跳过/)
  assert.match(fromUI('bubble.css'),/\[data-kind="scheduled"\] \.bubble-main-actions \{ flex-wrap: nowrap;/)
})
