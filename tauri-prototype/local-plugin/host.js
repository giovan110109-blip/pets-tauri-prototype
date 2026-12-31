// Trusted shell of the standalone WebKit process. Its only guest capability is this port.
function boot(bundle,state) {
  const root=document.querySelector('main')
  const status=document.querySelector('[role=status]')
  const frame=document.createElement('iframe')
  frame.title='小游戏'
  frame.setAttribute('sandbox','allow-scripts')
  frame.setAttribute('referrerpolicy','no-referrer')
  frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'")
  let announced=false,port,ready=false,loaded=false,nextAction,closed=false
  function stop(msg){
    if(closed)return
    closed=true;port?.close();nextAction=null;frame.remove();status.textContent=msg
  }
  function connect(){
    if(!loaded||!ready||port||closed)return
    const channel=new MessageChannel();port=channel.port1
    port.onmessage=({data})=>{
      if(closed||nextAction||!data||typeof data!=='object')return
      if(data.type==='exit'){stop('已离开游戏');return}
      if(data.type!=='action'||typeof data.id!=='string'||!data.id.length||data.id.length>80)return
      const a=globalThis.PetGamePlugins.cleanAction(data.action,state)
      if(!a){port.postMessage({type:'reply',id:data.id,ok:false,room:state,message:'当前不能提交这一步'});return}
      nextAction={id:data.id,action:a,sent:false}
    }
    frame.contentWindow.postMessage({channel:'giovan.game.v1',type:'connect',room:state},'*',[channel.port2])
    status.textContent=''
  }
  frame.addEventListener('load',()=>{if(loaded){stop('已阻止游戏页面跳转');return}loaded=true;connect()})
  window.addEventListener('message',event=>{
    if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.channel!=='giovan.game.v1'||event.data?.type!=='ready')return
    ready=true;connect()
  })
  globalThis.nativeHost=Object.freeze({
    take(){
      if(closed)return {closed:true}
      if(port&&!announced){announced=true;return {ready:true}}
      if(!nextAction||nextAction.sent)return null
      nextAction.sent=true
      return {id:nextAction.id,action:nextAction.action}
    },
    update(ack){
      if(closed)return
      const view=globalThis.PetGamePlugins.snapshot(ack.room)
      if(view&&view.revision>=state.revision){state=view;port?.postMessage({type:'state',room:state})}
      if(ack.id&&nextAction?.id===ack.id){
        port?.postMessage({type:'reply',id:nextAction.id,ok:ack.ok===true,room:state,message:ack.ok?'':'未确认操作，已读取最新局面'})
        nextAction=null
      }
      if(ack.closed)stop('对局连接已断开，请回大厅重开')
    }
  })
  frame.srcdoc=previewDocument(bundle)
  root.replaceChildren(frame)
  setTimeout(()=>{if(!port)stop('游戏未就绪，请检查包和资源。')},12000)
}
