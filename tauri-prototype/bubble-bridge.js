(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  let key
  const request=(action,height)=>invoke('bubble_control',{action,key,height}).catch(console.error)
  window.pet={
    onReminder(callback) {
      const render = value => {
        if (!value || (key !== undefined && key >= value.key)) return
        key=value.key
        const now=new Date()
        const time=[now.getHours(),now.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
        callback({title:value.title,body:value.body,time:value.time || time,kind:value.kind},value.confirmId)
      }
      listen('prototype-reminder',({payload})=>render(payload))
        .then(()=>request('current')).then(render).catch(console.error)
    },
    confirmBubble:id=>invoke('bubble_confirm',{key,id}),
    resizeBubble:height=>request('resize',height),
    dismiss:()=>request('dismiss')
  }
})()
