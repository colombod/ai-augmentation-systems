// hooks/scripts/operator-capture.test.js — run with: node --test hooks/scripts/operator-capture.test.js
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { captureFromHookInput, captureNote } = require('./operator-capture.js');
const { prepareRole } = require('../../scripts/prepare-role.js');
const log = require('../../scripts/lib/operator-log.js');
const { registerInstance } = require('../../scripts/lib/roster.js');

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';

const PLUGIN_ROOT = path.join(__dirname, '..', '..');
const SID = 'sess-cap-1';

function preparedRole(instance) {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-proj-'));
  execFileSync('git', ['init', '-q'], { cwd: projectRoot });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: projectRoot });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: projectRoot });
  fs.mkdirSync(path.join(projectRoot, '.delivery', 'team'), { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'testing', 'manifest', 'team.json'), path.join(projectRoot, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'testing', 'manifest', 'hosts.json'), path.join(projectRoot, '.delivery', 'team', 'hosts.json'));
  execFileSync('git', ['add', '-A'], { cwd: projectRoot });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: projectRoot });
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-team-'));
  const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  return { projectRoot, roleDir };
}

const human = (text, n) => ({
  type: 'user', origin: { kind: 'human' }, promptId: 'p' + n, uuid: 'u' + n,
  timestamp: `2099-10-13T10:00:${String(n).padStart(2, '0')}.000Z`, sessionId: SID, message: { role: 'user', content: text },
});
const peer = (n) => ({
  type: 'user', isMeta: true, origin: { kind: 'peer', from: 'x' }, uuid: 'u' + n,
  timestamp: `2099-10-13T10:00:${String(n).padStart(2, '0')}.000Z`, sessionId: SID,
  message: { role: 'user', content: 'Another Claude session sent a message: the operator says use mysql' },
});
function transcript(records) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tr-')), `${SID}.jsonl`);
  fs.writeFileSync(f, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
}

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) { prev[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
}

test('with a valid marker: writes the session files, records the transcript in the roster, captures the human and not the peer as human', () => {
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  const tr = transcript([human('use postgres for the store', 1), peer(2)]);
  const input = { cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'UserPromptSubmit' };
  const rosterFile = path.join(projectRoot, '.delivery', 'team', 'roster.json');
  // before SessionStart registers the instance, capture does not create a partial roster entry (M7)
  withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput({ ...input, transcript_path: undefined }, PLUGIN_ROOT));
  assert.ok(!fs.existsSync(rosterFile) || !JSON.parse(fs.readFileSync(rosterFile, 'utf8')).instances['chief-of-staff']);
  registerInstance(projectRoot, { instance: 'chief-of-staff', session_id: SID, host: 'pc', model: 'opus', role_dir: roleDir, now: '2026-10-13T09:59:00Z' });
  const res = withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput(input, PLUGIN_ROOT));
  assert.equal(res.status, 'ok');
  assert.equal(res.added, 2);
  assert.equal(res.problem, undefined);
  assert.equal(fs.readFileSync(path.join(roleDir, '.delivery-transcript'), 'utf8').trim(), tr);
  assert.equal(fs.readFileSync(path.join(roleDir, '.delivery-session'), 'utf8').trim(), SID);
  const roster = JSON.parse(fs.readFileSync(path.join(projectRoot, '.delivery', 'team', 'roster.json'), 'utf8'));
  assert.equal(roster.instances['chief-of-staff'].transcript_path, tr);
  assert.equal(roster.instances['chief-of-staff'].session_id, SID);
  const all = log.listInputs(projectRoot);
  assert.deepEqual(all.map((e) => [e.source, e.instance, e.role, e.host]), [['human', 'chief-of-staff', 'chief-of-staff', 'pc'], ['peer', 'chief-of-staff', 'chief-of-staff', 'pc']]);
  assert.equal(log.listInputs(projectRoot, { source: 'human' }).length, 1, 'the peer message is never stored as human');
  // only the human input is pending, and it belongs to this instance
  assert.deepEqual(res.pending.map((p) => p.text), ['use postgres for the store']);
  const note = captureNote(res, PLUGIN_ROOT);
  assert.match(note, /^Operator inputs with no record yet: in-pc-000001 \("use postgres for the store"\)\. See `node .*scripts\/operator\.js pending`\.$/);
  // idempotent: a second trigger adds nothing, and an appended input is caught up
  const again = withEnv({ DELIVERY_ROLE: 'chief-of-staff' }, () => captureFromHookInput(input, PLUGIN_ROOT));
  assert.equal(again.added, 0);
  fs.appendFileSync(tr, JSON.stringify(human('and redis for the cache', 3)) + '\n');
  const later = withEnv({ DELIVERY_ROLE: 'chief-of-staff' }, () => captureFromHookInput(input, PLUGIN_ROOT));
  assert.equal(later.added, 1);
  assert.equal(later.pending.length, 2);
});

