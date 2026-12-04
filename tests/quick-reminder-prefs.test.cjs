const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')
const source = fs.readFileSync(path.join(__dirname, '../src/quick-reminder-prefs.ts'), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const box = { exports: {}, require: id => id === './quick-reminder-defaults' ? require('../build/quick-reminder-defaults') : require(id) }
vm.runInNewContext(code, box)
const { createQuickReminderPrefs, defaultQuickReminders, validateQuickReminders } = box.exports

test('quick reminder settings stay local, per account, and survive reopening with custom order', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-reminder-settings-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const p = createQuickReminderPrefs(dir)
  const a = 'a'.repeat(24), b = 'b'.repeat(24)
  const defaults = defaultQuickReminders()
  assert.equal(p.read(a).length, 5)
  assert.deepEqual(fs.readdirSync(dir), [])
  const personal = { id: 'custom-29ac0d64-d684-41c9-b2f1-841c20d516ac', title: ' 喂猫 ', text: ' 该喂猫啦 ', enabled: true }
  const edited = [{ ...defaults[1], enabled: false }, personal, { ...defaults[0], title: '休息', text: '休息一会' }]
  p.save(a, edited)
  const reopened = createQuickReminderPrefs(dir)
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.read(a))), [edited[0], {...personal, title: '喂猫', text: '该喂猫啦'}, edited[2]])
  assert.deepEqual(reopened.read(b), defaults)
  p.save(a, [])
  assert.equal(reopened.read(a).length, 0)
  assert.equal(reopened.read(b).length, 5)
  assert.throws(() => p.save('../private', edited), /账号无效/)
  assert.equal(fs.readdirSync(path.join(dir, 'chat-quick-reminders')).length, 1)
})

test('invalid edits cannot save duplicate IDs, blank text, unsafe controls, or oversized lists', () => {
  const [first, second] = defaultQuickReminders()
  for (const invalid of [[first, first], [null], [{ ...first, title: ' ' }], [{ ...first, text: 'x'.repeat(101) }],
    [{ ...first, text: 'abc\ndef' }], [first, { ...second, enabled: 'false' }], Array(25).fill(first)]) {
    assert.equal(validateQuickReminders(invalid), undefined)
  }
  assert.equal(validateQuickReminders([{ ...first, unintended: 'not saved' }])[0].unintended, undefined)
})
