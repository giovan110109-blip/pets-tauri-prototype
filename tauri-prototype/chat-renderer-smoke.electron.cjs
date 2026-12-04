const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')
const profile = fs.mkdtempSync(join(os.tmpdir(), 'pets-tauri-chat-'))
app.setPath('userData', profile)
const preload = join(profile,'bridge.cjs')
const testAvatar = 'data:image/png;base64,' + fs.readFileSync(join(__dirname, '../assets/icon.png')).toString('base64')
fs.writeFileSync(preload,`
  const self='a'.repeat(24), peer='b'.repeat(24)
  const conversationId='pet-friends:'+self+':'+peer
  const message={id:'c'.repeat(24),sender:'admin',kind:'text',senderName:'测试好友',text:'历史记录',
    createdAt:new Date().toISOString(),conversationId}
  Object.defineProperty(document,'visibilityState',{get:()=> 'visible'})
  document.hasFocus=()=>true
  window.fixture={calls:[],listeners:{}, unread:2, allowDirectory: null}
  const directoryGate=new Promise(resolve=>{ window.fixture.allowDirectory=resolve })
  const historyGate=new Promise(resolve=>{ window.fixture.allowHistory=resolve })
  const avatar='/uploads/photos/test.png'
  const avatarData=${JSON.stringify(testAvatar)}
  window.__TAURI__={
    event:{listen:async (name,cb)=>{window.fixture.listeners[name]=cb}},
    core:{invoke:async (name,args)=>{
      window.fixture.calls.push([name,args])
      if(name==='social_request'){
        if(args.op==='capabilities')return {ok:true,data:{version:1,photoVersion:2}}
        if(args.op==='list')return {ok:true,data:{items:[],more:false,canInteract:true}}
        if(args.op==='preview')return {ok:true,id:'1',name:'阿强',roleId:'chibi-glasses',legacy:true,
          pose:args.input.pose,motions:['idle','jump','shy'],extras:[]}
        if(args.op==='invite')return {ok:true,data:{id:'f'.repeat(24),type:'photo',status:'pending',conversationId,mine:true}}
        return {ok:false}
      }
      if (name==='quick_reminders') return {ok:true,data:[]}
      if (name==='chat_avatar' && args.url===avatar) return avatarData
      if (name!=='chat_request') return undefined
      if (args.op==='directory' || args.op==='directoryCached') {
        if (args.op==='directory') { await directoryGate; window.fixture.directoryFetched=true }
        const nickname=window.fixture.directoryFetched?'测试好友':'缓存好友'
        return {ok:true,data:{selfId:self,code:'AABBCCDDEEFF0011',interactions:true,
          friendships:[{id:self+':'+peer,conversationId,canSend:true,status:'active',peer:{id:peer,nickname,avatar}}],
          groups:[],requests:[],previews:[message],conversations:[{conversationId,unread:!!window.fixture.unread,unreadCount:window.fixture.unread}]}}
      }
      if (args.op==='historyCached') return {ok:true,data:{messages:[{...message,text:'历史缓存先显示'}],more:false}}
      if (args.op==='history') { await historyGate; return {ok:true,data:{messages:[message],more:false}} }
      if (args.op==='send') return {ok:true,data:{...message,id:'d'.repeat(24),sender:'pet',text:args.payload.text}}
      if (args.op==='read') { window.fixture.unread=0; return {ok:true,data:{unread:false,unreadCount:0}} }
      if (args.op==='presence') return {ok:true,data:{knownIds:[peer],onlineIds:[peer]}}
      return {ok:false}
    }}
  }
`)
const wait='(test)=>new Promise((resolve,reject)=>{let n=100;const timer=setInterval(()=>{if(test()){clearInterval(timer);resolve()}else if(--n<0){clearInterval(timer);reject(Error("renderer timeout: "+document.body.innerText))}},25)})'
app.whenReady().then(async()=>{
  const orig=file=>join(__dirname,'../ui',file)
  const stage=file=>join(__dirname,'dist/ui',file)
  for (const file of ['chat.css','chat.js','chat-presence.css','chat-mentions.js','theme.css','feedback.css']){
    assert.deepEqual(fs.readFileSync(orig(file)),fs.readFileSync(stage(file)))
  }
  const expected=fs.readFileSync(orig('chat.html'),'utf8').replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/,'')
  assert.equal(fs.readFileSync(stage('chat.html'),'utf8').replace('  <script src="chat-bridge.js" defer></script>\n',''),expected)
  const win=new BrowserWindow({width:424,height:536,useContentSize:true,show:false,
    webPreferences:{preload,contextIsolation:false,backgroundThrottling:false}})
  await win.loadFile(stage('chat.html'))
  const states=await win.webContents.executeJavaScript(`
    (async()=>{
      const until=${wait}
      const timeline=document.querySelector('#messages')
      await until(()=>document.querySelector('#conversation-items').textContent.includes('缓存好友'))
      const readCacheBeforeNetwork=window.fixture.directoryFetched!==true
      window.fixture.allowDirectory()
      await until(()=>document.querySelector('#conversation-items').textContent.includes('测试好友'))
      const directory= document.querySelector('#conversation').hidden && document.querySelector('#conversation-items').textContent.includes('测试好友')
      const historyBefore=window.fixture.calls.some(([,params])=>params?.op==='history')
      const readBefore=window.fixture.calls.some(([,params])=>params?.op==='read')
      const visibleBadge=()=>!document.querySelector('.directory-entry .contact-badge')?.hidden
      await until(visibleBadge)
      const badgeBefore=document.querySelector('.directory-entry .contact-badge').textContent
      await until(()=>document.querySelector('.directory-entry .avatar img')?.src.startsWith('data:image/png;base64,'))
      document.querySelector('#conversation-items .directory-entry').click()
      await until(()=>timeline.textContent.includes('历史缓存先显示'))
      const cacheDidNotRead=!window.fixture.calls.some(([,params])=>params?.op==='read')
      window.fixture.allowHistory()
      await until(()=>window.fixture.calls.some(([,params])=>params?.op==='read'))
      const readCall=window.fixture.calls.find(([,params])=>params?.op==='read')[1].payload
      const historyCall=window.fixture.calls.find(([,params])=>params?.op==='history')[1].payload
      window.fixture.listeners['prototype-chat-messages']({payload:[{
        id:'e'.repeat(24),conversationId:historyCall.conversationId,sender:'admin',kind:'text',
        senderName:'测试好友',text:'后台补拉回归',createdAt:new Date().toISOString()
      }]})
      await until(()=>timeline.textContent.includes('后台补拉回归'))
      const beforeReset=window.fixture.calls.filter(([,params])=>params?.op==='history').length
      window.fixture.listeners['prototype-chat-reset']({payload:null})
      await until(()=>window.fixture.calls.filter(([,params])=>params?.op==='history').length>beforeReset)
      const field=document.querySelector('#draft')
      field.value='本地桥接回归'
      field.dispatchEvent(new Event('input',{bubbles:true}))
      document.querySelector('.composer form').dispatchEvent(new Event('submit',{cancelable:true}))
      await until(()=>timeline.textContent.includes('本地桥接回归'))
      await until(()=>!document.querySelector('#social-open').hidden)
      document.querySelector('#social-open').click()
      const social=document.querySelector('.pet-social-dialog')
      const button=label=>Array.from(social.querySelectorAll('button')).find(n=>n.textContent===label)
      await until(()=>button('发出邀请'))
      button('发出邀请').click()
      await until(()=>!social.querySelector('.pet-social-pose')?.hidden && !button('发出邀请').disabled)
      const available=[...social.querySelector('select').options].map(o=>o.value)
      button('发出邀请').click()
      await until(()=>window.fixture.calls.some(([name,v])=>name==='social_request'&&v.op==='invite'))
      const invite=window.fixture.calls.find(([name,v])=>name==='social_request'&&v.op==='invite')[1].input
      social.close()
      const draft=window.fixture.calls.find(([,params])=>params?.op==='send')[1].payload
      window.fixture.listeners['prototype-chat-mode']({payload:'directory'})
      await until(()=>document.querySelector('#conversation').hidden)
      await until(()=>!visibleBadge())
      return {directory,historyBefore,readBefore,readCacheBeforeNetwork,cacheDidNotRead,readCall,badgeBefore,draft,invite,available,back:document.querySelector('#conversation').hidden}
    })()
  `)
  assert.equal(states.directory,true)
  assert.equal(states.historyBefore,false)
  assert.equal(states.readBefore,false)
  assert.equal(states.readCacheBeforeNetwork,true)
  assert.equal(states.cacheDidNotRead,true)
  assert.equal(states.badgeBefore,'2')
  assert.equal(states.readCall.id,'c'.repeat(24))
  assert.equal(states.readCall.conversationId,states.draft.conversationId)
  assert.equal(states.draft.kind,'text')
  assert.match(states.draft.conversationId,/^pet-friends:/)
  assert.equal(states.back,true)
  assert.deepEqual(states.available,['idle','jump','shy'])
  assert.equal(states.invite.previewId,'1')
  assert.match(states.invite.frame,/^data:image\/png;base64,/)
  assert.equal(states.invite.conversationId,states.draft.conversationId)
  console.log('PASS: original chat layout, cached directory before network, read badge, explicit history, text send, background rows and reset through the Tauri bridge')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
process.on('exit',()=>fs.rmSync(profile,{recursive:true,force:true}))
