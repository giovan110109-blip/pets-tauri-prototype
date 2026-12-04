(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  let id
  window.pet={
    onUpdatePrompt:callback=>invoke('mcp_confirm').then(value=>{
      if (value) {id=value.id;callback(value)}
    }).catch(console.error),
    resolveUpdatePrompt:approved=>invoke('mcp_confirm',{id,approved}).catch(console.error),
    onDesktopToast(callback) {
      let latest=0
      const apply=toast=>{
        if (!toast || toast.id <= latest) return
        latest=toast.id
        callback(toast.message,toast.variant)
      }
      listen('prototype-desktop-toast',event=>apply(event.payload))
        .then(()=>invoke('desktop_toast')).then(apply).catch(console.error)
    }
  }
})()
