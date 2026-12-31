/* Trusted fixture shell for a single player. Never runs package scripts directly. */
(function(bundle){
  const frame=document.createElement('iframe')
  frame.setAttribute('sandbox','allow-scripts')
  frame.setAttribute('referrerpolicy','no-referrer')
  frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'")
  frame.referrerPolicy='no-referrer'
  frame.srcdoc=previewDocument(bundle)
  let state,port,ready=false,pending=null,loaded=false,broken=false
  frame.addEventListener('load',()=>{if(loaded){broken=true;port?.close();frame.remove()}loaded=true;connect()})
  window.addEventListener('message',event=>{
    if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.channel!=='giovan.game.v1'||event.data?.type!=='ready')return
    ready=true;connect()
  })
  function connect(){
    if(!port&&ready&&loaded&&state&&!broken){
      const channel=new MessageChannel();port=channel.port1
      port.onmessage=({data})=>{
        if(!pending&&!broken&&data?.type==='action'&&typeof data.id==='string'&&data.id.length<80){
          const a=data.action
          if(a&&a.type==='drop'&&Number.isInteger(a.payload?.column)&&a.payload.column>=0&&a.payload.column<7&&a.expectedRevision===state.revision&&
             /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(a.actionId||''))
            pending={id:data.id,action:{actionId:a.actionId,expectedRevision:a.expectedRevision,type:'drop',payload:{column:a.payload.column}}}
        }
      }
      frame.contentWindow.postMessage({channel:'giovan.game.v1',type:'connect',room:state},'*',[channel.port2])
    }
  }
  window.fixture={
    update(next){
      if(next.ok&&pending){port?.postMessage({type:'reply',id:pending.id,ok:true,room:next.state});pending=null}
      state=next.state
      if(port)port.postMessage({type:'state',room:state});else connect()
      return true
    },
    action(){return pending?.action??null},
    ready(){return Boolean(port)}
  }
  document.body.append(frame)
})
