'use strict';
(() => {
  const maxBytes = 8 * 1024 * 1024
  const maxFiles = 24
  const el = id => document.getElementById(id)
  const reader = file => new Promise((resolve,reject) => {
    const r = new FileReader()
    r.onerror = () => reject(Error('文件无法读取，请重新选择'))
    r.onload = () => resolve(String(r.result))
    r.readAsDataURL(file)
  })
  let opening = false
  async function open(api, current, options) {
    if (opening) return
    opening = true
    const trigger=el('pick')
    const dialog=el('private-batch'), role=el('batch-role'), picker=el('batch-files'), list=el('batch-list'),
      status=el('batch-status'), save=el('batch-import'), retry=el('batch-retry'), replay=el('batch-play'), canvas=dialog.querySelector('canvas')
    let owner
    try { owner=await api.scope() } catch(e) { opening=false; throw e }
    role.replaceChildren(...Array.from(options, opt=>new Option(opt.textContent,opt.value)))
    role.value=current.id
    let items=[], busy=false, serial=0, previewRev=0, raf=0, currentItem=null
    const format=e=>String(e?.message||e)
    function resetPreview(){
      currentItem=null
      previewRev++
      cancelAnimationFrame(raf)
      canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height)
      replay.hidden=true
      el('batch-name').textContent='选择本机 WebP 动作图集'
    }
    async function show(item, play=true){
      const rev=++previewRev
      cancelAnimationFrame(raf)
      currentItem=item; el('batch-name').textContent=item.result?.name || item.name
      const ctx=canvas.getContext('2d')
      ctx.clearRect(0,0,canvas.width,canvas.height);replay.hidden=true
      if (!item.result?.frames || item.file.size>maxBytes) return
      const image=new Image()
      try {
        image.src=await reader(item.file); await image.decode()
        if(rev!==previewRev || !dialog.open)return
        const frames=item.result.frames,w=image.naturalWidth/frames,h=image.naturalHeight
        const k=Math.min(96/w,96/h)
        const start=performance.now()
        const draw=time=>{
          if(rev!==previewRev||!dialog.open)return
          const n=play?Math.min(frames-1,Math.floor((time-start)/90)):0
          ctx.clearRect(0,0,96,96);ctx.drawImage(image,n*w,0,w,h,(96-w*k)/2,(96-h*k)/2,w*k,h*k)
          if(play && n<frames-1)raf=requestAnimationFrame(draw)
        }
        replay.hidden=frames<2;draw(start)
      } catch{if(rev===previewRev)status.textContent='预览不可用，可重新选择文件。'}
    }
    function render(){
      for(const x of [role,picker,...dialog.querySelectorAll('[data-dismiss]')])x.disabled=busy
      // Freeze target after the first successful write; another destination is a new batch.
      role.disabled=busy||items.some(i=>i.state==='saved')
      dialog.setAttribute('aria-busy',String(busy))
      save.textContent=busy?'处理中…':'私有导入'
      save.disabled=busy||!items.some(i=>i.state==='ready')
      retry.hidden=!items.some(i=>i.state==='failed');retry.disabled=busy
      list.replaceChildren(...items.map(it=>{
        const li=document.createElement('li'), btn=document.createElement('button'),state=document.createElement('small')
        btn.type='button';btn.textContent=it.name;btn.onclick=()=>show(it);li.append(btn,state)
        state.textContent=it.error || ({ready:it.result?.conflict?'保留原动作，另存为「'+it.result.name+'」':'待导入',saved:'已私有导入 · '+it.result?.name,duplicate:'图集重复，已跳过',checking:'检查中…',failed:'失败'})[it.state]
        return li
      }))
    }
    async function check(it,commit){
      if(!it.file.size||it.file.size>maxBytes || !/\.webp$/i.test(it.file.name))throw Error('请选择不超过 8 MB 的 WebP')
      const url=await reader(it.file)
      const result=await api.privateImport(role.value,owner,commit?(it.result?.name||it.name):it.name,90,url.slice(url.indexOf(',')+1),!commit)
      return result
    }
    async function process(rows,commit){
      if(busy)return
      const rev=++serial
      busy=true;status.textContent='';render()
      const other=items.filter(i=>!rows.includes(i)&&['ready','saved','duplicate'].includes(i.state))
      const seen=new Set(other.map(i=>i.result?.fingerprint)), names=new Set(other.map(i=>i.result?.name))
      try{
        for(const it of rows){
          if(rev!==serial||!dialog.open)break
          it.error=''
          try{
            let result=await check(it,commit)
            if(!commit&&result.state==='ready'&&!seen.has(result.fingerprint)&&names.has(result.name)){
              // Native preview already excludes names saved on disk. Reserve siblings in this batch as well.
              let n=1, next
              do {
                const suffix=' '+(++n), max=24-suffix.length
                let stem='';for(const ch of it.name){if(stem.length+ch.length>max)break;stem+=ch}
                next=await check({...it,name:stem.trimEnd()+suffix},false)
              }while(next.state==='ready' && names.has(next.name))
              result={...next,conflict:true}
            }
            if(rev!==serial)break
            it.result=result
            it.state=!commit && seen.has(result.fingerprint)?'duplicate':result.state
            seen.add(result.fingerprint);names.add(result.name)
          }catch(e){it.state='failed';it.error=format(e)}
          render()
        }
      }finally{
        busy=false; render()
        const failed=items.filter(i=>i.state==='failed').length
        status.textContent=items.length?'已导入 '+items.filter(i=>i.state==='saved').length+' / '+items.length+(failed?' · '+failed+' 项失败':''):''
      }
    }
    picker.value=''
    picker.onchange=async()=>{
      const files=[...picker.files];picker.value=''
      if(!files.length)return
      if(items.length+files.length>maxFiles){status.textContent='每批最多 24 项；请重新选择';return}
      const rows=files.map(file=>({file,name:file.name.replace(/\.webp$/i,'')||'新动作',state:'checking'}))
      items.push(...rows);await process(rows,false)
      if(rows[0])show(rows.find(r=>r.result?.frames)||rows[0],false)
    }
    role.onchange=()=>{resetPreview();void process(items,false)}
    retry.onclick=async()=>{
      const failed=items.filter(i=>i.state==='failed')
      await process(failed,false)
      const valid=failed.filter(i=>i.state==='ready'&&i.commitRequested)
      if(valid.length)await process(valid,true)
    }
    save.onclick=()=>{const rows=items.filter(i=>i.state==='ready');rows.forEach(i=>i.commitRequested=true);return process(rows,true)}
    replay.onclick=()=>currentItem&&show(currentItem)
    for(const b of dialog.querySelectorAll('[data-dismiss]'))b.onclick=()=>{if(!busy)dialog.close()}
    dialog.oncancel=e=>{if(busy)e.preventDefault();e.stopPropagation()}
    dialog.onkeydown=e=>{
      if(e.key!=='Escape')return
      if(e.isComposing||e.keyCode===229||e.repeat)e.preventDefault()
      e.stopPropagation()
    }
    dialog.onclose=()=>{serial++;resetPreview();items=[];opening=false;picker.value='';list.replaceChildren();if(trigger?.isConnected&&!trigger.disabled)trigger.focus({preventScroll:true})}
    status.textContent='';resetPreview();render();dialog.showModal()
  }
  window.petPrivateImport={open}
})();

