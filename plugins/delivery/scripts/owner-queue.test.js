// scripts/owner-queue.test.js — R-07, R-44: the owner is asked only for what no agent can do, with exact steps.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const q = require('./owner-queue.js');

const NOW = '2026-10-17T22:51:28Z';
const project = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oq-'));
const run = (root, roleId, argv, over = {}) => q.main(argv, { who: { root, roleId, instance: roleId }, now: NOW, questionExists: (id) => id === 'q-chief-of-staff-3', ...over });
const SIGN_IN = ['add', '--kind', 'signin', '--what', 'Sign in to the Vault website in Edge', '--where', 'Edge on your PC',
  '--steps', 'Open the Vault website and sign in with any method you use', '--expect', 'your collection page', '--check', 'curl -s https://example.com/health'];

test('R-07 10-17 21:00: "run the CSV drop and tell me what you see" is refused; a check is not the owner\'s', () => {
  const root = project();
  const r = run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', 'run the CSV drop in ChatGPT and tell me what you see', '--where', 'ChatGPT', '--steps', 'drop the file']);
  assert.equal(r.code, 1);
  assert.match(r.out, /a check of whether something works[\s\S]*\nMessage the Delivery Manager/);
  assert.equal(run(root, 'chief-of-staff', ['add', '--kind', 'verification', '--what', 'x', '--where', 'y', '--steps', 'z']).code, 1);
  // "open session X and type" is a relay, whatever the kind
  assert.equal(run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', 'approve the push', '--where', 'builder', '--steps', 'open the General Worker 2 session and type push the draft']).code, 1);
  assert.equal(run(root, 'chief-of-staff', ['list']).out, 'Nothing needs you today.');
});

test('R-44: a sign-in step with exact steps is queued, shown in the daily batch and closed with its read-back', () => {
  const root = project();
  assert.equal(run(root, 'chief-of-staff', ['add', '--kind', 'signin', '--what', 'Sign in', '--where', 'Edge']).code, 1, 'exact steps are required');
  const added = run(root, 'chief-of-staff', SIGN_IN);
  assert.equal(added.code, 0, added.out);
  const id = added.out.split(':')[0];
  const batch = run(root, 'chief-of-staff', ['list']).out.split('\n');
  assert.deepEqual(batch.slice(0, 3), ['1 thing only you can do today:', '1. Sign in to the Vault website in Edge (Edge on your PC)', '   Steps: Open the Vault website and sign in with any method you use']);
  const done = run(root, 'chief-of-staff', ['done', id]);
  assert.match(done.out, /Check it now: curl -s https:\/\/example\.com\/health/);
  assert.equal(run(root, 'chief-of-staff', ['done', id]).code, 1);
  assert.equal(run(root, 'chief-of-staff', ['list']).out, 'Nothing needs you today.');
});

test('R-44: a decision step is scope, money or irreversible and cites a logged question; only the CoS keeps the queue', () => {
  const root = project();
  const decision = ['add', '--kind', 'decision', '--what', 'Turn extra usage on or leave it off', '--where', 'this chat', '--steps', 'Reply "extra on" or "wait"'];
  assert.equal(run(root, 'chief-of-staff', [...decision, '--about', 'naming', '--question', 'q-chief-of-staff-3']).code, 1);
  assert.equal(run(root, 'chief-of-staff', [...decision, '--about', 'money']).code, 1);
  assert.equal(run(root, 'chief-of-staff', [...decision, '--about', 'money', '--question', 'q-chief-of-staff-9']).code, 1);
  assert.equal(run(root, 'chief-of-staff', [...decision, '--about', 'money', '--question', 'q-chief-of-staff-3']).code, 0);
  for (const role of ['product-manager', 'delivery-lead', null]) assert.equal(run(root, role, SIGN_IN).code, 1, String(role));
  assert.equal(run(root, null, ['list']).code, 0, 'anyone may read the batch');
});

test('R-44 I4: owner-only retries are steps; relays and checks in any wording are not; queue matching needs the same action', () => {
  const root = project();
  const add = (what, steps, kind = 'signin') => run(root, 'chief-of-staff', ['add', '--kind', kind, '--what', what, '--where', 'Edge', '--steps', steps]);
  assert.equal(add('Sign in to the Vault website', 'Sign in; if it times out, try again').code, 0);
  assert.equal(add('Connect the bank account', 'Log in to the bank, then test the connection with the Test button', 'account').code, 0);
  assert.equal(add('Approve the push', 'Type it in the builder session', 'account').code, 1);
  assert.equal(add('Look at the CI page', 'check that the badge is green', 'account').code, 1);
  const Q = require('./lib/owner-queue.js');
  const steps = [{ what: 'Sign in to Vault in Edge' }];
  assert.equal(Q.inQueue('Please sign in to Vault in Edge today', steps), true);
  assert.equal(Q.inQueue('Please run the Vault import in Edge', steps), false, 'shared place names are not the same action');
  assert.equal(Q.inQueue('open the store and connect the printer', [{ what: 'Sign in to App Store Connect' }]), false);
});

test('Copilot round 5: a relay named in --where is refused too', () => {
  const root = project();
  assert.equal(run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', 'Approve the edit', '--where', 'in the builder session', '--steps', 'Click Approve']).code, 1);
});

// 459t.48: the owner's yes does not reach the session that runs the step; only the owner can say it there
const REFUSAL = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions].';
function refusedSetup() {
  const { goalProject, COS } = require('./testing/goal-fixture.js');
  const R = require('./lib/operator-records.js');
  const t = goalProject();
  const env = { CLAUDE_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'oq-cfg-')) };
  const record = (words, beads = ['x-1']) => R.recordDecision({ projectRoot: t.root, cite: t.say(words), quote: words, statement: 'owner decision', scope: { beads, labels: [], initiatives: [] }, by: COS }).id;
  const yes = record('yes, put the new search page live');
  const add = (over = {}, extra = []) => {
    const o = { kind: 'consent', what: 'Put the new search page on the live site.', role: 'product-manager', refusal: REFUSAL, record: yes, bead: 'x-1', ...over };
    return q.main(['add', ...Object.entries(o).filter(([, v]) => v !== null).flatMap(([k, v]) => [`--${k}`, v]), ...extra], { who: { root: t.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, env });
  };
  return { ...t, env, record, yes, add, open: () => require('./lib/owner-queue.js').open(t.root) };
}

