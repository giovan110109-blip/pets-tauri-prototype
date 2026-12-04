const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const build = process.env.PETS_ROLE_REFERENCE_BUILD || join(__dirname, '../build')
const { ROLE_MOTIONS, DEFAULT_ROLE, resolveRole } = require(join(build, 'roles.js'))
const {
  roleReferenceFrame, localRoleReferenceSheet, publicRoleReference, roleReferenceName, encodeRoleReference,
} = require(join(build, 'role-reference.js'))
const root = join(__dirname, '..')

test('all three builtins export original idle crop, including legacy atlas', async () => {
  for (const id of ['chibi-glasses', 'jingjing', 'xingjiuqi']) {
    const role = resolveRole(root, id)
    assert.equal(role.id, id)
    const frame = roleReferenceFrame(role)
    assert.deepEqual(frame, { sheet: 'spritesheet.webp', x: 0, y: 0, width: 192, height: 208 })
    const file = join(root, ...(role.motions ? ['assets', 'roles', id] : ['assets']), frame.sheet)
    assert.deepEqual(await localRoleReferenceSheet(root, role, frame), await readFile(file))
  }
})

test('public/installed custom references keep manifest cell sizes, positions and verified assets', async () => {
  const id = 'public-' + 'a'.repeat(32)
  const motion = { sheet: 'idle.webp', row: 2, frames: [3, 2, 1], delayMs: 200 }
  const manifest = { id, displayName: '旧名字', cellWidth: 160, cellHeight: 200,
    motions: { idle: motion, runRight: motion, runLeft: motion } }
  const descriptor = { manifest, roleId: id, frameWidth: 160, frameHeight: 200, name: '角色/<新名字>' }
  const { role, frame } = publicRoleReference(descriptor)
  assert.equal(role.displayName, descriptor.name)
  assert.deepEqual(frame, { sheet: 'idle.webp', x: 480, y: 400, width: 160, height: 200 })
  const sheet = await localRoleReferenceSheet(root, DEFAULT_ROLE, roleReferenceFrame(DEFAULT_ROLE))
  await assert.rejects(localRoleReferenceSheet(root, role, frame), /找不到/)
  assert.deepEqual(await localRoleReferenceSheet(root, { ...role, assetUrls: { 'idle.webp': 'data:image/webp;base64,' + sheet.toString('base64') } }, frame), sheet)
  assert.equal(roleReferenceName(role.displayName, frame), '角色  新名字-角色参考图-160x200.png')
  assert.throws(() => publicRoleReference({ ...descriptor, frameWidth: 192 }), /不匹配/)
  assert.throws(() => publicRoleReference({ ...descriptor, roleId: 'public-' + 'b'.repeat(32) }), /不匹配/)
  assert.throws(() => roleReferenceFrame({ ...role, motions: { idle: { ...motion, sheet: '../private.webp' } } }), /缺少/)
})

test('does not encode malformed sheets or bad crops, refuses non-PNG/wrong-size render output', async () => {
  const frame = roleReferenceFrame(DEFAULT_ROLE)
  const bytes = await localRoleReferenceSheet(root, DEFAULT_ROLE, frame)
  const render = async () => assert.fail('Invalid source should not reach decoder')
  await assert.rejects(encodeRoleReference({ ...frame, x: 100_000 }, bytes, render), /超出/)
  await assert.rejects(encodeRoleReference(frame, Buffer.from('wrong'), render), /损坏/)
  await assert.rejects(encodeRoleReference(frame, bytes, async () => null), /透明/)
  const png = Buffer.alloc(33)
  png.set(Buffer.from('89504e470d0a1a0a', 'hex'))
  png.writeUInt32BE(1, 16)
  png.writeUInt32BE(1, 20)
  await assert.rejects(encodeRoleReference(frame, bytes, async () => 'data:image/png;base64,' + png.toString('base64')), /原尺寸/)
  assert.ok(ROLE_MOTIONS.includes('idle'))
})
