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
    for(const name of ['desktop-appearance.js','pet.css','chat.css','pet-social.css','desktop-popup-resize.css']) writeFileSync(join(dir,name),readFileSync(join(__dirname,'../ui',name)))
    for(const pet of [true,false]){
      const path=join(dir,'test'+pet+'.html')
      const body=(pet?'<div class="pet-scaled"><canvas></canvas><div class="pet-actions"></div></div><link rel="stylesheet" href="pet.css">':'')
      const handles=['nw','ne','sw','se'].map(c=>'<button data-desktop-resize="'+c+'">Resize</button>').join('')
      const popup=pet?'':'<link rel="stylesheet" href="chat.css"><link rel="stylesheet" href="pet-social.css"><link rel="stylesheet" href="desktop-popup-resize.css"><dialog class="pet-social-dialog">'+handles+'</dialog>'
      writeFileSync(path,'<!doctype html><meta charset=utf-8>'+body+handles+popup+'<output id="result"></output>'+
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
    function dispatch(target,type,x,y){
      target.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,screenX:x,screenY:y}))
    }
    for (const [corner,sx,sy,style] of [['nw',-1,-1,'nwse-resize'],['ne',1,-1,'nesw-resize'],['sw',-1,1,'nesw-resize'],['se',1,1,'nwse-resize']]) {
      const handle=document.querySelector('[data-desktop-resize="'+corner+'"]')
      check(getComputedStyle(handle).cursor===style,'diagonal cursor '+corner)
      check(pet?getComputedStyle(handle,'::after').content!=='none':getComputedStyle(handle,'::after').content==='none','popup has no graphic')
      handle.setPointerCapture=()=>{}
      dispatch(handle,'pointerdown',100,100)
      dispatch(handle,'pointermove',100+sx*45,100+sy*15)
      dispatch(handle,'pointerup',100+sx*60,100+sy*20)
      await wait()
      const size=sizes.at(-1)
      check(size?.saveSize===true && size.width>innerWidth && size.corner===corner,'final drag size saved '+corner)
      check(pet?size.height===innerHeight:size.height===innerHeight+20,'pet is proportional, chat has independent height')
      handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
      await wait()
      check(sizes.at(-1)?.width===innerWidth+sx*12,'keyboard corner '+corner)
    }
    if (!pet) {
      const dialog=document.querySelector('dialog')
      dialog.showModal()
      dialog.dataset.interactionResized=''
      dialog.style.setProperty('--interaction-resize-width','310px')
      dialog.style.setProperty('--interaction-resize-height','200px')
      const ne=dialog.querySelector('[data-desktop-resize="ne"]')
      ne.setPointerCapture=()=>{}
      check(getComputedStyle(ne,'::after').content==='none','interaction corner has no graphic')
      const before=dialog.getBoundingClientRect().width
      dispatch(ne,'pointerdown',200,200)
      dispatch(ne,'pointerup',244,160)
      await wait()
      check(sizes.at(-1)?.corner==='ne' && dialog.getBoundingClientRect().width>before,'dialog responds independently')
    }
    el.textContent='PASS'
  }catch(error){el.textContent='FAIL: '+error.message}
}


test('generic popup handles are injected into both native and shadow dialogs, never in an unsupported window',{skip:!existsSync(chrome)},()=>{
  const dir=mkdtempSync(join(tmpdir(),'pets-popup-grips-'))
  try {
    for(const name of ['desktop-appearance.js','desktop-popup-resize.css']) {
      writeFileSync(join(dir,name),readFileSync(join(__dirname,'../ui',name)))
    }
    for(const supported of [true,false]) {
      const file=join(dir,String(supported)+'.html')
      writeFileSync(file,'<!doctype html><meta charset=utf-8><link rel=stylesheet href=desktop-popup-resize.css>'+
        '<output id=result></output><header data-window-titlebar>Native window</header>'+
        '<dialog><header data-popup-drag><button>Close</button>Native dialog</header><canvas></canvas></dialog>'+
        '<wa-dialog></wa-dialog><script>('+popupFixture.toString()+')('+supported+
        ')</script><script src=desktop-appearance.js></script>')
      const out=spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking',
        '--user-data-dir='+join(dir,'profile'+supported),'--virtual-time-budget=1000',
        '--dump-dom',pathToFileURL(file).href],{encoding:'utf8',timeout:20_000})
      assert.equal(out.status,0,out.stderr)
      assert.match(out.stdout,/<output id="result">PASS<\/output>/,out.stdout.match(/<output id="result">[^<]*/)?.[0])
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
function popupFixture(supported){
  customElements.define('wa-dialog',class extends HTMLElement {
    constructor(){
      super()
      this.attachShadow({mode:'open'}).innerHTML='<dialog><header part="header"><button>Close</button>Shadow dialog</header></dialog>'
    }
  })
  let moves=0
  window.__TAURI__={core:{invoke:async(name)=>{
    if(name==='desktop_drag_popup') moves++
    return [supported,false]
  }}}
  setTimeout(()=>{
    const sizes=[
      document.body.querySelectorAll(':scope > [data-desktop-resize]').length,
      document.querySelector('dialog').querySelectorAll(':scope > [data-desktop-resize]').length,
      document.querySelector('wa-dialog').shadowRoot.querySelectorAll('[data-desktop-resize]').length,
    ]
    const press=(node,button=0)=>node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,composed:true,isPrimary:true,button}))
    const native=document.querySelector('dialog')
    const shadow=document.querySelector('wa-dialog').shadowRoot
    press(document.querySelector('[data-window-titlebar]'))
    press(native.querySelector('header'))
    press(shadow.querySelector('header'))
    press(native.querySelector('button'))
    press(shadow.querySelector('button'))
    press(native.querySelector('canvas'))
    press(native.querySelector('header'),2)
    document.querySelector('#result').textContent=sizes.every(n=>n===(supported?4:0)) && moves===(supported?3:0)
      ?'PASS':('FAIL: '+sizes.join(',')+' / '+moves)
  },60)
}