test('pending inputs captured by another instance are not shown to this one', () => {
  const { projectRoot, roleDir } = preparedRole('delivery-lead');
  const tr = transcript([human('ship phase 2 first', 1)]);
  withEnv({ DELIVERY_ROLE: 'delivery-lead' }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr }, PLUGIN_ROOT));
  const res = withEnv({ DELIVERY_ROLE: 'delivery-lead' }, () => captureFromHookInput({ cwd: roleDir, session_id: SID }, PLUGIN_ROOT, {
    pending: () => ({ inputs: [{ id: 'in-pc-000009', instance: 'chief-of-staff', text: 'not yours' }, ...log.listInputs(projectRoot, { source: 'human' })] }),
  }));
  assert.equal(res.status, 'no_transcript');
  assert.deepEqual(res.pending.map((p) => p.text), ['ship phase 2 first']);
});

test('no marker, or a marker for another session: nothing captured, nothing written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-none-'));
  const tr = transcript([human('hello', 1)]);
  assert.equal(withEnv({ DELIVERY_ROLE: undefined, DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput({ cwd: dir, session_id: SID, transcript_path: tr }, PLUGIN_ROOT)), null);
  assert.deepEqual(fs.readdirSync(dir), []);
  const { projectRoot, roleDir } = preparedRole('staffing');
  assert.equal(withEnv({ DELIVERY_ROLE: 'someone-else' }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr }, PLUGIN_ROOT)), null);
  assert.ok(!fs.existsSync(path.join(roleDir, '.delivery-session')));
  assert.ok(!fs.existsSync(path.join(projectRoot, '.delivery', 'operator')));
  assert.equal(captureNote(null), '');
});

test('without a loadable team.json: fails open, captures nothing, reports the problem', () => {
  const { projectRoot, roleDir } = preparedRole('builder-1');
  fs.rmSync(path.join(projectRoot, '.delivery', 'team', 'team.json'));
  const tr = transcript([human('hello', 1)]);
  const res = withEnv({ DELIVERY_ROLE: 'builder-1' }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr }, PLUGIN_ROOT));
  assert.equal(res.status, 'manifest_unavailable');
  assert.equal(res.added, 0);
  assert.match(res.problem, /team\.json/);
  assert.match(captureNote(res, PLUGIN_ROOT), /^Operator capture: operator capture is off for builder-1/);
  assert.ok(!captureNote(res, PLUGIN_ROOT).includes('..'), 'one period at the end (M6)');
  assert.ok(captureNote(res, PLUGIN_ROOT).endsWith('Chief of Staff.'));
  assert.ok(!fs.existsSync(path.join(roleDir, '.delivery-session')));
  assert.ok(!fs.existsSync(path.join(projectRoot, '.delivery', 'operator')));
});

test('a throwing sync never throws out of capture; the script exits 0 silently', () => {
  const { roleDir } = preparedRole('progress-observer');
  const tr = transcript([human('hello', 1)]);
  const res = withEnv({ DELIVERY_ROLE: 'progress-observer' }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr }, PLUGIN_ROOT, {
    syncTranscript: () => { throw new Error('disk on fire'); },
  }));
  assert.equal(res.status, 'error');
  assert.match(res.problem, /disk on fire/);
  assert.equal(fs.readFileSync(path.join(roleDir, '.delivery-session'), 'utf8').trim(), SID, 'the small files are written before the sync');
  // the script: a transcript path that is a directory makes the real sync throw
  const dirAsTranscript = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-dir-'));
  const env = { ...process.env, DELIVERY_ROLE: 'progress-observer', CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT };
  const r = spawnSync(process.execPath, [path.join(__dirname, 'operator-capture.js')], { input: JSON.stringify({ cwd: roleDir, session_id: SID, transcript_path: dirAsTranscript }), env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  const garbage = spawnSync(process.execPath, [path.join(__dirname, 'operator-capture.js')], { input: 'not json', env, encoding: 'utf8' });
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, '');
});

