// scripts/lib/fresh-session-env.test.js — where a role session the plugin starts compacts (459t.76).
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { compactEnv } = require('./fresh-session-env.js');

const V = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const at = (env, team) => compactEnv(env, team)[V];

test('459t.76: compact_at_tokens: the default, the team\'s value, 0 for Claude Code\'s own setting, anything else the default', () => {
  assert.equal(at({}, null), '150000');
  assert.equal(at({}, {}), '150000');
  assert.equal(at({}, { compact_at_tokens: 200000 }), '200000');
  assert.equal(at({}, { compact_at_tokens: 100000 }), '100000');
  assert.equal(at({}, { compact_at_tokens: 0 }), undefined);
  for (const bad of [99999, -1, '200000', 150000.5, null]) assert.equal(at({}, { compact_at_tokens: bad }), '150000', JSON.stringify(bad));
});

test('459t.76: a value the user has in their environment stays; one a plugin start set is set again from team.json', () => {
  for (const team of [{}, { compact_at_tokens: 200000 }, { compact_at_tokens: 0 }]) assert.equal(at({ [V]: '500000' }, team), '500000');
  // a role session starts another (the Chief of Staff revives a role): what it inherited is not the user's own
  const inherited = compactEnv({}, {});
  assert.equal(at(inherited, { compact_at_tokens: 200000 }), '200000');
  assert.equal(at(inherited, { compact_at_tokens: 0 }), undefined);
  // and a value the user sets inside such a session is theirs again
  assert.equal(at({ ...inherited, [V]: '300000' }, {}), '300000');
});
