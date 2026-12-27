// scripts/lib/role-hook.test.js — the settings entries of the role gate and its stub: written once, beside the user's
// own hooks, taken out when the stub cannot be written.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RH = require('./role-hook.js');

test('the entries are added once beside hooks the user wrote, and only the role gate\'s are ever taken out', () => {
  const mine = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './mine.sh' }] }], Notification: [{ hooks: [{ type: 'command', command: 'ding' }] }] };
  const once = RH.withRoleHooks(mine, '/p/x');
  assert.deepEqual(once.hooks.PreToolUse, [...mine.PreToolUse, ...RH.entries('/p/x').PreToolUse]);
  assert.deepEqual(once.hooks.Stop, RH.entries('/p/x').Stop);
  assert.deepEqual(RH.withRoleHooks(once.hooks, '/p/x').hooks, once.hooks, 'again changes nothing');
  assert.equal(RH.withRoleHooks(once.hooks, '/p/moved').hooks.PreToolUse.length, 2, 'a moved project replaces its entry');
  assert.deepEqual(RH.withRoleHooks(once.hooks, null).hooks, mine);
  assert.equal(RH.withRoleHooks(RH.entries('/p/x'), null).hooks, undefined);
  for (const odd of ['x', [], { PreToolUse: 'x' }]) { const r = RH.withRoleHooks(odd, '/p/x'); assert.ok(r.problem); assert.deepEqual(r.hooks, odd, 'left as the user wrote it'); }
});

test('459t.76: the Chief of Staff\'s folder alone has a prompt hook, and it is taken out with the rest', () => {
  const cos = RH.entries('/p/x', 'chief-of-staff');
  assert.deepEqual(cos.UserPromptSubmit, [{ hooks: [{ type: 'command', command: 'node', args: [RH.stubPath('/p/x'), 'prompt'], timeout: RH.TIMEOUT.prompt }] }]);
  assert.equal(RH.entries('/p/x', 'builder').UserPromptSubmit, undefined);
  assert.equal(RH.entries('/p/x').UserPromptSubmit, undefined);
  const once = RH.withRoleHooks(undefined, '/p/x', 'chief-of-staff');
  assert.deepEqual(once.hooks, cos);
  assert.deepEqual(RH.withRoleHooks(once.hooks, '/p/x', 'chief-of-staff').hooks, cos, 'again changes nothing');
  assert.equal(RH.withRoleHooks(once.hooks, null).hooks, undefined);
});

test('the entries never ask Claude Code to block on a failing hook, and the stub always exits 0', () => {
  const all = Object.values(RH.entries('/p/x', 'chief-of-staff')).flat().flatMap((g) => g.hooks);
  assert.equal(all.length, 3);
  for (const h of all) { assert.equal(h.onFailure, undefined); assert.ok(h.timeout > 0 && h.timeout <= 60); assert.equal(h.command, 'node'); }
  const exits = RH.stubBody('/p/x', '/plugin', null).match(/process\.exit\([^)]*\)|process\.exitCode[^;]*/g);
  assert.deepEqual(exits, ['process.exit(0)']);
  for (const [k, ms] of Object.entries(RH.LIMIT_MS)) assert.ok(ms < RH.TIMEOUT[k === 'stop' || k === 'prompt' ? k : 'pre'] * 1000, `${k}: the stub answers before Claude Code gives up on it`);
});

test('which commands the stub hands to the gate: every form that could merge or close, and not the ordinary ones', () => {
  const g = (c) => RH.gated(RH.flat(c));
  for (const c of ['gh pr merge 4', "'gh' pr 'merge' 4", 'gh api -X PUT repos/a/b/pulls/4/merge', 'gh api -X PUT repos/a/b/pulls/4/%6Derge', 'curl -X PUT https://api.github.com/repos/a/b/pulls/4/merge', 'g\\h pr merge 4']) assert.equal(g(c), 'merge', c);
  for (const c of ['bd close x', 'bd update x --status closed', 'bd done x', 'bd label add x state-verified']) assert.equal(g(c), 'close', c);
  for (const c of ['npm test', 'gh pr view 4', 'bd show x', 'bd update x --append-notes hi', 'git merge main', 'kill 1']) assert.equal(g(c), null, c);
  // when the gate fails, only what plainly is a merge is refused
  for (const c of ['gh pr merge 4', 'gh pr -R a/b merge 4', 'gh -R a/b pr merge 4', 'cd x && gh api -X PUT repos/a/b/pulls/4/merge']) assert.ok(RH.plainMerge(RH.flat(c)), c);
  for (const c of ['gh pr list --search merge', 'gh pr view 4 --json mergeable']) assert.ok(!RH.plainMerge(RH.flat(c)), c);
});

test('a stub that cannot be written is a problem said, not an error', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'role-hook-'));
  assert.equal(RH.ensureStub(root, '/plugin', null), null);
  assert.match(fs.readFileSync(path.join(root, '.delivery', 'bin', '.gitignore'), 'utf8'), /^\*$/m);
  const file = path.join(root, 'plain');
  fs.writeFileSync(file, '');
  assert.match(RH.ensureStub(file, '/plugin', null), /^cannot write the role gate's stub/);
});

test('a plain merge is told in time that grows with the text, in every form it had', () => {
  const t = Date.now();
  assert.equal(RH.plainMerge('gh merge '.repeat(RH.MAX_TEXT / 9)), false);
  assert.equal(RH.plainMerge(`gh ${'pr '.repeat(RH.MAX_TEXT / 3)}`), false);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
  assert.ok(RH.plainMerge(RH.flat('gh \\\n  pr \\\n merge 4')), 'a continued line');
});

test('a hooks value the entries cannot stand beside is named, with who corrects it', () => {
  for (const odd of ['x', [], null, { PreToolUse: 'x' }, { Stop: {} }]) {
    const r = RH.withRoleHooks(odd, '/p/x');
    assert.match(r.problem, /in \.claude\/settings\.local\.json is not (?:an object|a list); correct or delete it, then prepare the folder again/);
    assert.deepEqual(r.hooks, odd);
  }
  assert.equal(RH.hooksProblem(undefined), null);
  assert.equal(RH.hooksProblem({ Notification: 'x' }), null, 'an event the role gate does not use');
});

test('a folder prepared by an earlier version gets the question box in its hook when it is prepared again, once', () => {
  const old = RH.entries('/p');
  old.PreToolUse[0].matcher = '^(?:Bash|Monitor|PowerShell|mcp__.*[Mm]erge.*)$';
  const { hooks } = RH.withRoleHooks(old, '/p');
  assert.equal(hooks.PreToolUse.length, 1);
  const m = new RegExp(hooks.PreToolUse[0].matcher);
  assert.deepEqual(['AskUserQuestion', 'Bash', 'Read', 'PushNotification'].map((x) => m.test(x)), [true, true, false, false]);
});
