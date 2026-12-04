(() => {
  const {core:{invoke}}=window.__TAURI__
  window.pet={
    closePersonalReminders:()=>invoke('timers_control',{action:'close'}),
    listPersonalReminders:()=>invoke('timers_control',{action:'list'}),
    savePersonalReminders:rules=>invoke('timers_control',{action:'save',rules})
  }
})()
