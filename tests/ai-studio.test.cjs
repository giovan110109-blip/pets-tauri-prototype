const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {buildActionPrompt,generateAiCharacter,readCharacterRequest,callImageProvider,listAiModels,readAiConnection,readAiProvider,readAiRequest}=require('../build/ai-studio.js')
const {LocalActionLibrary}=require('../build/local-actions.js')
const provider=readAiProvider({base:'https://image.test/v1/',model:'fixture-image'},'fixture-key')
const job=readAiRequest({title:'喝奶茶',description:'举起杯子然后放下',frames:8,frameMs:130})
const signal=new AbortController().signal
function mockPng(){
  const png=Buffer.alloc(33)
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png)
  png.write('IHDR',12);png.writeUInt32BE(1536,16);png.writeUInt32BE(1024,20)
  return png
}
test('provider gets one confirmed edit payload; model test uploads nothing',async()=>{
  await callImageProvider(provider,signal,undefined,undefined,async (url,init)=>{
    assert.equal(url,'https://image.test/v1/models/fixture-image')
    assert.equal(init.method,'GET')
    assert.equal(init.body,undefined)
    assert.equal(init.redirect,'error')
    return Response.json({id:'fixture-image'})
  })
  let count=0
  const png=mockPng()
  const got=await callImageProvider(provider,signal,Buffer.from('reference'),job,async (url,init)=>{
    count++
    assert.equal(url,'https://image.test/v1/images/edits')
    assert.equal(init.headers.Authorization,'Bearer fixture-key')
    assert.equal(init.redirect,'error')
    assert.equal(init.body.get('background'),'transparent')
    assert.equal(init.body.get('n'),'1')
    const prompt=init.body.get('prompt')
    assert.match(prompt,/4 evenly spaced columns by 2 rows/)
    assert.match(prompt,/IDENTITY LOCK.*head-to-body ratio/)
    assert.match(prompt,/COLOR LOCK.*hue, saturation, brightness/)
    assert.match(prompt,/props, effects, speech bubbles and brief lettering are allowed/)
    assert.match(prompt,/举起杯子然后放下/)
    assert.equal(await init.body.get('image[]').text(),'reference')
    return Response.json({data:[{b64_json:png.toString('base64')}]})
  })
  assert.equal(count,1)
  assert.deepEqual(got,png)
})
test('action Skill framing uses the reference canvas and expresses actual movement',()=>{
  const png=mockPng()
  png.writeUInt32BE(192,16);png.writeUInt32BE(208,20)
  const standard=buildActionPrompt(job,png)
  assert.match(standard,/192 × 208/)
  assert.match(standard,/middle 152 of 192/)
  assert.match(standard,/anticipation.*action peak.*recovery/)
  assert.match(standard,/Do not trim transparent margins, independently zoom/)
  assert.match(standard,/asymmetrical details/)
  png.writeUInt32BE(256,16);png.writeUInt32BE(280,20)
  const custom=buildActionPrompt(job,png)
  assert.match(custom,/256 × 280/)
  assert.doesNotMatch(custom,/middle 152 of 192/)
})
test('character candidates use generation for text and editing for the selected reference',async()=>{
  const spec=readCharacterRequest({name:'栗栗',description:'小橘虎',useReference:false})
  const png=mockPng(); png.writeUInt32BE(1024,16);png.writeUInt32BE(1024,20)
  const response=()=>Response.json({data:[{b64_json:png.toString('base64')}]})
  assert.deepEqual(await generateAiCharacter(provider,signal,spec,undefined,async(url,init)=>{
    assert.equal(url,'https://image.test/v1/images/generations')
    assert.equal(init.method,'POST'); assert.equal(init.redirect,'error')
    const input=JSON.parse(init.body)
    assert.equal(input.n,1);assert.equal(input.background,'transparent')
    assert.match(input.prompt,/小橘虎/)
    return response()
  }),png)
  const fromPhoto=readCharacterRequest({name:'栗栗',description:'',useReference:true})
  await generateAiCharacter(provider,signal,fromPhoto,png,async(url,init)=>{
    assert.equal(url,'https://image.test/v1/images/edits')
    assert.deepEqual(Buffer.from(await init.body.get('image[]').arrayBuffer()),png)
    assert.equal(init.body.get('background'),'transparent')
    return response()
  })
  assert.throws(()=>readCharacterRequest({...spec,description:''}),/描述/)
  await assert.rejects(generateAiCharacter(provider,signal,fromPhoto,undefined,async()=>assert.fail()),/参考图/)
})
test('provider rejects unsafe inputs, returned URLs, malformed pictures and does not retry',async()=>{
  for(const base of ['http://image.test/v1','https://x@y.test/v1','https://image.test/v1?x=y','file:///tmp/a','https://image.test/v1/images/edits'])
    assert.throws(()=>readAiProvider({base,model:'fixture-image'},'key'),/HTTPS/)
  assert.throws(()=>readAiProvider(provider,'header\r\ninject'),/Key/)
  assert.throws(()=>readAiRequest({...job,frames:48}),/6、8 或 10/)
  let calls=0
  await assert.rejects(callImageProvider(provider,signal,Buffer.from('ref'),job,async()=>{
    calls++;return Response.json({data:[{url:'https://other.test/result'}]})
  }),/不下载/)
  await assert.rejects(callImageProvider(provider,signal,Buffer.from('ref'),job,async()=>{
    calls++; return Response.json({data:[{b64_json:Buffer.from('坏结果').toString('base64')}]})
  }),/1536/)
  await assert.rejects(callImageProvider(provider,signal,Buffer.from('ref'),job,async()=>{
    calls++;return new Response('never surface fixture-key',{status:403})
  }),/鉴权失败/)
  assert.equal(calls,3)
})
test('model list uses GET only, validates and deduplicates model IDs without exposing keys',async()=>{
  const connection=readAiConnection('https://image.test/v1/','fake-api-key')
  const result=await listAiModels(connection,signal,async(url,init)=>{
    assert.equal(url,'https://image.test/v1/models')
    assert.equal(init.method,'GET')
    assert.equal(init.body,undefined)
    assert.equal(init.headers.Authorization,'Bearer fake-api-key')
    assert.equal(init.redirect,'manual')
    return Response.json({data:[{id:'z'},{id:'a/image-v1'},{id:'z'},null,{id:'<img>'},{id:'prefix-fake-api-key'}]})
  })
  assert.deepEqual(result,['a/image-v1','z'])
  assert.deepEqual(await listAiModels(connection,signal,async()=>Response.json({data:[]})),[])
  await assert.rejects(listAiModels(connection,signal,async()=>Response.json({models:[]})),/手动填写/)
  await assert.rejects(listAiModels(connection,signal,async()=>new Response('secret',{status:403})),/403/)
  await assert.rejects(listAiModels(connection,signal,async()=>new Response('<html>')),/不是 JSON/)
  await assert.rejects(listAiModels(connection,signal,async()=>Response.redirect('https://other.test/')),/没有跟随跳转/)
  await assert.rejects(listAiModels(connection,signal,async()=>{throw new TypeError('private details',{cause:{code:'ENOTFOUND'}})}),/无法解析/)
  await assert.rejects(listAiModels(connection,signal,async()=>new Response('x'.repeat(1024*1024+1))),/过大/)
})
test('developer model diagnostics include a bounded response preview but redact the request key', async () => {
  const connection=readAiConnection('https://image.test/v1/','fake-api-key')
  let details
  await assert.rejects(listAiModels(connection,signal,async()=>new Response(
    '<html>fake-api-key Bearer other-secret '+ 'x'.repeat(1000),
    {headers:{'content-type':'text/html'}}
  ),value=>{details=value}),/不是 JSON/)
  assert.equal(details.status,200)
  assert.equal(details.contentType,'text/html')
  assert.match(details.bodyPreview,/^<html>/)
  assert.doesNotMatch(details.bodyPreview,/fake-api-key|other-secret/)
  assert.equal(details.bodyPreview.length,800)
})
test('generated actions stay local and cannot be listed or loaded by a different account',async(t)=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pets-ai-save-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const source=await fs.readFile(path.join(__dirname,'local-actions.test.cjs'),'utf8')
  const bytes=Buffer.from(source.match(/const alpha = Buffer.from\('([^']+)'/)[1],'base64')
  const owner='a'.repeat(24),role={id:'jingjing',frameWidth:192,frameHeight:208}
  let active=owner
  const lib=new LocalActionLibrary(dir,()=>active)
  await assert.rejects(lib.saveGenerated(role,'喝奶茶',130,bytes,owner,()=>false),/未保存/)
  assert.deepEqual(await lib.list(role.id),[])
  const saved=await lib.saveGenerated(role,'喝奶茶',130,bytes,owner,()=>active===owner)
  assert.equal(saved.publicAssetId,undefined)
  assert.equal((await lib.load(role.id,saved.id)).name,'喝奶茶')
  active='b'.repeat(24)
  assert.deepEqual(await lib.list(role.id),[])
  await assert.rejects(lib.load(role.id,saved.id),/不属于当前账号/)
  active=undefined
  assert.deepEqual(await lib.list(role.id),[])
  active=owner
  assert.equal((await new LocalActionLibrary(dir,()=>owner).list(role.id))[0].id,saved.id)
})