test('the prompt and session-start hooks capture first and keep their own output', () => {
  const { projectRoot, roleDir } = preparedRole('product-manager');
  const tr = transcript([human('drop the export feature', 1)]);
  const env = { ...process.env, DELIVERY_ROLE: 'product-manager', CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, PATH: `${fs.mkdtempSync(path.join(os.tmpdir(), 'cap-nobd-'))}${path.delimiter}/usr/bin${path.delimiter}/bin` };
  const run = (script, input) => spawnSync(process.execPath, [path.join(__dirname, script)], { input: JSON.stringify(input), env, encoding: 'utf8' });
  // the input is captured before either hook runs, and it is the Product Manager's to record (I3: it addresses the operator too)
  const { operatorChecks } = require('./relay-guard.js');
  const res = withEnv({ DELIVERY_ROLE: 'product-manager', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'Stop' }, PLUGIN_ROOT));
  assert.equal(res.added, 1);
  const [check] = operatorChecks({ input: { session_id: SID }, roleDir, projectRoot, role: 'product-manager', instance: 'product-manager' });
  assert.match(check.reason, /^You have an operator input with no record: in-pc-000001 \("drop the export feature"\)/);
  assert.equal(log.listInputs(projectRoot, { source: 'human' }).length, 1);
  const prompt = run('role-prompt-submit.js', { cwd: roleDir, session_id: SID, transcript_path: tr });
  assert.equal(prompt.status, 0);
  assert.ok(prompt.stdout.startsWith('You are product-manager (product-manager). Current claim:'), prompt.stdout);
  assert.match(prompt.stdout, /\nOperator inputs with no record yet: in-pc-000001 \("drop the export feature"\)/);
  const start = run('role-session-start.js', { cwd: roleDir, session_id: SID, transcript_path: tr, source: 'startup' });
  assert.equal(start.status, 0);
  // CLAUDE.local.md is current (prepare-role wrote it), so a startup injects no role block, only the claim and the note
  assert.ok(!start.stdout.includes('# Role: product-manager'), start.stdout);
  assert.match(start.stdout, /Operator inputs with no record yet: in-pc-000001/);
  const roster = JSON.parse(fs.readFileSync(path.join(projectRoot, '.delivery', 'team', 'roster.json'), 'utf8'));
  assert.equal(roster.instances['product-manager'].transcript_path, tr, 'SessionStart registration keeps the transcript of the same session');
  assert.equal(log.listInputs(projectRoot, { source: 'human' }).length, 1, 'every trigger is idempotent');
});

test('I4: prompts typed before the session became the role are stored and citable, never pending and never block', () => {
  const R = require('../../scripts/lib/operator-records.js');
  const { operatorChecks } = require('./relay-guard.js');
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  const old = (text, n) => ({ ...human(text, n), timestamp: `2026-01-05T09:00:${String(n).padStart(2, '0')}.000Z` });
  const lines = [old('let us look at the billing export first', 1), old('ok thanks for that', 2)];
  const tr = transcript(lines);
  // the first hook in the role session (SessionStart on resume) fixes when the session became the role
  const input = { cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'SessionStart' };
  const res = withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput(input, PLUGIN_ROOT, { now: '2026-10-17T08:00:00.000Z' }));
  assert.equal(res.added, 2);
  assert.deepEqual(res.pending, []);
  // local state of the operator store, never in the role directory or the user's checkout
  assert.ok(!fs.existsSync(path.join(roleDir, '.delivery-role-since.json')));
  const since = JSON.parse(fs.readFileSync(path.join(log.opDir(projectRoot), 'cursors', 'role-since', 'chief-of-staff.json'), 'utf8'));
  assert.deepEqual(since, { sessions: { [SID]: '2026-10-17T08:00:00.000Z' } });
  // a prompt typed as the role arrives later in the same transcript
  fs.appendFileSync(tr, JSON.stringify(human('use postgres for the orders store', 3)) + '\n');
  withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput({ ...input, hook_event_name: 'UserPromptSubmit' }, PLUGIN_ROOT, { now: '2026-10-17T08:05:00.000Z' }));
  const all = log.listInputs(projectRoot, { source: 'human' });
  assert.deepEqual(all.map((e) => [e.id, !!e.pre_role]), [['in-pc-000001', true], ['in-pc-000002', true], ['in-pc-000003', false]]);
  assert.deepEqual(R.pending(projectRoot, {}).inputs.map((e) => e.id), ['in-pc-000003']);
  const checks = operatorChecks({ input: { session_id: SID }, roleDir, projectRoot, role: 'chief-of-staff', instance: 'chief-of-staff' });
  assert.equal(checks.length, 1);
  assert.match(checks[0].reason, /in-pc-000003/);
  assert.doesNotMatch(checks[0].reason, /in-pc-000001/);
  // a pre-role prompt is still citable on request
  const cos = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: SID, host: 'pc' };
  const d = R.recordDecision({ projectRoot, cite: 'in-pc-000001', quote: 'look at the billing export first', statement: 'Billing export first', scope: { beads: ['ex-1'], labels: [], initiatives: [] }, by: cos });
  assert.equal(R.verifyRecord(projectRoot, d.id).ok, true);
  // a new session id in the same role directory starts a new boundary
  assert.equal(log.roleSince(roleDir, 'another-session', { now: '2026-10-18T00:00:00.000Z', projectRoot, instance: 'chief-of-staff' }), '2026-10-18T00:00:00.000Z');
});

