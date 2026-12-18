'use strict';
(() => {
  const allowed = p => p?.type === 'photo' && p.status === 'accepted' && p.canExport === true
  function selectedAfter(ids, id) {
    const next=new Set(ids); if(next.has(id))next.delete(id);else if(next.size<16)next.add(id);return next
  }
  async function saveBatch({ids,begin,write,photo,current=()=>true,onSaved=()=>{}}) {
    if(!ids.length || ids.length>16)throw Error('每次最多保存 16 张')
    const session=await begin(ids)
    if(session?.canceled || session?.cancelled)return null
    if(!session?.ok || !session.batch)throw Error(session?.message || '无法选择保存目录')
    let saved=0, failed=0
    for(const id of ids){
      if(!current())break
      try {const png=await photo(id);if(!current())break
        const res=await write(session.batch,id,png)
        if(!res?.ok)throw Error();saved++;onSaved(id)
      }catch{failed++}
    }
    return {saved,failed}
  }
  function create({pet,art,el,button,conv,name,current,paint,content,open,respond,invite,canInvite,permission,notice,busy}) {
    const labels={all:'全部合照',pending:'邀请中',accepted:'已确认',favorite:'已收藏'}
    const states={pending:'邀请中',accepted:'已确认',rejected:'已拒绝',cancelled:'已取消',expired:'已过期',unavailable:'已失效'}
    let filter='all',items=[],more=false,serial=0,loading=false,loaded=false,error='',select=false,chosen=new Set(),locked=false,dirty=false,canInteract=false
    const thumbs=new Map()
    const draw=()=>{if(current())paint()}
    async function load(append=false){
      const rev=++serial; loading=true; error=''; draw()
      try{
        const res=await pet.socialAlbum(conv,filter,append?items.at(-1)?.id:undefined)
        if(rev!==serial)return
        if(!res?.ok || !Array.isArray(res.data?.items))throw Error(res?.message || '相册暂时无法读取')
        const data=res.data;canInteract=data.canInteract===true;permission(canInteract)
        if(!canInteract){thumbs.clear();chosen.clear()}
        const list=append?[...items,...data.items]:data.items
        items=[...new Map(list.map(p=>[p.id,p])).values()];more=data.more===true && data.items.length>0
        if(!append)for(const p of items)if(!allowed(p))chosen.delete(p.id)
      }catch(e){if(rev===serial)error=e.message || '相册暂时无法读取'}
      finally{if(rev===serial){loading=false;loaded=true;draw()}}
    }
    function invalidate(){loaded=false;if(locked){dirty=true;return}if(current())void load()}
    async function picture(p){
      if(!canInteract || !allowed(p))throw Error('仅双方确认后可保存')
      const res=await pet.socialRecord(conv,p.id), detail=res?.data
      if(!res?.ok || detail?.id!==p.id || detail.conversationId!==conv || !allowed(detail))throw Error('这张合照已不可导出')
      const canvas=el('canvas');await art.compose(canvas,detail);return canvas
    }
    async function star(p) {
      if(locked || !canInteract || !allowed(p))return
      locked=true;busy(true);notice('')
      try{ const r=await pet.socialFavorite(conv,p.id,!p.favorite)
        if(!r?.ok || r.data?.id!==p.id || typeof r.data.favorite!=='boolean')throw Error(r?.message || '收藏未保存')
        Object.assign(p,r.data);if(filter==='favorite'&&!p.favorite){items=items.filter(x=>x.id!==p.id);chosen.delete(p.id)}
      }catch(e){notice(e.message,true)}
      finally{locked=false;busy(false);if(dirty){dirty=false;invalidate()}else draw()}
    }
    async function save(){
      if(locked||!canInteract||!chosen.size)return
      const byId=new Map(items.map(p=>[p.id,p]));const ids=[...chosen].filter(id=>allowed(byId.get(id)))
      if(!ids.length)return
      locked=true;busy(true);notice('')
      try{const r=await saveBatch({ids,begin:ids=>pet.socialBatchBegin(conv,ids),write:(b,id,data)=>pet.socialBatchWrite(conv,b,id,data),
        photo:async id=>(await picture(byId.get(id))).toDataURL('image/png'),current,onSaved:id=>chosen.delete(id)})
        if(r){notice('已保存 '+r.saved+' 张'+(r.failed?'，'+r.failed+' 张失败，可重试':''),!!r.failed);if(!chosen.size)select=false}
      }catch(e){notice(e.message,true)}finally{locked=false;busy(false);if(dirty){dirty=false;invalidate()}else draw()}
    }
    function month(t){
      const d=new Date(t),now=new Date();if(!Number.isFinite(d.getTime()))return '更早'
      return d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()?'本月':d.getFullYear()+' 年 '+(d.getMonth()+1)+' 月'
    }
    function render(){
      if(!loaded&&!loading&&!locked){void load();return}
      const tabs=el('nav','album-tabs');tabs.setAttribute('aria-label','相册筛选')
      for(const [key,label] of Object.entries(labels)){
        const b=button(label,()=>{if(locked||filter===key)return;filter=key;chosen.clear();select=false;items=[];more=false;loaded=false;void load()})
        b.setAttribute('aria-pressed',String(key===filter));tabs.append(b)
      }
      content.append(tabs)
      const actions=el('div','album-tools')
      const choose=button(select?'完成':'选择',()=>{select=!select;chosen.clear();draw()})
      choose.disabled=!canInteract || !items.some(allowed)
      actions.append(el('strong','',items.length?month(items[0].createdAt):'合照'),choose)
      content.append(actions)
      if(error){content.append(el('p','pet-social-state',error),button('重试',()=>void load()));return}
      if(!items.length) {
        content.append(el('p','pet-social-empty',loading?'正在读取合照…':filter==='favorite'?'还没有收藏的合照':filter==='pending'?'没有进行中的邀请':'还没有合照'))
        if(!loading && canInvite())content.append(button('邀请合照',invite))
      }
      let group='',grid
      const jobs=[]
      for(const p of items){
        const m=month(p.createdAt);if(m!==group){if(group)content.append(el('h3','album-month',m));group=m;grid=el('div','album-grid');content.append(grid)}
        const card=el('article','album-card'),main=button('',()=>{
          if(locked)return
          if(select && allowed(p)){if(!chosen.has(p.id)&&chosen.size>=16){notice('每次最多选择 16 张');return}chosen=selectedAfter(chosen,p.id);draw()}
          else if(allowed(p))open(p)
          else if(p.status==='pending'&&!p.mine&&canInteract)respond(p)
        })
        main.className='album-tile';main.disabled=!(canInteract&&(allowed(p)||(!select&&p.status==='pending'&&!p.mine)))
        main.setAttribute('aria-label',(select?(chosen.has(p.id)?'取消选择':'选择'):'查看')+'与'+name+'的合照')
        if(select)main.setAttribute('aria-pressed',String(chosen.has(p.id)))
        const frame=el('span','album-frame')
        const icon=el('span','album-placeholder',p.status==='pending'?'✉':'▧');icon.setAttribute('aria-hidden','true');frame.append(icon)
        if(canInteract&&allowed(p)){
          const img=el('img');img.alt='双方桌宠合照';img.hidden=true;frame.append(img)
          const src=thumbs.get(p.id)
          if(src){img.src=src;img.hidden=false;icon.hidden=true}
          else jobs.push(async()=>{
            if(!frame.isConnected || !current())return
            try { const canvas=await picture(p);if(!frame.isConnected||!current()||!canInteract)return
              const small=el('canvas');small.width=240;small.height=180;small.getContext('2d').drawImage(canvas,0,0,240,180)
              const uri=small.toDataURL('image/png');if(thumbs.size>=48)thumbs.delete(thumbs.keys().next().value)
              thumbs.set(p.id,uri);img.src=uri;img.hidden=false;icon.hidden=true
            }catch{/* A failed thumbnail does not mean the photo was deleted. */}})
        }
        if(select && allowed(p))frame.append(el('span','album-check',chosen.has(p.id)?'✓':'○'))
        const date=new Date(p.createdAt)
        main.append(frame,el('b','',name),el('small','',(Number.isFinite(+date)?(date.getMonth()+1)+'/'+date.getDate()+' · ':'')+(states[p.status]||'状态未知')))
        card.setAttribute('data-photo-status',p.status || 'unknown')
        card.append(main)
        if(!select&&canInteract&&allowed(p)){const fav=button(p.favorite?'★':'☆',()=>void star(p));fav.className='album-star';fav.setAttribute('aria-label',p.favorite?'取消收藏':'收藏');fav.setAttribute('aria-pressed',String(!!p.favorite));card.append(fav)}
        grid.append(card)
      }
      // Two thumbnail workers only; detached cards stop image decoding when switching views.
      const worker=async()=>{while(jobs.length)await jobs.shift()()};void worker();void worker()
      if(more){const b=button(loading?'正在读取…':'更早合照',()=>void load(true));b.disabled=loading;content.append(b)}
      const foot=el('footer','album-footer')
      foot.append(el('span','',chosen.size?'已选 '+chosen.size+' 张':'仅双方确认的合照可以保存'))
      const b=button('保存所选',()=>void save(),true);b.disabled=!chosen.size||!canInteract;foot.append(b);content.append(foot)
    }
    return {render,invalidate}
  }
  const api={allowed,selectedAfter,saveBatch,create}
  if(typeof module!=='undefined'&&module.exports)module.exports=api
  else globalThis.PetPhotoAlbum=api
})()
