/* Giovan Mini Game SDK v1 | bundled static browser client */
(() => {
  'use strict'
  const channel = 'giovan.game.v1'
  const listeners = new Set(), pending = new Map()
  let port = null, room = null, closed = false, timer, begin, fail, serial = 0
  const initial = new Promise((resolve, reject) => { begin = resolve; fail = reject })
  initial.catch(() => {})
  function change(next) {
    if (!next || !Number.isSafeInteger(next.revision) || next.revision < (room?.revision ?? -1)) return
    room = next
    for (const listener of [...listeners]) listener(structuredClone(room))
  }
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    window.removeEventListener('message', connect)
    port?.close()
    fail(new Error('游戏连接已关闭'))
    for (const req of pending.values()) { clearTimeout(req.timer); req.reject(new Error('游戏连接已关闭')) }
    pending.clear(); listeners.clear()
  }
  function connect(event) {
    if (closed || port || event.source !== window.parent || event.data?.channel !== channel ||
        event.data.type !== 'connect' || event.ports.length !== 1 || !Number.isSafeInteger(event.data.room?.revision)) return
    clearTimeout(timer)
    window.removeEventListener('message', connect)
    port = event.ports[0]
    port.onmessage = ({data}) => {
      if (closed || !data) return
      if (data.type === 'state') { change(data.room); return }
      if (data.type !== 'reply' || !pending.has(data.id)) return
      const req = pending.get(data.id); pending.delete(data.id); clearTimeout(req.timer)
      if (data.room) change(data.room)
      if (data.ok === true) req.resolve(structuredClone(room))
      else req.reject(new Error(String(data.message || '未能落子，请核对棋盘。')))
    }
    port.onmessageerror = close
    change(event.data.room)
    begin(structuredClone(room))
  }
  window.addEventListener('message', connect)
  window.addEventListener('pagehide', close, {once:true})
  window.GiovanGame = Object.freeze({
    async ready() { if (closed) throw new Error('游戏连接已关闭'); await initial; return structuredClone(room) },
    onState(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async submitAction(action) {
      await initial
      if (closed || !port) throw new Error('游戏连接已关闭')
      const id = String(++serial)
      return new Promise((resolve,reject) => {
        const deadline = setTimeout(() => { pending.delete(id); reject(new Error('响应超时，请重新进入对局确认棋盘。')) }, 12000)
        pending.set(id,{resolve,reject,timer:deadline})
        try { port.postMessage({type:'action',id,action}) }
        catch (err) { clearTimeout(deadline); pending.delete(id); reject(err) }
      })
    },
    exit() { if (port && !closed) port.postMessage({type:'exit'}); close() }
  })
  timer = setTimeout(() => { fail(new Error('请从聊天邀请或本地双人预览打开。')); close() }, 8000)
  if (window.parent !== window) window.parent.postMessage({channel,type:'ready'}, '*')
})()
