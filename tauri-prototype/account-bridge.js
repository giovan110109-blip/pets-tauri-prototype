(() => {
  const { invoke } = window.__TAURI__.core
  const control = action => invoke('account_window', { action })
  const MB = 1024 * 1024
  let registrationImage
  let selectionEpoch = 0
  function pick(max) {
    return new Promise(resolve => {
      const field = document.createElement('input')
      field.type = 'file'
      field.accept = '.png,.jpg,.jpeg,.webp'
      field.hidden = true
      const finish = result => { field.remove(); resolve(result) }
      field.oncancel = () => finish({ ok: false, canceled: true })
      field.onchange = () => {
        const file = field.files?.[0]
        if (!file) { finish({ ok: false, canceled: true }); return }
        const mime = /\.png$/i.test(file.name) ? 'image/png' : /\.jpe?g$/i.test(file.name) ? 'image/jpeg' :
          /\.webp$/i.test(file.name) ? 'image/webp' : undefined
        const failure = { ok: false, message: '请选择不超过 ' + max / MB + ' MB 的 PNG、JPG 或 WebP 图片。' }
        if (!mime || file.size < 12 || file.size > max) { finish(failure); return }
        const reader = new FileReader()
        reader.onerror = () => finish(failure)
        reader.onload = () => {
          const payload = typeof reader.result === 'string' ? reader.result.split(',')[1] : ''
          if (!payload) { finish(failure); return }
          finish({ ok: true, name: file.name, preview: 'data:' + mime + ';base64,' + payload,
            avatar: { mime, base64: payload } })
        }
        reader.readAsDataURL(file)
      }
      document.body.append(field)
      field.click()
    })
  }
  if (location.pathname.endsWith('/account.html')) {
    window.pet = {
      login: (username, password) => invoke('account_login', { username, password }),
      async register(username, nickname, password) {
        if (!registrationImage) return { ok: false, message: '请先选择头像。' }
        const result = await invoke('account_register', { username, nickname, password, avatar: registrationImage })
        if (result?.ok) registrationImage = undefined
        return result
      },
      setAccountMode: mode => void control(mode).catch(console.error),
      async pickRegistrationAvatar() {
        const epoch = ++selectionEpoch
        const result = await pick(MB)
        if (epoch !== selectionEpoch) return { ok: false, canceled: true }
        if (!result.ok) return result
        registrationImage = result.avatar
        const { ok, name, preview } = result
        return { ok, name, preview }
      },
      clearRegistrationAvatar() { selectionEpoch++; registrationImage = undefined },
      closeAccount: () => control('close'),
    }
  } else {
    window.petProfile = {
      get: () => invoke('profile_get'),
      close: () => control('close'),
      nickname: value => invoke('profile_update', { field: 'nickname', value }),
      bio: value => invoke('profile_update', { field: 'bio', value }),
      password: (oldPassword, value) => invoke('profile_update', { field: 'password', oldPassword, value }),
      async avatar() {
        const result = await pick(3 * MB)
        return result.ok ? invoke('profile_update', { field: 'avatar', avatar: result.avatar }) : result
      },
    }
  }
  const header = document.querySelector('[data-drag], header')
  header?.addEventListener('pointerdown', event => {
    if (event.button === 0 && !event.target.closest('button, input, a, textarea')) void control('drag').catch(console.error)
  })
})()