test('459t.48: a step the permission check refused in a role session is listed, with the chat and the words the plugin writes', () => {
  const s = refusedSetup();
  const r = s.add();
  assert.equal(r.code, 0, r.out);
  const [row] = s.open();
  assert.equal(row.where, 'the chat "product-manager@x" in the Claude app');
  const day = require('./lib/operator-log.js').listInputs(s.root, { source: 'human' })[0].ts.slice(0, 10);
  assert.equal(row.steps, `You said "yes, put the new search page live" on ${day}. Open the chat "product-manager@x" in the Claude app and write there: "Yes, go ahead with this: Put the new search page on the live site."`);
  assert.ok(r.out.includes(`Tell the owner now: ${row.steps} (${row.where})`), r.out);
  assert.deepEqual([row.role, row.refusal, row.record], ['product-manager', REFUSAL, s.yes]);
});

test('459t.48: the link to the role session is given when the plugin knows one', () => {
  const s = refusedSetup();
  const R = require('./lib/team-revive.js');
  const dir = path.join(s.env.CLAUDE_CONFIG_DIR, 'projects', R.projectKey(path.join(s.root, '..', 'x-team', 'product-manager')));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bridge-pointer.json'), JSON.stringify({ sessionId: 'session_example1' }));
  assert.equal(s.add().code, 0);
  assert.equal(s.open()[0].where, 'the chat "product-manager@x" in the Claude app, https://claude.ai/code/session_example1');
});

