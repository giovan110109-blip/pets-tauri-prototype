const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const {readFileSync} = require('node:fs')
test('敲敲门牌区分收发，旧聊天不自动播放，点击只走本地重播 IPC', () => {
  const source = readFileSync(require.resolve('../ui/chat.js'),'utf8')
  const render = source.slice(source.indexOf('function isChatKnock('),source.indexOf('function addMessages('))
  const commands=[]
  const document={createElement:()=> {
    const classes = new Set(), events = {}
    return {children:[],setAttribute(){}, append(...children){this.children.push(...children)},
      classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),has:x=>classes.has(x)},
      addEventListener:(name, fn)=>{events[name]=fn}, replaceChildren(...c){this.children=c}, events}
  }}
  const window={pet:{replayKnock:()=>commands.push('local-replay'),sendMessage:()=>commands.push('send')}}
  const ctx=vm.createContext({document,window})
  vm.runInContext(render,ctx)
  const old=ctx.knockChip(false)
  assert.equal(old.children[1].textContent,'轻轻敲了你两下')
  assert.equal(old.classList.has('knock-arrived'),false)
  const sent=ctx.knockChip(true,true)
  assert.equal(sent.children[1].textContent,'轻轻敲了对方两下')
  assert.equal(sent.classList.has('knock-arrived'),true)
  assert.deepEqual(commands,[])
  old.events.click()
  assert.deepEqual(commands,['local-replay'])
  old.events.animationend()
  assert.equal(old.classList.has('knock-arrived'),false)
  const cached={kind:'text',sender:'admin',text:'敲敲你'}
  const live={...cached,interaction:'knock'}
  assert.equal(ctx.isChatKnock(cached),false)
  assert.equal(ctx.isChatKnock(live),true)
  const entry={message:cached,bubble:document.createElement('div'),content:document.createElement('p')}
  assert.equal(ctx.upgradeKnockCard(entry,cached,false),false)
  assert.equal(ctx.upgradeKnockCard(entry,live,true),false)
  assert.equal(ctx.upgradeKnockCard(entry,live,false),true)
  assert.equal(entry.bubble.classList.has('knock-card'),true)
  assert.equal(entry.content.children[0].classList.has('knock-arrived'),false)
  assert.equal(ctx.upgradeKnockCard(entry,live,false),false)
  assert.deepEqual(commands,['local-replay'])
})
