const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const source=fs.readFileSync(new URL('../ui/chat.js','file://'+__filename),'utf8')
const id='0123456789abcdef01234567'
function setup(){
  const calls=[], listeners={}
  const menu={hidden:true,style:{},children:[],offsetWidth:96,offsetHeight:74,
    replaceChildren(){this.children=[]},append(b){this.children.push(b)},
    get firstElementChild(){return this.children[0]},
    addEventListener(k,cb){listeners[k]=cb},contains(){return false}}
  const message={id,kind:'text',sender:'pet',createdAt:new Date().toISOString()}
  const anchor={isConnected:true,getBoundingClientRect:()=>({left:265,bottom:380}),focus:()=>calls.push('anchor')}
  const document={querySelector:()=>menu,documentElement:{clientWidth:350,clientHeight:406},
    addEventListener(k,cb){listeners[k]=cb}}
  const window={pet:{recallChatMessage(){}},addEventListener(k,cb){listeners[k]=cb}}
  const env={document,window,conversation:window,selection:1,messages:new Map([[id,{message}]]),
    friends:{chatDetailVersion:1},chooseQuote:v=>calls.push(['quote',v]),field:{focus:()=>calls.push('field')},
    recallMessage:(m,t)=>calls.push(['recall',m.id,t]),button:(title,click)=>({title,click,dataset:{},focus(){},setAttribute(){}})}
  vm.createContext(env)
  vm.runInContext(source.slice(source.indexOf('const messageMenu='),source.indexOf('async function recallMessage(')),env)
  const open=(keyboard=false)=>{const e={clientX:345,clientY:401,preventDefault(){this.prevented=true}}
    env.openMessageMenu(e,id,anchor,keyboard);return e}
  return {calls,menu,env,anchor,message,open,listeners}
}
test('own recent message shows both actions only on opening and clamps to the viewport',()=>{
 const {menu,open,calls,anchor}=setup()
 assert.equal(menu.hidden,true)
 assert.equal(open().prevented,true)
 assert.deepEqual(menu.children.map(x=>x.title),['引用','撤回'])
 assert.equal(menu.style.left,'248px');assert.equal(menu.style.top,'326px')
 menu.children[1].click()
 assert.equal(menu.hidden,true)
 assert.deepEqual(calls,['anchor',['recall',id,anchor]])
})
test('keyboard quoting and outside closure do not change the message; stale scope or recall cannot execute',()=>{
 const {env,menu,open,message,calls,listeners}=setup()
 message.sender='admin';open(true)
 assert.deepEqual(menu.children.map(x=>x.title),['引用'])
 menu.children[0].click()
 assert.deepEqual(calls,['anchor',['quote',id],'field'])
 open();listeners.pointerdown({target:{}});assert.equal(menu.hidden,true)
 open();const stale=menu.children[0];env.selection++;stale.click()
 assert.equal(calls.length,3)
 env.closeMessageMenu();message.recalledAt='1'
 assert.equal(open().prevented,undefined)
})
test('invalid, pending, interaction and disabled messages do not intercept the context menu; expired own message can only quote',()=>{
 const {env,menu,open,message}=setup()
 for (const x of [{localDelivery:true},{interaction:'football'},{kind:'reminder'},{id:'local'}]){
   env.messages.set(id,{message:{...message,...x}})
   assert.equal(open().prevented,undefined)
 }
 env.messages.set(id,{message:{...message,createdAt:'2000-01-01T00:00:00Z'}})
 open();assert.deepEqual(menu.children.map(x=>x.title),['引用'])
 assert.match(source,/event.key==='ContextMenu'\|\|\(event.shiftKey&&event.key==='F10'\)/)
 assert.doesNotMatch(source,/bubble.append\(tools\)/)
})
