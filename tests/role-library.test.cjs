const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { RoleLibrary, readWebpDimensions } = require('../build/role-library.js')
const root = path.join(__dirname, '..')
const template = path.join(root, 'assets/roles/jingjing')

function fixture(t) {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-role-test-'))
  t.after(() => fs.rmSync(storage, { recursive:true, force:true }))
  const source = path.join(storage, 'source')
  fs.cpSync(template, source, { recursive:true })
  const file = path.join(source, 'pet.json')
  const role = JSON.parse(fs.readFileSync(file))
  role.id = 'test-role'
  function save() { fs.writeFileSync(file, JSON.stringify(role)) }
  save()
  return { storage, source, role, save, newLibrary: () => new RoleLibrary(path.join(storage,'data'),root) }
}
test('full role import survives source deletion and preferences are isolated by account and visitor', async (t) => {
  const { newLibrary, source, storage } = fixture(t)
  const a = { id:'a',roleId:'jingjing' }, b = { id:'b',roleId:'xingjiuqi' }
  const roles = newLibrary()
  assert.equal(roles.current(a).id, 'jingjing')
  assert.equal(roles.current().id, 'xingjiuqi')
  let imageUrl
  await roles.importFolder(source, async (role) => {
    imageUrl = role.assetUrls[role.motions.idle.sheet]
    return imageUrl.startsWith('data:image/webp;base64,')
  })
  assert.equal(roles.current().id, 'xingjiuqi')
  await assert.rejects(roles.importFolder(source, async()=>true), /已存在/)
  roles.select('test-role', a)
  roles.select('chibi-glasses')
  fs.rmSync(source,{recursive:true})
  const restarted = newLibrary()
  assert.equal(restarted.current(a).assetUrls['spritesheet.webp'], imageUrl)
  assert.equal(restarted.current(b).id, 'xingjiuqi')
  assert.equal(restarted.current().id, 'chibi-glasses')
  assert.equal(restarted.list(a).find((x) => x.selected).id, 'test-role')
  fs.writeFileSync(path.join(storage,'data/imported-roles/test-role/spritesheet.webp'),'corrupt')
  assert.equal(restarted.current(a).id, 'jingjing')
})
test('rejected packages cannot mutate existing roles or preferences', async (t) => {
  const { newLibrary, source, role, save } = fixture(t)
  const lib = newLibrary()
  await assert.rejects(lib.importFolder(source,async()=>false), /无法解码/)
  assert.equal(lib.list().length, 3)
  role.motions.idle.frames = [31]; save()
  await assert.rejects(lib.importFolder(source,async()=>true), /超出图集/)
  role.motions.idle.frames = [0]
  role.motions.idle.sheet = '../spritesheet.webp'; save()
  await assert.rejects(lib.importFolder(source,async()=>true), /文件名无效/)
  role.motions.idle.sheet = 'missing.webp'; save()
  await assert.rejects(lib.importFolder(source,async()=>true), /missing\.webp/)
  role.motions.idle.sheet = 'spritesheet.webp'; role.id = 'chibi-glasses'; save()
  await assert.rejects(lib.importFolder(source,async()=>true), /已被内置角色/)
  assert.equal(lib.current().id, 'xingjiuqi')
})
test('dimensions come from the WebP bitstream and invalid containers are rejected', () => {
  const bytes = fs.readFileSync(path.join(template,'spritesheet.webp'))
  const { width,height } = readWebpDimensions(bytes)
  assert.ok(width > 512 && height > 512)
  assert.throws(() => readWebpDimensions(bytes.subarray(0,-1)), /静态 WebP/)
  assert.throws(() => readWebpDimensions(Buffer.from('<svg/>')), /静态 WebP/)
})

test('public role installs atomically and stays usable after restarting offline', async (t) => {
  const { source, newLibrary } = fixture(t)
  const before = newLibrary()
  const { manifest, parts } = await before.readForPublish(source, async () => true)
  const entry = { ...manifest, id: 'public-' + 'a'.repeat(32) }
  await assert.rejects(before.installPublic(entry, parts, async () => false), /无法解码/)
  assert.throws(() => before.candidate(entry.id), /找不到/)
  await before.installPublic(entry, parts, async () => true)
  before.select(entry.id)
  fs.rmSync(source, { force: true, recursive: true })
  const offline = newLibrary()
  assert.equal(offline.current().id, entry.id)
  assert.equal(offline.current().displayName, manifest.displayName)
  const wrong = new Map(parts)
  wrong.set('../foreign.webp', Buffer.from('invalid'))
  await assert.rejects(offline.installPublic({ ...entry, id: 'public-' + 'b'.repeat(32) }, wrong, async () => true), /文件名无效/)
  assert.equal(offline.current().id, entry.id)
})
