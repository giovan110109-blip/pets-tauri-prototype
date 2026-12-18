(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  window.gameRoom = {
    control: (action, target) => invoke('game_room', { action, target }),
    async request(path, body) {
      const result = await invoke('pet_game_request', { path, body })
      if (!result?.ok) throw Object.assign(new Error(result?.message || '暂时无法读取游戏'), { status: result?.status })
      return result.data
    },
    async subscribe(route, notices) {
      let updated = false
      await listen('game-route', route)
      await listen('prototype-game-notices', ({ payload }) => { updated = true; notices(payload) })
      await route()
      const initial = await invoke('pet_game_notices')
      if (!updated) notices(initial)
    },
  }
})()
