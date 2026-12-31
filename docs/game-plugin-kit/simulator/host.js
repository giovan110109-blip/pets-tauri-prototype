/* Dedicated loopback preview (never a Tauri page). */
(async () => {
  const parentNode=document.querySelector('#players'), channel='giovan.game.v1'
  const care=new URLSearchParams(location.search).get('game')==='grow-together'
  const gameRoot='../examples/'+(care?'grow-together':'four-in-a-row')+'/'
  const manifest=await fetch(gameRoot+'manifest.json').then(r=>{if(!r.ok)throw Error('无法读取示例包');return r.json()})
  if(manifest.rules.template!==(care?'shared-care@1':'connect-n@1') || manifest.entry!=='index.html')throw Error('不支持的预览模板')
  let game, lastRevision, seats=[]
  function update() { for(const seat of seats)seat.port?.postMessage({type:'state',room:game.snapshot(seat.index)}) }
  function embed(seat) {
    seat.port?.close(); seat.port=null; seat.frame?.remove()
    const frame=document.createElement('iframe'); frame.title=seat.label; frame.setAttribute('sandbox','allow-scripts')
    seat.frame=frame; frame.src=gameRoot+'index.html'; seat.panel.append(frame)
  }
  function reset() {
    for(const s of seats)s.port?.close()
    game=(care?GiovanCarePreview:GiovanLocalPreview).createGame(manifest.rules.config); lastRevision=0; seats=[];parentNode.replaceChildren()
    for(const index of [0,1]){
      const panel=document.createElement('section'),heading=document.createElement('h2'),label=care?(index?'好友':'我'):(index?'好友 · 方':'我 · 圈')
      heading.textContent=label;panel.append(heading);parentNode.append(panel)
      const seat={index,label,panel};seats.push(seat);embed(seat)
    }
  }
  window.addEventListener('message',event=>{
    const seat=seats.find(s=>s.frame && event.source===s.frame.contentWindow)
    if(!seat||seat.port||event.origin!=='null'||event.data?.channel!==channel||event.data?.type!=='ready')return
    const {port1,port2}=new MessageChannel();seat.port=port1
    port1.onmessage=({data})=>{
      if(!data)return
      if(data.type==='exit'){port1.close();seat.port=null;seat.frame.remove();seat.frame=null
        const btn=document.createElement('button');btn.textContent='重新进入对局';btn.onclick=()=>{btn.remove();embed(seat)};seat.panel.append(btn);return}
      if(data.type!=='action'||typeof data.id!=='string')return
      try{const room=game.submit(seat.index,data.action);port1.postMessage({type:'reply',id:data.id,ok:true,room});update()}
      catch(err){port1.postMessage({type:'reply',id:data.id,ok:false,message:err.message,room:game.snapshot(seat.index)})}
    }
    event.source.postMessage({channel,type:'connect',room:game.snapshot(seat.index)},'*',[port2])
  })
  document.querySelector('#reset').onclick=reset;reset()
  const timer=setInterval(()=>{const {revision}=game.snapshot(0);if(revision!==lastRevision){lastRevision=revision;update()}},500)
  window.addEventListener('pagehide',()=>{clearInterval(timer);for(const s of seats)s.port?.close()},{once:true})
})().catch(err=>{document.querySelector('header p').textContent='预览无法开始：'+err.message})
