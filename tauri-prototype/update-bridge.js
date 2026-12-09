(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  let id=0
  window.pet={
    onUpdatePrompt(callback) {
      const render=value=>{
        if (!value || value.id < id) return
        id=value.id
        callback(value.prompt)
      }
      listen('prototype-update-prompt',({payload})=>render(payload))
        .then(()=>invoke('update_reply')).then(render).catch(console.error)
    },
    resolveUpdatePrompt:choice=>invoke('update_reply',{id,choice}).catch(console.error),
    backgroundUpdatePrompt:()=>invoke('update_reply',{id,background:true}).catch(console.error),
    revealUpdateInstaller:()=>invoke('update_reply',{id,revealFile:true}).catch(console.error)
  }
})()
