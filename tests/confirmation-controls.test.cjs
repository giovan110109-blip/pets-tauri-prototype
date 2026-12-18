const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const read = file => fs.readFileSync(require.resolve('../' + file), 'utf8')
const next = () => new Promise(setImmediate)

function feedbackFixture() {
  class Control extends EventTarget {
    constructor() { super(); this.dataset={}; this.attrs=new Map(); this.disabled=false; this.isConnected=true; this.classList={add(){}}; this.focusCount=0 }
    setAttribute(key,value){ this.attrs.set(key,value) }
    hasAttribute(key){ return this.attrs.has(key)||(key==='data-temporary'&&Object.hasOwn(this.dataset,'temporary')) }
    toggleAttribute(key,value){ if(value)this.attrs.set(key,'');else this.attrs.delete(key) }
    focus(){ this.focusCount++ }
  }
  const sim = { cancel:new Control(), accept:new Control(), strong:new Control(), detail:new Control() }
  class Dialog extends Control {
    constructor() {
      super()
      this.updateComplete=Promise.resolve()
      this.shadowRoot={querySelector:()=>new Control()}
    }
    get open(){return this.shown===true}
    set open(value){
      const prior=this.shown
      this.shown=value
      if(prior&&!value){
        this.dispatchEvent(new Event('wa-hide'))
        queueMicrotask(()=>this.dispatchEvent(new Event('wa-after-hide')))
      }
    }
    append(close){sim.close=close}
    remove(){this.isConnected=false}
    querySelector(q){
      return {'[value="cancel"]':sim.cancel,'[data-accept]':sim.accept,'[data-message]':sim.strong,'[data-detail]':sim.detail,'[data-pet-close]':sim.close}[q]
    }
  }
  const doc = new EventTarget()
  doc.body={append(node){sim.dialog=node}}
  doc.createElement=name=>name==='wa-dialog'?new Dialog():new Control()
  doc.activeElement=new Control()
  const env=vm.createContext({document:doc,AbortController,setTimeout})
  vm.runInContext(read('ui/feedback.js'),env)
  return {sim,doc,feedback:env.petFeedback}
}
function escape(document, options={}) {
  const e=Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape',...options})
  document.dispatchEvent(e)
  return e
}
test('shared confirmation uses cancel focus, named close, cancels on Esc and restores the exact trigger',async()=>{
  const {sim,doc,feedback}=feedbackFixture()
  const result=feedback.confirm({title:'删除',message:'本机删除',confirmLabel:'删除',destructive:true})
  await next()
  assert.equal(sim.dialog.open,true)
  assert.equal(sim.cancel.hasAttribute('autofocus'),true)
  assert.equal(sim.accept.dataset.tone,'danger')
  assert.equal(sim.close.attrs.get('aria-label'),'关闭确认')
  assert.equal(escape(doc,{isComposing:true}).defaultPrevented,false)
  assert.equal(escape(doc,{keyCode:229}).defaultPrevented,false)
  assert.equal(escape(doc,{repeat:true}).defaultPrevented,true)
  assert.equal(sim.dialog.open,true)
  assert.equal(escape(doc).defaultPrevented,true)
  assert.equal(await result,false)
  assert.equal(doc.activeElement.focusCount,1)
  assert.equal(feedback.confirming(),false)
})
test('explicit confirm ignores double press, close is not approval, abort cannot write',async()=>{
  {
    const {sim,feedback}=feedbackFixture()
    const result=feedback.confirm({title:'主题',message:'将公开',confirmLabel:'公开'})
    assert.equal(await feedback.confirm({confirmLabel:'另一操作'}),false)
    await next()
    sim.accept.dispatchEvent(new Event('click'))
    sim.accept.dispatchEvent(new Event('click'))
    assert.equal(sim.accept.disabled,true)
    assert.equal(await result,true)
  }
  {
    const {sim,feedback}=feedbackFixture()
    const result=feedback.confirm({confirmLabel:'保存'})
    await next()
    sim.close.dispatchEvent(new Event('click'))
    assert.equal(await result,false)
  }
  {
    const {sim,feedback}=feedbackFixture(), controller=new AbortController()
    const result=feedback.confirm({confirmLabel:'保存',signal:controller.signal})
    await next()
    sim.accept.dispatchEvent(new Event('click'))
    controller.abort()
    assert.equal(await result,false)
  }
})
test('actual draw reveal and group end callbacks write once only after an in-scope decision',async()=>{
  const src=read('ui/game-draw.js')
  const writes=[], prompts=[]
  let resolve
  const round={id:'1',version:5,status:'active',canReveal:true,competition:{isOrganizer:true,phase:'running'}}
  const alwaysConnected={isConnected:true}
  const context=vm.createContext({
    game:round,pending:false,AbortController,alive:()=>true,expiredLocally:()=>false,
    scope:{groupId:'g'}, changeSeries:async command=>writes.push(command),
    button:(label,run,tone)=>({label,run,tone}),
    api:async(path,body)=>{writes.push([path,body]);return{}},transact:async run=>run(),byMe:()=>true,
    petFeedback:{confirm:args=>{prompts.push(args);return new Promise(reply=>{resolve=reply})}}
  })
  const reveal=src.slice(src.indexOf('    async function confirmGameAction'),src.indexOf('    function render(autoplay'))
  vm.runInContext('let decision;\n'+reveal,context)
  const action=vm.runInContext("endRoundButton(game,'揭晓答案')",context)
  action.run({currentTarget:alwaysConnected});action.run({currentTarget:alwaysConnected})
  assert.equal(prompts.length,1);assert.equal(prompts[0].destructive,true);assert.equal(prompts[0].trigger,alwaysConnected)
  resolve(false);await next();assert.equal(writes.length,0)
  action.run({currentTarget:alwaysConnected})
  context.game={...round,version:6}
  resolve(true);await next();assert.equal(writes.length,0)
  context.game=round
  action.run({currentTarget:alwaysConnected})
  resolve(true);await next();assert.deepEqual(JSON.parse(JSON.stringify(writes)),[['draw/reveal',{groupId:'g',gameId:'1'}]])
  const end=src.slice(src.indexOf("          actions.append(button('结束比赛'"),src.indexOf('          card.append(actions)'))
  context.current=round
  context.actions={append(action){this.button=action}}
  vm.runInContext(end,context)
  const endSeries=context.actions.button
  endSeries.run({currentTarget:alwaysConnected});resolve(false);await next();assert.equal(writes.length,1)
  endSeries.run({currentTarget:alwaysConnected});prompts.at(-1).signal.throwIfAborted();resolve(true);await next();assert.equal(writes.at(-1),'end')
  assert.doesNotMatch(src,/dataset\.confirm/)
})
test('all shared-dialog and game entry points carry the real confirmation components',()=>{
  for(const name of ['game', 'chat', 'local-actions','role-picker','personal-reminders','settings-hub','feedback-window']){
    const html=read('ui/'+(name==='game'?'games':name)+'.html')
    assert.match(html,/\.\.\/build\/chat-controls\.js/,name)
    assert.match(html,/feedback\.css/,name)
  }
  const html=read('ui/chat.html')
  assert.match(html,/id="group-leave" class="pet-button" data-tone="danger"/)
  assert.match(html,/id="group-cancel".+data-tone="outline"[\s\S]+id="group-submit".+data-tone="primary"/)
  assert.match(read('ui/game-gomoku.js'),/keep\.dataset\.tone = 'outline'[\s\S]+end\.dataset\.tone = 'danger'/)
  assert.match(read('ui/update-prompt.html'),/id="later"[\s\S]+id="download"/)
  assert.match(read('ui/feedback.css'),/\.pet-confirmation-actions.*:focus-visible/)
})
