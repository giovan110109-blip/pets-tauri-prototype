const {test}=require('node:test')
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const ui=name=>fs.readFileSync(path.join(__dirname,'..','ui',name),'utf8')
class Item {
  constructor(tag='div'){this.tag=tag;this.children=[];this.dataset={};this.handlers={};this.attrs={};this.hidden=false;this.value='';this.textContent=''}
  append(...v){this.children.push(...v)} replaceChildren(...v){this.children=v} setAttribute(k,v){this.attrs[k]=v}
  addEventListener(k,v){this.handlers[k]=v} click(){if(!this.disabled)this.handlers.click?.({})}
  querySelectorAll(q){return this.inputs||[]} querySelector(){return new Item} focus(){this.focused=true}
}
async function fixture({rules:provided,limit=8,uuid=()=>'new-id',actionCalls=[]}={}){
  const html=ui('personal-reminders.html'),el={},tabs=[],templates=[],saves=[],chips=[]
  for(const m of html.matchAll(/id="([^"]+)"/g))el[m[1]]=new Item
  el.editor.hidden=true;el.templates.hidden=true;el['rule-page'].hidden=true
  for(const m of html.matchAll(/data-reminder-tab="([^"]+)"/g)){const n=new Item('button');n.dataset.reminderTab=m[1];tabs.push(n)}
  for(const m of html.matchAll(/data-template="([^"]+)"/g)){const n=new Item('button');n.dataset.template=m[1];templates.push(n)}
  for(const m of html.matchAll(/name="snooze-default" value="([^"]+)"/g)){const n=new Item('input');n.value=m[1];chips.push(n)}
  el.weekdays.inputs=Array.from({length:7},(_,i)=>Object.assign(new Item('input'),{value:String(i),checked:true,parentElement:{textContent:'周'+i}}))
  const rule=(id,enabled)=>({id,title:id,enabled,schedule:{kind:'fixed',days:[0,1,2,3,4,5,6],times:['09:00']}})
  const row=(hour,status)=>({at:new Date(2026,4,1,hour).getTime(),key:hour+'',title:status,status})
  const data={ok:true,rules:provided??[rule('running',true),rule('paused',false)],limit,motions:['wave','water'],today:[row(15,'waiting'),row(9,'done'),row(10,'snoozed'),row(11,'shown')]}
  let closed=0
  const pet={closePersonalReminders:()=>closed++,listPersonalReminders:async()=>data,reminderAction:async(op,key)=>{actionCalls.push([op,key]);return {ok:true}},savePersonalReminders:async(rules)=>{saves.push(rules);return {ok:true,rules}}}
  const events={},windowEvents={},intervals=new Set();let nextInterval=0
  const d={visibilityState:'visible',getElementById:k=>el[k],addEventListener:(event,fn)=>events[event]=fn,createElement:t=>new Item(t),querySelectorAll:q=>q==='[data-template]'?templates:q==='[name=snooze-default]'?chips:tabs}
  vm.runInNewContext(ui('personal-reminders.js'),{document:d,location:{hash:''},window:{pet,addEventListener:(event,fn)=>windowEvents[event]=fn},petFeedback:{callout(){},toast(){},confirming:()=>false},crypto:{randomUUID:uuid},setInterval(){intervals.add(++nextInterval);return nextInterval},clearInterval:id=>intervals.delete(id),clearTimeout(){},setTimeout(){},Option:class{constructor(label,value){this.value=value}}})
  await new Promise(r=>setImmediate(r))
  return {el,tabs,templates,saves,chips,d,events,windowEvents,intervals,closed:()=>closed}
}
test('today is chronological, with AM and PM headings, completion count and snoozed state',async()=>{
  const {el}=await fixture(),rows=el['agenda-list'].children
  assert.deepEqual(rows.filter(i=>i.className==='agenda-period').map(i=>i.children[0].textContent),['上午','下午'])
  assert.equal(rows[0].children[1].textContent,'1 项已完成');assert.equal(rows[2].dataset.state,'snoozed')
  assert.equal(rows[2].children.at(-1).children[0].textContent,'撤销推迟')
})
test('the Today list can still skip an already shown reminder, without completing it',async()=>{
  const actionCalls=[]
  const {el}=await fixture({actionCalls}),rows=el['agenda-list'].children
  const shown=rows.find(r=>r.dataset.state==='shown')
  const [skip,done]=shown.children.at(-1).children
  assert.equal(skip.textContent,'今天跳过')
  assert.equal(skip.attrs['aria-label'],'今天跳过 shown')
  assert.equal(done.textContent,'完成')
  skip.click();skip.click()
  await new Promise(r=>setImmediate(r))
  assert.deepEqual(actionCalls,[['skip','11']])
  assert.equal(rows.find(r=>r.dataset.state==='waiting').children.at(-1).textContent,'今天跳过')
})
test('rules and paused are independent filters; templates create an editable, unsaved draft',async()=>{
  const {el,tabs,templates,saves}=await fixture()
  tabs[2].click();assert.equal(el.agenda.hidden,true);assert.equal(el['rule-page'].hidden,false)
  assert.deepEqual(el.rules.children.map(r=>r.children[0].textContent),['paused'])
  tabs[1].click();assert.equal(el.rules.children.length,2)
  el['choose-template'].click();assert.equal(el.templates.hidden,false)
  templates[0].click();assert.equal(el.title.value,'喝水');assert.equal(el.motion.value,'water')
  assert.equal(el['window-title'].textContent,'新增提醒');assert.equal(el.editor.hidden,false);assert.equal(saves.length,0)
  el.cancel.click();assert.equal(el.editor.hidden,true);assert.equal(el['window-title'].textContent,'定时提醒');assert.equal(saves.length,0)
})

