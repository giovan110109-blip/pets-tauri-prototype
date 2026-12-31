(() => {
  const { core: { invoke }, event:{listen} } = window.__TAURI__
  const cmd = (op, payload = {}) => invoke('chat_request', {op,payload})
  const social = (op,input={}) => invoke("social_request",{op,input})
  const control = action => invoke('chat_window', {action}).catch(console.error)
  const subscribe = (name,callback) => listen(name,({payload}) => callback(payload)).catch(console.error)
  let directoryChanged
  let directoryRefresh
  let directoryRefreshedAt = -Infinity
  const refreshDirectory = () => directoryRefresh ??= cmd('directory').finally(() => {
    directoryRefresh = undefined
    directoryRefreshedAt = performance.now()
  })
  const chatFriends = async (fresh = false) => {
    if (fresh) return refreshDirectory()
    const cached = await cmd('directoryCached')
    if (!cached?.ok) return refreshDirectory()
    if (!directoryRefresh && performance.now() - directoryRefreshedAt >= 20_000) {
      void refreshDirectory().then(result => {
        if (result?.ok) directoryChanged?.()
      }).catch(console.error)
    }
    return cached
  }
  // Persist only drafts and unconfirmed outgoing attempts, never sessions, delivered history or the last user.
  // This namespace is bound to the authenticated native window for its lifetime.
  let workspace, workspaceKey
  const id = /^[0-9a-f]{24}$/
  const conv = /^(?:legacy|pet-group:[0-9a-f]{24}|pet-friends:[0-9a-f]{24}:[0-9a-f]{24}|[0-9a-f]{24}:jingjing)$/
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
  function delivery(item) {
    const draft=item?.item
    if(!draft||typeof item.key!=='string'||item.key.length>4000||!uuid.test(draft.clientId)||
      !(draft.conversationId===undefined||conv.test(draft.conversationId))||
      !['text','reminder'].includes(draft.kind)||item.message?.id!=='local:'+draft.clientId||
      !Number.isFinite(Date.parse(item.message?.createdAt)))return
    if(draft.text!==undefined&&(typeof draft.text!=='string'||draft.text.length>500))return
    return item
  }
  const tab = view => ['directory','contacts','groups'].includes(view)
  const save = () => { if(workspaceKey) try {localStorage.setItem(workspaceKey,JSON.stringify(workspace))} catch {} }
  const updateEntry = (group,key,val) => {
    if (!workspace || !conv.test(key)) return
    const entries=workspace[group]
    delete entries[key]
    if(val!==undefined) entries[key]=val
    while(Object.keys(entries).length>48) delete entries[Object.keys(entries)[0]]
    save()
  }
  let ownerReady
  const bindOwner = () => ownerReady ??= cmd('workspaceOwner').then(result=>{
    if(!result?.ok || !id.test(result.owner)) return
    workspaceKey='pet.chat.workspace.v1:'+result.owner
    let stored
    try {stored=JSON.parse(localStorage.getItem(workspaceKey))} catch {}
    workspace={view:'directory',search:{},drafts:{},positions:{},deliveries:{},pins:{},friendMeta:{},quotes:{}}
    if(!stored || typeof stored !== 'object') return
    if(tab(stored.view)||conv.test(stored.view)) workspace.view=stored.view
    for(const t of ['directory','groups','contacts']) if(typeof stored.search?.[t]==='string') workspace.search[t]=stored.search[t].slice(0,160)
    for(const [k,v] of Object.entries(stored.drafts??{}).slice(-48)) if(conv.test(k)&&typeof v==='string') workspace.drafts[k]=v.slice(0,2000)
    for(const [k,v] of Object.entries(stored.pins??{}).slice(-48)) if(conv.test(k)&&Number.isFinite(v)) workspace.pins[k]=v
    for(const [k,v] of Object.entries(stored.quotes??{}).slice(-48)) if(conv.test(k)&&id.test(v)) workspace.quotes[k]=v
    for(const [k,v] of Object.entries(stored.friendMeta??{}).slice(-96)) if(id.test(k)&&v&&typeof v==='object')
      workspace.friendMeta[k]={note:String(v.note||'').slice(0,32),group:String(v.group||'').slice(0,24),follow:v.follow===true}
    for(const v of Object.values(stored.deliveries??{}).slice(-48)){const item=delivery(v);if(item)workspace.deliveries[item.item.clientId]=item}
    for(const [k,v] of Object.entries(stored.positions??{}).slice(-48)) if(conv.test(k)&&id.test(v?.id)&&Number.isFinite(v?.offset)) workspace.positions[k]=v
  }).catch(()=>{})
  window.pet = {
    closeChat: () => control('close'),
    rememberChatSize: () => control('remember-size'),
    chatLayout: wide => invoke('chat_window',{action:wide?'wide':'compact'}),
    openMyActions: () => control('actions'),
    replayHeartRain: () => control('replay-heart-rain'),
    replayKnock: () => control('replay-knock'),
    rememberChatView(view) {if(workspace && (tab(view)||conv.test(view)) && workspace.view!==view) {workspace.view=view; save()}},
    chatPin(key) {return workspace?.pins[key]||0},
    pinChat(key,pinned) {updateEntry('pins',key,pinned?Date.now():undefined)},
    chatQuote(key) {return workspace?.quotes[key]},
    quoteChat(key,message) {updateEntry('quotes',key,id.test(message)?message:undefined)},
    friendMeta(id) {return workspace?.friendMeta[id]??{}},
    saveFriendMeta(key,value) {
      if(!workspace||!id.test(key))return
      workspace.friendMeta[key]={note:String(value.note||'').trim().slice(0,32),
        group:String(value.group||'').trim().slice(0,24),follow:value.follow===true}
      while(Object.keys(workspace.friendMeta).length>96)delete workspace.friendMeta[Object.keys(workspace.friendMeta)[0]]
      save()
    },
    chatDraft(key) {return conv.test(key) ? workspace?.drafts[key] : undefined},
    rememberChatDraft(key,text) {updateEntry('drafts',key,text?text.slice(0,2000):undefined)},
    chatSearch(key) {return tab(key)?workspace?.search[key]:undefined},
    rememberChatSearch(key,text) {if(workspace&&tab(key)){workspace.search[key]=text.slice(0,160);save()}},
    chatPosition(key) {return conv.test(key)?workspace?.positions[key]:undefined},
    rememberChatPosition(key,anchor) {
      if(!workspace || !conv.test(key)) return
      if (!anchor && !workspace.positions[key]) return
      if(!anchor || (id.test(anchor.id) && Number.isFinite(anchor.offset))) updateEntry('positions',key,anchor)
    },
    chatFriends,
    chatHistory: (before,conversationId) => cmd('history',{before,conversationId}),
    cachedChatHistory: conversationId => cmd('historyCached',{conversationId}),
    sendChat: draft => cmd('send',draft),
    chatMessageSearch:(q,conversationId)=>cmd('messageSearch',{q,conversationId}),
    chatMessageAround:(id,conversationId)=>cmd('messageAround',{id,conversationId}),
    recallChatMessage:(id,conversationId)=>cmd('messageRecall',{id,conversationId}),
    chatSendStatus: draft => cmd('sendStatus',{clientId:draft.clientId,conversationId:draft.conversationId}),
    savedChatDeliveries: () => Object.values(workspace?.deliveries??{}),
    saveChatDelivery(id,item) {
      if(!workspace || !uuid.test(id))return
      if(!item)delete workspace.deliveries[id]
      else if(delivery(item)?.item.clientId===id)workspace.deliveries[id]=item
      while(Object.keys(workspace.deliveries).length>48)delete workspace.deliveries[Object.keys(workspace.deliveries)[0]]
      save()
    },
    readVisibleChat: (readIds,conversationId) => cmd('read',{readIds,conversationId}),
    readChat: (id,conversationId,seq) => cmd('read',{id,conversationId,seq}),
    readingChat: conversationId => cmd('reading',{conversationId}),
    confirmChatReminder: (id,conversationId) => cmd('confirm',{id,conversationId}),
    chatRoleReminders: conversationId => cmd('roleReminders',{conversationId}),
    chatFriendLookup: code => cmd('friendLookup',{code}),
    chatFriendRequest: code => cmd('friendRequest',{code}),
    chatFriendRespond: (id,action) => cmd('friendRespond',{id,action}),
    chatFriendChange: (id,action) => cmd('friendChange',{id,action}),
    chatFriendMute:(id,mute)=>cmd('friendMute',{id,mute}),
    chatContactProfile: (userId,conversationId) => cmd('contactProfile',{userId,conversationId}),
    chatGroupFriendRequest: (peerId,conversationId) => cmd('groupFriendRequest',{peerId,conversationId}),
    createChatGroup: (name,memberIds) => cmd('groupCreate',{name,memberIds}),
    addChatGroupMembers: (conversationId,memberIds) => cmd('groupAdd',{conversationId,memberIds}),
    leaveChatGroup: conversationId => cmd('groupLeave',{conversationId}),
    respondChatGroupInvitation: (id,action) => cmd('groupInviteRespond',{id,action}),
    chatAvatar: url => invoke('chat_avatar',{url}),
    chatPresence: async (userIds,conversationId) => {
      const response=await cmd('presence',{userIds,conversationId})
      return response?.ok?response.data:undefined
    },
    chatQuickReminders: () => invoke('quick_reminders'),
    saveChatQuickReminders: items => invoke('save_quick_reminders',{items}),
    onChatMode(callback) {
      let delivered = false, rev = 0
      const route = async raw => {
        const serial=++rev
        await bindOwner()
        if(serial!==rev) return
        if(raw==='resume' || !raw) { let resume=true; try{resume=localStorage.getItem('pet.settings.resume:'+workspaceKey)!=='off'}catch{} callback(resume && workspace?.view || 'directory') }
        else if(raw.startsWith('unread/')){
          const target=raw.slice(7)
          if(conv.test(target)) callback(target,{firstUnread:true})
        } else if(raw.startsWith('compose/')){
          const target=raw.slice(8)
          if(conv.test(target)) callback(target,undefined,'compose')
        } else if(raw.startsWith('friend/')||raw.startsWith('group/')){
          const [kind,request]=raw.split('/')
          if(id.test(request)) callback(kind==='friend'?'contacts':'groups',{request})
        } else if(raw.startsWith('message/')){
          const [,target,message]=raw.split('/')
          if(conv.test(target)&&id.test(message)) callback(target,{id:message,offset:0,explicit:true})
        } else if(raw.startsWith('visit/')||raw.startsWith('photo/')){
          const [op,target]=raw.split('/')
          if(conv.test(target)) callback(target,undefined,op==='photo'?'invite':'visit')
        } else callback(raw)
      }
      subscribe('prototype-chat-mode',view => { delivered = true; void route(view) }).then(() => invoke('initial_chat_mode')).then(view => {
        if (!delivered) void route(view)
      })
    },
    onChatConversations: callback => subscribe('prototype-chat-conversations',([items,requests]) => callback(items,requests)),
    plugin: async (op,args) => {
      const reply = await invoke('game_plugin_request',{op,args})
      if(!reply?.ok)throw Object.assign(new Error(reply?.message || '扩展游戏暂不可用'),{status:reply?.status})
      return reply.data
    },
    openGames: target => invoke('game_room',{action:'open',target}),
    gameRequest: (path,body) => invoke('pet_game_request',{path,body}),
    onDrawProgress: callback => subscribe('prototype-draw-progress',callback),
    onGameNotices(callback) {
      let delivered=false
      return subscribe('prototype-game-notices',data => { delivered=true; callback(data) }).then(() => invoke('pet_game_notices')).then(data => {
        if (!delivered) callback(data)
      }).catch(console.error)
    },
    socialAlbum: (conversationId,filter,before) => social('album',{conversationId,filter,before}),
    socialAlbumCount: conversationId => social('albumCount',{conversationId}),
    socialFavorite: (conversationId,id,enabled) => social('favorite',{conversationId,id,enabled}),
    socialBatchBegin: (conversationId,ids) => social('batchBegin',{conversationId,ids}),
    socialBatchWrite: (conversationId,batch,id,content) => social('batchWrite',{conversationId,batch,id,content}),
    footballQuick: enabled=>social('footballQuick',{enabled}),
    socialCapabilities: () => social('capabilities'),
    socialList: (conversationId,before) => social('list',{conversationId,before}),
    socialRecord: (conversationId,id) => social('record',{conversationId,id}),
    socialVisitInfo: () => social('visitInfo'),
    socialVisit: (conversationId,clientId) => social('visit',{conversationId,clientId}),
    socialPhotoPreview: pose => social('preview',{pose}),
    socialPhotoInvite: (conversationId,clientId,pose,previewId,frame) => social('invite',{conversationId,clientId,pose,previewId,frame}),
    socialPhotoRespond: (conversationId,id,action,pose,previewId,frame) => social('respond',{conversationId,id,action,pose,previewId,frame}),
    socialPlayVisit: (conversationId,id) => social('replay',{conversationId,id}),
    socialSavePhoto: (conversationId,id,content) => social('save',{conversationId,id,content}),
    onSocialChanged: callback => subscribe('prototype-social-changed',callback),
    onChatSyncReset: callback => subscribe('prototype-chat-reset',callback),
    onChatDirectoryChanged(callback) {
      directoryChanged = callback
      return subscribe('prototype-chat-directory', () => {
        directoryRefreshedAt = -Infinity
        callback()
      })
    },
    onChatConfirmations: callback => subscribe('prototype-chat-confirmations',callback),
    onChatMessages: callback => subscribe('prototype-chat-messages',callback),
  }
})()
