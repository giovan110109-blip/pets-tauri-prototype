const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict')
const {join}=require('node:path')
const {readFileSync}=require('node:fs')
const root=join(__dirname,'..')
const {buildVisitArt,isVisitArt,flowerOfferName}=require('../build/pet-visitor')
const {resolveRole}=require('../build/roles')

async function sample(animated,still) {
  async function cells(url) {
    const img=await petSocialArt.load(url)
    const c=document.createElement('canvas');c.width=192;c.height=208
    const g=c.getContext('2d',{willReadFrequently:true})
    const rows=[]
    for(let r=0;r<3;r++){
      const values=[]
      for(let i=0;i<4;i++){
        g.clearRect(0,0,192,208);g.drawImage(img,i*192,r*208,192,208,0,0,192,208)
        const data=g.getImageData(0,0,192,208).data
        let n=0
        for(let p=3;p<data.length;p+=4)if(data[p]>24)n++
        values.push(n)
      }
      rows.push(values)
    }
    return rows
  }
  return [await cells(animated),await cells(still)]
}
async function play(artData) {
  let cb, frame, time=0, done=0; const draw=[],flowers=[],loaded=[]
  globalThis.pet={onSocialVisit(fn){cb=fn},finishSocialVisit(){done++}}
  const art0=petSocialArt
  globalThis.petSocialArt={...art0,load:async url=>{loaded.push(url);return art0.load(url)},
    flower:(_,x,y)=>flowers.push([time,x,y])}
  const ctx={clearRect(){},scale(){},drawImage(img,...args){draw.push([time,...args])}}
  document.querySelector('canvas').getContext=()=>ctx
  Object.defineProperty(performance,'now',{value:()=>0,configurable:true})
  window.matchMedia=()=>({matches:false})
  window.requestAnimationFrame=fn=>{frame=fn;return 1}
  window.cancelAnimationFrame=()=>{}
  /* VISITOR_RENDERER */
  await cb({roleId:'local-custom',visitArt:artData,targetX:650,targetY:420,phase:'enter'})
  for(time of [100,300,1350,1900,2500,3300]) frame(time)
  await cb({roleId:'local-custom',phase:'enter'})
  return {draw,flowers,loaded:loaded.map(url=>url===artData?'sent-role':url),done}
}
app.whenReady().then(async()=>{
  const win=new BrowserWindow({width:850,height:600,show:false,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}})
  await win.loadFile(join(root,'ui','pet-visitor.html'))
  const run=code=>win.webContents.executeJavaScript(code)
  const builtin=resolveRole(root,'jingjing')
  const bytes=readFileSync(join(root,'assets','roles','jingjing','spritesheet.webp'))
  // All pixels come from the custom role's verified in-memory art.
  const custom={...builtin,id:'fixture-custom',motions:Object.fromEntries(Object.entries(builtin.motions).map(([k,m])=>[k,{...m,sheet:'fixture.webp'}])),
    assetUrls:{'fixture.webp':'data:image/webp;base64,'+bytes.toString('base64')}}
  const built=await buildVisitArt(root,custom,run)
  assert.ok(isVisitArt(built))
  assert.ok(flowerOfferName('送花动作'))
  assert.ok(flowerOfferName('offer-flower'))
  assert.ok(!flowerOfferName('喝咖啡'))
  const staticArt=await buildVisitArt(root,{...custom,motions:{idle:custom.motions.idle}},run)
  assert.ok(isVisitArt(staticArt))
  const call=(fn,...args)=>run('('+fn.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')')
  const samples=await call(sample,built,staticArt)
  assert.ok(samples[0].every(row=>new Set(row).size>1),'running and wave use distinct actual role frames')
  assert.equal(new Set(samples[1].flat()).size,1,'only idle is reused when the role has no available motion')
  const runVisitor=play.toString().replace('/* VISITOR_RENDERER */',readFileSync(join(root,'ui','pet-visitor.js'),'utf8'))
  const observed=await run('('+runVisitor+')('+JSON.stringify(built)+')')
  assert.deepEqual(observed.loaded,['sent-role'])
  assert.equal(observed.done,2)
  const row=time=>observed.draw.find(d=>d[0]===time)?.[2]
  const col=time=>observed.draw.find(d=>d[0]===time)?.[1]
  assert.equal(row(100),208,'inbound uses left run from right edge')
  assert.notEqual(col(100),col(300),'runner advances sprite frames')
  assert.equal(row(1350),416,'stop and offer/wave')
  assert.equal(row(1900),416)
  assert.equal(row(2500),0,'exit uses right run')
  assert.ok(observed.flowers.find(f=>f[0]===1900)[2]>observed.flowers.find(f=>f[0]===1350)[2],'flower drops')
  console.log('PASS visitor: custom actual running and wave art, static fallback, in/out, flower drop, no substituted role')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
