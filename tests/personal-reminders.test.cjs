const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

function loadSource(name) {
  const file = fs.readFileSync(path.join(__dirname, '..', 'src', name + '.ts'), 'utf8')
  const code = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => id === './role-action-assembly' ? loadSource('role-action-assembly') : require(id) })
  return module.exports
}
const { readReminderConfig, readReminderRules } = loadSource('reminder-config')
const { getDueReminders, initialPersonalReminderRules } = loadSource('schedule')
const plain = (value) => JSON.parse(JSON.stringify(value))
const local = (hour, minute) => new Date(2026, 11, 2, hour, minute).getTime()
const matching = { id: 'personal', title: '  休息  ', body: ' 起身走走。 ', enabled: true, motion: 'stretch',
  schedule: { kind: 'fixed', days: [3, 3], times: ['09:30', '09:30'] } }

test('local rules are canonical and bounded, including empty/off', () => {
  assert.deepEqual(plain(readReminderRules([])), [])
  assert.deepEqual(plain(readReminderRules([{ ...matching, extraneous: 'ignored' }])), [{
    ...matching, title: '休息', body: '起身走走。', schedule: { kind: 'fixed', days: [3], times: ['09:30'] },
  }])
  assert.equal(readReminderRules([matching, matching]), undefined)
  assert.equal(readReminderRules([{ ...matching, motion: 'unknown' }]), undefined)
  assert.equal(readReminderRules([{ ...matching, schedule: { kind: 'fixed', days: [], times: ['09:30'] } }]), undefined)
  assert.equal(readReminderRules([{ ...matching, schedule: { kind: 'fixed', days: [3], times: ['24:00'] } }]), undefined)
  assert.equal(readReminderRules(new Array(28).fill(matching)), undefined)
})

test('the offline scheduler uses personal rules, suppresses defaults if rules were deleted and deduplicates', () => {
  const now = local(9, 30)
  const extras = { lastCheck: now - 10, effectiveAt: 0, replaceBuiltins: true }
  const rules = readReminderRules([matching])
  const result = getDueReminders(now, now - 10, [], { ...extras, rules })
  assert.deepEqual(result.map((notice) => notice.reminder.id).join(','), 'personal')
  assert.deepEqual(plain(getDueReminders(now, now - 10, [result[0].key], { ...extras, rules })), [])
  assert.deepEqual(plain(getDueReminders(now, now - 10, [], { ...extras, rules: [] })), [])
  assert.deepEqual(plain(getDueReminders(now, now - 10, [], { ...extras, rules, effectiveAt: now + 1 })), [])
})

test('one-time schedules retain restart recovery but newly saved or switched account past rules do not trigger', () => {
  const at = local(9, 30)
  const now = at + 2000
  const rule = { ...matching, schedule: { kind: 'once', at: new Date(at).toISOString() } }
  const extras = { rules: [rule], lastCheck: now, effectiveAt: now, replaceBuiltins: true }
  assert.equal(getDueReminders(now, now, [], extras)[0].reminder.id, 'personal')
  assert.deepEqual(plain(getDueReminders(now, now, [], { ...extras, onceEffectiveAt: now })), [])
})

test('cached admin reminder versions are imported locally with prior baseline notices and keys', () => {
  const rules = readReminderRules(initialPersonalReminderRules(readReminderConfig({ revision: 4, rules: [matching] }).rules))
  assert.deepEqual(rules.map((rule) => rule.id).join(','), 'good-morning,lunch,end-of-day,personal')
  const now = local(9, 30)
  const original = getDueReminders(now, now - 1, [], { rules: null, lastCheck: now - 1, effectiveAt: 0 })
  const after = getDueReminders(now, now - 1, [original[0].key], { rules, lastCheck: now - 1, effectiveAt: 0, replaceBuiltins: true })
  assert.equal(after.map((n) => n.reminder.id).join(','), 'personal')
})
