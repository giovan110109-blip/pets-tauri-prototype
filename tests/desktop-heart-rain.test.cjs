const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {pathToFileURL}=require('node:url')
const {spawnSync}=require('node:child_process')
const chrome=process.env.PET_TEST_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
test('sixteen staggered hearts fall at constant vertical speed through the middle', {skip:!fs.existsSync(chrome)}, ()=>{
  const tmp=fs.mkdtempSync(join(tmpdir(),'pets-heart-rain-'))
  const ui=join(__dirname,'../ui')
  try {
    const rain=fs.readFileSync(join(ui,'pet.html'),'utf8').match(/<div id="heart-rain"[^>]*>[\s\S]*?<\/div>/)[0].replace(' hidden>','>')
    for(const name of ['pet.css','glass-heart.css'])fs.copyFileSync(join(ui,name),join(tmp,name))
    fs.writeFileSync(join(tmp,'index.html'), '<!doctype html><link rel="stylesheet" href="glass-heart.css"><link rel="stylesheet" href="pet.css"><div class="pet-scaled">'+rain+'</div><output id="result"></output><script>('+check.toString()+')()</script>')
    const r=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking','--user-data-dir='+join(tmp,'chrome'),'--virtual-time-budget=600','--dump-dom',pathToFileURL(join(tmp,'index.html')).href],{encoding:'utf8',timeout:20000})
    assert.equal(r.status,0,r.stderr)
    assert.match(r.stdout,/<output id="result">PASS<\/output>/,r.stdout.match(/<output id="result">[^<]*/)?.[0])
  } finally { fs.rmSync(tmp,{recursive:true,force:true}) }
})
function check(){
  addEventListener('load',()=>{
    const out=document.querySelector('#result')
    try{
      const drops=[...document.querySelectorAll('.heart-drop')]
      if(drops.length!==16)throw Error('expected 16 drops')
      const delays=new Set()
      for(const d of drops){
        const fall=d.getAnimations().find(a=>a.animationName==='heart-drizzle')
        if(!fall)throw Error('missing fall animation')
        const {delay,duration}=fall.effect.getTiming()
        delays.add(delay)
        if(delay+duration>2900)throw Error('last drop clipped')
        fall.pause()
        const positions=[.25,.45,.65,.85].map(f=>{
          fall.currentTime=delay+duration*f
          return new DOMMatrixReadOnly(getComputedStyle(d).transform).m42
        })
        for(let i=1;i<positions.length;i++){
          if(Math.abs(positions[i]-positions[i-1]-30.8)>.1)throw Error('uneven vertical speed '+positions)
        }
      }
      if(delays.size!==16||Math.max(...delays)<1000)throw Error('rain is not staggered over a second')
      out.textContent='PASS'
    }catch(e){out.textContent='FAIL: '+e.message}
  })
}

