(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__
  const action=(action,enabled)=>invoke('mcp_control',{action,enabled})
  window.petMcp={
    onState:callback=>listen('prototype-mcp-state',({payload})=>callback(payload)).catch(console.error),
    get:()=>action('get'),
    set:enabled=>action('set',enabled),
    connect:()=>action('connect'),
    copy:async()=>navigator.clipboard.writeText(await action('command')),
    close:()=>action('close')
  }
})()
