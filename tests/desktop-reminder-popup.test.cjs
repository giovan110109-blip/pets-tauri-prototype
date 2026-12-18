const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const vm=require('node:vm')
const files=name=>fs.readFileSync(join(__dirname,'../ui',name),'utf8')
test('the shared reminder layout renders all sources without changing receipt behavior',async()=>{
  const els=new Map()
  let render,replied,dismissed=0,height,opened,declined=0
  const element=s=>{
    if(!els.has(s))els.set(s,{dataset:{},events:{},attributes:{},getBoundingClientRect:()=>({bottom:151}),
      addEventListener(k,v){this.events[k]=v},setAttribute(k,v){this.attributes[k]=v},
      toggleAttribute(k,v){this.attributes[k]=v}})
    return els.get(s)
  }
  vm.runInNewContext(files('bubble.js'),{document:{querySelector:element,addEventListener(){}},window:{pet:{
    openGame(target){opened=target},decline(){declined++;return {ok:true}},
    onReminder(f){render=f},dismiss(){dismissed++},resizeBubble(n){height=n},async confirmBubble(id){replied=id;return {ok:false}}
  }}})
  for(const [kind,label,id] of [['daily','日常提醒',null],['scheduled','定时提醒',null],['friend','好友提醒','1'],['game','游戏提醒','2']]){
    render({kind,title:'提醒标题',body:'提醒正文',time:'10:23'},id)
    assert.equal(element('.bubble').dataset.kind,kind)
    assert.equal(element('#reminder-category').textContent,label)
    assert.equal(element('#confirm-reminder').hidden,!id)
    assert.equal(element('#dismiss-reminder').textContent,id?'关闭':'知道了')
    assert.equal(element('#dismiss-reminder').hidden,kind!=='daily')
    assert.equal(element('#timer-close').hidden,kind==='daily')
    assert.equal(height,161)
  }
  await element('#confirm-reminder').events.click()
  assert.equal(replied,'2')
  assert.equal(element('#receipt-status').hidden,false)
  assert.equal(element('#confirm-reminder').disabled,false)
  element('#timer-close').events.click()
  assert.equal(dismissed,1)
  const game = {kind:'gomoku',gameId:'round',version:1}
  render({kind:'game',game},null)
  assert.equal(element('#confirm-reminder').textContent,'查看邀请')
  assert.equal(element('#dismiss-reminder').hidden,true)
  assert.equal(element('#timer-close').attributes['aria-label'],'稍后处理')
  await element('#decline').events.click()
  assert.equal(declined,1)
  render({kind:'game',game:{...game,version:3}},null)
  assert.equal(element('#decline').hidden,true)
  await element('#confirm-reminder').events.click()
  assert.equal(opened.version,3)
  render({kind:'game',body:'猜错了，还可以猜 2 次。'},null)
  assert.equal(element('#confirm-reminder').hidden,true)
  assert.equal(element('#body').textContent,'猜错了，还可以猜 2 次。')
  assert.equal(replied,'2')
})

