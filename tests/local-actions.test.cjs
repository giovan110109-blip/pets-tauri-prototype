const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { test } = require('node:test')
const { inspectActionSheet, LocalActionLibrary } = require(process.env.PETS_LOCAL_ACTIONS_BUILD || '../build/local-actions.js')

// Real lossless WebP fixtures: 8 colored transparent frames and a 1-frame opaque sheet.
const alpha = Buffer.from('UklGRqAAAABXRUJQVlA4TJQAAAAv/8UzEEcgEEhC3F9nCQVtG6Dw4IRGa/4TCDOCM9zUti0nkZA4yIqCycAogLGnoqajpcT6W1fAjuj/BDT8z//8z//8b6Jtl143Lul165led3mm173e6XWfb3rd759e1w/p/Md//Md//Md//Md//Md//Md//Md//Md//Md//Md//Md//Md//Md//BfF//zP//zP/+gP', 'base64')
const opaque = Buffer.from('UklGRigAAABXRUJQVlA4TBsAAAAvv8AzAAdQqKhW/wMK0jZg6t9+dyL6n9x//wAA', 'base64')
const lossyAlpha = Buffer.from('UklGRmIEAABXRUJQVlA4WAoAAAAQAAAA/wUAzwAAQUxQSC0AAAABDzD/ERHCTNs25Q+6O4egckT/BQRFDtiRDY3/el/8/+E//uM//lML/tv++C8AVlA4IA4EAAAQZACdASoABtAAPpFGnEulo6Kho3t4iLASCWdu4XdOOfbuxL/K7r/SEX3+X4AeoS0u6GmfDS0u6GmfDS0u6GmfDS0u6GmfDS0u6GmfDS0u6GmfDS0u6GmfDS0u6GmfDSyzYNTV/aFy3vhmOZnompqv2DtfePBuI8a5TzLn/SOp9dER6J6tDJ5uTJ1uERHonq0Mnm5MnW4REeierQyebkydbhER6J6tDJ5uTJ1uERHonq0Mnm5MnW4REeieAhGGGA7tV1JyCp3YaBIAQfLS8jjjFKXe2KBUIGoMe2F9iiORo+BkCTkafWGhHSr4Gn1hoqObTnUnIKnRNp1JyCp3YaZ8NLSZwnDXgB6HKxLwA9EswG2hpnw0npKvCp3YaBNOtd0NM5XRhPhpaXEbdt0NM+Glpd0NM9u9Otd0NM5XPu6GmfCYuCseanddqDUnIKncuznUnIKnTINXNTuwz5t7wkdScgqd2GmfCYuCseanddqE4a8APQ5WQR5qd2FXLuLXdDTAZx0JHUnHEZBHmp3YUkchNnw0tLuhpnw0noGrmp3YaBNYE2fDSzAcFY81O67UGpOQVO5dn23Q0z4TFwVjzU7rnlPsjqTkFTuw0z4ZysgjzU7sKuYZDTPhpPQNXNTuw0Cada7oaZyujCfDS0uQg1c1O7DPm3vCR1JyCp3YaZ8Ji4Kx5qd12oThrwA9DlZBHmp3YVcu4td0NMBnHQkdSccRkEeandhSRyE2fDS0u6GmfDSegauandhoE1gTZ8NLMBwVjzU7rtQak5BU7l2fbdDTPhMXBWPNTuueU+yOpOQVO7DTPhnKyCPNTuwq5hkNM+Gk9A1c1O7DQJp1ruhpnK6MJ8NLS5CDVzU7sM+be8JHUnIKndhpnwkyhcczPRNTV/aFy3vhmOZS7Ln/SOp9g7X3jwbiPGuU8yff0jqfYO1948G4jxrlPMudFydbhER6J6tDJ5uTJ1uBJHonq0Mnm5MnW4REeieXAyebkydbhER6J6tDJ5srI6TgZJuKiAnIKndhpnw0tLuhpnw0tLuhpnw0tLuhpnw0tLuhpnw0tLuhpnw0tLuhpnwzQAD++pgA/xNHVTzv/5++9X4qhENvNgQAAAfpgMjW2puj/E0OQfaOjo8jFRz631/2wyNvW2puj/EzRPrUfn+t9f6unOOttTdH+JmifFRzjk/xNBQBdxcXFxcXFxcV5vbxw7+/wBlgDT1c7w5ngpdNgodgGudw/bTYXw+O+O+O+O+O+O+O+ZS5mpG2wRTefHGtjFSAIHkbX+CkIHwU4R55Hd5V9O6HS2HI0Mwr26Dp8FUBfiBTAinsOsYV0XkhEdfjrGFdF5IRHX46xhXReSER1+OsYV0XkhEdfjrGEAAAAAAAAAAAAAA=', 'base64')
const jingjing = { id: 'jingjing', frameWidth: 192, frameHeight: 208 }
const chibi = { ...jingjing, id: 'chibi-glasses' }