test('editor defaults to 10 minutes and stores an explicit custom delay and focus exception',async()=>{
  const {el, chips, saves}=await fixture()
  el.add.click()
  assert.equal(chips.find(c=>c.checked).value,'10')
  assert.equal(el['remind-during-focus'].checked,false)
  chips.forEach(c=>{c.checked=c.value==='custom'});chips[3].handlers.change()
  assert.equal(el['snooze-custom-field'].hidden,false)
  el.title.value='喝水';el.body.value='起来喝水';el['snooze-custom'].value='0'
  el.editor.handlers.submit({preventDefault(){}})
  assert.equal(saves.length,0)
  el['snooze-custom'].value='17';el['remind-during-focus'].checked=true
  el.editor.handlers.submit({preventDefault(){}})
  await new Promise(r=>setImmediate(r))
  assert.equal(saves[0].at(-1).snoozeMinutes,17)
  assert.equal(saves[0].at(-1).remindDuringFocus,true)
})

const copyFrom=(el,index=0)=>el.rules.children[index].children[2].children.find(node=>node.textContent==='复制')
test('copy starts as an editable draft and preserves original schedule, motion, pause, and focus settings',async()=>{
  const original={id:'water',title:'喝水',body:'补水',motion:'water',enabled:false,schedule:{kind:'default'},snoozeMinutes:17,remindDuringFocus:true}
  const sibling={...original,id:'old-copy',title:'喝水（副本）',schedule:{kind:'preset',name:'water'}}
  const ids=['water','newer-id','final-id']
  const {el,tabs,saves}=await fixture({rules:[original,sibling],uuid:()=>ids.shift()})
  tabs[2].click();copyFrom(el).click()
  assert.equal(el['window-title'].textContent,'复制提醒');assert.equal(el.delete.hidden,true)
  assert.equal(el.title.value,'喝水（副本 2）')
  assert.equal(el.motion.value,'water');assert.equal(el.kind.value,'default')
  assert.equal(el['snooze-custom'].value,17);assert.equal(el['remind-during-focus'].checked,true)
  el.cancel.click();assert.equal(saves.length,0)
  copyFrom(el).click();el.title.value='喝水';el.editor.handlers.submit({preventDefault(){}})
  assert.equal(saves.length,0,'explicit duplicate name is not saved')
  el.title.value='喝水（副本 2）';el.editor.handlers.submit({preventDefault(){}})
  await new Promise(r=>setImmediate(r))
  assert.equal(saves.length,1);assert.deepEqual(saves[0][0],original)
  const copied=saves[0][2]
  assert.equal(copied.id,'final-id');assert.equal(copied.enabled,false)
  assert.equal(copied.body,'补水');assert.equal(copied.motion,'water')
  assert.equal(copied.schedule.kind,'preset');assert.equal(copied.schedule.name,'water')
  assert.equal(copied.snoozeMinutes,17);assert.equal(copied.remindDuringFocus,true)
})
test('at capacity copy is disabled and an expired once rule must be corrected before saving',async()=>{
  const original={id:'one',title:'一次',body:'旧的',motion:null,enabled:true,schedule:{kind:'once',at:'2020-01-01T09:00:00.000Z'}}
  const capped=await fixture({rules:[original],limit:1})
  capped.tabs[1].click();assert.ok(copyFrom(capped.el).disabled)
  copyFrom(capped.el).click();assert.equal(capped.el.editor.hidden,true)
  const {el,tabs,saves}=await fixture({rules:[original]})
  tabs[1].click();copyFrom(el).click();assert.equal(el.kind.value,'once')
  el.editor.handlers.submit({preventDefault(){}})
  assert.equal(saves.length,0)
  el.at.value='2099-01-01T09:00';el.editor.handlers.submit({preventDefault(){}})
  await new Promise(r=>setImmediate(r))
  assert.equal(saves[0][1].schedule.kind,'once');assert.equal(saves[0][0].schedule.at,original.schedule.at)
})

test('twenty hide/show cycles keep only current reminder-window polling timers',async()=>{
  const f=await fixture()
  assert.equal(f.intervals.size,2)
  for(let i=0;i<20;i++){
    f.d.visibilityState='hidden';f.events.visibilitychange()
    f.windowEvents.focus()
    assert.equal(f.intervals.size,0)
    f.d.visibilityState='visible';f.events.visibilitychange()
    f.windowEvents.focus()
    assert.equal(f.intervals.size,2)
  }
  f.windowEvents.pagehide()
  assert.equal(f.intervals.size,0)
})

test('reminder editor back and Escape do not close or save the current draft',async()=>{
  const f=await fixture()
  f.el.add.click()
  assert.equal(f.el['editor-back'].hidden,false)
  const key=extra=>f.events.keydown({key:'Escape',preventDefault(){},...extra})
  key({isComposing:true});key({keyCode:229});key({repeat:true})
  assert.equal(f.el.editor.hidden,false)
  f.el['editor-back'].click()
  assert.equal(f.el.editor.hidden,true);assert.equal(f.closed(),0);assert.equal(f.saves.length,0)
  f.el.add.click();key()
  assert.equal(f.el.editor.hidden,true);assert.equal(f.closed(),0)
  key();assert.equal(f.closed(),1)
})
