// scripts/lib/timed.test.js — run with: node --test scripts/lib/timed.test.js
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('./timed.js');

test('what a program left running behind it goes when the program has ended', async () => {
  const r = await run('sh', ['-c', 'sleep 30 >/dev/null 2>&1 </dev/null & echo $$']);
  assert.equal(r.ok, true);
  let there = true;
  for (let i = 0; i < 50 && there; i++) { try { process.kill(-Number(r.out), 0); await new Promise((d) => { setTimeout(d, 100); }); } catch (err) { there = false; } }
  assert.equal(there, false);
});

test('run ends at its limit, also for a program that will not end when asked, with everything it started; and says why', async () => {
  const from = Date.now();
  const [deaf, gone, bad, fed] = await Promise.all([
    run('sh', ['-c', 'trap "" TERM; echo $$; sleep 30 & while :; do sleep 1; done'], { ms: 300 }),
    run('/nonexistent/program', []),
    run('sh', ['-c', 'echo "warning: x" >&2; echo "Error: locked" >&2; exit 3']),
    run('cat', [], { input: 'said' }),
  ]);
  assert.ok(Date.now() - from < 5000);
  assert.deepEqual([deaf.ok, deaf.timedOut, deaf.why], [false, true, 'no answer within 300 ms']);
  // its whole group is stopped: a stopped one may still wait to be collected, so it is given a moment
  const group = Number(deaf.out.trim());
  let there = true;
  for (let i = 0; i < 50 && there; i++) { try { process.kill(-group, 0); await new Promise((r) => { setTimeout(r, 100); }); } catch (err) { there = false; } }
  assert.equal(there, false, 'nothing it started is left');
  assert.equal(gone.missing, true);
  assert.equal(bad.why, 'Error: locked');
  assert.deepEqual(fed, { ok: true, out: 'said' });
});