test('inspects target dimensions, frame count and required transparency', () => {
  assert.equal(inspectActionSheet(alpha,192,208),8)
  assert.equal(inspectActionSheet(lossyAlpha,192,208),8)
  assert.throws(() => inspectActionSheet(opaque,192,208),/透明通道/)
  assert.throws(() => inspectActionSheet(alpha,191,208),/尺寸/)
  assert.throws(() => inspectActionSheet(alpha,192,104),/尺寸/)
  assert.throws(() => inspectActionSheet(alpha.subarray(0,-1),192,208),/损坏/)
  assert.throws(() => inspectActionSheet(alpha,1,208),/60 帧/)
  const animated = Buffer.from(alpha)
  animated.write('ANMF',12,'ascii')
  assert.throws(() => inspectActionSheet(animated,192,208),/动态 WebP/)
})

test('shared WebP headers preserve separate role and single-action import rules', () => {
  const { readWebpDimensions } = require('../build/role-library.js')
  for (const sheet of [alpha, lossyAlpha]) {
    assert.deepEqual(readWebpDimensions(sheet), { width: 1536, height: 208 })
    assert.equal(inspectActionSheet(sheet, 192, 208), 8)
  }
  assert.deepEqual(readWebpDimensions(opaque), { width: 192, height: 208 })
  assert.throws(() => inspectActionSheet(opaque, 192, 208), /透明通道/)

  const reserved = Buffer.from(lossyAlpha)
  reserved[21] = 1
  assert.deepEqual(readWebpDimensions(reserved), { width: 1536, height: 208 })
  assert.throws(() => inspectActionSheet(reserved, 192, 208), /文件已损坏/)

  const animated = Buffer.from(lossyAlpha)
  animated[20] |= 2
  assert.throws(() => readWebpDimensions(animated), /素材损坏/)
  assert.throws(() => inspectActionSheet(animated, 192, 208), /而不是动态 WebP/)

  const mismatchedCanvas = Buffer.from(lossyAlpha)
  mismatchedCanvas[24] ^= 1
  const outOfBoundsChunk = Buffer.from(alpha)
  outOfBoundsChunk.writeUInt32LE(0xffffffff, 16)
  // RIFF length is correct, but the odd VP8L payload has no padding byte.
  const missingPadding = Buffer.from(opaque.subarray(0, -1))
  missingPadding.writeUInt32LE(missingPadding.length - 8, 4)
  for (const invalid of [mismatchedCanvas, outOfBoundsChunk, missingPadding]) {
    assert.throws(() => readWebpDimensions(invalid), /素材损坏/)
    assert.throws(() => inspectActionSheet(invalid, 192, 208), /文件已损坏/)
  }
})

test('copies source and isolates actions per role; restarts leave valid action available', async (t) => {
  const dir = await mkdtemp(join(tmpdir(),'pets-action-'))
  t.after(() => rm(dir,{force:true,recursive:true}))
  const original = join(dir,'spin.webp')
  const library = new LocalActionLibrary(dir)
  await writeFile(original,alpha)
  assert.deepEqual(await library.list(jingjing.id), [])
  const draft = await library.stage(jingjing,original)
  assert.equal(draft.frameCount,8)
  await assert.rejects(library.save(chibi.id,draft.draftId,'转圈',90),/过期/)
  await assert.rejects(library.save(jingjing.id,draft.draftId,'  ',90),/名称/)
  await assert.rejects(library.save(jingjing.id,draft.draftId,'转圈',39),/间隔/)
  // Save the validated snapshot, not a later file change.
  await writeFile(original,opaque)
  const action = await library.save(jingjing.id,draft.draftId,' 转圈 ',125)
  assert.equal(action.name,'转圈')
  assert.equal(action.frameMs,125)
  await assert.rejects(library.save(jingjing.id,draft.draftId,'转圈',90),/过期/)
  assert.deepEqual(await readFile(join(dir,'local-actions',jingjing.id,action.id,'sheet.webp')),alpha)
  await rm(original)
  const restarted = new LocalActionLibrary(dir)
  assert.deepEqual(await restarted.list(jingjing.id),[action])
  assert.deepEqual(await restarted.list(chibi.id),[])
  await assert.rejects(restarted.load(chibi.id,action.id))
  assert.equal((await restarted.load(jingjing.id,action.id)).imageUrl,draft.imageUrl)
})

