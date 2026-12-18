// Shared controls for the top-level frameless business windows; nested dialogs keep their own close.
;(() => {
  if(window.__PET_NATIVE_TITLEBAR__===true || window.__PET_NATIVE_TITLEBAR__==='windows')return
  const header=document.querySelector('[data-window-controls]')
  const close=header?.querySelector(':scope > [data-pet-close]')
  const invoke=window.__TAURI__?.core?.invoke
  if(!close||!invoke)return
  const controls=document.createElement('span')
  controls.className='pet-window-controls'
  controls.setAttribute('role','group')
  controls.setAttribute('aria-label','窗口操作')
  const make=(key,label)=>{
    const button=document.createElement('button')
    button.type='button'
    button.dataset.petWindowAction=key
    button.title=label
    button.setAttribute('aria-label',label)
    controls.append(button)
    return button
  }
  const min=make('minimize','最小化窗口'),max=make('toggle-maximize','放大窗口')
  const status=document.createElement('span')
  status.className='pet-window-chrome-status'
  status.setAttribute('role','status')
  controls.append(status)
  close.before(controls)
  const view=()=>document.body.dataset.deskView
  const desk=Boolean(header.closest('.desk-shell'))
  const allowed=()=>!desk||['center','prefs'].includes(view())
  let busy=false,serial=0,stateTimer
  function show(maximized){
    max.dataset.state=maximized?'maximized':'normal'
    max.title=maximized?'还原窗口':'放大窗口'
    max.setAttribute('aria-label',max.title)
    document.body.toggleAttribute('data-window-maximized',Boolean(maximized))
  }
  const request=action=>invoke('desktop_window_chrome',{action,view:view()??null})
  function sync(){
    clearTimeout(stateTimer)
    if(!allowed()||busy)return
    stateTimer=setTimeout(()=>{
      if(!allowed()||busy)return
      const rev=++serial
      void request('state').then(state=>{if(rev===serial&&!busy&&allowed())show(state)}).catch(()=>{})
    },80)
  }
  async function run(action){
    if(busy||!allowed()||document.querySelector('dialog[open], wa-dialog[open]'))return
    ++serial
    busy=true
    min.disabled=max.disabled=true
    status.textContent=''
    try { const maximized=await request(action);if(allowed())show(maximized) }
    catch { status.textContent=action==='minimize'?'未能最小化此窗口。':'未能调整此窗口。' }
    finally {busy=false;min.disabled=max.disabled=false;sync()}
  }
  min.addEventListener('click',()=>void run('minimize'))
  max.addEventListener('click',()=>void run('toggle-maximize'))
  window.addEventListener('resize',sync)
  window.addEventListener('focus',sync)
  if(desk&&window.MutationObserver)new window.MutationObserver(sync).observe(document.body,{attributes:true,attributeFilter:['data-desk-view']})
  sync()
})()
