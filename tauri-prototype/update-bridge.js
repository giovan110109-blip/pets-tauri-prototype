(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  let id=0
  window.pet={
    onUpdatePrompt(callback) {
      const render=value=>{
        if (!value || value.id < id) return
        id=value.id
        callback(value.prompt,value.id)
      }
      listen('prototype-update-prompt',({payload})=>render(payload))
        .then(()=>invoke('update_reply')).then(render).catch(console.error)
    },
    resolveUpdatePrompt:choice=>invoke('update_reply',{id,choice}),
    backgroundUpdatePrompt:()=>invoke('update_reply',{id,background:true}),
    revealUpdateInstaller:()=>invoke('update_reply',{id,revealFile:true})
  }
})()