test('role batches use the same square image-edit size as reference-based candidate generation', async()=>{
  const png=mockPng();png.writeUInt32BE(1024,16)
  const seen=[]
  const roleJob={title:'待机眨眼',description:'站姿不动，眨眼后恢复。',frames:6,frameMs:240}
  const result=await callImageProvider(provider,signal,Buffer.from('final'),roleJob,async(url,opts)=>{
    seen.push(url)
    assert.equal(opts.body.get('size'),'1024x1024')
    assert.equal(await opts.body.get('image[]').text(),'final')
    return Response.json({data:[{b64_json:png.toString('base64')}]})
  },true)
  assert.equal(seen.length,1)
  assert.deepEqual(result,png)
})

test('image edits surface bounded JSON rejection details without echoing secrets or retrying', async()=>{
  let count=0
  const cfg={...provider,key:'private_fixture_key_54d895'}
  await assert.rejects(callImageProvider(cfg,signal,Buffer.from('final'),job,async()=>{
    count++
    return Response.json({error:{param:'size',message:'Only 1024x1024 is accepted. '+cfg.key+
      ' https://signed.example/object?token=SENSITIVEURL Bearer hidden-auth'}},{status:400})
  },true), error=>{
    assert.match(error.message,/HTTP 400.*参数：size.*1024x1024/)
    assert.doesNotMatch(error.message,/private_fixture|SENSITIVEURL|hidden-auth/)
    return true
  })
  assert.equal(count,1)
  await assert.rejects(callImageProvider(cfg,signal,Buffer.from('final'),job,async()=>{
    return new Response('<html>untrusted content</html>',{status:400,headers:{'content-type':'text/html'}})
  }),error=>error.message.includes('未提供')&&!error.message.includes('untrusted'))
})
