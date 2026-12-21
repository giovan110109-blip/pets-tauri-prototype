// Local examples only. All actions stay in this page.
(() => {
  const players = [{peerId:'a',label:'婧婧'},{peerId:'b',label:'小夏'},{groupId:'c',label:'周末画室'}]
  const notices = [{...players[0],kind:'gomoku',gameId:'one',version:3},{...players[2],kind:'draw',gameId:'two',version:1}]
  const chess = {id:'one',version:3,status:'active',you:'white',turn:'white',canResign:true,record:{wins:3,losses:2,draws:1},
    moves:[{x:7,y:7,player:'black'},{x:8,y:8,player:'white'},{x:7,y:8,player:'black'}]}
  const draw = {id:'two',version:1,status:'active',isDrawer:false,myAttemptsLeft:1,myCanGuess:true,
    myGuesses:[{answer:'帐篷',correct:false},{answer:'学校',correct:false}],
    eligibleCount:3,correctCount:0,strokes:[{color:'#a84029',width:9,points:[[.25,.45],[.5,.15],[.75,.45],[.25,.45],[.25,.85],[.75,.85],[.75,.45]]}]}
  window.gameRoom = {
    async control(action) {
      if (action !== 'route') return null
      const target = notices.find(n=>n.kind===location.hash.slice(1)) || null
      return {players,target,canInvite:true,owner:'preview'}
    },
    async subscribe(route,notify) { await route(); notify(notices) },
    async request(path,body) {
      if (body) throw Error('这是本地预览，不会向好友发送内容。')
      if (path.startsWith('draw/records')) return {history:[]}
      if (path.endsWith('/overview')) return {scopes:[]}
      if (path==='draw/terms') return {terms:['纸飞机','西瓜','小猫'].map(label=>({id:label,label}))}
      return {game:path==='gomoku?peerId=a' ? chess : path==='draw?groupId=c' ? draw : null}
    },
  }
})()
