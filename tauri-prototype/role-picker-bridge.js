(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  const control = action => invoke('role_picker_window', { action })
  let confirm, dismiss, pending
  window.pet = {
    listRoles: () => invoke('list_roles'),
    previewRole: id => invoke('preview_role', { id }),
    selectRole: id => invoke('select_role', { id }),
    closeRolePicker: () => control('close'),
    onCurrentRoleChanged: callback => listen('prototype-role-changed', callback).catch(console.error),
    publicRoleThumbnail: id => invoke('public_role_thumbnail', { id }),
    listPublicRoles: before => invoke('public_roles', { before }),
    installPublicRole: id => invoke('install_public_role', { id }),
    removeLocalRole: id => invoke('remove_cached_role', { id }),
    async importRole() {
      if (!confirm || pending) return
      const prompt = await invoke('stage_role_import')
      if (!prompt) return
      return new Promise((resolve,reject) => {
        const timeout = setTimeout(() => {
          dismiss?.(prompt.id)
          window.pet.answerRolePublicConfirmation(prompt.id,false)
        }, 120_000)
        pending = { id:prompt.id, resolve,reject,timeout }
        Promise.resolve(confirm(prompt)).catch(() => {
          window.pet.answerRolePublicConfirmation(prompt.id,false)
        })
      })
    },
    onRolePublicConfirmation(callback, onDismiss) { confirm = callback; dismiss = onDismiss },
    answerRolePublicConfirmation(id,approved) {
      if (pending?.id !== id) return
      const {resolve,reject,timeout} = pending
      pending = undefined
      clearTimeout(timeout)
      invoke('confirm_role_import',{id,approved:approved === true}).then(resolve,reject)
    },
    onRoleImportProgress: callback => listen('prototype-role-import-progress',event => callback(event.payload)).catch(console.error),
    downloadRoleSkill: () => invoke('download_role_skill'),
    downloadRoleReference: (source,id) => invoke('download_role_reference', { source,id }), openActions: id => invoke('open_role_actions', { id }),
  }
  const heading = document.querySelector('header')
  heading?.addEventListener('pointerdown', event => {
    if (event.button === 0 && !event.target.closest('button, input, a, textarea')) void control('drag').catch(console.error)
  })
})()
