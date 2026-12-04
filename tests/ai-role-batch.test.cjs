const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const test=require('node:test')
const {AiRoleBatch,readRoleBatchSpecs}=require('../build/ai-role-batch')
const {buildActionPrompt}=require('../build/ai-studio')
const root=path.resolve(__dirname,'..')
const manifest=JSON.parse(fs.readFileSync(path.join(root,'assets/roles/jingjing/pet.json')))
function mockWebp(width,height) {
  const buffer=Buffer.alloc(26)
  buffer.write('RIFF',0);buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WEBPVP8L',8)
  buffer.writeUInt32LE(6,16);buffer[20]=0x2f
  buffer.writeUInt32LE((width-1)|((height-1)<<14),21)
  return buffer
}
const makeBatch=()=>new AiRoleBatch('selected','茶茶',Buffer.from('locked reference'),readRoleBatchSpecs(manifest))
const row=({job})=>mockWebp(192*job.frames,208)
test('all 18 standard motion specs retain the built-in frame slots, timing and loop flags',()=>{
  const specs=readRoleBatchSpecs(manifest)
  assert.equal(specs.length,18)
  for(const {key,motion,job} of specs){
    assert.deepEqual(motion,manifest.motions[key])
    assert.equal(job.frames,Math.max(...motion.frames)+1)
    assert.ok(job.description.length>5)
  }
  assert.throws(()=>readRoleBatchSpecs({...manifest,cellWidth:200}),/帧尺寸/)
  const broken=structuredClone(manifest);delete broken.motions.wave
  assert.throws(()=>readRoleBatchSpecs(broken),/缺少标准动作/)
  const wave=specs.find(x=>x.key==='wave')
  const prompt=buildActionPrompt(wave.job,Buffer.alloc(0),true)
  assert.match(prompt,/first 3 cells/)
  assert.match(prompt,/COLOR LOCK/)
  assert.match(prompt,/centered fitted 192:208 canvas/)
})
test('failure pauses provider calls, resume only requests missing actions, and redo failure preserves old preview',async()=>{
  const batch=makeBatch(), signal=new AbortController().signal
  let calls=0, notified=0
  const first=await batch.run(batch.remaining(),signal,async spec=>{
    if(++calls===3)throw Error('quota fixture')
    return row(spec)
  },()=>notified++)
  assert.equal(calls,3)
  assert.equal(first.actions.filter(x=>x.hasPreview).length,2)
  assert.match(first.stopReason,/quota fixture/)
  assert.ok(notified>=6)
  await assert.rejects(batch.makePackage(()=>assert.fail()),/才能导入/)
  const after=await batch.run(batch.remaining(),signal,async spec=>{calls++;return row(spec)},()=>{})
  assert.equal(calls,19)
  assert.equal(after.actions.filter(x=>x.status==='done').length,18)
  assert.equal(batch.remaining().length,0)
  const prior=batch.preview('wave')
  await batch.run(['wave'],signal,async()=>mockWebp(1,208),()=>{})
  assert.deepEqual(batch.preview('wave'),prior)
  assert.match(batch.snapshot().actions.find(item=>item.key==='wave').error,/规格不符/)
  let callsToAssemble=0
  const pkg=await batch.makePackage(async code=>{
    const input=JSON.parse(code.match(/\)\((\[.*\]),192,208\)$/s)[1])
    callsToAssemble++
    return 'data:image/webp;base64,'+mockWebp(1536,(Math.max(...input.map(x=>x.row))+1)*208).toString('base64')
  })
  assert.match(pkg.manifest.id,/^ai-[0-9a-f-]+$/)
  assert.equal(pkg.manifest.displayName,'茶茶')
  assert.equal(Object.keys(pkg.manifest.motions).length,18)
  assert.equal(callsToAssemble,4)
  assert.deepEqual(pkg.manifest.motions,manifest.motions)
})
test('cancellation preserves a finished row and leaves the interrupted request pending',async()=>{
  const batch=makeBatch(), controller=new AbortController()
  const result=await batch.run(batch.remaining(),controller.signal,async spec=>{
    if(spec.key==='runRight')controller.abort()
    return row(spec)
  },()=>{})
  assert.equal(result.cancelled,true)
  assert.equal(result.actions[0].status,'done')
  assert.equal(result.actions[1].status,'pending')
  assert.equal(batch.remaining().length,17)
})
