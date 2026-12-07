// Resize within the native window so pointer coordinates, dragging and popups
// still use the actual window geometry rather than a visually enlarged canvas.
;(() => {
  const tauri = window.__TAURI__
  if (!tauri) return
  const invoke = tauri.core.invoke
  const pet = document.querySelector('.pet-scaled')
  if (pet) {
    const scale = () => pet.style.setProperty('--pet-scale', String(Math.min(innerWidth / 176, innerHeight / 216)))
    scale()
    window.addEventListener('resize', scale)
    const toolbar = pet.querySelector('.pet-actions')
    let changed = false
    tauri.event.listen('prototype-controls-visible', ({payload}) => {
      changed = true
      if (typeof payload === 'boolean') toolbar.hidden = !payload
    }).then(() => invoke('desktop_controls_visible')).then(visible => {
      if (!changed && typeof visible === 'boolean') toolbar.hidden = !visible
    }).catch(console.error)
  }
  let active, desired, writing = false
  function flush() {
    if (writing || !desired) return
    writing = true
    const next = desired
    desired = undefined
    invoke('desktop_resize',next).catch(console.error).finally(() => { writing = false; flush() })
  }
  function send(width, height, saveSize) {
    desired={width,height,saveSize}
    flush()
  }
  function size(gesture,event) {
    const x=event.screenX-gesture.x, y=event.screenY-gesture.y
    if (!pet) return [gesture.w+x,gesture.h+y]
    const ratio=216/176
    return [gesture.w + (x+y*ratio)/(1+ratio*ratio),gesture.h]
  }
  document.addEventListener('pointerdown',event=>{
    const handle=event.target.closest?.('[data-desktop-resize]')
    if (!handle || event.button!==0 || active) return
    event.preventDefault()
    active={ handle, id:event.pointerId,x:event.screenX,y:event.screenY,w:innerWidth,h:innerHeight,last:[innerWidth,innerHeight] }
    handle.setPointerCapture(event.pointerId)
  })
  window.addEventListener('pointermove', event=>{
    if (!active || event.pointerId!==active.id) return
    active.last=size(active,event)
    send(...active.last,false)
  })
  function finish(event, final) {
    if (!active || event.pointerId!==active.id) return
    const gesture=active
    active=undefined
    send(...(final ? size(gesture,event) : gesture.last),true)
  }
  window.addEventListener('pointerup',e=>finish(e,true))
  window.addEventListener('pointercancel',e=>finish(e,false))
  window.addEventListener('lostpointercapture',e=>finish(e,false))
  document.addEventListener('keydown',event=>{
    if (!event.target.matches?.('[data-desktop-resize]')) return
    const step={ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,-12],ArrowDown:[0,12]}[event.key]
    if (!step) return
    event.preventDefault()
    if (pet) send(innerWidth+(step[0]||step[1]),innerHeight,true)
    else send(innerWidth+step[0],innerHeight+step[1],true)
  })
})()
