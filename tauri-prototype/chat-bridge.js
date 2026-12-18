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
  window.pet = {
    closeChat: () => control('close'),
    openMyActions: () => control('actions'),
    replayHeartRain: () => control('replay-heart-rain'),
    replayKnock: () => control('replay-knock'),
    rememberChatView() {}, // The main entry continues to open the recent-chat directory.
    chatFriends,
    chatHistory: (before,conversationId) => cmd('history',{before,conversationId}),
    cachedChatHistory: conversationId => cmd('historyCached',{conversationId}),
    sendChat: draft => cmd('send',draft),
    readChat: (id,conversationId) => cmd('read',{id,conversationId}),
    confirmChatReminder: (id,conversationId) => cmd('confirm',{id,conversationId}),
    chatRoleReminders: conversationId => cmd('roleReminders',{conversationId}),
    chatFriendLookup: code => cmd('friendLookup',{code}),
    chatFriendRequest: code => cmd('friendRequest',{code}),
    chatFriendRespond: (id,action) => cmd('friendRespond',{id,action}),
    chatFriendChange: (id,action) => cmd('friendChange',{id,action}),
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
      let delivered = false
      subscribe('prototype-chat-mode',view => { delivered = true; callback(view) }).then(() => invoke('initial_chat_mode')).then(view => {
        if (!delivered) callback(view || 'directory')
      })
    },
    onChatConversations: callback => subscribe('prototype-chat-conversations',([items,requests]) => callback(items,requests)),
    openGames: target => invoke('game_room',{action:'open',target}),
    gameRequest: (path,body) => invoke('pet_game_request',{path,body}),
    onDrawProgress: callback => subscribe('prototype-draw-progress',callback),
    onGameNotices(callback) {
      let delivered=false
      return subscribe('prototype-game-notices',data => { delivered=true; callback(data) }).then(() => invoke('pet_game_notices')).then(data => {
        if (!delivered) callback(data)
      }).catch(console.error)
    },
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
