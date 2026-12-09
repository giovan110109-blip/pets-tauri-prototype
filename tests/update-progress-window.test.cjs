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
  deliver(5,{type:'ready',title:'下载完成',confirmLabel:'打开安装包'})
  assert.equal(node('#reveal-installer').hidden,true)
  assert.equal(node('#download').textContent,'打开安装包')
  assert.equal(node('#later').textContent,'稍后')
  node('#reveal-installer').click()
  listeners.keydown({key:'Escape'})
  deliver(6,{type:'ready',title:'安装器没打开',confirmLabel:'启动安装程序',installerAvailable:true})
  assert.equal(node('#reveal-installer').hidden,false)
  node('#reveal-installer').click()
  node('#download').click()
  node('#download').click()
  assert.equal(node('#download').disabled,true)
  deliver(7,{type:'warning',title:'未打开安装包'})
  assert.equal(node('#reveal-installer').hidden,true)
  node('#download').click()
  deliver(8,{type:'fallback',title:'覆盖更新未完成',confirmLabel:'下载手动安装包',installerAvailable:true})
  assert.equal(node('#reveal-installer').hidden,false)
  assert.equal(node('#reveal-installer').dataset.tone,'primary')
  assert.equal(node('#download').hidden,true)
  node('#reveal-installer').click()
  node('#download').click()
  deliver(9,{type:'fallback',title:'覆盖更新未完成',confirmLabel:'下载手动安装包',installerAvailable:false})
  assert.equal(node('#download').hidden,false)
  assert.equal(node('#download').textContent,'下载手动安装包')
  node('#download').click()
  const notes='更新内容'.repeat(51)
  deliver(10,{type:'signed-ready',title:'新版已下载',message:'当前版本 0.2.24',notes,confirmLabel:'重启并更新'})
  assert.equal(node('#reveal-installer').hidden,true)
  assert.equal(node('#later').textContent,'稍后')
  assert.equal(node('#download').textContent,'重启并更新')
  assert.equal(node('#notes-toggle').hidden,false)
  assert.ok(node('#notes').textContent.length < notes.length)
  node('#notes-toggle').click()
  assert.equal(node('#notes').textContent,notes)
  node('#later').click()
  deliver(11,{type:'signed-ready',title:'新版已下载',notes:'修复聊天',confirmLabel:'退出并安装更新'})
  assert.equal(node('#notes').textContent,'修复聊天')
  node('#download').click()
  node('#download').click()
  assert.deepEqual(JSON.parse(JSON.stringify(commands)),[
    ['update_reply',{id:2,choice:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,background:true}],
    ['update_reply',{id:3,choice:false}],
    ['update_reply',{id:4,choice:false}],
    ['update_reply',{id:5,choice:false}],
    ['update_reply',{id:6,revealFile:true}],
    ['update_reply',{id:6,choice:true}],
    ['update_reply',{id:8,revealFile:true}],
    ['update_reply',{id:9,choice:true}],
    ['update_reply',{id:10,choice:false}],
    ['update_reply',{id:11,choice:true}],
  ])
})
