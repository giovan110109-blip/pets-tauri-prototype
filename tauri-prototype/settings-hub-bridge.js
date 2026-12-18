(() => {
  const {core:{invoke},event:{listen}}=window.__TAURI__;
  window.hub={command:(action,input)=>invoke('settings_hub',{action,input}),subscribe:fn=>listen('settings-health',fn)};
})();
