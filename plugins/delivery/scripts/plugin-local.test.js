'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, main } = require('./plugin-local.js');

test('plugin-local: install and update always carry --scope local for delivery@ai-augmentation-systems', () => {
  for (const verb of ['install', 'update']) {
    assert.deepEqual(plan([verb], '/r').argv, ['plugin', verb, 'delivery@ai-augmentation-systems', '--scope', 'local']);
    assert.equal(plan([verb], '/r').cwd, '/r');
    assert.equal(plan([verb, '--dir', '/x/role', '--scope', 'local']).cwd, '/x/role');
    assert.deepEqual(plan([verb, '-s', 'local'], '/r').argv.slice(-2), ['--scope', 'local']);
  }
});

test('plugin-local: refuses every other scope, verb and argument', () => {
  for (const a of [['install', '--scope', 'user'], ['install', '-s', 'user'], ['update', '--scope=user'], ['install', '--scope', 'project'], ['install', '--scope'], ['enable'], ['install', 'other@m'], [], ['install', '--dir']]) {
    assert.ok(plan(a, '/r').error, JSON.stringify(a));
  }
});

test('plugin-local: runs claude with the planned argv in the folder (fake claude), prints what it ran, refuses without running', () => {
  const calls = [];
  const lines = [];
  const code = main(['install', '--dir', '/x/role'], { bin: 'fakeclaude', run: (b, a, o) => { calls.push([b, a, o.cwd]); return { status: 0 }; }, out: (s) => lines.push(s), err: (s) => lines.push(s) });
  assert.equal(code, 0);
  assert.deepEqual(calls, [['fakeclaude', ['plugin', 'install', 'delivery@ai-augmentation-systems', '--scope', 'local'], '/x/role']]);
  assert.match(lines[0], /fakeclaude plugin install delivery@ai-augmentation-systems --scope local/);
  const bad = main(['install', '--scope', 'user'], { run: () => { throw new Error('must not run'); }, err: (s) => lines.push(s) });
  assert.equal(bad, 2);
});