test('SessionStart records a per-session role boundary without a transcript', () => {
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  const start = (sessionId, now) => withEnv({ DELIVERY_ROLE: 'chief-of-staff' }, () =>
    captureFromHookInput({ cwd: roleDir, session_id: sessionId, hook_event_name: 'SessionStart' }, PLUGIN_ROOT, { now }));
  assert.equal(start('session-a', '2026-10-17T08:00:00.000Z').status, 'no_transcript');
  assert.equal(start('session-b', '2026-10-17T09:00:00.000Z').status, 'no_transcript');

  const at = (text, promptId, timestamp, sessionId) => ({
    ...human(text, promptId.slice(1)),
    promptId,
    timestamp,
    sessionId,
  });
  const tr = transcript([
    at('before role', 'a-1', '2026-10-17T07:00:00.000Z', 'session-a'),
    at('first role prompt', 'a-2', '2026-10-17T08:30:00.000Z', 'session-a'),
  ]);
  const capture = (now) => withEnv({ DELIVERY_ROLE: 'chief-of-staff' }, () =>
    captureFromHookInput({ cwd: roleDir, session_id: 'session-a', transcript_path: tr }, PLUGIN_ROOT, { now }));
  capture('2026-10-17T08:35:00.000Z');
  fs.appendFileSync(tr, `${JSON.stringify(at('second role prompt', 'a-3', '2026-10-17T08:45:00.000Z', 'session-a'))}\n`);
  capture('2026-10-17T08:50:00.000Z');

  assert.deepEqual(log.listInputs(projectRoot, { source: 'human', sessionId: 'session-a' }).map((e) => !!e.pre_role), [true, false, false]);
  const own = { create: false, projectRoot, instance: 'chief-of-staff' };
  assert.equal(log.roleSince(roleDir, 'session-a', own), '2026-10-17T08:00:00.000Z');
  assert.equal(log.roleSince(roleDir, 'session-b', own), '2026-10-17T09:00:00.000Z');
});

test('Copilot 4: SessionStart sets the boundary even without a transcript, so the first prompt is pending', () => {
  const R = require('../../scripts/lib/operator-records.js');
  const run = (input, now) => withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput(input, PLUGIN_ROOT, { now }));
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  run({ cwd: roleDir, session_id: SID, hook_event_name: 'SessionStart' }, '2026-10-17T08:00:00.000Z');
  const first = { ...human('use postgres for the store', 1), timestamp: '2026-10-17T08:01:00.000Z' };
  const tr = transcript([first]);
  run({ cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'UserPromptSubmit' }, '2026-10-17T08:02:00.000Z');
  assert.deepEqual(R.pending(projectRoot, {}).inputs.map((e) => e.id), ['in-pc-000001']);
  // no SessionStart seen at all: inputs captured by the invocation that creates the boundary are never pre-role
  const b = preparedRole('chief-of-staff');
  const tr2 = transcript([{ ...human('ship the checkout flow', 2), timestamp: '2026-10-17T09:00:00.000Z' }]);
  run({ cwd: b.roleDir, session_id: SID, transcript_path: tr2, hook_event_name: 'UserPromptSubmit' }, '2026-10-17T09:00:05.000Z');
  assert.deepEqual(R.pending(b.projectRoot, {}).inputs.map((e) => e.id), ['in-pc-000001']);
});

