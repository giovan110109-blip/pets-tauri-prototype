const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')

test('update close, Escape and background do not send cancellation during a transfer',async()=>{
  const nodes=new Map(), listeners={}, commands=[]
  let deliver
  const node=(selector)=>{
    if(nodes.has(selector))return nodes.get(selector)
    const handlers={}
    const el={dataset:{},focusCount:0,addEventListener:(name,cb)=>{handlers[name]=cb},
      click(){handlers.click?.()},focus(){this.focusCount++},setAttribute(){}}
    nodes.set(selector,el)
    return el
  }
  const window={__TAURI__:{
    core:{invoke:async(name,args)=>{commands.push([name,args]);return null}},
    event:{listen:async(_name,callback)=>{deliver=(id,prompt)=>callback({payload:{id,prompt}})}},
  }}
  const document={querySelector:node,body:{dataset:{}},addEventListener:(name,cb)=>{listeners[name]=cb}}
  const ctx=vm.createContext({window,document,console})
  for(const path of ['../tauri-prototype/update-bridge.js','../ui/update-prompt.js']){
    vm.runInContext(fs.readFileSync(require.resolve(path),'utf8'),ctx)
  }
  await new Promise(setImmediate)
  commands.length=0
  deliver(2,{type:'question',title:'发现新版本',confirmLabel:'下载更新'})
  node('#download').click()
  deliver(3,{type:'progress',title:'正在下载更新',message:'19%'})
  assert.equal(node('#later').textContent,'后台下载')
  assert.equal(node('#download').textContent,'取消下载')
  node('#later').click()
  node('#close').click()
  listeners.keydown({key:'Escape'})
  const count=node('#later').focusCount
  deliver(3,{type:'progress',title:'正在下载更新',message:'43%'})
  assert.equal(node('#message').textContent,'43%')
  assert.equal(node('#later').focusCount,count)
  node('#download').click()
  deliver(4,{type:'info',title:'已是最新版本'})
  assert.equal(node('#later').textContent,'知道了')
  node('#later').click()
  assert.deepEqual(JSON.parse(JSON.stringify(commands)),[
    ['update_reply',{id:2,choice:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,choice:false}],
    ['update_reply',{id:4,choice:false}],
  ])
})
