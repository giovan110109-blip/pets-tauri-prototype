(() => {
  const sdk=window.GiovanGame, node=id=>document.getElementById(id)
  const time=v=>typeof v==='number'?v:typeof v==='string'?Date.parse(v):0
  let room, receivedAt=0, busy=false, uncertain=false
  function draw(){
    if(!room)return
    const gs=room.gameState||{}, n=gs.growth,t=gs.growthTarget
    if(!Number.isFinite(n)||!Number.isFinite(t)||t<=0){node('status').textContent='花园暂时不可用';node('water').disabled=true;return}
    const now=(time(room.serverNow)||Date.now())+(performance.now()-receivedAt)
    const seconds=Math.max(0,Math.ceil((time(gs.nextCareAt)-now)/1000))||0
    node('tree').querySelector('span').style.transform='scale('+(0.42+0.58*Math.min(1,n/t))+')'
    node('growth').max=t;node('growth').value=n
    const counts=gs.membersCareCounts||[0,0]
    node('status').textContent=(n>=t?'小树已经长成':'小树正在生长')+' · '+n+'/'+t+'，你照顾了 '+(counts[room.selfSeat]||0)+' 次'
    node('water').disabled=busy||uncertain||room.status!=='active'||seconds>0
    node('water').textContent=busy?'正在浇水…':seconds?'还需 '+seconds+' 秒':'浇水'
  }
  function render(next){
    if(!next||next.revision<(room?.revision??-1))return
    if(next.revision>(room?.revision??-1))uncertain=false
    room=next;receivedAt=performance.now();draw()
  }
  node('water').addEventListener('click',async()=>{
    if(node('water').disabled||!room)return
    busy=true;draw();node('notice').textContent=''
    try{render(await sdk.submitAction({actionId:crypto.randomUUID(),expectedRevision:room.revision,type:'water',payload:{}}))}
    catch(err){uncertain=true;node('notice').textContent=err.message+' 请重新进入花园确认。'}
    finally{busy=false;draw()}
  })
  node('exit').addEventListener('click',()=>sdk.exit())
  const off=sdk.onState(render);sdk.ready().then(render).catch(e=>{node('status').textContent=e.message})
  const timer=setInterval(draw,250);window.addEventListener('pagehide',()=>{clearInterval(timer);off()},{once:true})
})()
