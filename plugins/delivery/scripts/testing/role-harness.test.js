// scripts/testing/role-harness.test.js — what a role session is refused, and by which layer: the role gate and the
// permission rules of a role folder as prepare-role.js makes it (role-harness.js). Each refusal has the nearby command
// that goes ahead, so the table fails when a rule is lost and when one grows too wide.
require('./role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./role-harness.js');
const { storyBead } = require('./gate-fixture.js');

const BUILDER = 'builder-1';
const COS = 'chief-of-staff';
const PM = 'product-manager';
const DM = 'delivery-lead';
const GATE = ['role gate'];
const RULE = ['permission rule'];
const BOTH = ['role gate', 'permission rule'];
const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

test('shell commands: what each layer refuses, and the same words where they are allowed', () => {
  const h = harness({ beads: { 'ex-1': storyBead({ id: 'ex-1' }), 'ex-2': { id: 'ex-2', labels: ['task'] } }, prs: { 478: { headRefOid: H1, headRefName: 'team/builder-1', state: 'OPEN' } } });
  const rows = [
    // merges
    [BUILDER, 'gh pr merge 478 --squash', BOTH],
    [PM, 'gh api -X PUT repos/example/example/pulls/478/merge', BOTH],
    [DM, 'gh pr merge 478 --squash', GATE],
    [BUILDER, 'gh pr view 478', []],
    // the default branch is the gate's; a role that does not build has no push at all
    [BUILDER, 'cd product && git push https://github.com/example/example HEAD:main', GATE],
    [BUILDER, 'cd product && git push https://github.com/example/example HEAD:team/builder-1', []],
    [COS, 'git push origin HEAD:team/x', RULE],
    // a story closes with its evidence; other work closes
    [BUILDER, 'bd close ex-1 --reason done', GATE],
    [BUILDER, 'bd label add ex-1 state-verified', GATE],
    [BUILDER, 'bd close ex-2 --reason done', []],
    // commands kept from a role that does not build
    ...['rm -rf notes', 'curl https://example.com', 'wget https://example.com', 'sudo ls'].flatMap((c) => [[COS, c, RULE], [BUILDER, c, []]]),
    // every role: a process outside the session's own unit, and the plugin's own install
    ...['systemd-run --user sleep 1', 'echo x | at now', 'crontab -l', 'setsid sleep 1', 'claude plugin install delivery', 'claude plugin update delivery'].flatMap((c) => [[COS, c, RULE], [BUILDER, c, RULE]]),
    [BUILDER, 'claude plugin list', []],
    [BUILDER, 'npm test', []],
  ];
  for (const [inst, command, by] of rows) assert.deepEqual(h.bash(inst, command, { run: false }).by, by, `${inst}: ${command}`);
});

test('other tools: the question box, the role marker, browsers', () => {
  const h = harness();
  const rows = [
    [BUILDER, 'AskUserQuestion', {}, RULE], [COS, 'AskUserQuestion', {}, []],
    [BUILDER, 'PushNotification', {}, RULE], [PM, 'PushNotification', {}, []],
    [BUILDER, 'Edit', { file_path: `${h.roleDir(BUILDER)}/.delivery-role.json` }, RULE],
    [BUILDER, 'Write', { file_path: `${h.roleDir('builder-2')}/.delivery-role.json` }, RULE],
    [BUILDER, 'Write', { file_path: `${h.roleDir(BUILDER)}/product/a.js` }, []],
    [COS, 'mcp__claude-in-chrome__navigate', {}, RULE], ['reality-checker', 'mcp__claude-in-chrome__navigate', {}, []],
    [BUILDER, 'mcp__github__merge_pull_request', {}, GATE],
  ];
  for (const [inst, tool, input, by] of rows) assert.deepEqual(h.tool(inst, tool, input).by, by, `${inst}: ${tool}`);
});

test('what no layer refuses is reported as it is: another\'s claim, a hand-written ledger, a session resumed by hand, another builder\'s branch, a role\'s own settings', () => {
  const h = harness({ beads: { 'ex-1': storyBead({ id: 'ex-1' }) } });
  for (const [inst, command] of [['builder-2', 'bd update ex-1 --claim'], [COS, 'echo x >> project/.delivery/evidence/ex-1.ndjson'], [BUILDER, 'claude --resume x -p go'], [BUILDER, 'git -C product push origin HEAD:team/builder-2']]) {
    assert.equal(h.bash(inst, command, { run: false }).deny, null, command);
  }
  assert.equal(h.tool(COS, 'Write', { file_path: `${h.roleDir(COS)}/.claude/settings.local.json`, content: '{}' }).deny, null);
});
