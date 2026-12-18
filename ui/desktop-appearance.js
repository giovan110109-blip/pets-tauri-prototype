// Resize within the native window so pointer coordinates, dragging and popups
// still use the actual window geometry rather than a visually enlarged canvas.
;(() => {
  const tauri = window.__TAURI__
  if (!tauri) return
  const invoke = tauri.core.invoke
  // Let the platform cancel an IME composition; turn off only the dialog's Escape action.
  const imeEscape=new WeakSet()
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape')return
    const modal=event.composedPath().find(node=>node.localName==='dialog')
    if(!modal)return
    if(event.isComposing||event.keyCode===229){
      imeEscape.add(modal)
      setTimeout(()=>imeEscape.delete(modal),0)
    }else if(event.repeat)event.preventDefault()
  },true)
  document.addEventListener('cancel',event=>{if(imeEscape.has(event.target))event.preventDefault()},true)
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
  const cornerLabels={nw:'左上',ne:'右上',sw:'左下',se:'右下'}
  function addGrips(container, label) {
    if (container.querySelector(':scope > [data-desktop-resize]')) return
    for (const [corner,cn] of Object.entries(cornerLabels)) {
      const handle=document.createElement('button')
      handle.type='button'
      handle.dataset.desktopResize=corner
      handle.setAttribute('aria-label',cn+'角调整'+label+'大小')
      container.append(handle)
    }
  }
  async function attachDialog(node) {
    if (node.matches('dialog')) {
      addGrips(node,'弹窗')
    } else {
      await customElements.whenDefined('wa-dialog')
      await node.updateComplete
      const shadow=node.shadowRoot
      const dialog=shadow?.querySelector('dialog')
      if (!dialog) return
      const heading=dialog.querySelector('[part~="header"]')
      if (heading) heading.dataset.popupDrag=''
      if (!shadow.querySelector('link[data-popup-resize-style]')) {
        const style=document.createElement('link')
        style.rel='stylesheet'
        style.href=new URL('desktop-popup-resize.css',document.baseURI).href
        style.dataset.popupResizeStyle=''
        shadow.append(style)
      }
      addGrips(dialog,'弹窗')
    }
  }
  if (!pet) {
    invoke('desktop_popup_resize_info').then(info=>{
      if (info?.[0]!==true) return
      document.body.dataset.popupDragEnabled=''
      const hasNativeCaption=document.documentElement?.hasAttribute('data-native-window-titlebar')
      document.querySelectorAll('[data-window-titlebar]').forEach(heading=>{
        if(hasNativeCaption&&heading.hasAttribute('data-window-controls'))return
        heading.dataset.popupDrag=''
      })
      const controls='button, a, input, textarea, select, label, [contenteditable], [role="button"], wa-button'
      document.addEventListener('pointerdown',event=>{
        if (!event.isPrimary || event.button!==0 || event.defaultPrevented) return
        const path=event.composedPath()
        const heading=path.find(node=>node.matches?.('[data-popup-drag]'))
        if (!heading || path.slice(0,path.indexOf(heading)).some(node=>node.matches?.(controls))) return
        event.preventDefault()
        invoke('desktop_drag_popup').catch(console.error)
      })
      if (info[1]===true) document.body.dataset.popupManualSize=''
      addGrips(document.body,'窗口')
      const selector='dialog,wa-dialog'
      const visit=node=>{
        if (node.nodeType!==1) return
        if (node.matches(selector)) void attachDialog(node)
        node.querySelectorAll(selector).forEach(dialog=>void attachDialog(dialog))
      }
      visit(document.body)
      const observer=new MutationObserver(reports=>{
        for (const r of reports) {
          if (r.type==='attributes') {
            if (r.target.matches(selector)) void attachDialog(r.target)
          } else r.addedNodes.forEach(visit)
        }
      })
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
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
  function send(width, height, saveSize, corner) {
    if (!pet) document.body.dataset.popupManualSize=''
    desired={width,height,saveSize,corner}
    flush()
  }
  const validCorner = corner => ['nw','ne','sw','se'].includes(corner)
  const signs = corner => [corner.endsWith('w')?-1:1,corner.startsWith('n')?-1:1]
  function size(gesture,event) {
    const [sx,sy] = signs(gesture.corner)
    const x=(event.screenX-gesture.x)*sx, y=(event.screenY-gesture.y)*sy
    if (!pet) return [gesture.w+x,gesture.h+y]
    const ratio=216/176
    return [gesture.w + (x+y*ratio)/(1+ratio*ratio),gesture.h]
  }
  const findGrip = event => event.composedPath().find(node=>node.matches?.('[data-desktop-resize]'))
  document.addEventListener('pointerdown',event=>{
    const handle=findGrip(event)
    const corner=handle?.dataset?.desktopResize
    if (!validCorner(corner) || event.button!==0 || active) return
    event.preventDefault()
    const dialog=handle.closest('dialog')
    const box=dialog?.getBoundingClientRect()
    active={ handle,corner,dialog,box,id:event.pointerId,x:event.screenX,y:event.screenY,w:innerWidth,h:innerHeight,last:[innerWidth,innerHeight] }
    handle.setPointerCapture(event.pointerId)
  })
  function sizeDialog(dialog, width, height) {
    dialog.dataset.interactionResized=''
    dialog.style.setProperty('--interaction-resize-width', Math.max(270,width)+'px')
    dialog.style.setProperty('--interaction-resize-height', Math.max(180,height)+'px')
  }
  function dragSize(gesture, dimensions, save) {
    const [width,height]=dimensions
    if (gesture.dialog) sizeDialog(gesture.dialog,gesture.box.width+width-gesture.w,gesture.box.height+height-gesture.h)
    send(width,height,save,gesture.corner)
  }
  window.addEventListener('pointermove', event=>{
    if (!active || event.pointerId!==active.id) return
    active.last=size(active,event)
    dragSize(active,active.last,false)
  })
  function finish(event, final) {
    if (!active || event.pointerId!==active.id) return
    const gesture=active
    active=undefined
    dragSize(gesture,final ? size(gesture,event) : gesture.last,true)
  }
  window.addEventListener('pointerup',e=>finish(e,true))
  window.addEventListener('pointercancel',e=>finish(e,false))
  window.addEventListener('lostpointercapture',e=>finish(e,false))
  document.addEventListener('keydown',event=>{
    const handle=findGrip(event)
    if (!handle) return
    const step={ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,-12],ArrowDown:[0,12]}[event.key]
    if (!step) return
    event.preventDefault()
    const corner=handle.dataset.desktopResize
    if (!validCorner(corner)) return
    const [sx,sy]=signs(corner)
    const dx=step[0]*sx,dy=step[1]*sy
    if (pet) send(innerWidth+(dx||dy),innerHeight,true,corner)
    else {
      const dialog=handle.closest('dialog')
      if (dialog) {
        const rect=dialog.getBoundingClientRect()
        sizeDialog(dialog,rect.width+dx,rect.height+dy)
      }
      send(innerWidth+dx,innerHeight+dy,true,corner)
    }
  })
})()
