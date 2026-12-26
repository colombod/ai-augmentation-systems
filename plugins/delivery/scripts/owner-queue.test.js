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
  assert.deepEqual(batch.slice(0, 3), ['1 thing only you can do today:', '1. Sign in to the Vault website in Edge (Edge on your PC), open 0 min', '   Steps: Open the Vault website and sign in with any method you use']);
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
  const env = { CLAUDE_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'oq-cfg-')), DELIVERY_HOST: 'pc' };
  const record = (words, beads = ['x-1']) => R.recordDecision({ projectRoot: t.root, cite: t.say(words), quote: words, statement: 'owner decision', scope: { beads, labels: [], initiatives: [] }, by: COS }).id;
  const yes = record('yes, put the new search page live');
  const add = (over = {}, extra = []) => {
    const o = { kind: 'consent', what: 'Put the new search page on the live site.', role: 'product-manager', refusal: REFUSAL, record: yes, bead: 'x-1', ...over };
    return q.main(['add', ...Object.entries(o).filter(([, v]) => v !== null).flatMap(([k, v]) => [`--${k}`, v]), ...extra], { who: { root: t.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, env, deps: { live: [] } });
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
  assert.equal(row.steps, `You said "yes, put the new search page live" on ${day}. Open the chat "product-manager@x" in the Claude app and write there: "Yes, go ahead with this: Put the new search page on the live site".`);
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
  no({ bead: null }, /needs --bead/);
  no({ record: s.record('yes, put the old cart page live', ['x-2']) }, /not the owner's yes to this change: .* is not about x-1, its scope does not name it: ask the owner about this change/);
  no({ kind: 'account' }, /is --kind consent/);
  no({}, /leave out --where and --steps/, ['--where', 'the builder session']);
  no({}, /leave out --where and --steps/, ['--steps', 'type yes']);
  no({ refusal: 'The command failed.' }, /not a refusal by Claude Code's permission check/);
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
  assert.match(hand.out, /relay into another session.*--role, --refusal .* and --bead/);
});

test('459t.48: a second open step for the same role and item is refused and names the open one', () => {
  const s = refusedSetup();
  const first = s.add().out.split(':')[0];
  const again = s.add();
  assert.equal(again.code, 1, again.out);
  assert.ok(again.out.includes(`${first} is already open for product-manager (x-1)`), again.out);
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
  const r = require('./lib/owner-queue.js').add(root, { kind: 'consent', what: 'Put the new search page live', role: 'product-manager', refusal: REFUSAL, record: s.yes, bead: 'y-1' }, { instance: 'chief-of-staff', env: s.env, live: [] });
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

// 459t.56: the first real use of the refused step
const WORDS = (what) => `Chat product-manager@x: write "Yes, go ahead with this: ${what}"`;
const LINK = 'https://claude.ai/code/session_example1';
function linked() {
  const s = refusedSetup();
  const R = require('./lib/team-revive.js');
  const dir = path.join(s.env.CLAUDE_CONFIG_DIR, 'projects', R.projectKey(path.join(s.root, '..', 'x-team', 'product-manager')));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bridge-pointer.json'), JSON.stringify({ sessionId: 'session_example1' }));
  return s;
}

test('459t.56: the phone line names the whole change in the words to write, with the link, in at most 200 characters', () => {
  for (const [s, tail] of [[linked(), ` ${LINK}`], [refusedSetup(), '']]) {
    const room = 200 - WORDS('').length - tail.length;
    const long = s.add({ what: 'a'.repeat(room + 1) });
    assert.equal(long.code, 1, long.out);
    assert.match(long.out, new RegExp(`--what is too long for the phone: at most ${room} characters fit`));
    assert.deepEqual(s.open(), []);
    const r = s.add({ what: `${'a'.repeat(room)}.` });
    assert.equal(r.code, 0, r.out);
    const [row] = s.open();
    assert.equal(row.phone, `${WORDS('a'.repeat(room))}${tail}`);
    assert.equal(row.phone.length, 200);
    assert.ok(r.out.includes(`\nFor their phone: ${row.phone}\n`), r.out);
    assert.ok(row.steps.includes(`write there: "Yes, go ahead with this: ${'a'.repeat(room)}".`), row.steps);
  }
});

test('459t.56: the command says whether the role\'s session runs now, and takes the link from that session', () => {
  const s = refusedSetup();
  assert.match(s.add().out, /No session of product-manager runs now[\s\S]*an address for agents, not what the phone shows/);
  const t = refusedSetup();
  fs.mkdirSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'sessions'));
  fs.writeFileSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'sessions', '41.json'), JSON.stringify({ sessionId: 'a1', pid: 41, bridgeSessionId: 'session_running1' }));
  const live = [{ sessionId: 'a1', pid: 41, cwd: path.join(t.root, '..', 'x-team', 'product-manager'), name: 'product-manager-7f' }];
  const o = require('./lib/owner-queue.js').add(t.root, { kind: 'consent', what: 'Put it live', role: 'product-manager', refusal: REFUSAL, record: t.yes, bead: 'x-1' }, { instance: 'chief-of-staff', env: t.env, live });
  assert.match(o.checked, /^Checked now: product-manager has a running session, and the link is that session's\./);
  assert.match(o.row.where, /session_running1$/);
});

test('459t.56: the command reads the running sessions itself, from claude', () => {
  const s = refusedSetup();
  const seen = path.join(s.env.CLAUDE_CONFIG_DIR, 'asked');
  const bin = path.join(s.env.CLAUDE_CONFIG_DIR, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${seen}'\necho '[]'\n`, { mode: 0o755 });
  const r = require('./lib/owner-queue.js').add(s.root, { kind: 'consent', what: 'Put the new search page live', role: 'product-manager', refusal: REFUSAL, record: s.yes, bead: 'x-1' }, { instance: 'chief-of-staff', env: { ...process.env, ...s.env, DELIVERY_CLAUDE_BIN: bin } });
  assert.equal(r.ok, true, r.error);
  assert.match(fs.readFileSync(seen, 'utf8'), /^agents --json$/m);
});

test('459t.56: withdraw takes an open step off the list and keeps who, when and why', () => {
  const root = project();
  const id = run(root, 'chief-of-staff', SIGN_IN).out.split(':')[0];
  const no = (role, argv, why) => { const r = run(root, role, ['withdraw', ...argv]); assert.equal(r.code, 1, r.out); assert.match(r.out, why); };
  no('builder', [id, '--reason', 'old'], /by the Chief of Staff/);
  no(null, [id, '--reason', 'old'], /keeps the owner queue/);
  no('chief-of-staff', [id], /--reason is required/);
  no('chief-of-staff', [id, '--reason', 'token=abcdef123456'], /take the secret out/);
  assert.equal(run(root, 'chief-of-staff', ['withdraw', id, '--reason', 'the version it names is gone']).code, 0);
  assert.equal(run(root, 'chief-of-staff', ['list']).out, 'Nothing needs you today.');
  assert.match(run(root, 'chief-of-staff', ['list', '--all']).out, new RegExp(`withdrawn ${NOW} by chief-of-staff: the version it names is gone`));
  no('chief-of-staff', [id, '--reason', 'again'], /was withdrawn at/);
  assert.equal(run(root, 'chief-of-staff', ['done', id]).code, 1);
  // whoever added a step may withdraw it
  const Q = require('./lib/owner-queue.js');
  const own = Q.add(root, { kind: 'signin', what: 'Sign in', where: 'Edge', steps: 'sign in' }, { instance: 'builder' }).row.id;
  assert.equal(run(root, 'builder', ['withdraw', own, '--reason', 'not needed']).code, 0);
});

test('459t.56: a step that has the owner run a command is refused, and an open one is marked', () => {
  const root = project();
  const add = (where, steps) => run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', 'Renew the key', '--where', where, '--steps', steps]);
  const r = add('Your PC', 'Open a terminal and renew it');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /run a command in a terminal: an agent runs it[^\n]*say for a phone[^\n]*$/);
  assert.equal(add('the provider web page', 'Sign in, then edit the value only you hold in the settings page').code, 0);
  assert.equal(add('Claude app', 'Claude app: open Settings and sign in').code, 0);
  fs.appendFileSync(path.join(root, '.delivery', 'owner-queue', 'chief-of-staff.ndjson'), `${JSON.stringify({ type: 'step', id: 'o-old', kind: 'account', what: 'Update it', where: 'a terminal', steps: 'update', at: NOW })}\n`);
  for (const argv of [['list'], ['list', '--all']]) {
    const marked = run(root, 'chief-of-staff', argv).out.split('\n').filter((l) => l.includes('needs a terminal: withdraw or have an agent do it'));
    assert.equal(marked.length, 1, argv.join(' '));
    assert.match(marked[0], /Update it/);
  }
});

test('459t.56: a refused step is not marked for a word in what the owner said', () => {
  const s = refusedSetup();
  s.add({ record: s.record('yes, without the terminal please, put it live') });
  assert.equal(s.open().length, 1);
  assert.doesNotMatch(q.main(['list'], { who: { root: s.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' } }).out, /needs a terminal/);
});

// the role's sessions as claude lists them, each with its own file under sessions/
function sessions(t, live, files) {
  fs.mkdirSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'sessions'));
  for (const [name, j] of Object.entries(files)) fs.writeFileSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'sessions', `${name}.json`), JSON.stringify(j));
  const cwd = path.join(t.root, '..', 'x-team', 'product-manager');
  return require('./lib/owner-queue.js').add(t.root, { kind: 'consent', what: 'Put it live', role: 'product-manager', refusal: REFUSAL, record: t.yes, bead: 'x-1' },
    { instance: 'chief-of-staff', env: t.env, live: live.map((x) => ({ cwd, name: 'product-manager-7f', ...x })) });
}

test('459t.56: of two sessions the roster\'s own gives the link; with none of them its own, nothing is called checked', () => {
  const two = [{ sessionId: 'a1', pid: 41 }, { sessionId: 'b2', pid: 42 }];
  const files = { 41: { sessionId: 'a1', pid: 41, bridgeSessionId: 'session_first' }, 42: { sessionId: 'b2', pid: 42, bridgeSessionId: 'session_second' } };
  const t = refusedSetup();
  require('./lib/roster.js').registerInstance(t.root, { instance: 'product-manager', session_id: 'b2', host: 'pc' });
  const own = sessions(t, two, files);
  assert.match(own.row.where, /session_second$/);
  assert.match(own.checked, /^Checked now/);
  const none = sessions(refusedSetup(), two, files);
  assert.match(none.checked, /^Not checked: product-manager runs 2 sessions/);
  assert.doesNotMatch(none.row.where, /session_(first|second)/);
});

test('459t.56: a leftover file with the same pid does not give its old link', () => {
  const o = sessions(refusedSetup(), [{ sessionId: 'b2', pid: 41 }], { 1: { sessionId: 'a1', pid: 41, bridgeSessionId: 'session_old' }, 2: { sessionId: 'b2', pid: 90, bridgeSessionId: 'session_new' } });
  assert.match(o.row.where, /session_new$/);
  const p = sessions(refusedSetup(), [{ sessionId: 'b2', pid: 41 }], { 1: { sessionId: 'a1', pid: 41, bridgeSessionId: 'session_old' } });
  assert.doesNotMatch(p.row.where, /session_old/);
  assert.doesNotMatch(p.checked, /the link is that session's/);
});

test('459t.56: a role of another host is not checked from here, and nobody is told to start it', () => {
  const t = refusedSetup();
  t.env.DELIVERY_HOST = 'other';
  const o = sessions(t, [], {});
  assert.match(o.checked, /^Not checked: product-manager runs on pc\./);
  assert.doesNotMatch(o.checked, /team-revive/);
});

test('459t.56: what has the owner use a shell is refused, and a web step passes', () => {
  const Q = require('./lib/owner-queue.js');
  const step = (what, where, steps) => Q.stepProblem({ kind: 'account', what, where, steps });
  const [what, where, steps] = ['Renew the plan', 'the provider web page', 'sign in and choose Renew'];
  for (const [w, at, how] of [
    [what, where, 'Open PowerShell and type npm install'], [what, where, 'Open a shell and type claude login'], [what, where, 'In the command prompt, renew it'],
    [what, where, 'Use your terminal'], ['Run setup.sh in a terminal', where, steps], [what, 'a terminal', steps], [what, 'the Terminal app', steps],
    [what, where, 'claude login'], [what, where, '1. Open the folder\nsudo apt upgrade'], [what, where, '$ node setup.js'], [what, where, 'Type `claude login` there'],
    [what, where, 'npm install'], [what, where, 'ssh the-box'], [what, where, 'curl https://example.com'], [what, where, 'bash setup.sh'],
    [what, where, 'systemctl restart it'], [what, where, '```\nmake\n```'],
    [what, 'Your own terminal on the-box', 'renew it'], [what, where, 'Run: node setup.js --apply'], [what, where, 'run npm install']]) {
    assert.match(String(step(w, at, how).problem), /run a command in a terminal/, `${w} | ${at} | ${how}`);
  }
  for (const [w, at, how] of [
    [what, where, 'Run through the form'], [what, where, 'Run workflow: tap the green button'], [what, 'claude.ai', 'claude.ai settings: sign in'],
    [what, 'claude.ai', 'claude.ai'], [what, 'Terminal 3 website', 'Sign in on the Terminal 3 website'], [what, where, 'Open the Terminal 3 website'],
    [what, 'the payment terminal page', 'Open the payment terminal page and sign in'], [what, 'Claude app', 'Claude app: open Settings and sign in'],
    [what, where, 'Edit the value only you hold in the settings page'],
    [what, 'the Terminal app of the card provider', steps], [what, where, 'Claude app: open Settings'], [what, where, 'Run claude.ai in the browser']]) {
    assert.deepEqual(step(w, at, how), {}, `${w} | ${at} | ${how}`);
  }
});

// 459t.48: asked once, in the chat that does the step
test('459t.48: without a record the step is the question, and the phone line asks it with the step\'s product and the link', () => {
  const s = linked();
  const r = s.add({ record: null });
  assert.equal(r.code, 0, r.out);
  const [row] = s.open();
  assert.equal(row.phone, `x: Put the new search page on the live site? Answer Yes or No in the chat at this link: ${LINK}`);
  assert.equal(row.steps, 'Claude Code holds this until you say yes in that chat. Open the chat "product-manager@x" in the Claude app and answer the question at the end of its last message with Yes or No.');
  assert.ok(r.out.includes(`\nFor their phone: ${row.phone}\n`), r.out);
  assert.equal(row.record, undefined);
  const bare = refusedSetup();
  bare.add({ record: null });
  assert.equal(bare.open()[0].phone, 'x: Put the new search page on the live site? Answer Yes or No in the chat product-manager@x');
});

test('459t.48: the question on the phone is at most 200 characters, never cut, and holds no personal data', () => {
  const s = linked();
  const room = 200 - `x: ? Answer Yes or No in the chat at this link: ${LINK}`.length;
  const long = s.add({ record: null, what: 'a'.repeat(room + 1) });
  assert.equal(long.code, 1, long.out);
  assert.match(long.out, new RegExp(`at most ${room} characters fit`));
  const personal = s.add({ record: null, what: `Send the list to ${['someone', 'somewhere.net'].join('@')}` });
  assert.equal(personal.code, 1, personal.out);
  assert.match(personal.out, /holds personal data/);
  assert.deepEqual(s.open(), []);
  assert.equal(s.add({ record: null, what: 'a'.repeat(room) }).code, 0);
  assert.equal(s.open()[0].phone.length, 200);
});

test('459t.48: one open refused step per role, whatever the item, and list says how long it is open', () => {
  const s = refusedSetup();
  const first = s.add({ record: null }).out.split(':')[0];
  const other = s.add({ record: null, bead: 'x-2' });
  assert.equal(other.code, 1, other.out);
  assert.ok(other.out.includes(`${first} is already open for product-manager (x-1)`), other.out);
  const later = (min) => new Date(Date.parse(s.open()[0].at) + min * 60000).toISOString();
  for (const [min, said] of [[5, '5 min'], [185, '3 h'], [3 * 1440, '3 days']]) {
    for (const argv of [['list'], ['list', '--all']]) assert.match(run(s.root, 'chief-of-staff', argv, { now: later(min) }).out, new RegExp(`open ${said}`), argv.join(' '));
  }
});

test('459t.48: personal data in --what is refused with a record too', () => {
  const s = refusedSetup();
  const r = s.add({ what: `Send the list to ${['someone', 'somewhere.net'].join('@')}` });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /holds personal data/);
});

test('459t.48: a relay into a named chat is a relay too, and a web chat is not', () => {
  const Q = require('./lib/owner-queue.js');
  const step = (where, steps) => Q.stepProblem({ kind: 'account', what: 'Approve the change', where, steps });
  assert.match(String(step('the chat "delivery-lead@prod" in the Claude app', 'answer Yes there').problem), /relay/);
  assert.match(String(step('Claude app', 'answer Yes in chat builder-1@ex').problem), /relay/);
  for (const [where, steps] of [['the support chat on the provider site', 'ask to close the account'], ['the provider chat', `write from your address`], ['claude.ai chat', 'open a chat and sign in'],
    ['the provider site', `Use the chat ${['support', 'provider.net'].join('@')} links to`]]) assert.deepEqual(step(where, steps), {}, where);
});

// 459t.67: a deny rule in the role folder's own settings holds whatever the owner types
const BY_RULE = 'Permission to use Bash with command gh pr merge 12 --squash has been denied.';

test('459t.67: a refusal by the role folder\'s own deny rule is not listed, and the answer says what to do instead', () => {
  const s = refusedSetup();
  const says = /deny rule in the settings \(usually the role folder's own\).*no yes of the owner lifts it, so ask them nothing\. Message the Delivery Manager with the role and the rule that refused it: the step is another role's work, or, when the command only stood quoted in a text, the role writes that text with its file tool\./;
  const many = `Permission to use Bash with command cat > note.md <<'EOF'\ngh pr merge 12\nEOF has been denied.`;
  // its quoted command holds the check's words: the refusal that comes first is the one
  const holding = `Permission to use Bash with command echo 'denied by the Claude Code auto mode classifier' has been denied.`;
  const tools = ['AskUserQuestion', 'PushNotification', 'SendUserFile', 'Monitor'].map((t) => `Permission to use ${t} has been denied.`);
  for (const refusal of [BY_RULE, many, holding, ...tools, 'File is in a directory that is denied by your permission settings.', 'Permission to use Bash has been denied.', 'Permission to use mcp__computer-use__read_clipboard has been denied.']) {
    for (const over of [{ refusal }, { refusal, record: null }, { refusal, role: null, bead: null }]) {
      const r = s.add(over);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, says);
      assert.doesNotMatch(r.out, /Queue it with exact steps|Message the Delivery Manager: the team does it/);
    }
  }
  // written by hand as a step of its own, it is refused the same way
  for (const [where, steps] of [['in the builder session', `Type yes. ${BY_RULE}`], ['the Claude app', `Say yes: it shows "${BY_RULE}"`]]) {
    const r = s.add({ role: null, refusal: null, record: null }, ['--where', where, '--steps', steps]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, says);
  }
  assert.deepEqual(s.open(), []);
});

test('459t.67: the permission check\'s refusal and ordinary steps that say "denied" are still listed', () => {
  const s = refusedSetup();
  // the check's own refusal stays the owner's, also when its reason quotes the other one
  for (const quoted of [BY_RULE, 'File is in a directory that is denied by your permission settings.', 'Permission to use Monitor has been denied.']) {
    const quoting = s.add({ refusal: `${REFUSAL} The last call said: ${quoted}` });
    assert.equal(quoting.code, 0, quoting.out);
    assert.equal(s.open().length, 1);
    assert.equal(run(s.root, 'chief-of-staff', ['done', s.open()[0].id]).code, 0);
  }
  const root = project();
  for (const what of ['Sign in again: the store denied our last request', 'Allow the camera: permission to use it has been denied on the phone', 'Permission to use location has been denied, so allow it', 'Allow the microphone: it is denied by your permission settings on the phone']) {
    const r = run(root, 'chief-of-staff', ['add', '--kind', 'account', '--what', what, '--where', 'the Settings app on the phone', '--steps', 'Tap Privacy and allow the app']);
    assert.equal(r.code, 0, `${what}: ${r.out}`);
  }
});

// 459t.71: the list gives the link to tap, of the session that runs when it is printed
test('459t.71: list prints the current link as markdown, one for each session, and says when none is known', () => {
  const t = refusedSetup();
  const o = sessions(t, [{ sessionId: 'a1', pid: 41 }], { 41: { sessionId: 'a1', pid: 41, bridgeSessionId: 'session_first' } });
  assert.equal(o.ok, true, o.error);
  const cwd = path.join(t.root, '..', 'x-team', 'product-manager');
  fs.writeFileSync(path.join(t.env.CLAUDE_CONFIG_DIR, 'sessions', '42.json'), JSON.stringify({ sessionId: 'b2', pid: 42, bridgeSessionId: 'session_second' }));
  const list = (argv, live) => q.main(['list', ...argv], { who: { root: t.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, env: t.env, deps: { live } }).out;
  const now = [{ sessionId: 'b2', pid: 42, cwd, name: 'product-manager-8a' }];
  const link = '[product-manager@x](https://claude.ai/code/session_second)';
  assert.ok(list([], now).includes(`1. Put it live (${link}), open `), list([], now));
  assert.ok(list(['--all'], now).includes(`Put it live (${link})`));
  assert.equal(JSON.parse(list(['--json'], now))[0].chat, link);
  assert.doesNotMatch(list([], now), /session_first/);
  assert.match(list([], []), /1\. Put it live \(the chat "product-manager@x" in the Claude app, no link to it is known now\), open /);
});
