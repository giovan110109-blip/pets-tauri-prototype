(() => {
  const api=window.deskPanel
  const main=document.querySelector('#desk-main'),notes=document.querySelector('#desk-feedback')
  const note=document.querySelector('#desk-note'),retry=document.querySelector('#desk-retry')
  const counter=document.querySelector('#desk-unread')
  const shortcuts=document.querySelector('#desk-shortcuts')
  const heading=document.querySelector('.desk-header')
  const nativeFrame=document.documentElement?.hasAttribute('data-native-window-titlebar')
  const historyButton=document.querySelector('#desk-history')
  const contactsButton=document.querySelector('#desk-empty-contacts')
  const nav=[...document.querySelectorAll('nav [data-page]')]
  const labels={all:'全部',unread:'未读',pending:'待处理',messages:'消息',games:'游戏',interactions:'互动',reminders:'提醒',system:'系统'}
  const states={recalled:'已撤回',accepted:'已同意',rejected:'已拒绝',handled:'已处理',expired:'已过期'}
  const icons={pending:'＋',games:'♟',reminders:'◷',interactions:'♡',messages:'▤',updates:'↑'}
  let view='quick',prefsFrom='quick',centerFrom='quick',filter='all',activeFriend,latest,pending=false,serial=0
  let attentionFromQuick=false
  let lastOpen=0,fitFrame,fitBusy=false,fitAgain=false,appliedFit
  let draft, scheduleDraft,lastCompose=0, scheduleExpanded=false
  const drafts=new Map(), expanded=new Set()
  let signature, error=false
  function replyDraft(item){
    const thread=item.target.mode?.split('/')[1] || item.key
    const saved=drafts.get(thread)
    if(saved?.clientId && saved.key!==item.key && latest?.data.items?.some(i=>i.key===saved.key&&i.target?.canReply))return saved
    const next={...saved,key:item.key,thread,value:saved?.value||''}
    drafts.set(thread,next)
    return next
  }
  const initialFor=name=>Array.from(String(name??'').trim())[0]||'友'
  const avatarCache=new Map()
  const inlineAvatar=src=>typeof src==='string'&&/^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/]/.test(src)
  function avatarSource(url){
    const now=Date.now(), entry=avatarCache.get(url)
    if(entry&&entry.until>now)return entry.value
    if(avatarCache.size>=12&&!entry)avatarCache.delete(avatarCache.keys().next().value)
    const current={until:now+15_000}
    current.value=Promise.resolve().then(()=>api.avatar(url)).then(src=>{
      if(!inlineAvatar(src))return null
      current.until=Date.now()+60_000
      return src
    },()=>null)
    avatarCache.set(url,current)
    return current.value
  }
  const el=(tag,cls,copy)=>{
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(copy!==undefined)node.textContent=copy
    return node
  }
  function friendAvatar(friend){
    const badge=el('span','avatar'),initial=el('span','avatar-letter',initialFor(friend.name))
    badge.setAttribute('aria-hidden','true')
    badge.append(initial)
    if(typeof friend.avatar!=='string'||!friend.avatar||!api.avatar)return badge
    void avatarSource(friend.avatar).then(src=>{
      if(!src||!badge.isConnected)return
      const img=el('img','avatar-image');img.hidden=true;img.alt='';img.referrerPolicy='no-referrer'
      img.onload=()=>{
        if(!badge.isConnected)return
        initial.hidden=true;img.hidden=false
      }
      img.onerror=()=>{
        img.hidden=true;initial.hidden=false
      }
      badge.append(img);img.src=src
    })
    return badge
  }
  function button(label,run,style){
    const b=el('button',style,label);b.type='button';b.disabled=pending;b.onclick=run;return b
  }
  function head(title,side){
    const h=el('div','section-head');h.append(el('h2','',title))
    if(side)h.append(side)
    return h
  }
  function scheduleFit(){
    if (!window.requestAnimationFrame || fitFrame!==undefined) return
    fitFrame=window.requestAnimationFrame(()=>{
      fitFrame=undefined
      if(fitBusy){fitAgain=true;return}
      const height=Math.ceil((nativeFrame?0:2)+heading.getBoundingClientRect().height+
        (notes.hidden?0:notes.getBoundingClientRect().height+parseFloat(window.getComputedStyle(notes).marginTop||'0'))+
        (main.hidden?0:main.scrollHeight)+(shortcuts.hidden?0:shortcuts.getBoundingClientRect().height))
      const key=view+':'+height
      if(appliedFit===key)return
      fitBusy=true
      const currentView=view
      Promise.resolve(api.command('fit',{height,view:currentView,entering:!appliedFit?.startsWith(currentView+':')})).then(res=>{
        if(res?.ok)appliedFit=key
      }).catch(()=>{}).finally(()=>{
        fitBusy=false
        if(fitAgain||view!==currentView){fitAgain=false;scheduleFit()}
      })
    })
  }
  function feedback(message,failed=false){
    error=failed;notes.dataset.error=String(failed);note.textContent=message||'';notes.hidden=!message;retry.hidden=!failed
    scheduleFit()
  }
  function setPage(next){
    const prev=view
    if(next!==prev){
      if(next==='attention'&&prev==='quick')attentionFromQuick=true
      if(next==='prefs')prefsFrom=prev==='center'?'center':'quick'
      if(next==='center'&&prev!=='prefs'){
        centerFrom=prev==='attention'?'attention':'quick'
        filter='all'
      }
      view=next;main.scrollTop=0;draft=undefined;scheduleDraft=undefined;scheduleExpanded=false
    }
    render()
    if(next!==prev)document.querySelector('#desk-page-title')?.focus?.()
  }
  function apply(res){
    if(res?.ok && res.data){
      if(latest?.owner!==res.owner){
        drafts.clear();expanded.clear();avatarCache.clear()
        draft=undefined;scheduleDraft=undefined;retryHeart=undefined;lastOpen=0;lastCompose=0
      }
      latest=res
      if(draft&&!res.data.items?.some(i=>i.key===draft.key&&i.target?.canReply)){
        drafts.delete(draft.thread);draft=undefined
      }
      const entry=res.open
      if(Number.isSafeInteger(entry?.serial)&&entry.serial>lastOpen&&['quick','attention','center','prefs'].includes(entry.page)){
        lastOpen=entry.serial
        attentionFromQuick=false
        view=entry.page;centerFrom='quick';prefsFrom='quick';filter='all'
        draft=undefined;scheduleDraft=undefined;scheduleExpanded=false;activeFriend=undefined
        main.scrollTop=0
        render()
      }
      const intent=res.compose
      if(intent?.serial && intent.serial>=lastOpen && intent.serial!==lastCompose && res.data.items?.some(i=>i.key===intent.key&&i.target?.canReply)){
        lastCompose=intent.serial;view='center';filter='all'
        draft=replyDraft(res.data.items.find(i=>i.key===intent.key));render()
        const field=document.querySelector('.inline-reply input')
        field?.scrollIntoView?.({block:'nearest'});field?.focus?.()
        void api.command('compose-seen',{serial:intent.serial}).catch(()=>{})
        return
      }
      if(activeFriend&&!res.friends?.some(f=>f.id===activeFriend))activeFriend=undefined
      // A background snapshot must not interrupt the IME, cursor or time picker.
      const next=JSON.stringify([res,Math.floor(Date.now()/60000)])
      if(signature!==next && (!document.activeElement?.dataset?.deskEditing || pending || !draft && document.activeElement?.dataset?.deskEditing==='reply')){
        signature=next
        render()
      }
    }
  }
  async function read(fresh=false){
    // Don't replace a snapshot while a user's response is in flight.
    if(pending)return
    const token=++serial
    try{
      const res=await api.command(fresh?'refresh':'snapshot')
      if(token!==serial)return
      if(!res.ok){feedback(res.message,true);return}
      apply(res)
      if(fresh&&error)feedback()
    }catch{if(token===serial)feedback('连接失败，已保留上次通知。',true)}
  }
  let retryHeart
  async function action(type,input,success){
    if(pending)return
    ++serial;pending=true;feedback();render()
    try{
      const res=await api.command(type,input)
      if(!res?.ok){feedback(res?.message||'操作未成功，请重试。',true);return}
      if(type==='reply'){drafts.delete(draft?.thread);draft=undefined}
      if(type==='settings'&&input?.setting==='schedule')scheduleDraft=undefined
      if(success)feedback(success)
      if(success==='爱心已送出')retryHeart=undefined
      apply(res)
    }catch{feedback('暂时无法确认操作结果，请刷新后重试。',true)}
    finally{pending=false;render();void read(false)}
  }
  function quick(op,conversation){
    const input={op,conversation}
    if(op==='heart'){
      if(!retryHeart||retryHeart.conversation!==conversation)retryHeart={conversation,id:crypto.randomUUID()}
      input.clientId=retryHeart.id
    }
    return action('quick',input,op==='heart'?'爱心已送出':undefined)
  }
  function dateGroup(at){
    const day=new Date(at);const today=new Date();const yesterday=new Date(today)
    yesterday.setDate(today.getDate()-1)
    return day.toDateString()===today.toDateString()?'今天':day.toDateString()===yesterday.toDateString()?'昨天':'更早'
  }
  function record(item){
    const unread=item.read===false
    const row=el('article','row'+(unread?' unread':'')),icon=el('span','tile-icon',icons[item.category]||'•')
    icon.setAttribute('aria-hidden','true');icon.dataset.kind=item.category;row.dataset.noticeKey=item.key
    if(unread)row.setAttribute('aria-label','未读通知：'+item.title)
    const copy=el('div','copy'),title=el('strong','',item.title)
    title.title=item.title
    const body=el('span','',item.detail);body.title=item.detail
    copy.append(title,body);row.append(icon,copy)
    const controls=el('div','oper')
    if(item.category==='summary'&&unread){
      controls.append(button('知道了',()=>action('activate',{key:item.key})))
    }else if(item.category==='updates'){
      controls.append(button('查看',()=>action('activate',{key:item.key}),'primary'))
      if(item.status==='pending')controls.append(button('稍后',()=>action('update-later',{key:item.key})))
    }else if(item.status==='pending'&&item.category==='pending'){
      controls.append(button('拒绝',()=>action('respond',{key:item.key,decision:'reject'})),
        button(item.key.startsWith('group/')?'加入':'同意',()=>action('respond',{key:item.key,decision:'accept'}),'primary'))
    }else if(item.status==='pending'&&item.category==='reminders'){
      controls.append(button('查看',()=>action('activate',{key:item.key})))
    }else if(item.status==='pending'&&item.category==='games'){
      controls.append(button(item.target.event==='invite'?'查看邀请':item.target.kind==='draw'?'去猜画':'继续下棋',()=>action('activate',{key:item.key}),'primary'))
    }else if(states[item.status]){
      const status=el('span','status',states[item.status]);status.dataset.state=item.status;controls.append(status)
    }else if(item.target?.mode){
      const conv=item.target.mode.split('/')[1]
      const unreadThread=item.total>1&&!item.read&&latest?.unreadConversations?.some(c=>c.conversation===conv)
      const label=item.status==='pending'&&item.target.interaction==='football'?'去回踢':
        item.status==='pending'&&item.target.interaction==='photo'?'查看邀请':'查看'
      controls.append(button(label,()=>unreadThread?quick('unread',conv):action('activate',{key:item.key})))
      if(item.target.canReply){
        const replyButton=button('回复',()=>{
          if(draft?.key!==item.key)draft=replyDraft(item)
          render();document.querySelector('.inline-reply input')?.focus?.()
        })
        replyButton.dataset.deskReply='';controls.append(replyButton)
      }
    }else{
      controls.append(el('span','caption',new Date(item.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})))
    }
    row.append(controls)
    if(item.target?.canReply && item.key===draft?.key){
      const owner=draft,form=el('div','inline-reply'),field=el('input','pet-field')
      field.type='text';field.maxLength=500;field.value=owner.value;field.placeholder='快速回复';field.setAttribute('aria-label','回复'+item.title)
      field.dataset.deskEditing='reply';field.disabled=pending
      field.oninput=()=>{if(owner.value!==field.value){owner.value=field.value;owner.clientId=undefined}}
      const send=()=>{
        const text=owner.value.trim();if(!text||pending||owner!==draft)return
        const retry=!!owner.clientId;owner.clientId??=crypto.randomUUID()
        return action('reply',{key:item.key,text,clientId:owner.clientId,retry},'回复已发送')
      }
      field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();send()}}
      form.append(field,button('取消',()=>{drafts.delete(owner.thread);draft=undefined;render()}),button('发送',send,'primary'))
      row.className+=' composing';row.append(form)
    }
    return row
  }
  function quickView(friends){
    if(!friends.length)return
    const recent=el('section');recent.append(head('最近互动',button('全部好友 ›',()=>quick('contacts'),'link')))
    const list=el('div','peers')
    for(const f of friends){
      const b=button('',()=>{activeFriend=activeFriend===f.id?undefined:f.id;render()},'peer')
      b.setAttribute('aria-pressed',String(f.id===activeFriend));b.title=f.name
      b.append(friendAvatar(f),el('span','peer-name',f.name));list.append(b)
    }
    recent.append(list)
    const friend=friends.find(f=>f.id===activeFriend)
    if(friend){
      const ops=el('div','friend-actions'),who=el('div','friend-selection')
      who.append(friendAvatar(friend),el('strong','',friend.name));ops.append(who)
      for(const [op,label] of [['friend-chat','聊天'],['heart','发爱心'],['visit','送花'],['photo','合照'],['friend-game','游戏']]){
        ops.append(button(label,()=>quick(op,friend.conversation)))
      }
      recent.append(ops)
    }
    main.append(recent)
  }
  function attentionView(d,conversations){
    const keys=new Set(d.attention||[])
    const rows=(d.items||[]).filter(item=>keys.has(item.key))
    const list=el('section')
    for(const chat of conversations){
      const row=el('article','row unread'), icon=el('span','tile-icon','▤'), copy=el('div','copy')
      icon.setAttribute('aria-hidden','true')
      const time=chat.at?new Date(chat.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):''
      const count=chat.count?chat.count+' 条未读':'未读消息'
      const label=chat.mentioned?'有人 @ 你':chat.group?'群聊':'私聊'
      copy.append(el('strong','',chat.title||'未读会话'),el('span','',[label,count,time].filter(Boolean).join(' · ')))
      row.append(icon,copy,button('查看',()=>quick('unread',chat.conversation),'link'))
      list.append(row)
    }
    // Older server projections may not yet identify the individual conversation.
    if(!conversations.length&&d.unreadChats)list.append(button('查看未读消息 · '+d.unreadChats,()=>quick('unread'),'link'))
    for(const item of rows)list.append(record(item))
    if(!rows.length&&!conversations.length&&!d.unreadChats)list.append(el('p','empty',latest?'没有新的提醒。':'正在读取提醒…'))
    main.append(list)
  }
  function mergedMessages(items){
    const rows=[], threads=new Map()
    for(const item of items){
      const conv=item.category==='messages' && item.status==='notice' && item.target?.mode?.split('/')[1]
      if(!conv){rows.push(item);continue}
      const key=dateGroup(item.at)+'/'+conv
      const group=threads.get(key)
      if(!group){
        const row={...item,total:1}
        threads.set(key,row);rows.push(row)
      }else{
        const read=group.read!==false&&item.read!==false
        if(item.key===draft?.key || (group.read&&!item.read&&group.key!==draft?.key))Object.assign(group,item)
        group.read=read
        group.total++
        group.title=latest?.unreadConversations?.find(c=>c.conversation===conv)?.title || (conv.startsWith('pet-group:')?'群消息':group.title)
        group.detail=group.total+' 条消息'
      }
    }
    return rows
  }
  function centerView(d){
    const filters=el('div','filters')
    filters.setAttribute('data-pet-tabs','')
    for(const [id,label] of Object.entries(labels)){
      const b=button(label,()=>{filter=id;main.scrollTop=0;render()})
      b.setAttribute('aria-pressed',String(id===filter));filters.append(b)
    }
    const global=filter==='all'||filter==='unread'
    const items=mergedMessages((d.items||[]).filter(i=>{
      if(filter==='unread')return i.read===false
      if(filter==='pending')return i.status==='pending'
      if(filter==='system')return ['updates','summary'].includes(i.category)
      return filter==='all'||i.category===filter
    }))
    const readAll=button(global?'全部已读':'本类已读',()=>action('read-all',{filter}))
    readAll.disabled=pending||!items.some(i=>i.read===false)
    readAll.title='仅标记通知记录，保留聊天未读和待办'
    readAll.className='link';main.append(filters)
    if(!items.length)main.append(el('p','empty',filter==='pending'?'暂时没有待处理事项':latest?'暂时没有通知':'正在读取通知…'))
    let first=true
    for(const day of ['今天','昨天','更早']){
      const bucket=items.filter(i=>dateGroup(i.at)===day);if(!bucket.length)continue
      const sec=el('section');sec.append(head(day,first&&filter!=='pending'?readAll:undefined));first=false
      for(const i of bucket)sec.append(record(i))
      main.append(sec)
    }
  }
  function prefBlock(title,caption,checked,setting,target){
    const row=el('label','row pref-check'),label=el('span','copy'),check=el('input','pet-setting-switch')
    label.append(el('strong','',title))
    if(caption)label.append(el('span','',caption))
    check.type='checkbox';check.checked=checked;check.disabled=pending
    check.onchange=()=>action('settings',{setting,...(setting==='desktop'?{category:target}:{target}),value:check.checked})
    row.append(label,check);return row
  }
  function disclosure(key){
    const node=el('details','pref-extra')
    node.open=expanded.has(key)
    node.ontoggle=()=>{if(node.isConnected)node.open?expanded.add(key):expanded.delete(key)}
    return node
  }
  function prefs(d,targets){
    const section=el('section');section.append(head('免打扰'))
    const left=Math.ceil((d.quietUntil-Date.now())/60000)
    section.append(prefBlock('专注时静默',left>0?'还剩 '+left+' 分钟':'专注 25 分钟，结束后汇总',left>0,'focus'))
    const p=d.policy||{},hhmm=n=>[Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':')
    const schedule=scheduleDraft||{start:hhmm(p.start??1320),end:hhmm(p.end??480),value:!!p.scheduled}
    const interval=el('div','schedule-row')
    const scheduleNote='每天 '+schedule.start+' 至'+(schedule.end<schedule.start?'次日 ':' ')+schedule.end
    const scheduleSwitch=prefBlock('定时免打扰','',!!p.scheduled,'schedule')
    scheduleSwitch.className+=' schedule-switch'
    scheduleSwitch.children[1].onchange=event=>{
      const {start,end}=scheduleDraft||schedule
      if(!start||!end||start===end){
        event.target.checked=!!p.scheduled
        feedback('请选择不同的起止时间。')
        return
      }
      return action('settings',{setting:'schedule',start,end,value:event.target.checked})
    }
    interval.append(scheduleSwitch)
    const showTimes=button(scheduleNote,()=>{scheduleExpanded=!scheduleExpanded;render()},'schedule-note')
    showTimes.setAttribute('aria-expanded',String(scheduleExpanded));interval.append(showTimes)
    const fields=el('div','schedule-fields');fields.hidden=!scheduleExpanded
    for(const [key,label] of [['start','开始'],['end','结束']]){
      const input=el('input','pet-field');input.type='time';input.value=schedule[key];input.disabled=pending;input.dataset.deskEditing='time'
      input.setAttribute('aria-label',label+'时间')
      input.oninput=()=>{scheduleDraft={...(scheduleDraft||schedule),[key]:input.value}}
      fields.append(input)
    }
    fields.append(button('保存时段',()=>{const v=scheduleDraft||schedule
      if(!v.start||!v.end||v.start===v.end){feedback('请选择不同的起止时间。');return}
      return action('settings',{setting:'schedule',...v},'时段已保存')
    }))
    interval.append(fields)
    section.append(interval,head('允许桌面提示'))
    for(const [key,label,caption] of [
      ['private','私聊消息','隐藏正文，仅显示来源'],
      ['group','群聊消息','仅提醒有人 @ 我'],
      ['gameTurn','游戏邀请与回合','不重复提醒正在玩的对局'],
      ['gameResult','游戏结果','关闭后仍在聊天中显示'],
    ])section.append(prefBlock(label,caption,p.desktop?.[key]!==false,'desktop',key))
    if(targets.length){
      const panel=disclosure('targets'),summary=el('summary','','按好友或群聊设置')
      panel.append(summary)
      for(const t of targets){
        const target=t.peerId||t.groupId
        panel.append(prefBlock(t.label||'桌宠好友','静默此会话的游戏通知',d.quietTargets?.includes(target),'target',target))
      }
      section.append(panel)
    }
    const extra=disclosure('extra')
    extra.append(el('summary','','其他静默设置'),prefBlock('全屏时静默','',!!p.fullscreen,'fullscreen'),prefBlock('会议静默','会议结束时关闭',!!p.meeting,'meeting'))
    if(d.supportsPresentation)extra.append(prefBlock('系统演示时静默','',!!p.presentation,'presentation'))
    extra.append(prefBlock('静默游戏通知','此账号持续静默游戏气泡，手动关闭后恢复',d.gameMuted,'games'),head('静默时仍可提醒'),prefBlock('好友发来的提醒','',!!p.important,'important'),
      prefBlock('本机定时提醒','',p.local!==false,'local'))
    section.append(extra)
    main.append(section)
  }
  function render(){
    const {data={},friends:allFriends=[],targets=[],unreadConversations=[]}=latest||{}
    const friends=allFriends.slice(0,5)
    if(activeFriend&&!friends.some(friend=>friend.id===activeFriend))activeFriend=undefined
    if(document.body)document.body.dataset.deskView=view
    nav.forEach(b=>{
      b.hidden=!(view==='attention'&&attentionFromQuick&&b.dataset.page==='quick' ||
        view==='center'&&(b.dataset.page==='quick'||b.dataset.page==='prefs') || view==='prefs'&&b.dataset.page===prefsFrom)
    })
    const back=nav.find(b=>b.dataset.page==='quick')
    if(back){
      const text=view==='center'&&centerFrom==='attention'?'返回桌面提醒':'返回快捷面板'
      back.setAttribute('aria-label',text);back.title=text
    }
    document.querySelector('#desk-page-title').textContent={quick:'快捷面板',attention:'桌面提醒',center:'通知中心',prefs:'消息与通知'}[view]
    shortcuts.hidden=view!=='quick'
    contactsButton.hidden=view!=='quick'||!latest||friends.length>0
    historyButton.hidden=view!=='quick'&&view!=='attention'
    historyButton.textContent='通知中心'+(data.unread?' · '+data.unread:'')
    historyButton.setAttribute('aria-label',data.unread?'通知中心，'+data.unread+' 条未读':'打开通知中心')
    counter.hidden=!data.unread;counter.textContent=data.unread??''
    const top=main.scrollTop
    const focus=document.activeElement
    const index=Array.from(main.querySelectorAll?.('button,input,summary')||[]).indexOf(focus)
    main.replaceChildren()
    const attention=(data.attention?.length??data.pending??0)+(data.unreadChats||0)
    main.hidden=view==='quick'&&!friends.length&&!attention
    if(view==='quick'&&attention)main.append(button('桌面提醒 · '+attention+'  ›',()=>setPage('attention'),'desk-attention'))
    if(view==='quick')quickView(friends)
    if(view==='attention')attentionView(data,unreadConversations)
    if(view==='center')centerView(data)
    if(view==='prefs')prefs(data,targets)
    if(index>=0 && view==='prefs')main.querySelectorAll('button,input,summary')[index]?.focus?.({preventScroll:true})
    main.scrollTop=top
    scheduleFit()
  }
  document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>setPage(b.dataset.page==='quick'&&view==='center'?centerFrom:b.dataset.page))
  historyButton.onclick=()=>setPage('center')
  contactsButton.onclick=()=>quick('contacts')
  document.querySelectorAll('[data-quick]').forEach(b=>b.onclick=()=>quick(b.dataset.quick))
  const dismiss=()=>api.command('dismiss-window')
  document.querySelector('#desk-close').onclick=dismiss
  document.addEventListener?.('keydown',event=>{
    if(event.key!=='Escape'||event.isComposing||event.keyCode===229||event.repeat||event.defaultPrevented||pending)return
    event.preventDefault?.()
    if(view==='prefs'&&scheduleExpanded){
      scheduleExpanded=false;scheduleDraft=undefined;render();main.querySelector?.('.schedule-note')?.focus?.()
    }else if(view==='prefs')setPage(prefsFrom)
    else if(view==='center'&&draft){
      const key=draft.key;draft=undefined;render()
      Array.from(main.querySelectorAll?.('[data-notice-key]')??[]).find(row=>row.dataset.noticeKey===key)
        ?.querySelector?.('[data-desk-reply]')?.focus?.()
    }else if(view==='center')setPage(centerFrom)
    else if(view==='attention'&&attentionFromQuick)setPage('quick')
    else void dismiss()
  })
  if (!nativeFrame) heading.onmousedown=e=>{
    if(e.button===0&&!e.target.closest('button'))void api.command('drag-window')
  }
  retry.onclick=()=>void read(true)
  if(window.ResizeObserver){
    const fitObserver=new window.ResizeObserver(scheduleFit)
    for(const item of [heading,notes,main,shortcuts])fitObserver.observe(item)
  }
  render()
  let timer
  function tick(){clearTimeout(timer);timer=setTimeout(()=>{void read(false);tick()},30000)}
  void read(false).then(()=>api.subscribe(()=>void read(false))).then(()=>read(true),()=>read(true));tick()
  let sizeTimer
  window.addEventListener('resize',()=>{
    clearTimeout(sizeTimer)
    const page=view
    if(!['center','prefs'].includes(page))return
    sizeTimer=setTimeout(()=>{
      if(view===page&&!fitBusy)void api.command('remember-size',{view:page}).catch(()=>{})
    },300)
  })
  window.addEventListener('focus',()=>void read(true))
})()