;(() => {
  const scenes=[['idle','待机时'],['click','点击桌宠'],['text','收到聊天'],['heart','收到爱心'],['timer','定时提醒'],['music','听音乐时']]
  const el=id=>document.getElementById(id)
  let opening=false
  async function open(api,role,item,refresh){
    if(opening)return
    opening=true
    const trigger=document.activeElement
    try{
      const owner=await api.scope(), incoming=await api.incomingSettings(role.id)
      const art=await api.load(role.id,item.id)
      if(await api.scope()!==owner)throw Error('账号已切换')
      const dialog=el('action-scene'), note=el('scene-note'), favorite=el('scene-favorite'),list=el('scene-rows'),
        save=el('scene-save'), replay=el('scene-preview'),reset=el('scene-reset'),canvas=dialog.querySelector('canvas')
      const current={favorite:item.favorite===true,idle:item.forIdle!==false,timer:item.forTimer===true,music:item.forMusic===true}
      for(const key of ['click','text','heart'])current[key]=incoming[key]?.source==='local'&&incoming[key]?.id===item.id
      const inputs={}, image=new Image()
      let raf=0,rev=0, busy=false
      image.src=art.imageUrl
      el('scene-title').textContent=role.name+' · 动作设置';el('scene-name').textContent=item.name;el('scene-label').textContent='我的动作 · '+item.frameCount+' 帧'
      list.replaceChildren();favorite.checked=current.favorite
      for(const [key,title] of scenes){
        const label=document.createElement('label'), input=document.createElement('input'), name=document.createElement('span')
        label.className='batch-row';name.textContent=title;input.type='checkbox';input.role='switch';input.className='pet-setting-switch';input.checked=current[key]
        if(key==='music'&&item.frameCount<2&&!current.music){input.disabled=true;name.textContent+='（至少两帧）'}
        inputs[key]=input;label.append(name,input);list.append(label)
      }
      function draw(play){
        const generation=++rev,ctx=canvas.getContext('2d');cancelAnimationFrame(raf);ctx.clearRect(0,0,96,96)
        image.decode().then(()=>{
          if(!dialog.open||generation!==rev)return
          const w=art.frameWidth,h=art.frameHeight,n=art.frameCount,k=Math.min(96/w,96/h),start=performance.now()
          const frame=now=>{
            if(!dialog.open||generation!==rev)return
            const i=play?Math.min(n-1,Math.floor((now-start)/(art.frameMs||90))):0
            ctx.clearRect(0,0,96,96);ctx.drawImage(image,i*w,0,w,h,(96-w*k)/2,(96-h*k)/2,w*k,h*k)
            if(play && i<n-1)raf=requestAnimationFrame(frame)
          };frame(start)
        }).catch(()=>{if(dialog.open&&generation===rev)note.textContent='图集预览失败。'})
      }
      reset.onclick=()=>{favorite.checked=false;for(const [key] of scenes)inputs[key].checked=key==='idle'}
      replay.onclick=()=>draw(true)
      const cancelButtons=[...dialog.querySelectorAll('[data-dismiss]')]
      for(const b of cancelButtons)b.onclick=()=>{if(!busy)dialog.close()}
      save.onclick=async()=>{
        if(busy)return
        const next=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.checked]));next.favorite=favorite.checked
        busy=true;note.textContent='';const controls=[favorite,save,reset,...Object.values(inputs),...cancelButtons],disabled=controls.map(c=>c.disabled)
        for(const c of controls)c.disabled=true
        let changed=0
        try{
          if(next.idle!==current.idle||next.favorite!==current.favorite){
            await api.saveFlags(role.id,item.id,owner,next.favorite,next.idle);current.idle=next.idle;current.favorite=next.favorite;changed++
          }
          for(const key of ['click','text','heart','timer','music']){
            if(next[key]===current[key])continue
            if(key==='timer')await api.saveLocalAssembly(role.id,item.id,next[key],owner)
            else if(key==='music')await api.saveMusicAction(role.id,item.id,next[key],owner)
            else await api.saveIncoming(role.id,key,next[key]?{source:'local',id:item.id}:null,owner)
            current[key]=next[key];changed++
          }
          await refresh();dialog.close()
        }catch(e){note.textContent=(changed?'已保存部分设置；其余可重试。':'')+String(e?.message||e)}
        finally{busy=false;controls.forEach((c,i)=>{c.disabled=disabled[i]})}
      }
      dialog.oncancel=e=>{if(busy)e.preventDefault();e.stopPropagation()}
      dialog.onkeydown=e=>{
        if(e.key!=='Escape')return
        if(e.isComposing||e.keyCode===229||e.repeat)e.preventDefault()
        e.stopPropagation()
      }
      dialog.onclose=()=>{rev++;cancelAnimationFrame(raf);save.onclick=reset.onclick=replay.onclick=null;for(const b of cancelButtons)b.onclick=null;opening=false;if(trigger?.isConnected&&!trigger.disabled)trigger.focus({preventScroll:true})}
      note.textContent='';dialog.showModal();draw(false)
    }catch(e){opening=false;throw e}
  }
  window.petActionScene={open}
})();
