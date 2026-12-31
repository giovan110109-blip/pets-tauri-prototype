(() => {
  const { core: { invoke }, event: { listen } } = window.__TAURI__
  const reads = new Map()
  async function request(path, body) {
    const result = await invoke('pet_game_request', { path, body })
    if (!result?.ok) throw Object.assign(new Error(result?.message || '暂时无法读取游戏'), { status: result?.status })
    return result.data
  }
  window.gameRoom = {
    plugin: async (op,args) => {
      const reply = await invoke('game_plugin_request',{op,args})
      if(!reply?.ok)throw Object.assign(new Error(reply?.message || '扩展游戏暂不可用'),{status:reply?.status})
      return reply.data
    },
    control: (action, target) => invoke('game_room', { action, target }),
    request(path, body) {
      // Only merge concurrent reads. An action is never merged or retried.
      if (body != null) {
        reads.clear()
        return request(path,body).finally(()=>reads.clear())
      }
      const existing=reads.get(path)
      if (existing) return existing
      const task=request(path,body).finally(()=>{if(reads.get(path)===task)reads.delete(path)})
      reads.set(path,task)
      return task
    },
    async subscribe(route, notices, muted) {
      let updated=false,disposed=false
      const off=[]
      const cleanup=()=>{
        if(disposed)return
        disposed=true;reads.clear()
        for(const stop of off.splice(0)) stop()
      }
      try {
        off.push(await listen('game-route', ()=>{if(!disposed){reads.clear();return route()}}))
        off.push(await listen('prototype-game-notices', ({ payload }) => { if(!disposed){updated=true;notices(payload)} }))
        if(muted)off.push(await listen('game-muted',({payload})=>{if(!disposed)muted(payload)}))
        await route()
        const initial=await invoke('pet_game_notices')
        if(!updated&&!disposed)notices(initial)
        return cleanup
      } catch(error){cleanup();throw error}
    },
  }
})()
