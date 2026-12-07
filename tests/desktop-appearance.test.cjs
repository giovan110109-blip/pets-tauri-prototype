const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

test('desktop appearance restores the toolbar preference and drag corner sends native sizes', {skip:!existsSync(chrome)},()=>{
  const dir=mkdtempSync(join(tmpdir(),'pets-appearance-'))
  try {
    for(const name of ['desktop-appearance.js','pet.css']) writeFileSync(join(dir,name),readFileSync(join(__dirname,'../ui',name)))
    for(const pet of [true,false]){
      const path=join(dir,'test'+pet+'.html')
      const body=(pet?'<div class="pet-scaled"><canvas></canvas><div class="pet-actions"></div></div><link rel="stylesheet" href="pet.css">':'')
      writeFileSync(path,'<!doctype html><meta charset=utf-8>'+body+'<button data-desktop-resize>Resize</button><output id="result"></output>'+
        '<script>('+fixture.toString()+')()</script><script src="desktop-appearance.js"></script><script>('+run.toString()+')('+pet+')</script>')
      const out=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking',
        '--window-size=540,590','--user-data-dir='+join(dir,'profile'+pet),'--virtual-time-budget=700',
        '--dump-dom',pathToFileURL(path).href],{encoding:'utf8',timeout:20_000})
      assert.equal(out.status,0,out.stderr)
      assert.match(out.stdout,/<output id="result">PASS<\/output>/,out.stdout.match(/<output id="result">[^<]*/)?.[0])
    }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
function fixture(){
  window.sizes=[]
  window.__TAURI__={
    core:{invoke:async(name,args)=>{
      if(name==='desktop_controls_visible')return false
      if(name==='desktop_resize') window.sizes.push(args)
    }},
    event:{listen:async(name,callback)=>{ window.controlsEvent = callback }},
  }
}
async function run(pet) {
  const el=document.querySelector('#result')
  const wait=()=>new Promise(resolve=>setTimeout(resolve,5))
  const check=(pass,why)=>{if(!pass)throw Error(why)}
  try{
    await wait()
    if(pet){
      const scene=document.querySelector('.pet-scaled')
      const toolbar=document.querySelector('.pet-actions')
      check(toolbar.hidden && getComputedStyle(toolbar).display==='none','stored toolbar preference')
      controlsEvent({payload:true})
      check(!toolbar.hidden,'toolbar can be restored without reload')
      check(scene.getBoundingClientRect().width / scene.getBoundingClientRect().height > .81, 'original pet ratio')
    }
    const handle=document.querySelector('[data-desktop-resize]')
    handle.setPointerCapture=()=>{}
    function dispatch(target,type,x,y){
      target.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,screenX:x,screenY:y}))
    }
    dispatch(handle,'pointerdown',100,100)
    dispatch(handle,'pointermove',145,115)
    dispatch(handle,'pointerup',160,120)
    await wait()
    const size=sizes.at(-1)
    check(size?.saveSize===true && size.width>innerWidth,'final drag size saved')
    check(pet?size.height===innerHeight:size.height===innerHeight+20,'pet is proportional, chat has independent height')
    handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
    await wait()
    check(sizes.at(-1)?.width===innerWidth+12,'keyboard corner')
    el.textContent='PASS'
  }catch(error){el.textContent='FAIL: '+error.message}
}
