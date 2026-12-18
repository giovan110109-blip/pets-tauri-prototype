(() => {
  const api=window.deskPanel
  const main=document.querySelector('#desk-main'),notes=document.querySelector('#desk-feedback')
  const note=document.querySelector('#desk-note'),retry=document.querySelector('#desk-retry')
  const counter=document.querySelector('#desk-unread')
  const nav=[...document.querySelectorAll('nav [data-page]')]
  const labels={all:'全部',pending:'待处理',games:'游戏',reminders:'提醒'}
  const states={accepted:'已同意',rejected:'已拒绝',handled:'已处理',expired:'已过期'}
  const icons={pending:'＋',games:'♟',reminders:'◷',interactions:'♡',messages:'▤',updates:'↑'}
  let view='quick',filter='all',activeFriend,latest,pending=false,serial=0
  let draft, scheduleDraft,lastCompose=0, scheduleExpanded=false
  let error=false
  const emojiFor=name=>[...name][0]||'友'
  const el=(tag,cls,copy)=>{
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(copy!==undefined)node.textContent=copy
    return node
  }
  function button(label,run,style){
    const b=el('button',style,label);b.type='button';b.disabled=pending;b.onclick=run;return b
  }
  function head(title,side){
    const h=el('div','section-head');h.append(el('h2','',title))
    if(side)h.append(side)
    return h
  }
  function feedback(message,failed=false){
    error=failed;note.textContent=message||'';notes.hidden=!message;retry.hidden=!failed
  }
  function setPage(next){
    if(next!==view){view=next;main.scrollTop=0;draft=undefined;scheduleDraft=undefined;scheduleExpanded=false}
    if(next==='center')filter='all'
    render()
  }
  function apply(res){
    if(res?.ok && res.data){
      latest=res
      const intent=res.compose
      if(intent?.serial && intent.serial!==lastCompose && res.data.items?.some(i=>i.key===intent.key&&i.target?.canReply)){
        lastCompose=intent.serial;view='center';filter='all'
        draft={key:intent.key,value:'',clientId:undefined};render()
        const field=document.querySelector('.inline-reply input')
        field?.scrollIntoView?.({block:'nearest'});field?.focus?.()
        void api.command('compose-seen',{serial:intent.serial}).catch(()=>{})
        return
      }
      if(activeFriend&&!res.friends?.some(f=>f.id===activeFriend))activeFriend=undefined
      // A background snapshot must not interrupt the IME, cursor or time picker.
      if(!document.activeElement?.dataset?.deskEditing || pending)render()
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
      if(type==='reply')draft=undefined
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
    const row=el('article','row'+(item.read?'':' unread')),icon=el('span','tile-icon',icons[item.category]||'•')
    icon.setAttribute('aria-hidden','true');icon.dataset.kind=item.category
    const copy=el('div','copy'),title=el('strong','',item.title)
    title.title=item.title
    const body=el('span','',item.detail);body.title=item.detail
    copy.append(title,body);row.append(icon,copy)
    const controls=el('div','oper')
    if(item.category==='updates'){
      controls.append(button('查看',()=>action('activate',{key:item.key}),'primary'))
      if(item.status==='pending')controls.append(button('稍后',()=>action('update-later',{key:item.key})))
    }else if(item.status==='pending'&&item.category==='pending'){
      controls.append(button('拒绝',()=>action('respond',{key:item.key,decision:'reject'})),
        button(item.key.startsWith('group/')?'加入':'同意',()=>action('respond',{key:item.key,decision:'accept'}),'primary'))
    }else if(item.status==='pending'&&item.category==='games'){
      controls.append(button(item.target.event==='invite'?'查看邀请':item.target.kind==='draw'?'去猜画':'继续下棋',()=>action('activate',{key:item.key}),'primary'))
    }else if(states[item.status]){
      const status=el('span','status',states[item.status]);status.dataset.state=item.status;controls.append(status)
    }else if(item.target?.mode){
      controls.append(button('查看',()=>action('activate',{key:item.key})))
      if(item.target.canReply)controls.append(button('回复',()=>{
        if(draft?.key!==item.key)draft={key:item.key,value:'',clientId:undefined}
        render();document.querySelector('.inline-reply input')?.focus?.()
      }))
    }else{
      controls.append(el('span','caption',new Date(item.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})))
    }
    row.append(controls)
    if(item.target?.canReply && item.key===draft?.key){
      const owner=draft,form=el('div','inline-reply'),field=el('input')
      field.type='text';field.maxLength=500;field.value=owner.value;field.placeholder='快速回复';field.setAttribute('aria-label','回复'+item.title)
      field.dataset.deskEditing='reply';field.disabled=pending
      field.oninput=()=>{if(owner.value!==field.value){owner.value=field.value;owner.clientId=undefined}}
      const send=()=>{
        const text=owner.value.trim();if(!text||pending||owner!==draft)return
        const retry=!!owner.clientId;owner.clientId??=crypto.randomUUID()
        return action('reply',{key:item.key,text,clientId:owner.clientId,retry},'回复已发送')
      }
      field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();send()}}
      form.append(field,button('取消',()=>{draft=undefined;render()}),button('发送',send,'primary'))
      row.className+=' composing';row.append(form)
    }
    return row
  }
  function quickView(d,friends){
    const pending=(d.items||[]).filter(i=>i.status==='pending')
    const group=el('section');group.append(head(pending.length?'等你处理 · '+pending.length:'',
      button('通知中心'+(d.unread?' · '+d.unread:'')+' ›',()=>setPage('center'),'link')))
    for(const item of pending.slice(0,4))group.append(record(item))
    if(pending.length>4) group.append(button('查看全部待办',()=>{setPage('center');filter='pending';render()}))
    const recent=el('section');recent.append(head('最近互动',button('全部好友 ›',()=>quick('contacts'),'link')))
    if(!friends.length)recent.append(el('p','empty',latest?'还没有可互动的好友。':'正在读取好友…'))
    else {
      const list=el('div','peers')
      for(const f of friends){
        const b=button('',()=>{activeFriend=activeFriend===f.id?undefined:f.id;render()},'peer')
        b.setAttribute('aria-pressed',String(f.id===activeFriend));b.title=f.name
        const badge=el('span','avatar',emojiFor(f.name))
        if(f.avatar){api.avatar(f.avatar).then(src=>{
          if(src&&badge.isConnected){const img=el('img');img.alt='';img.src=src;badge.replaceChildren(img)}
        }).catch(()=>{})}
        b.append(badge,el('span','',f.name));list.append(b)
      }
      recent.append(list)
    }
    const friend=friends.find(f=>f.id===activeFriend)
    if(friend){
      const ops=el('div','friend-actions');ops.append(el('strong','',friend.name))
      for(const [op,label] of [['friend-chat','聊天'],['heart','发爱心'],['visit','送花'],['photo','合照'],['friend-game','游戏']]){
        ops.append(button(label,()=>quick(op,friend.conversation)))
      }
      recent.append(ops)
    }
    main.append(group,recent)
  }
  function centerView(d){
    const filters=el('div','filters')
    for(const [id,label] of Object.entries(labels)){
      const b=button(label,()=>{filter=id;main.scrollTop=0;render()})
      b.setAttribute('aria-pressed',String(id===filter));filters.append(b)
    }
    const tools=el('div','center-tools')
    const readAll=button('全部已读',()=>action('read-all'));readAll.disabled=pending||!d.unread
    readAll.className='link';main.append(filters)
    const items=(d.items||[]).filter(i=>filter==='all'||(filter==='pending'?i.status==='pending':i.category===filter))
    if(!items.length)main.append(el('p','empty',filter==='pending'?'暂时没有待处理事项':latest?'暂时没有通知':'正在读取通知…'))
    let first=true
    for(const day of ['今天','昨天','更早']){
      const bucket=items.filter(i=>dateGroup(i.at)===day);if(!bucket.length)continue
      const sec=el('section');sec.append(head(day,first?readAll:undefined));first=false
      for(const i of bucket)sec.append(record(i))
      main.append(sec)
    }
  }
  function prefBlock(title,caption,checked,setting,target){
    const row=el('label','row pref-check'),label=el('span','copy'),check=el('input')
    label.append(el('strong','',title))
    if(caption)label.append(el('span','',caption))
    check.type='checkbox';check.checked=checked;check.disabled=pending
    check.onchange=()=>action('settings',{setting,...(setting==='desktop'?{category:target}:{target}),value:check.checked})
    row.append(label,check);return row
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
    scheduleSwitch.children[1].onchange=event=>action('settings',{setting:'schedule',start:hhmm(p.start??1320),end:hhmm(p.end??480),value:event.target.checked})
    interval.append(scheduleSwitch)
    const showTimes=button(scheduleNote,()=>{scheduleExpanded=!scheduleExpanded;render()},'schedule-note')
    showTimes.setAttribute('aria-expanded',String(scheduleExpanded));interval.append(showTimes)
    const fields=el('div','schedule-fields');fields.hidden=!scheduleExpanded
    for(const [key,label] of [['start','开始'],['end','结束']]){
      const input=el('input');input.type='time';input.value=schedule[key];input.disabled=pending;input.dataset.deskEditing='time'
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
      const panel=el('details','pref-extra'),summary=el('summary','','按好友或群聊设置')
      panel.append(summary)
      for(const t of targets){
        const target=t.peerId||t.groupId
        panel.append(prefBlock(t.label||'桌宠好友','静默此会话的游戏通知',d.quietTargets?.includes(target),'target',target))
      }
      section.append(panel)
    }
    const extra=el('details','pref-extra')
    extra.append(el('summary','','其他静默设置'),prefBlock('全屏时静默','',!!p.fullscreen,'fullscreen'),prefBlock('会议静默','会议结束时关闭',!!p.meeting,'meeting'))
    if(d.supportsPresentation)extra.append(prefBlock('系统演示时静默','',!!p.presentation,'presentation'))
    extra.append(prefBlock('静默游戏通知','仅静默气泡，不影响待办和聊天',d.gameMuted,'games'),head('静默时仍可提醒'),prefBlock('好友发来的提醒','',!!p.important,'important'),
      prefBlock('本机定时提醒','',p.local!==false,'local'))
    section.append(extra)
    main.append(section)
  }
  function render(){
    const {data={},friends=[],targets=[]}=latest||{}
    nav.forEach(b=>{
      b.hidden=!(view==='center' && (b.dataset.page==='quick'||b.dataset.page==='prefs') || view==='prefs' && b.dataset.page==='center')
    })
    document.querySelector('#desk-page-title').textContent={quick:'快捷面板',center:'通知中心',prefs:'消息与通知'}[view]
    document.querySelector('#desk-shortcuts').hidden=view!=='quick'
    counter.hidden=!data.unread;counter.textContent=data.unread??''
    main.replaceChildren()
    if(view==='quick')quickView(data,friends)
    if(view==='center')centerView(data)
    if(view==='prefs')prefs(data,targets)
  }
  document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>setPage(b.dataset.page))
  document.querySelectorAll('[data-quick]').forEach(b=>b.onclick=()=>quick(b.dataset.quick))
  document.querySelector('#desk-close').onclick=()=>api.command('dismiss-window')
  document.querySelector('.desk-header').onmousedown=e=>{if(e.button===0&&!e.target.closest('button'))void api.command('drag-window')}
  retry.onclick=()=>void read(true)
  let timer
  function tick(){clearTimeout(timer);timer=setTimeout(()=>{void read(false);tick()},5000)}
  void read(false).then(()=>api.subscribe(()=>void read(false))).then(()=>read(true),()=>read(true));tick()
  window.addEventListener('focus',()=>void read(true))
})()
