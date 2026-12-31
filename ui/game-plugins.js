// Untrusted games receive only their projected interaction state on a revocable port.
(() => {
  'use strict'
  const validOrigin=v=>typeof v==='string'&&/^https:\/\/[a-z\d-]+(?:\.[a-z\d-]+)+$/.test(v)&&
    !/(?:\.|\/)(?:giovan\.cn|invalid|localhost)$/.test(v)
  const CHANNEL='giovan.game.v1'
  const objectId=v=>typeof v==='string' && /^[a-f\d]{24}$/i.test(v)
  const uuid=v=>typeof v==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v)
  const roomId=v=>typeof v==='string'&&/^[a-f\d]{40}$/.test(v)
  const slug=v=>typeof v==='string'&&/^[a-z\d]+(?:-[a-z\d]+)*$/.test(v)&&v.length<=64
  const semver=v=>typeof v==='string'&&/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)&&v.length<=60
  function packageEntry(game,origin){
    const version=game?.gameVersion??game?.version,id=game?.gameId??game?.id
    if(!validOrigin(origin)||!slug(id)||!semver(version)||typeof game.entryUrl!=='string')return null
    const prefix=origin+'/game-plugins/v1/'+id+'/'+version+'/'
    if(!game.entryUrl.startsWith(prefix))return null
    const parts=game.entryUrl.slice(prefix.length).split('/')
    if(!parts.every(s=>/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s))||!parts.at(-1).endsWith('.html'))return null
    return game.entryUrl
  }
  function listMetadata(g) {
    return g?.hostApi===1 && slug(g.id) && semver(g.version) && typeof g.name==='string' && g.name.length<=120
  }
  function availabilityLabel(reason,transport){
    if(transport==='bundle')return '已上架。本机暂不支持安全打开这种游戏包。'
    if(reason==='asset-origin')return '本机还未配置独立游戏资源站。'
    if(reason==='platform')return '本机的游戏隔离尚未验收。'
    return '本机尚未启用扩展游戏。'
  }
  const seat=s=>s===0||s===1
  function jsonObject(value,limit) {
    if(!value||typeof value!=='object'||Array.isArray(value))return null
    let budget=limit
    function check(v,depth){
      if(depth>12||--budget<0)return false
      if(v===null||typeof v==='boolean')return true
      if(typeof v==='number')return Number.isFinite(v)
      if(typeof v==='string'){budget-=v.length;return v.length<=8192&&budget>=0}
      if(typeof v!=='object')return false
      if(Array.isArray(v))return v.length<=512&&v.every(el=>check(el,depth+1))
      if(Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null)return false
      const keys=Object.keys(v)
      return keys.length<=256&&keys.every(k=>k.length<=128&&!['__proto__','constructor','prototype'].includes(k)&&check(v[k],depth+1))
    }
    if(!check(value,0))return null
    const serialized=JSON.stringify(value)
    return new TextEncoder().encode(serialized).length<=limit?JSON.parse(serialized):null
  }
  function snapshot(data){
    if(!data||!seat(data.selfSeat)||!(seat(data.turnSeat)||data.turnSeat===null)
       ||!Number.isSafeInteger(data.revision)||data.revision<0||!['invited','active','finished','cancelled'].includes(data.status))return null
    const gameState=jsonObject(data.gameState,65536)
    if(!gameState)return null
    const clock=v=>Number.isSafeInteger(v)?v:typeof v==='string'&&v.length<40&&Number.isFinite(Date.parse(v))?v:null
    const result=data.result
    return {selfSeat:data.selfSeat,turnSeat:data.turnSeat,status:data.status,revision:data.revision,
      ...(typeof data.mode==='string'&&/^[a-z-]{1,32}$/.test(data.mode)?{mode:data.mode}:{}),
      deadlineAt:clock(data.deadlineAt),serverNow:clock(data.serverNow),gameState,
      result:result&&(seat(result.winnerSeat)||result.winnerSeat===null)?{winnerSeat:result.winnerSeat,
        reason:typeof result.reason==='string'?result.reason.slice(0,40):''}:null}
  }
  function cleanAction(action,state){
    if(!state||state.status!=='active'||(state.turnSeat!==null&&state.turnSeat!==state.selfSeat)||!uuid(action?.actionId)
      ||action.expectedRevision!==state.revision||typeof action.type!=='string'||!/^[a-zA-Z][a-zA-Z0-9._-]{0,47}$/.test(action.type))return null
    const payload=jsonObject(action.payload,8192)
    return payload?{actionId:action.actionId,expectedRevision:state.revision,type:action.type,payload}:null
  }
  function connect({frame,entry,getState,submit,refresh,close,onFail}){
    let port=null, live=true, busy=false,loaded=false
    function release(){
      if(!live)return
      live=false;window.removeEventListener('message',hello);frame.removeEventListener('load',load)
      clearTimeout(timeout);port?.close();port=null
    }
    function fail(){if(!live)return;release();frame.remove();onFail()}
    function load(){if(loaded){fail();return}loaded=true}
    function hello(event){
      if(!live||port||event.source!==frame.contentWindow||event.origin!=='null'||
        event.data?.channel!==CHANNEL||event.data?.type!=='ready')return
      const channel=new MessageChannel()
      port=channel.port1
      port.onmessage=async({data})=>{
        if(!live||!data||typeof data!=='object')return
        if(data.type==='exit'){close();return}
        if(data.type!=='action'||typeof data.id!=='string'||data.id.length>80)return
        const answer=(ok,message)=>{if(live)port?.postMessage({type:'reply',id:data.id,ok,room:getState(),message})}
        const action=cleanAction(data.action,getState())
        if(!action||busy){answer(false,'当前不能提交这一步');return}
        busy=true
        try{await submit(action);answer(true)}
        catch{await refresh().catch(()=>{});answer(false,'操作未确认，请查看最新局面')}
        finally{busy=false}
      }
      port.start()
      // The sandboxed document has an opaque origin; source-window identity and
      // the one-time transferable port bind the recipient instead of a wildcard listener.
      event.source.postMessage({channel:CHANNEL,type:'connect',room:getState()},'*',[channel.port2])
      clearTimeout(timeout)
    }
    const timeout=setTimeout(fail,10000)
    window.addEventListener('message',hello);frame.addEventListener('load',load)
    frame.referrerPolicy='no-referrer';frame.setAttribute('sandbox','allow-scripts')
    frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'")
    frame.src=entry
    return {release,state(){if(live&&port)port.postMessage({type:'state',room:getState()})}}
  }
  const node=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt)n.textContent=txt;if(cls)n.className=cls;return n}
  const btn=(text,action,extraClass)=>{const n=node('button',text,'pet-button');if(extraClass)n.classList.add(extraClass);n.type='button';n.onclick=action;return n}
  function roomLabel(r){
    if(r.status==='invited')return r.selfSeat===1?'好友邀请你加入':'已邀请 · 等好友加入'
    if(r.status==='active'&&r.mode==='shared-care')return '共同养护'
    if(r.status==='active')return r.turnSeat===null?'对局进行中':r.turnSeat===r.selfSeat?'轮到你了':'等待好友'
    if(r.status==='cancelled')return '已取消'
    if(r.mode==='shared-care'||!r.result)return '已结束'
    if(r.result.winnerSeat===null)return '平局'
    return r.result?.winnerSeat===r.selfSeat?'你赢了':'好友赢了'
  }
  // Share pending requests across mounts until the room ends.
  const invites=new Map()
  function mount({owner,directInvite=false,setTitle,root,plugin,target,players,close,initialGameId}){
    const peer=target?.peerId
    let live=true,current=null,publicView=null,stopFrame=null,frame=null,requestSerial=0,roomSerial=0,timer,
      openRoomId=roomId(target?.roomId)?target.roomId:null,busy=false,inviting=false,invalidFrame=false,sandboxReady=false,assetOrigin=null,localBundle=false
    const pane=node('div','','plugin-games-view'),note=node('p','','game-empty'),body=node('div')
    note.setAttribute('role','status');pane.append(note,body);root.replaceChildren(pane)
    const gameHeading=(txt)=>node('h2',txt,'pet-section-heading')
    const message=err=>{if(live)note.textContent=err?.message||'暂时无法读取，请重试'}
    const currentPeer=p=>objectId(p)&&p!==owner&&players.some(x=>!x.groupId&&x.peerId===p)
    const inviteKey=(p,g)=>JSON.stringify([owner,p,g])
    let title=target?.pluginName
    function dropFrame(){stopFrame?.release();stopFrame=null;frame?.remove();frame=null}
    function put(r){
      if(!live||r?.id!==openRoomId||r.peerId!==peer||(initialGameId&&r.gameId!==initialGameId))throw Error('无法打开这局游戏')
      const view=snapshot(r)
      if(!view)throw Error('不支持这份对局数据')
      if(current&&(current.gameId!==r.gameId||current.gameVersion!==r.gameVersion||current.entryUrl!==r.entryUrl))throw Error('游戏版本不一致')
      if(publicView&&r.revision<publicView.revision)return
      const key=inviteKey(peer,r.gameId)
      if(['finished','cancelled'].includes(r.status)&&invites.get(key)?.id===r.id)invites.delete(key)
      if(r.name||title)setTitle?.(r.name||title)
      current=r;publicView=view;stopFrame?.state()
      note.textContent=(r.name||title||'小游戏')+' · '+roomLabel(r)
    }
    async function room(){
      const stamp=++roomSerial, id=openRoomId
      const {room:r}=await plugin('room',{id})
      if(!live||stamp!==roomSerial||id!==openRoomId)return
      put(r)
      if(r.status==='invited'){
        dropFrame();body.replaceChildren()
        if(r.selfSeat===1)body.append(btn('加入对局',async e=>{
          if(busy)return;busy=true;e.currentTarget.disabled=true
          try{const x=await plugin('accept',{id});if(!live||id!==openRoomId)return;put(x.room);await room()}
          catch(e){message(e)}finally{busy=false;if(live&&openRoomId===id&&current?.status==='invited')void room().catch(message)}
        }))
        return
      }
      if(r.status!=='active'){dropFrame();body.replaceChildren();return}
      if(localBundle && r.assetTransport==='bundle'){
        if(!body.querySelector('.open-local-game'))body.replaceChildren(btn('打开本机游戏窗口',async e=>{
          const button=e.currentTarget;button.disabled=true
          try {await plugin('open-local',{id});if(live&&openRoomId===id)note.textContent=(r.name||'小游戏')+' · 本机窗口已打开'}
          catch(err){message(err)}
          finally{button.disabled=false}
        },'open-local-game'))
        return
      }
      if(frame||invalidFrame)return
      const entry=packageEntry(r,assetOrigin)
      if(!entry||!sandboxReady){body.replaceChildren(node('p','此设备尚不能安全运行该游戏。'));return}
      frame=node('iframe');frame.title=r.name||'双人小游戏'
      stopFrame=connect({frame,entry,getState:()=>publicView,submit:async action=>{
        const x=await plugin('action',{id,...action});if(live&&id===openRoomId){put(x.room);void room().catch(message)}
      },refresh:room,close:()=>close(),onFail:()=>{invalidFrame=true;frame=null;body.replaceChildren(node('p','游戏加载失败，请返回后重试。'))}})
      body.replaceChildren(frame)
    }
    function open(id){if(!roomId(id))return;dropFrame();current=publicView=null;invalidFrame=false;openRoomId=id;body.replaceChildren();note.textContent='正在加载对局…';void room().catch(loadFailed)}
    let loadedRooms=[]
    async function list(cursor){
      const stamp=++requestSerial
      const [cat,rs]=await Promise.all([plugin('catalog'),plugin('rooms',{...(peer?{peerId:peer}:{}),...(cursor?{cursor}:{})})])
      if(!live||stamp!==requestSerial||openRoomId)return
      const games=(cat.games||[]).filter(g=>listMetadata(g)&&(localBundle&&(g.assetTransport??cat.assetTransport)==='bundle'||packageEntry(g,assetOrigin)))
      const page=(rs.rooms||[]).filter(r=>roomId(r.id)&&objectId(r.peerId)&&(!peer||r.peerId===peer))
      const seen=new Set((cursor?loadedRooms:[]).map(r=>r.id))
      loadedRooms=[...(cursor?loadedRooms:[]),...page.filter(r=>!seen.has(r.id))]
      const rooms=loadedRooms.filter(r=>!initialGameId||r.gameId===initialGameId)
      async function invite(g,p,button){
        if(!live||inviting||openRoomId||!currentPeer(p))return
        inviting=true
        if(button)button.disabled=true
        title=g.name;setTitle?.(title)
        note.textContent=g.name+' · 正在发送邀请…'
        const key=inviteKey(p,g.id)
        const entry=invites.get(key)||{requestId:crypto.randomUUID()}
        invites.set(key,entry)
        try{
          entry.pending??=plugin('invite',{gameId:g.id,peerId:p,requestId:entry.requestId}).then(({room:r})=>{
            if(!r||r.gameId!==g.id||r.peerId!==p||!roomId(r.id))throw Error('邀请结果无法确认，请重试')
            entry.id=r.id
            return r
          }).catch(error=>{entry.pending=null;throw error})
          const r=await entry.pending
          if(!live)return
          if(peer){
            open(r.id)
            if(r.status==='invited'&&r.selfSeat===0)note.textContent=g.name+' · '+roomLabel(r)
          }else target.selectPeer?.(p,r.id)
        }catch(e){
          message(e)
          if(live&&!button)body.replaceChildren(btn('重试',()=>{body.replaceChildren();void list().catch(loadFailed)}))
        }finally{inviting=false;if(button)button.disabled=false}
      }
      if(initialGameId){
        const key=inviteKey(peer,initialGameId)
        const existing=rooms.find(r=>r.status==='active')||rooms.find(r=>r.status==='invited')
        if(peer&&existing){open(existing.id);return}
        if(rooms.some(r=>r.id===invites.get(key)?.id))invites.delete(key)
        if(!currentPeer(peer))throw Error('好友不可用，请返回重新选择')
        if(!directInvite||target.roomId){
          const pending=invites.get(key)?.pending
          if(!pending||target.roomId){note.textContent='暂无进行中的对局';return}
          const r=await pending
          if(live&&stamp===requestSerial)open(r.id)
          return
        }
        if(rs.nextCursor&&/^\d{10,15}:[a-f\d]{40}$/.test(rs.nextCursor)&&page.some(r=>!seen.has(r.id)))return list(rs.nextCursor)
        const game=games.find(g=>g.id===initialGameId)
        if(!game||(!localBundle&&!sandboxReady))throw Error('该游戏暂不可用，请重试或返回大厅')
        return invite(game,peer)
      }
      const parts=[]
      if(rooms.length){
        parts.push(gameHeading('和好友的对局'))
        for(const r of rooms)parts.push(btn((r.name||'小游戏')+' · '+roomLabel(r),()=>peer?open(r.id):target.selectPeer?.(r.peerId,r.id)))
      }
      if(typeof rs.nextCursor==='string' && /^\d{10,15}:[a-f\d]{40}$/.test(rs.nextCursor)){
        parts.push(btn('更早的互动',e=>{e.currentTarget.disabled=true;void list(rs.nextCursor).catch(message)}))
      }
      parts.push(gameHeading(peer?'一起玩':'扩展小游戏'))
      for(const g of games){
        const existing=peer && rooms.find(r=>r.gameId===g.id&&['invited','active'].includes(r.status))
        parts.push(btn(g.name,ev=>{
          if(existing){open(existing.id);return}
          if(peer){void invite(g,peer,ev.currentTarget);return}
          body.replaceChildren(gameHeading('邀请谁玩「'+g.name+'」'))
          const friends=players.filter(p=>p.peerId)
          for(const f of friends)body.append(btn(f.label||'好友',e=>void invite(g,f.peerId,e.currentTarget)))
          if(!friends.length)body.append(node('p','暂无可邀请的好友'))
        }))
      }
      if(!games.length)parts.push(node('p','暂无已上架游戏'))
      parts.push(btn('开发者',()=>{
        body.replaceChildren(gameHeading('小游戏开发'))
        for(const [label,kind] of [['阅读开发文档','guide'],['下载游戏模板','kit'],['下载开发 Skill','skill']]){
          body.append(btn(label,async event=>{
            const button=event.currentTarget;button.disabled=true
            try {const data=await plugin(kind);if(!live||!button.isConnected)return
              if(kind==='guide'&&typeof data==='string'){const doc=node('pre',data,'plugin-developer-guide');body.replaceChildren(doc)}
              else if(data===true)note.textContent='已保存'
            }catch(error){message(error)}finally{button.disabled=false}
          }))
        }
      }))
      note.textContent='';body.replaceChildren(...parts)
    }
    async function refresh(){try{
      note.textContent='正在加载游戏…'
      body.replaceChildren()
      const transport=await plugin('transport').catch(()=>null)
      localBundle=transport==='local-mac'
      if(!localBundle){assetOrigin=await plugin('origin');sandboxReady=validOrigin(assetOrigin)&&(await plugin('sandbox'))===true}
      if(!live)return
      if(openRoomId)await room();else await list()
    }catch(e){loadFailed(e)}}
    function loadFailed(e){
      if(!live)return
      message(e)
      if(!body.childElementCount)body.append(btn('重试',()=>void refresh()))
    }
    void refresh()
    timer=setInterval(()=>{if(live&&!document.hidden&&openRoomId&&!busy)void room().catch(message)},2500)
    const resume=()=>{if(!document.hidden&&live&&openRoomId)void room().catch(message)}
    document.addEventListener('visibilitychange',resume)
    return ()=>{live=false;++requestSerial;++roomSerial;clearInterval(timer);document.removeEventListener('visibilitychange',resume);dropFrame()}
  }
  globalThis.PetGamePlugins={mount,packageEntry,snapshot,cleanAction,connect,roomLabel,roomId,listMetadata,availabilityLabel}
})()
