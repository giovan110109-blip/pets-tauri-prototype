const test=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync}=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {spawnSync}=require('node:child_process')
const {pathToFileURL}=require('node:url')
const chrome=process.env.PET_TEST_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('reminder settings preserve existing rules and start/stop focus through the UI',{skip:!existsSync(chrome)},()=>{
  const dir=mkdtempSync(join(tmpdir(),'pets-reminder-context-'))
  try{
    const html=readFileSync(join(__dirname,'../ui/personal-reminders.html'),'utf8')
      .replace(/<meta http-equiv=[^>]+>/,'').replace(/<script[^>]*><\/script>/g,'')
      .replace('</body>','<output id=result></output><script>('+fixture.toString()+')()</script><script src=personal-reminders.js></script><script>('+run.toString()+')()</script></body>')
    const path=join(dir,'test.html')
    writeFileSync(path,html)
    writeFileSync(join(dir,'personal-reminders.js'),readFileSync(join(__dirname,'../ui/personal-reminders.js')))
    const result=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=800','--dump-dom',pathToFileURL(path).href],{encoding:'utf8',timeout:20000})
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/<output id="result">PASS<\/output>/,result.stdout.match(/<output id="result">[^<]*/)?.[0])
  } finally {rmSync(dir,{recursive:true,force:true})}
})
function fixture(){
  window.calls=[]
  window.petFeedback={callout(){},confirm:async()=>true}
  window.pet={
    listPersonalReminders:async()=>({ok:true,rules:[{id:'water',title:'该喝水了',enabled:true,schedule:{kind:'default'}}],limit:27,motions:['wave'],contextSupported:true,
      context:{daytime:true,evening:true,welcome:true,windDown:'23:30'},focusUntil:null}),
    saveContextReminders:async value=>{calls.push(value);return {ok:true}},
    setContextFocus:async start=>{calls.push(start);return {ok:true,focusUntil:start?Date.now()+25*60000:null}},
  }
}
async function run(){
  const el=document.querySelector('#result')
  const $=id=>document.getElementById(id)
  const wait=()=>new Promise(r=>setTimeout(r,8))
  const check=(ok,why)=>{if(!ok)throw Error(why)}
  try{
    await wait()
    check(!$('context-reminders').hidden&&$('context-day').checked,'context settings visible')
    check($('rules').textContent.includes('该喝水了'),'existing rules preserved')
    $('context-reminders').open = true
    $('context-wind').value='00:30'
    $('context-save').click();await wait()
    check(calls[0]?.windDown==='00:30','wind-down time saved')
    $('context-focus').click();await wait()
    check(calls.at(-1)===true&&$('context-focus').textContent.includes('结束专注'),'focus start')
    $('context-focus').click();await wait()
    check(calls.at(-1)===false&&$('context-focus').textContent.includes('开始'),'focus stop')
    el.textContent='PASS'
  }catch(err){el.textContent='FAIL: '+err.message}
}
