const { test } = require('node:test')
const assert = require('node:assert/strict')
const { actionRoleMatch, matchesActionFrames } = require('../build/action-compatibility')

test('unresolved old actions are distinct from unbound and other-role actions', () => {
  assert.equal(actionRoleMatch(undefined, 'jingjing'), 'unknown')
  assert.equal(actionRoleMatch('unbound', 'jingjing'), 'unbound')
  assert.equal(actionRoleMatch('chibi-glasses', 'jingjing'), 'other')
  assert.equal(actionRoleMatch('jingjing', 'jingjing'), 'match')
})

test('action geometry uses the selected role and accepts only valid playback metadata', () => {
  const role = { id: 'jingjing' }
  const motion = { frameWidth: 192, frameHeight: 208, frameCount: 8, frameMs: 90 }
  assert.equal(matchesActionFrames(motion, role), true)
  assert.equal(matchesActionFrames(motion, { ...role, cellWidth: 128 }), false)
  for (const metadata of [{ frameWidth: 128 }, { frameHeight: 192 }, { frameCount: 0 }, { frameCount: 61 },
    { frameCount: undefined }, { frameMs: 39 }, { frameMs: 1001 }, { frameMs: 100.5 }]) {
    assert.equal(matchesActionFrames({ ...motion, ...metadata }, role), false)
  }
})