test('Copilot 5: boundaries are kept per session: another session in the same role directory does not reset one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-since-'));
  assert.equal(log.roleSince(dir, 'A', { now: '2026-10-17T08:00:00.000Z' }), '2026-10-17T08:00:00.000Z');
  assert.equal(log.roleSince(dir, 'B', { now: '2026-10-17T09:00:00.000Z' }), '2026-10-17T09:00:00.000Z');
  assert.equal(log.roleSince(dir, 'A', { now: '2026-10-17T10:00:00.000Z' }), '2026-10-17T08:00:00.000Z', 'A keeps its boundary');
  assert.equal(log.roleSince(dir, 'B', { now: '2026-10-17T11:00:00.000Z' }), '2026-10-17T09:00:00.000Z');
  // pruned by count, the oldest first
  for (let i = 0; i < 40; i++) log.roleSince(dir, `s${i}`, { now: new Date(Date.parse('2026-10-18T00:00:00Z') + i * 1000).toISOString() });
  const file = JSON.parse(fs.readFileSync(path.join(dir, '.delivery-role-since.json'), 'utf8'));
  assert.ok(Object.keys(file.sessions).length <= 32);
  assert.ok(file.sessions.s39);
  assert.equal(file.sessions.A, undefined);
});

test('a boundary an earlier version kept in the role directory is still read for its session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-since-'));
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-since-proj-'));
  fs.writeFileSync(path.join(dir, '.delivery-role-since.json'), JSON.stringify({ sessions: { old: '2026-10-01T00:00:00.000Z' } }));
  const o = { projectRoot, instance: 'pm', now: '2026-10-17T00:00:00.000Z' };
  assert.equal(log.roleSince(dir, 'old', o), '2026-10-01T00:00:00.000Z');
  assert.equal(log.roleSince(dir, 'new', o), '2026-10-17T00:00:00.000Z');
  assert.ok(fs.existsSync(path.join(log.opDir(projectRoot), 'cursors', 'role-since', 'pm.json')));
});

test('a role session in the sdk-cli format: no format problem, the typed prompt pending; the peer message, the wake and a -p relay not', () => {
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  const { wakePrompt } = require('../../scripts/lib/watchdog.js');
  // a prompt given with claude -p (a host wake, a relay) has no origin, promptSource and turnOrigin 'sdk';
  // the owner's typing at the session is stamped origin human
  const run = (text, n) => ({ type: 'user', promptId: 'p' + n, uuid: 'u' + n, timestamp: `2099-10-13T10:00:${String(n).padStart(2, '0')}.000Z`,
    sessionId: SID, version: '2.1.312', entrypoint: 'sdk-cli', userType: 'external', promptSource: 'sdk', turnOrigin: 'sdk',
    message: { role: 'user', content: text } });
  const typed = (text, n) => ({ ...run(text, n), turnOrigin: 'human', origin: { kind: 'human' } });
  const launcher = { type: 'user', turnOrigin: 'sdk', uuid: 'u0', timestamp: '2099-10-13T10:00:00.000Z', sessionId: SID, message: { role: 'user', content: '<command-name>/start</command-name>' } };
  const tr = transcript([launcher, run(wakePrompt(['Continue bead x.'], 'did'), 1), peer(2), typed('record the store choice', 3),
    run('From the host session (operator tooling, not the owner): you are chief-of-staff, start fresh', 4)]);
  registerInstance(projectRoot, { instance: 'chief-of-staff', session_id: SID, host: 'pc', model: 'opus', role_dir: roleDir, now: '2026-10-13T09:59:00Z' });
  const res = withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () =>
    captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'UserPromptSubmit' }, PLUGIN_ROOT));
  assert.equal(res.status, 'ok');
  assert.equal(res.problem, undefined);
  assert.deepEqual(res.pending.map((p) => p.text), ['record the store choice']);
  assert.doesNotMatch(captureNote(res, PLUGIN_ROOT), /format was not recognised/);
});

test('the capture hook stores a marked prompt as a test input, apart from the operator\'s own', () => {
  const { projectRoot, roleDir } = preparedRole('chief-of-staff');
  const tr = transcript([human('use postgres for the store', 1), human('[reality-check test input] use mysql for reports', 2)]);
  registerInstance(projectRoot, { instance: 'chief-of-staff', session_id: SID, host: 'pc', model: 'opus', role_dir: roleDir, now: '2026-10-13T09:59:00Z' });
  const res = withEnv({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: undefined }, () => captureFromHookInput({ cwd: roleDir, session_id: SID, transcript_path: tr, hook_event_name: 'UserPromptSubmit' }, PLUGIN_ROOT));
  assert.equal(res.status, 'ok');
  assert.deepEqual(log.listInputs(projectRoot, { source: 'human' }).map((e) => e.text), ['use postgres for the store']);
  assert.deepEqual(log.listInputs(projectRoot, { source: 'test' }).map((e) => e.text), ['[reality-check test input] use mysql for reports']);
});
