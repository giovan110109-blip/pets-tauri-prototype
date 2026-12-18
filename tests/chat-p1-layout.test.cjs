const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const read=name=>fs.readFileSync(path.join(__dirname,'../ui',name),'utf8')
test('reference layout uses 245px sidebar on wide screens and the same conversation/composer in the compact layout',()=>{
  const html=read('chat.html'),css=read('chat.css')
  assert.match(html,/<aside id="chat-side".*?[\s\S]*?id="conversation-search"[\s\S]*?id="friend-search"[\s\S]*?<\/aside>/)
  assert.match(css,/@media \(min-width:720px\)[\s\S]*?grid-template-columns:245px minmax\(0,1fr\)/)
  assert.match(css,/\.chat-side,\.chat-content\{display:contents\}/)
  assert.equal((html.match(/id="conversation"/g)||[]).length,1);assert.equal((html.match(/id="draft"/g)||[]).length,1)
  assert.ok(html.indexOf('id="conversation"')<html.indexOf('class="composer"'))
})
test('wide sidebar navigation changes only the side panel, switching back uses the same selected conversation and draft',async()=>{
  const src=read('chat.js'),media={matches:true},history=[]
  const ctx=vm.createContext({window:{matchMedia:()=>media,pet:{chatSearch:x=>x==='contacts'?'小夏':undefined}},
    mode:undefined,selected:{conversationId:'selected'},friends:{},directorySearch:{},friendSearch:{},field:{value:'我的草稿'},
    updateView:()=>history.push('draw'),setMode:next=>history.push(next)})
  const snippet=src.slice(src.indexOf('const chatMedia='),src.indexOf('let viewReady'))
  vm.runInContext(snippet,ctx)
  await ctx.useSidebar('contacts')
  assert.equal(ctx.selected.conversationId,'selected')
  assert.equal(ctx.field.value,'我的草稿')
  assert.equal(ctx.friendSearch.value,'小夏')
  assert.equal(vm.runInContext('mode',ctx),undefined)
  media.matches=false;await ctx.useSidebar('directory')
  assert.deepEqual(history,['draw','directory'])
})

test('returning from a friend interaction preserves the original sidebar tab, filter and scroll offset',()=>{
  const src=read('chat.js'),list={scrollTop:221,closest:()=>null}
  const context=vm.createContext({document:{querySelector:()=>list},updateView(){},requestAnimationFrame:cb=>cb(),
    sideMode:()=> 'contacts',directorySearch:{},friendSearch:{value:'家人'},listSignature:'old'})
  vm.runInContext(src.slice(src.indexOf('const sidebarNode='),src.indexOf('const wide=')),context)
  const captured=context.captureSidebar()
  list.scrollTop=0;context.friendSearch.value=''
  context.restoreSidebar(captured)
  assert.equal(list.scrollTop,221);assert.equal(context.friendSearch.value,'家人')
})
