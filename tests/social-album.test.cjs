const test=require('node:test'), assert=require('node:assert/strict')
const {allowed,selectedAfter,saveBatch,create}=require('../ui/social-album')
test('only explicitly confirmed and currently exportable photo records can be selected',()=>{
  for(const p of [{},{type:'photo',status:'pending',canExport:true},{type:'photo',status:'accepted'},{type:'visit',status:'accepted',canExport:true}])assert.equal(allowed(p),false)
  assert.equal(allowed({type:'photo',status:'accepted',canExport:true}),true)
  const full=new Set(Array.from({length:16},(_,i)=>i))
  assert.deepEqual([...selectedAfter(full,17)],[...full]);assert.equal(selectedAfter(full,5).size,15)
})
test('one folder choice per batch, per-item failures remain selectable for retry',async()=>{
  let begin=0;const writes=[],remaining=new Set(['ok','gone','disk'])
  const run=()=>saveBatch({ids:[...remaining],begin:async()=>({ok:true,batch:++begin}),photo:async id=>{if(id==='gone')throw Error();return id},
    write:async(b,id,png)=>{writes.push([b,id,png]);return {ok:id==='ok'}},onSaved:id=>remaining.delete(id)})
  assert.deepEqual(await run(),{saved:1,failed:2});assert.equal(begin,1);assert.deepEqual([...remaining],['gone','disk']);assert.equal(writes.length,2)
  await run();assert.equal(writes.filter(x=>x[1]==='ok').length,1)
})
test('folder cancellation never reads or writes portraits; closing sheet during compose never writes',async()=>{
  let touched=false;const fn=async()=>{touched=true}
  assert.equal(await saveBatch({ids:['p'],begin:async()=>({canceled:true}),photo:fn,write:fn}),null);assert.equal(touched,false)
  let alive=true
  assert.deepEqual(await saveBatch({ids:['p'],begin:async()=>({ok:true,batch:1}),photo:async()=>{alive=false;return 'image'},current:()=>alive,write:fn}),{saved:0,failed:0});assert.equal(touched,false)
})
test('real album controller renders four filters, accepted/pending access and star; stale filter response cannot replace newer list',async()=>{
  class Item{constructor(tag,cls,label){Object.assign(this,{tag,className:cls,textContent:label,children:[],attr:{},isConnected:false})}append(...k){this.children.push(...k)}setAttribute(k,v){this.attr[k]=v}find(pred){return [this,...this.children.flatMap(x=>x.find(()=>true))].filter(pred)}}
  const el=(...a)=>new Item(...a),button=(label,fn)=>Object.assign(el('button','',label),{run:fn})
  const content=el('article'), calls=[], now=new Date().toISOString()
  const record=(id,status)=>({id,type:'photo',status,canExport:status==='accepted',createdAt:now})
  let resolveStar, last, openId='',acceptId='',writes=0
  const pet={socialAlbum:async(c,f)=>{calls.push(f);if(f==='favorite'){return new Promise(r=>{resolveStar=r})}
    return {ok:true,data:{canInteract:true,items:f==='all'?[record('a','accepted'),record('p','pending')]:[record('q',f==='pending'?'pending':'accepted')]}}},
    socialFavorite:async(c,id,enabled)=>{writes++;return {ok:true,data:{...record(id,'accepted'),favorite:enabled}}}}
  const album=create({pet,art:{},el,button,conv:'t',name:'好友',current:()=>true,paint:()=>{content.children=[];album.render()},content,
    open:p=>openId=p.id,respond:p=>acceptId=p.id,invite:()=>{},canInvite:()=>true,permission:()=>{},notice:()=>{},busy:()=>{}})
  album.render();await new Promise(setImmediate)
  const lookup=p=>content.find(p),pick=label=>lookup(x=>x.textContent===label)[0]
  assert.deepEqual(lookup(x=>x.className==='album-tabs')[0].children.map(x=>x.textContent),['全部合照','邀请中','已确认','已收藏'])
  const tiles=lookup(x=>x.className==='album-tile');tiles[0].run();tiles[1].run();assert.equal(openId,'a');assert.equal(acceptId,'p')
  lookup(x=>x.attr['aria-label']==='收藏')[0].run();await new Promise(setImmediate);assert.equal(writes,1);assert.equal(lookup(x=>x.attr['aria-label']==='取消收藏').length,1)
  pick('选择').run();const selected=lookup(x=>x.className==='album-tile');assert.equal(selected[1].disabled,true);selected[0].run();assert.equal(pick('保存所选').disabled,false)
  pick('已收藏').run();pick('邀请中').run();await new Promise(setImmediate);resolveStar({ok:true,data:{canInteract:true,items:[]}});await new Promise(setImmediate)
  assert.deepEqual(calls,['all','favorite','pending']);assert.equal(lookup(x=>x.className==='album-tile').length,1)
})
test('chat return confirmation is default, quick return skips it, replaced incoming ball does not send',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),text=fs.readFileSync(require('node:path').join(__dirname,'../ui/chat.js'),'utf8')
 const source=text.slice(text.indexOf('let deciding=false'),text.indexOf('bubble.append(footballStatus, footballButton)'))
 assert(source.includes('footballButton.onclick'))
 const run=async({quick,answer,hide=false})=>{
   const b={isConnected:true,hidden:false},sent=[],confirm=[]
   vm.runInNewContext(source,{footballButton:b,message:{id:'ball',conversationId:'t'},selected:{conversationId:'t'},isGroup:()=>false,
     pet:{footballQuick:async()=>({ok:true,enabled:quick})},petFeedback:{confirm:async()=>{confirm.push(1);if(hide)b.hidden=true;return answer}},
     sendCurrent:async v=>sent.push(v.footballReplyTo)})
   await b.onclick();return [confirm.length,...sent]
 }
 assert.deepEqual(await run({quick:false,answer:false}),[1]);assert.deepEqual(await run({quick:false,answer:true}),[1,'ball'])
 assert.deepEqual(await run({quick:true,answer:false}),[0,'ball']);assert.deepEqual(await run({quick:false,answer:true,hide:true}),[1])
})
test('desktop football default requires second click on same ball, quick return still requires one click',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),text=fs.readFileSync(require('node:path').join(__dirname,'../ui/pet.js'),'utf8')
 const start=text.indexOf("footballReply?.addEventListener('click'")
 const source=text.slice(start,text.indexOf('\n})',start)+3)
 const run=async quick=>{
   const turn={id:'ball',conversationId:'t',until:Date.now()+5000},sent=[],ctx={footballTurns:new Map([['ball',turn]]),footballBusy:undefined,footballTransit:false,
     footballConfirmId:null,footballConfirmUntil:0,footballReply:{addEventListener:(_,cb)=>ctx.click=cb},setTimeout:()=>{},crypto:{randomUUID:()=> 'uuid'},paintFootball:()=>{},animateFootball:()=>{},
     window:{pet:{footballQuick:async()=>({ok:true,enabled:quick}),replyFootball:async(...args)=>{sent.push(args[1]);return {ok:true}}}}}
   vm.runInNewContext(source,ctx);assert.equal(sent.length,0);await ctx.click();const n=sent.length;await ctx.click();return [n,sent.length]
 }
 assert.deepEqual(await run(false),[0,1]);assert.deepEqual(await run(true),[1,1])
})
