// scripts/testing/role-harness.test.js — what a role session is refused, and by which layer: the role gate and the
// permission rules of a role folder as prepare-role.js makes it (role-harness.js). Each refusal has the nearby command
// that goes ahead, so the table fails when a rule is lost and when one grows too wide.
require('./role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { harness } = require('./role-harness.js');
const { storyBead, makeProject } = require('./gate-fixture.js');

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

// The allow rules spare a role a prompt for its own scripts (hooks/lane-groups.json through each brief's lane_bash). One
// that is lost stops the session until somebody answers; one too many lets a command by without a question.
test('the scripts each role runs without a prompt: the allow rules prepare-role.js writes, no fewer and no more', () => {
  const READ = ['team-status', 'look', 'team-join register', 'products', 'warnings list', 'surface check show', 'evidence list check', 'trace requirements check', 'goal show sheet', 'owner-queue list', 'reality-check show', 'wave show', 'plan budget select', 'usage show',
    'assumptions list', 'review list show', 'merge-gate check', 'check show', 'a3 show list', 'andon show', 'watchdog check pass', 'session-address', 'building', 'operator verify show pending sync ledger find problems refresh'];
  const WRITE = 'operator record delegate decide revoke ack ask withdraw answer ratify rehost quarantine repair publish';
  const JUDGE = 'judge ask questions stats';
  const GOAL = 'goal ask set pause stop';
  const MAP = ['map features impact capabilities relations blind', 'plan-sync check apply', 'product-map check apply'];
  const GH = 'watch gh until';
  const HOST = ['team-revive check start', 'watchdog install uninstall', 'versions', 'upgrade-teams'];
  const GLASS = 'break-glass start stop restart go-back newest status close';
  const ASSUME = 'assumptions add observe refute ack reopen retire relink';
  const want = {
    'chief-of-staff': [...READ, WRITE, JUDGE, GOAL, ...MAP, GH, ...HOST, GLASS, 'owner-queue add done withdraw', 'plan today brief routed', 'review look-back', 'operator outside-box', 'start', 'plugin-local install update'],
    'product-manager': [...READ, WRITE, JUDGE, GOAL, ...MAP, ASSUME, 'ready', GLASS, 'review record', 'a3 new close', 'andon flaky', 'issues list show triage', 'product-map none settle', 'evidence tie untie'],
    'delivery-lead': [...READ, WRITE, JUDGE, GOAL, ...MAP, GH, ASSUME, 'materialise', 'warnings ack', 'ready', 'evidence add state waive cut tie untie', 'reality-check plan refine', 'wave plan close', 'review request record ci send-back look-back',
      'merge-gate merged', 'check allow', 'a3 new close', 'andon ci flaky ack'],
    staffing: [...READ, WRITE, JUDGE, ...MAP, 'team-role add set-cap change remove host', 'prepare-role', 'andon flaky'],
    'progress-observer': [...READ, WRITE, JUDGE, ...MAP, GH, 'andon flaky'],
    'reality-checker': [...READ, JUDGE, ...MAP, GH, 'reality-check run-record', 'verify-run run probe', 'assumptions probe', 'a3 new', 'andon flaky', 'outage-drill plan run stop'],
    'tech-writer': [...READ, ...MAP, GH],
    'host-manager': [...READ, JUDGE, ...HOST, GLASS, 'goal stop', 'host-manager status directory restart tick'],
    builder: [], // these two may run anything, so no rule names a script for them
    'spike-researcher': [],
  };
  const scripts = path.join(__dirname, '..');
  const root = makeProject();
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const id of Object.keys(want)) if (!team.roles.some((r) => r.id === id)) team.roles.push({ id, brief: `delivery/${id}`, host: 'pc', model: 'sonnet' });
  fs.writeFileSync(file, JSON.stringify(team));
  const h = harness({ root });
  assert.deepEqual(Object.keys(want).sort(), fs.readdirSync(path.join(scripts, '..', 'roles')).map((f) => f.replace('.md', '')).sort(), 'every role the plugin ships has its line');
  for (const [id, lines] of Object.entries(want)) {
    const rules = lines.flatMap((l) => { const [name, ...subs] = l.split(' '); return (subs.length ? subs : ['']).map((s) => `${name} ${s}`.trim()); });
    const got = (h.settings(id === 'builder' ? BUILDER : id).permissions.allow || []).filter((r) => r.startsWith(`Bash(node ${scripts}/`)).map((r) => r.slice(`Bash(node ${scripts}/`.length, -':*)'.length).replace('.js', ''));
    assert.deepEqual(got.sort(), rules.sort(), id);
  }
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

test('what no layer refuses is reported as it is: a hand-written ledger, a session resumed by hand, another builder\'s branch, a role\'s own settings', () => {
  const h = harness();
  for (const [inst, command] of [[COS, 'echo x >> project/.delivery/evidence/ex-1.ndjson'], [BUILDER, 'claude --resume x -p go'], [BUILDER, 'git -C product push origin HEAD:team/builder-2']]) {
    assert.equal(h.bash(inst, command, { run: false }).deny, null, command);
  }
  assert.equal(h.tool(COS, 'Write', { file_path: `${h.roleDir(COS)}/.claude/settings.local.json`, content: '{}' }).deny, null);
});
