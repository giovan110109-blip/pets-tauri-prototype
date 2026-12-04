const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')
const vm = require('node:vm')

test('official reminder animation resolves only for the active role and a verified bounded image', async () => {
  const file = path.join(__dirname, '../src/official-actions.ts')
  const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  const bytes = Buffer.from('test-binary')
  const id = 'coffee-v1'
  const base = '/api/pets/quick-reminders/actions/' + id
  const ref = { id, roleKey: 'jingjing', manifestPath: base + '/manifest' }
  const calls = []
  let corrupt = false
  vm.runInNewContext(js, { exports, require: id => id === './bounded-response' ? require('../build/bounded-response') : require(id), Buffer, AbortSignal, Response,
    fetch: async (url, opts) => {
      calls.push([url, opts.method, opts.body ? JSON.parse(opts.body) : undefined])
      assert.equal(opts.headers.Authorization, 'Bearer fixture-token')
      assert.equal(opts.redirect, 'error')
      if (opts.method === 'PUT') return Response.json({ success: true })
      if (url.endsWith('/manifest')) return Response.json({ success: true, data: {
        id, roleKey: 'jingjing', sheetPath: base + '/sheet.webp',
        sha256: corrupt ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
        cellWidth: 192, cellHeight: 208, columns: 2, motion: { row: 0, frames: [0, 1], delayMs: [150, 450] },
      } })
      return new Response(bytes)
    } })
  const actions = exports.createOfficialActions('https://example.invalid', () => ({ width: 384, height: 208 }))
  assert.equal(await actions.load(ref, 'xingjiuqi', 'fixture-token'), undefined)
  assert.equal(await actions.load({ ...ref, manifestPath: 'https://evil.invalid/example' }, 'jingjing', 'fixture-token'), undefined)
  assert.deepEqual(calls, [])
  assert.equal(await actions.reportRole('fixture-token', 'jingjing', undefined, 'bootstrap'), true)
  assert.equal(await actions.reportRole('fixture-token', 'jingjing', undefined, 'bootstrap'), true)
  assert.equal(await actions.reportRole('fixture-token', 'jingjing', undefined, 'selection'), true)
  assert.deepEqual(calls.map(([, ,body]) => body.source), ['bootstrap','selection'])
  const good = await actions.load(ref, 'jingjing', 'fixture-token')
  assert.equal(good.roleId, 'jingjing')
  assert.equal(good.delays.join(','), '150,450')
  assert.equal(calls.length, 4)
  assert.strictEqual(await actions.load(ref, 'jingjing', 'fixture-token'), good)
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map(([,method]) => method), ['PUT','PUT','GET','GET'])
  actions.clear(); corrupt = true
  assert.equal(await actions.load(ref, 'jingjing', 'fixture-token'), undefined)
})