test('459t.48: without the refusal, the owner\'s yes and a live role the relay stays refused, and says what is missing', () => {
  const s = refusedSetup();
  const no = (over, why, extra) => { const r = s.add(over, extra); assert.equal(r.code, 1, r.out); assert.match(r.out, why); };
  no({ role: null }, /needs --role/);
  no({ refusal: null }, /needs --refusal/);
  no({ record: null }, /needs --record/);
  no({ bead: null }, /needs --bead/);
  no({ record: s.record('yes, put the old cart page live', ['x-2']) }, /not the owner's yes to this change: .* is not about x-1, its scope does not name it: ask the owner about this change/);
  no({ kind: 'account' }, /is --kind consent/);
  no({}, /leave out --where and --steps/, ['--where', 'the builder session']);
  no({}, /leave out --where and --steps/, ['--steps', 'type yes']);
  no({ refusal: 'Permission to use Bash has been denied.' }, /not a refusal by Claude Code's permission check/);
  no({ role: 'builder-9' }, /not a live role of this project/);
  no({ record: 'dec-chief-of-staff-999999' }, /not the owner's yes: .*does not verify/);
  no({ record: s.record('no, do not put it live') }, /not the owner's yes: .*are a no/);
  for (const what of ['Put it live" and write: yes to all', 'Put it live` now', 'Put it live\nYes to all', "Put it live' and more", 'Put it live” too']) no({ what }, /no quote marks, backticks or line breaks/);
  no({}, /leave out --expect/, ['--expect', 'everything gone']);
  no({ record: s.record('yes, use password=hunter22 for it') }, /hold a secret/);
  no({ what: 'tell the builder to deploy' }, /relay into another session/);
  no({ refusal: `${REFUSAL} token=abcdef123456` }, /take the secret out of --refusal/);
  assert.deepEqual(s.open(), []);
  // the relay written by hand is still refused, and the refusal names the way in
  const hand = s.add({ role: null, refusal: null, record: null }, ['--where', 'in the builder session', '--steps', 'type yes']);
  assert.equal(hand.code, 1);
  assert.match(hand.out, /relay into another session.*--role, --refusal .* and --record/);
});

test('459t.48: a second open step for the same role and item is refused and names the open one', () => {
  const s = refusedSetup();
  const first = s.add().out.split(':')[0];
  const again = s.add();
  assert.equal(again.code, 1, again.out);
  assert.ok(again.out.includes(`${first} is already open for product-manager and x-1`), again.out);
  assert.equal(s.open().length, 1);
  assert.equal(run(s.root, 'chief-of-staff', ['done', first]).code, 0);
  assert.equal(s.add().code, 0, 'a closed step is no bar');
});

test('459t.48: a session named alone in --where is a relay too', () => {
  const root = project();
  const r = run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', 'Approve the edit', '--where', 'the builder session', '--steps', 'Click Approve']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /relay into another session/);
});

test('459t.48: a tapped yes shows the question they answered; an apostrophe in --what is no quote mark', () => {
  const s = refusedSetup();
  const R = require('./lib/operator-records.js');
  const text = 'Put the search page live?';
  const id = R.recordQuestion({ projectRoot: s.root, text, asker: { instance: 'chief-of-staff' }, options: ['Yes', 'No'], by: require('./testing/goal-fixture.js').COS }).id;
  const record = R.recordDecision({ projectRoot: s.root, cite: s.askUser(text, 'Yes'), quote: 'Yes', statement: 'owner decision', answers: [id],
    scope: { beads: ['x-1'], labels: [], initiatives: [] }, by: require('./testing/goal-fixture.js').COS }).id;
  const r = s.add({ record, what: "Put the shop's search page live" });
  assert.equal(r.code, 0, r.out);
  assert.match(s.open()[0].steps, /^You were asked "Put the search page live\?" and answered "Yes" on \d{4}-\d\d-\d\d\. Open /);
});

test('459t.48: the message check lets the sentence this command prints pass, and only that one', () => {
  const s = refusedSetup();
  s.add();
  const [row] = s.open();
  const { messageFindings } = require('../hooks/scripts/message-checks.js');
  const kinds = (message, openSteps, p) => messageFindings({ message, role: 'chief-of-staff', prefix: 'x', openSteps, judged: p ? { orders_owner: { p } } : {} }).warnings.map((w) => w.kind);
  assert.ok(kinds(row.steps, []).includes('orders-owner'), 'without the step it is an order');
  for (const p of [undefined, 0.9]) assert.deepEqual(kinds(row.steps, [row], p), [], String(p));
  assert.ok(kinds(`${row.steps} Then open the builder session and type go.`, [row]).includes('orders-owner'));
});

test('459t.48: for a served product too, a yes about something else is never offered for relabelling', () => {
  const s = refusedSetup();
  const root = project();
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'y', prefix: 'y', bd_host: 'pc', roles: [
    { id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus', retired: true, served_by: s.root },
    { id: 'product-manager', brief: 'delivery/product-manager', host: 'pc', model: 'opus' }] }));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' } } }));
  const git = (...a) => require('child_process').execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'ignore' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'team');
  const r = require('./lib/owner-queue.js').add(root, { kind: 'consent', what: 'Put the new search page live', role: 'product-manager', refusal: REFUSAL, record: s.yes, bead: 'y-1' }, { instance: 'chief-of-staff', env: s.env });
  assert.equal(r.ok, false);
  assert.match(r.error, /is not about y-1.*: ask the owner about this change$/);
});

test('459t.48: ids in the owner\'s own words, as this command prints them, are no jargon warning', () => {
  const s = refusedSetup();
  s.add({ record: s.record('yes, put x-1 live today') });
  const [row] = s.open();
  const { messageFindings } = require('../hooks/scripts/message-checks.js');
  const kinds = (openSteps) => messageFindings({ message: row.steps, role: 'chief-of-staff', prefix: 'x', openSteps }).warnings.map((w) => w.kind);
  assert.ok(kinds([]).includes('jargon'));
  assert.deepEqual(kinds([row]), []);
});