test('cannot save broken or linked sources, and failed imports preserve existing actions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(),'pets-action-'))
  t.after(() => rm(dir,{force:true,recursive:true}))
  const good = join(dir,'good.webp')
  const damaged = join(dir,'damaged.webp')
  const link = join(dir,'link.webp')
  await writeFile(good,alpha)
  await writeFile(damaged,alpha.subarray(0,30))
  await symlink(good,link)
  const library = new LocalActionLibrary(dir)
  const first = await library.stage(jingjing,good)
  const action = await library.save(jingjing.id,first.draftId,'转圈',90)
  await assert.rejects(library.stage(jingjing,damaged),/损坏/)
  await assert.rejects(library.stage(jingjing,link),/读取/)
  await assert.rejects(library.list('../jingjing'),/无效/)
  assert.deepEqual(await library.list(jingjing.id),[action])
  assert.ok(await library.load(jingjing.id,action.id))
})

test('public action downloads verify bytes before caching and remain usable offline', async (t) => {
  const { createHash } = require('node:crypto')
  const { createPublicAssets, publicActionLocalId } = require('../build/public-assets.js')
  const id = 'a'.repeat(24)
  const path = '/uploads/files/pet-community-' + id + '-0.webp'
  const hash = createHash('sha256').update(alpha).digest('hex')
  const meta = { id, kind: 'action', name: '公开挥手', roleId: 'jingjing', frameWidth: 192, frameHeight: 208,
    frameCount: 8, frameMs: 90, files: [{ name: 'sheet.webp', path, bytes: alpha.length, sha256: hash }] }
  let good = false
  const client = createPublicAssets('https://fixture.test', async (url, opts) => {
    const u = new URL(url)
    assert.equal(u.origin, 'https://fixture.test')
    assert.equal(opts.credentials, 'omit')
    if (u.pathname === path) {
      assert.equal(opts.headers, undefined)
      return new Response(good ? alpha : Buffer.alloc(alpha.length))
    }
    return Response.json({ success: true, data: meta })
  })
  const entry = await client.manifest(id, 'action')
  await assert.rejects(client.download(entry), /校验/)
  await assert.rejects(client.download({ ...entry, files: [{ ...meta.files[0], path: '//other.test/' + id }] }), /地址/)
  good = true
  const downloaded = (await client.download(entry)).get('sheet.webp')
  const root = await mkdtemp(join(tmpdir(), 'pet-public-action-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const local = new LocalActionLibrary(root)
  const action = { id: publicActionLocalId(id), roleId: 'jingjing', name: meta.name,
    frameWidth: 192, frameHeight: 208, frameCount: 8, frameMs: 90 }
  assert.deepEqual(await local.installPublic(action, downloaded), action)
  assert.deepEqual(await local.installPublic(action, downloaded), action)
  const offline = new LocalActionLibrary(root)
  assert.deepEqual(await offline.list('jingjing'), [action])
  assert.equal((await offline.load('jingjing', action.id)).imageUrl, 'data:image/webp;base64,' + alpha.toString('base64'))
})

test('an older backend never receives a public asset as a generic upload', async () => {
  const { createPublicAssets } = require('../build/public-assets.js')
  const calls = []
  const client = createPublicAssets('https://fixture.test', async (url) => {
    calls.push(url)
    return Response.json({ message: 'Not Found' }, { status: 404 })
  })
  await assert.rejects(client.publish('fake', { kind: 'action' }, new Map([['sheet.webp', alpha]])))
  assert.deepEqual(calls, ['https://fixture.test/api/pets/assets?kind=action'])
})

test('random public cache uses all eligible pages, works offline and forgets delisted actions', async (t) => {
  const { RandomPublicActions } = require('../build/random-public-actions.js')
  const { createHash } = require('node:crypto')
  const dir = await mkdtemp(join(tmpdir(),'pets-random-public-'))
  t.after(() => rm(dir,{force:true,recursive:true}))
  const record = (ch, roleId=jingjing.id) => ({kind:'action',id:ch.repeat(24),roleId,name:'表情'+ch,
    frameWidth:192,frameHeight:208,frameCount:8,frameMs:110,files:[{ name:'sheet.webp',bytes:alpha.length,
      sha256:createHash('sha256').update(alpha).digest('hex') }]})
  const one=record('a'), two=record('b'), other=record('c',chibi.id), bad=record('e')
  let offline=false, removed=false, corrupt=false
  let manifests=[]
  const source={
    async list(_,before) {
      if (offline) throw new Error('offline')
      if (removed) return {items:[two]}
      return before ? {items:[two,bad]} : {items:[one,other],next:one.id}
    },
    async manifest(id) {manifests.push(id);return [one,two,other,bad].find((x)=>x.id===id)},
    async download(item) {return new Map([['sheet.webp',item.id===bad.id || corrupt ? opaque : alpha]])},
  }
  const lib=new RandomPublicActions(dir,source)
  await lib.refresh(jingjing,()=>true)
  assert.deepEqual(manifests,[one.id,two.id,bad.id])
  assert.deepEqual((await lib.choices(jingjing)).ids,[one.id,two.id])
  assert.deepEqual((await lib.choices(chibi)).ids,[])
  offline=true
  const restored=new RandomPublicActions(dir,source)
  await assert.rejects(restored.refresh(jingjing,()=>true),/offline/)
  assert.equal((await restored.load(jingjing,one.id)).frameMs,110)
  assert.equal(await restored.load(jingjing,other.id),undefined)
  await writeFile(join(dir,jingjing.id,two.id+'-'+two.files[0].sha256+'.webp'),Buffer.alloc(alpha.length))
  assert.equal(await restored.load(jingjing,two.id),undefined)
  offline=false;removed=true;corrupt=false
  await restored.refresh(jingjing,()=>true)
  assert.deepEqual((await restored.choices(jingjing)).ids,[two.id])
  assert.ok((await restored.load(jingjing,two.id)).imageUrl.startsWith('data:image/webp;base64,'))
  assert.equal(await restored.load(jingjing,one.id),undefined)
})

test('cache downloads reuse verified bytes and retain older offline content after a failed update', async (t) => {
  const { createHash } = require('node:crypto')
  const { createPublicAssets } = require('../build/public-assets.js')
  const { RandomPublicActions } = require('../build/random-public-actions.js')
  const root = await mkdtemp(join(tmpdir(), 'pets-versioned-cache-'))
  t.after(() => rm(root,{force:true,recursive:true}))
  const id='d'.repeat(24), path='/uploads/files/pet-community-'+id+'-0.webp'
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
  const v1={id, kind:'action', name:'旧版', roleId:jingjing.id, frameWidth:192, frameHeight:208, frameCount:8, frameMs:110,
    version:'1'.repeat(64), files:[{name:'sheet.webp',path,bytes:alpha.length,sha256:sha256(alpha)}]}
  const v2={...v1,name:'新版',frameMs:120,version:'2'.repeat(64),
    files:[{name:'sheet.webp',path,bytes:lossyAlpha.length,sha256:sha256(lossyAlpha)}]}
  let entry=v1, asset=alpha, downloads=0
  const client=createPublicAssets('https://fixture.test',async url=>{
    const u=new URL(url)
    if (u.pathname===path) { downloads++; return new Response(asset) }
    return Response.json({success:true,data:u.search ? {items:[entry]} : entry})
  })
  const installed=await client.download(v1,new Map([['sheet.webp',alpha]]))
  assert.equal(downloads,0,'download does not fetch an unchanged verified file')
  assert.deepEqual(installed.get('sheet.webp'),alpha)
  const lib=new RandomPublicActions(root,client)
  await lib.refresh(jingjing,()=>true)
  await lib.refresh(jingjing,()=>true)
  assert.equal(downloads,1,'unchanged version does not download again')
  entry=v2
  await lib.refresh(jingjing,()=>true)
  assert.equal((await lib.load(jingjing,id)).frameMs,110,'bad update preserves old timing and sheet')
  asset=lossyAlpha
  await lib.refresh(jingjing,()=>true)
  assert.equal((await lib.load(jingjing,id)).frameMs,120)
  assert.equal(downloads,3)
})

test('explicit cache cleanup only removes a confirmed downloaded action; own imports and published originals survive', async (t) => {
  const { publicActionLocalId } = require('../build/public-assets.js')
  const root = await mkdtemp(join(tmpdir(), 'pets-cache-clean-'))
  t.after(() => rm(root,{force:true,recursive:true}))
  const library = new LocalActionLibrary(root)
  const download='a'.repeat(24), original='b'.repeat(24)
  const old={roleId:jingjing.id,sourceRoleId:jingjing.id, name:'上一个版本',frameWidth:192,frameHeight:208,frameCount:8,
    frameMs:110,cacheVersion:'1'.repeat(64),cacheBytes:alpha.length}
  const a={...old,id:publicActionLocalId(download),publicAssetId:download,cacheDownloaded:true}
  const b={...old,id:publicActionLocalId(original),publicAssetId:original}
  await library.installPublic(a,alpha)
  await library.installPublic(b,alpha)
  const badUpdate={...a,name:'新动作',cacheVersion:'2'.repeat(64),cacheBytes:lossyAlpha.length}
  assert.throws(()=>library.installPublic(badUpdate,opaque),/透明/)
  assert.equal((await library.load(jingjing.id,a.id)).name,'上一个版本')
  await library.installPublic(badUpdate,lossyAlpha)
  assert.equal((await library.load(jingjing.id,a.id)).name,'新动作')
  await assert.rejects(library.clearPublicCache(jingjing.id,original,alpha.length,()=>true),/不是可清理/)
  await assert.rejects(library.clearPublicCache(jingjing.id,download,alpha.length,()=>true),/不是可清理/)
  await assert.rejects(library.clearPublicCache(jingjing.id,download,lossyAlpha.length,()=>false),/已切换/)
  await library.clearPublicCache(jingjing.id,download,lossyAlpha.length,()=>true)
  assert.deepEqual((await library.list(jingjing.id)).map(x=>x.id),[b.id])
})

test('manual, prewarmed and on-demand reads reuse only matching WebP bytes', async t => {
  const { createHash } = require('node:crypto')
  const { createPublicAssets } = require('../build/public-assets')
  const { RandomPublicActions } = require('../build/random-public-actions')
  const { reusableActionBytes } = require('../build/public-action-cache')
  const dir = await mkdtemp(join(tmpdir(), 'pets-cross-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const id = 'e'.repeat(24)
  const file = { name: 'sheet.webp', path: '/uploads/pet-community-' + id + '-0.webp',
    bytes: alpha.length, sha256: createHash('sha256').update(alpha).digest('hex') }
  const entry = { id, kind: 'action', roleId: 'jingjing', name: '小动作', frameWidth: 192,
    frameHeight: 208, frameCount: 8, frameMs: 90, files: [file] }
  let network = 0
  const client = createPublicAssets('https://fixture.test', async () => {
    network++; return new Response(alpha)
  })
  const warm = new RandomPublicActions(dir, { ...client, list: async () => ({ items: [entry] }), manifest: async () => entry })
  const manual = new LocalActionLibrary(dir)
  const { publicActionLocalId } = require('../build/public-assets')
  await manual.installPublic({ ...entry, id: publicActionLocalId(id), publicAssetId: id, sourceRoleId: entry.roleId }, alpha)
  await warm.refresh(jingjing, () => true, assetId => manual.readPublicBytes(jingjing.id, assetId))
  assert.equal(network, 0, 'prewarming can reuse the manual copy')
  const readWarm = () => warm.readCachedBytes(jingjing, id, file)
  assert.equal(await warm.readCachedBytes(chibi, id, file), undefined)
  assert.equal(await warm.readCachedBytes(jingjing, id, { ...file, sha256: '0'.repeat(64) }), undefined)
  const bytes = await reusableActionBytes(file, async () => Buffer.alloc(file.bytes), readWarm)
  assert.deepEqual(bytes, alpha, 'on-demand read ignores a corrupted manual copy and tries the prewarmed copy')
  await client.download(entry, new Map([[file.name, bytes]]))
  assert.equal(network, 0)
  await writeFile(join(dir, jingjing.id, id + '-' + file.sha256 + '.webp'), Buffer.alloc(file.bytes))
  assert.equal(await readWarm(), undefined)
  await client.download(entry)
  assert.equal(network, 1, 'download remains the fallback after both copies fail verification')
})
