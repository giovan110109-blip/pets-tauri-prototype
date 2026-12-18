(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  window.deskPanel={
    command:(action,input)=>invoke('desk_panel',{action,input}),
    subscribe:callback=>listen('desk-center-changed',callback),
    avatar:url=>invoke('chat_avatar',{url}),
  }
})()
