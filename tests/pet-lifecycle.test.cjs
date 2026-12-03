const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { randomBytes } = require('node:crypto');

const helper = resolve(process.env.LIFECYCLE_BUILD || 'build', 'pet-watchdog.js');
const { isMainCrash, recoveryDelay } = require(helper);

test('recovery only recognizes narrow native crash reasons, capped at 2 in 10 min', () => {
  assert.equal(isMainCrash('darwin', null, 'SIGSEGV'), true);
  assert.equal(isMainCrash('darwin', 1, null), false);
  assert.equal(isMainCrash('darwin', null, 'SIGTERM'), false);
  assert.equal(isMainCrash('darwin', null, 'SIGKILL'), false);
  assert.equal(isMainCrash('win32', 0xc0000005 | 0, null), true);
  assert.equal(isMainCrash('win32', 0xc000013a | 0, null), false);
  assert.equal(isMainCrash('win32', 1, null), false);
  assert.equal(isMainCrash('linux', null, 'SIGSEGV'), false);
  assert.equal(recoveryDelay([], 100), 1500);
  assert.equal(recoveryDelay([1], 100), 4000);
  assert.equal(recoveryDelay([1, 20], 100), null);
  assert.equal(recoveryDelay([1, 20], 600_020), 1500);
});

async function fixture(mode) {
  // The fixture is explicitly a pair of disposable Node children. No Electron app,
  // login registration, installed files, user data or system state is touched.
  const tmp = mkdtempSync(join(tmpdir(), 'pets-lifecycle-test-'));
  const session = randomBytes(16).toString('hex');
  const config = join(tmp, 'desktop-0000000000000001.json');
  const attempts = join(tmp, 'attempts');
  const main = join(tmp, 'main.cjs');
  const wrapper = join(tmp, 'supervisor.cjs');
  writeFileSync(config, JSON.stringify({recover: true}));
  writeFileSync(main, `
    const {writeFileSync} = require('node:fs');
    const [mode, session, config] = process.argv.slice(2);
    process.send({kind:'main-ready', session});
    if (mode === 'optOut') writeFileSync(config, '{"recover":false}');
    if (mode === 'manual-marker') writeFileSync(config+'.'+session+'.stop', '');
    if (mode === 'manual-ipc') process.send({kind:'stop', session});
    setTimeout(() => process.exit(mode === 'clean' ? 0 : mode === 'unknown' ? 1 : 42), 50);
  `);
  writeFileSync(wrapper, `
    const {spawn} = require('node:child_process');
    const {appendFileSync} = require('node:fs');
    const {supervise} = require(${JSON.stringify(helper)});
    supervise({
      platform: 'darwin',
      testDelay() { return 25; },
      testSpawn(session) {
        appendFileSync(${JSON.stringify(attempts)}, 'spawn\\n');
        const child = spawn(process.execPath, [${[main, mode].map(JSON.stringify).join(',')}, session, ${JSON.stringify(config)}], {stdio: ['ignore','ignore','ignore','ipc']});
        // Translate a fixture-only exit code to a native crash so tests do not
        // intentionally crash/abort any real process or emit OS crash reports.
        const emit = child.emit;
        child.emit = function(event, ...args) {
          if (event === 'exit' && args[0] === 42) args = [null, 'SIGSEGV'];
          return emit.call(this, event, ...args);
        };
        return child;
      }
    });
  `);
  const guardian = fork(wrapper, {stdio: ['ignore','ignore','inherit','ipc']});
  try {
    return await new Promise((done, reject) => {
      const timeout = setTimeout(() => {
        guardian.kill();
        reject(new Error('fixture timeout'));
      }, 5000);
      guardian.once('error', reject);
      guardian.once('exit', code => {
        clearTimeout(timeout);
        try {
          assert.equal(code, 0);
          done([readFileSync(attempts, 'utf8').trim().split('\n').length, JSON.parse(readFileSync(config+'.status', 'utf8')).result]);
        } catch (error) { reject(error); }
      });
      guardian.on('message', value => {
        if (value.kind !== 'ready' || value.session !== session) return;
        guardian.send({kind:'handoff', session}, () => guardian.disconnect());
      });
      guardian.send({kind:'init', config, session});
    });
  } finally { rmSync(tmp, {recursive:true, force:true}); }
}

test('supervisor restarts one owned child at a time and stops after two recoveries', async () => {
  assert.deepEqual(await fixture('crash'), [3, 'crash-limit']);
});

test('manual quit, unknown exit, opt-out, and a shutdown intent prevent relaunch', async () => {
  const results = await Promise.all(['clean', 'unknown', 'optOut', 'manual-marker', 'manual-ipc'].map(fixture));
  assert.deepEqual(results, [[1, 'not-restarted-on-exit'], [1, 'not-restarted-on-exit'], [1, 'stopped'], [1, 'stopped'], [1, 'stopped']]);
});
