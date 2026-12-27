// scripts/lib/fresh-session-env.test.js — where a role session the plugin starts compacts (459t.76).
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { compactEnv } = require('./fresh-session-env.js');

const V = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const at = (env, team) => compactEnv(env, team)[V];

test('459t.76: compact_at_tokens: the default, the team\'s value from 180000, 0 for Claude Code\'s own setting, anything else the default', () => {
  assert.equal(at({}, null), '220000');
  assert.equal(at({}, {}), '220000');
  assert.equal(at({}, { compact_at_tokens: 300000 }), '300000');
  assert.equal(at({}, { compact_at_tokens: 180000 }), '180000');
  assert.equal(at({}, { compact_at_tokens: 0 }), undefined);
  for (const bad of [179999, 150000, -1, '200000', 220000.5, null]) assert.equal(at({}, { compact_at_tokens: bad }), '220000', JSON.stringify(bad));
});

test('459t.76: a start sets the variable from team.json whatever the starter carries; 0 takes it out', () => {
  assert.equal(at({ [V]: '500000' }, {}), '220000');
  assert.equal(at({ [V]: '500000' }, { compact_at_tokens: 200000 }), '200000');
  const given = { A: '1', [V]: '500000' };
  assert.deepEqual(compactEnv(given, { compact_at_tokens: 0 }), { A: '1' });
  assert.equal(given[V], '500000', 'the copy, not the caller\'s own');
  assert.deepEqual(compactEnv({ A: '1' }, {}), { A: '1', [V]: '220000' });
});
