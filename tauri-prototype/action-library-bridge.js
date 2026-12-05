(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  window.petActions = {
    close: () => invoke('close_actions'),
    listRoles: () => invoke('actions_roles'),
    role: id => invoke('actions_role', {id}),
    motionAsset: (roleId,motion) => invoke('actions_motion_asset',{roleId,motion}),
    list: roleId => invoke('actions_list',{roleId}),
    load: (roleId,id) => invoke('actions_load',{roleId,id}),
    downloadReference: id => invoke('download_role_reference',{source:'local',id}),
    downloadSkill: () => invoke('download_action_skill'),
    listPublic: before => invoke('actions_public',{before}),
    installPublic: id => invoke('install_action',{id}),
    clearPublicCache: (id,bytes) => invoke('clear_action',{id,bytes}),
    tryOut: (roleId,id) => invoke('try_action',{roleId,id}),
    onLocalChanged: callback => listen('prototype-actions-changed', ({payload}) => callback(payload)).catch(console.error),
    assembly: id => invoke('action_assembly',{id}),
    musicSetting: id => invoke('action_music_setting',{id}),
    saveMusicAction: (id,actionId,enabled) => invoke('save_music_action',{id,actionId,enabled}),
    saveLocalAssembly: (id,actionId,forTimer) => invoke('save_local_assembly',{id,actionId,forTimer}),
    saveFriendSettings: (id,items,revision) => invoke('save_friend_settings',{id,items,revision}),
    reminderActionNames: (id,ids) => invoke('reminder_action_names',{id,ids}),
    pick: roleId => invoke('stage_action',{roleId}),
    save: (roleId,draftId,name,frameMs) => invoke('save_action',{roleId,draftId,name,frameMs}),
    publishLocalAction: (roleId,id) => invoke('publish_local_action',{roleId,id}),
    setActionVisibility: (roleId,id,hidden) => invoke('set_action_visibility',{roleId,id,hidden}),
  }
})()
