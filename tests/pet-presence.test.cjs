const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

function load(fetch) {
  const file = fs.readFileSync(path.join(__dirname, '..', 'src', 'pet-presence.ts'), 'utf8')
  const code = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, fetch, URL, Date, AbortSignal })
  return module.exports
}

test('presence requests cannot expand scope and reject unexpected server IDs', async () => {
  const a = 'a'.repeat(24), b = 'b'.repeat(24), c = 'c'.repeat(24)
  const scopeId = 'pet-group:' + a
  const { presenceScope, fetchPetPresence } = load(async (url, options) => {
    assert.equal(String(url), 'https://fixture.test/api/pets/presence')
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    assert.deepEqual(JSON.parse(options.body), { userIds: [a, b], conversationId: scopeId })
    return Response.json({ success: true, data: { knownIds: [a, c], onlineIds: [a, b, c] } })
  })
  assert.ok(!presenceScope([a], 'pet-friends:' + a + ':' + b))
  assert.ok(!presenceScope(['bad'], undefined))
  assert.ok(!presenceScope(new Array(51).fill(a), undefined))
  const data = await fetchPetPresence('https://fixture.test', 'fixture', presenceScope([a, a, b], scopeId))
  assert.deepEqual(JSON.parse(JSON.stringify(data)), { knownIds: [a], onlineIds: [a] })
})
