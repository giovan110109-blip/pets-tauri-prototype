(() => {
  const {core:{invoke}}=window.__TAURI__
  window.pet={
    onSocialVisit: callback=>invoke('visitor_control',{action:'current'}).then(callback).catch(console.error),
    notifyFootballBump: () => invoke('visitor_control',{action:'football-bump'}).catch(console.error),
    notifyFootballContact: () => invoke('visitor_control',{action:'football-contact'}).catch(console.error),
    finishSocialVisit: ()=>invoke('visitor_control',{action:'done'}).catch(console.error)
  }
})()
