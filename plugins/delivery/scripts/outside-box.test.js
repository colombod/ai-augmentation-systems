// scripts/outside-box.test.js — an answer tapped in the question box of a session outside the team is the owner's
// recorded decision (operator.js outside-box, lib/outside-box.js), and everything that is not that is refused twice:
// by the command, and by the validator every gate uses, for a record that did not come from the command.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnInSession } = require('./testing/fake-procs.js');
const chain = require('./lib/chain.js');
const log = require('./lib/operator-log.js');
const R = require('./lib/operator-records.js');
const OB = require('./lib/outside-box.js');
const T = require('./lib/transcript.js');
const GC = require('./lib/gate-context.js');

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const FROM = '1a2b3c4d-0000-4000-8000-00000000000a';
const OTHER = '1a2b3c4d-0000-4000-8000-00000000000b';
const Q = 'Should the export hold cancelled orders?';
const OPTIONS = ['Yes, include them', 'No, leave them out'];
const HOUR = 3600e3;
const BY = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: 'sess-cos', host: 'pc' };
const recordsFile = (root) => path.join(log.opDir(root), 'records', 'chief-of-staff.ndjson');

// a project with its Chief of Staff, the logged question, and Claude Code's folder with the outside session's file
function setup({ options = OPTIONS, approves = [OPTIONS[0]], text = Q, asked = 0 } = {}) {
  const root = mk('outside-proj-');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', f), path.join(root, '.delivery', 'team', f));
  const cos = path.join(mk('outside-cos-'), 'chief-of-staff');
  fs.mkdirSync(cos);
  const RO = require('./lib/roster.js');
  RO.writeRoster(root, { ...RO.readRoster(root), instances: { 'chief-of-staff': { role_dir: cos } } });
  fs.writeFileSync(path.join(cos, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc', project_root: root, actor: 't@pc/chief-of-staff' }));
  fs.writeFileSync(path.join(cos, '.delivery-session'), 'sess-cos');
  const config = mk('outside-config-');
  process.env.CLAUDE_CONFIG_DIR = config;
  const s = { root, cos, config, cwd: mk('outside-plain-') };
  s.logged = (o = {}) => R.recordQuestion({ projectRoot: root, text, options, approves, asker: { instance: 'chief-of-staff' }, scope: { beads: ['ex-1'] }, by: BY, now: Date.now() - asked, ...o }).id;
  s.q = s.logged();
  s.op = (...args) => {
    const r = spawnInSession(cos, 'node', [path.join(__dirname, 'operator.js'), ...args, '--project', root], { env: { ...process.env, PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, BD_FAKE_STORE: path.join(config, 'bd.json') } });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  s.take = (id = FROM, ...more) => s.op('outside-box', '--question', s.q, '--from', id, ...more);
  s.decisions = () => R.listRecords(root).filter((x) => x.kind === 'decision');
  return s;
}

// The records Claude Code writes of a session, in its shape, with the fields it stamps on each
function session(s, { id = FROM, cwd = s.cwd, first = {}, stamp = {}, dir = '-plain' } = {}) {
  const file = path.join(s.config, 'projects', dir, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = { file, n: 0 };
  t.add = (rec, at = Date.now()) => {
    t.n += 1;
    fs.appendFileSync(file, `${JSON.stringify({ parentUuid: t.n > 1 ? `${id}-u${t.n - 1}` : null, isSidechain: false, uuid: `${id}-u${t.n}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.357', ...stamp, ...rec })}\n`);
  };
  t.typed = (content, over = {}, at) => t.add({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', promptId: `${id}-p${t.n}`, message: { role: 'user', content }, ...over }, at);
  t.tap = ({ question = `example: ${Q}`, answer = OPTIONS[0], options = OPTIONS, multiSelect = false, at = Date.now(), more = {}, over = {} } = {}) => {
    const questions = [{ question, header: 'example', multiSelect, options: options.map((label) => ({ label, description: label })) }];
    t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${id}${t.n}`, name: 'AskUserQuestion', input: { questions } }] } }, at);
    t.add({ type: 'user', promptId: `${id}-p`, sourceToolAssistantUUID: `${id}-u${t.n}`, permissionDecision: { decision: 'accept', source: 'user_temporary', grantScope: 'once', reasonCode: 'unknown' },
      toolUseResult: { questions, answers: { [question]: answer }, ...more }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${id}${t.n - 1}`, content: `The user answered: "${question}"="${answer}".` }] }, ...over }, at);
    return t;
  };
  t.typed('Please look at the export.', first, Date.now());
  return t;
}
const good = (o) => { const s = setup(o); session(s).tap(); return s; };

// A record that did not come from the command: the input stored and the decision appended by hand. -> verify's answer
function byHand(s, { tap, input = {}, rec = {}, at = Date.now(), q = s.q } = {}) {
  const t = tap || T.readHumanInputs(T.transcriptOf(FROM)).inputs.filter((i) => i.asked).pop();
  const i = { ...OB.inputOf(t), ...input };
  log.recordInputs({ projectRoot: s.root, host: 'pc', source: OB.SOURCE, inputs: [{ ...i, timestamp: i.ts, uuid: t.uuid }] });
  const e = log.listInputs(s.root).find((x) => x.asked && x.asked.event_id === i.asked.event_id);
  const stored = chain.appendEntry(recordsFile(s.root), (last) => ({ id: `dec-chief-of-staff-${String(Number(last.id.split('-').pop()) + 1).padStart(6, '0')}`, kind: 'decision', statement: 'The owner agreed', quote: e.text, cites: [e.id],
    cites_head: [{ id: e.id, host: e.host, seq: log.parseId(e.id).seq, hash: e.hash }], scope: { beads: ['ex-1'], labels: [], initiatives: [] }, supersedes: null, answers: [q], by: { ...BY, machine: R.machineId() }, ts: new Date(at).toISOString(), ...rec }));
  return R.verifyRecord(s.root, stored.id);
}
// refused by the command, which says what the session tells the owner, and by the validator
function refusedBoth(s, why, name, hand = {}) {
  const r = s.take();
  assert.equal(r.status, 1, `${name}: ${r.out}`);
  assert.match(r.err, why, name);
  assert.match(r.err, /Send this to that session: Tell the owner here: "Your answer to '.*' is not on record: /, name);
  assert.equal(s.decisions().length, 0, name);
  const v = byHand(s, hand);
  assert.deepEqual([v.ok, v.code], [false, 'outside_box'], `${name}: ${JSON.stringify(v)}`);
  assert.match(v.error, why, name);
}

test('the tapped answer is recorded as the owner\'s decision, once, and the question is closed', () => {
  const s = setup();
  const ask = s.op('outside-box', '--question', s.q);
  assert.equal(ask.status, 0, ask.err);
  const box = JSON.parse(/nothing beside it: (.*)$/m.exec(ask.out)[1]).questions[0];
  assert.deepEqual([box.question, box.options.map((o) => o.label), box.multiSelect], [`example: ${Q}`, OPTIONS, false]);
  assert.match(ask.out, new RegExp(`send me "${s.q}" and your session id`));
  assert.match(ask.out, /If I say it cannot be taken, tell the owner so there/);
  session(s).tap({ question: box.question, options: box.options.map((o) => o.label) });
  const r = s.take();
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /On record from your other session: "Should the export hold cancelled orders\?" - "Yes, include them"/);
  const [d] = s.decisions();
  assert.deepEqual([d.answers, d.scope.beads, d.quote], [[s.q], ['ex-1'], OPTIONS[0]]);
  assert.equal(R.pending(s.root).open_questions.length, 0, 'not asked again');
  assert.match(s.op('verify', d.id).out, /VERIFIED[\s\S]*outside the team, in its question box/);
  // neither again, nor for another question with the same words
  assert.match(s.take().err, /is not open/);
  s.q = s.logged({ scope: { beads: ['ex-2'] } });
  assert.equal(s.take().status, 1);
  assert.equal(s.decisions().length, 1);
});

test('every gate that reads records takes it, also when the session\'s file is gone and on another machine', () => {
  const s = good();
  assert.equal(s.take().status, 0);
  const { id } = s.decisions()[0];
  const bead = { id: 'ex-1', metadata: {} };
  const holds = (when) => {
    assert.equal(R.verifyRecord(s.root, id).ok, true, when);
    assert.equal(GC.ownerRecord(s.root, id, undefined, { about: { items: ['ex-1'] }, citing: bead }).ok, true, when);
    assert.equal(GC.recordChecker(s.root, undefined, bead)(id), true, when);
    assert.deepEqual(R.viewProblems(s.root), [], when);
  };
  holds('here');
  fs.rmSync(T.transcriptOf(FROM));
  holds('the file is gone');
  fs.rmSync(path.join(log.opDir(s.root), 'cursors', `outside-${FROM}.json`));
  assert.match(R.verifyRecord(s.root, id).error, /its session is not on this machine/, 'nothing here shows it');
  const real = os.hostname;
  os.hostname = () => 'another-machine';
  try { holds('read on another machine'); } finally { os.hostname = real; }
});

test('a goal field and the outage drill take it too', () => {
  const Goal = require('./lib/goal.js');
  const text = Goal.questionText('idle_minutes', '45', { name: 'example' });
  const g = setup({ text, options: ['Yes', 'No'], approves: ['Yes'] });
  session(g).tap({ question: text, options: ['Yes', 'No'], answer: 'Yes' });
  const r = g.take(FROM, '--goal', 'idle_minutes=45');
  assert.equal(r.status, 0, r.err);
  const set = Goal.set({ root: g.root, who: { root: g.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, field: 'idle_minutes', value: '45', record: g.decisions()[0].id });
  assert.equal(set.ok, true, JSON.stringify(set));

  const drill = 'May the drill cut the network and restart this host tonight?';
  const o = setup({ text: drill, options: ['Yes', 'No'], approves: ['Yes'] });
  o.q = o.logged({ text: drill, scope: { labels: ['outage-drill:pc'] } });
  session(o).tap({ question: `example: ${drill}`, options: ['Yes', 'No'], answer: 'Yes' });
  assert.equal(o.take().status, 0);
  const c = require('./outage-drill.js').consent(o.root, o.decisions()[0].id, undefined, 'pc');
  assert.equal(c.ok, true, c.why);
});

test('a session\'s message that the owner agreed is no record, and neither is a typed yes there', () => {
  const s = setup();
  const t = session(s);
  t.typed('Yes, include them');
  t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `The owner agreed: ${OPTIONS[0]}` }] } });
  assert.match(s.take().err, /no answer to this question was found in that session/);
  const tap = { session_id: FROM, uuid: 'made#q0', timestamp: new Date().toISOString(), text: OPTIONS[0], asked: { contract: 'delivery.confirmation/1', question: Q, choices: OPTIONS, multi_select: false, answer: OPTIONS[0], question_id: null, scope: null, event_id: 'claude:made#q0',
    asked_at: new Date().toISOString(), answered_at: null, provenance: { provider: 'claude-code', mechanism: 'AskUserQuestion', native_ref: {}, transcript_ref: { file: `${FROM}.jsonl`, line: 3 } } } };
  tap.asked.answered_at = tap.timestamp;
  assert.match(byHand(s, { tap }).error, /its session does not hold this answer/);
  assert.equal(s.decisions().length, 0);
});

test('another question, changed words, changed options and a box for several options are refused', () => {
  for (const [name, o] of [['another question', { question: 'Should we ship it?' }], ['changed words', { question: `example: ${Q.replace('cancelled', 'all')}` }]]) {
    const s = setup(); session(s).tap(o);
    assert.match(s.take().err, /no answer to this question was found/, name);
    assert.match(byHand(s).error, /the box had other words than the logged question/, name);
  }
  for (const [name, o] of [['one more', { options: [...OPTIONS, 'Later'] }], ['reworded', { options: [OPTIONS[0], 'No'] }], ['another order', { options: [...OPTIONS].reverse() }], ['several', { multiSelect: true }]]) {
    const s = setup(); session(s).tap(o);
    refusedBoth(s, /the box had other options than the logged question/, name);
  }
  // the mark on the recommended option is no change
  const s = setup(); session(s).tap({ options: [`${OPTIONS[0]} (Recommended)`, OPTIONS[1]], answer: `${OPTIONS[0]} (Recommended)` });
  assert.equal(s.take().status, 0);
});

test('a refusal is recorded and is no yes; own words, a condition and a box that closed by itself are not taken', () => {
  const s = setup(); session(s).tap({ answer: OPTIONS[1] });
  assert.equal(s.take().status, 0);
  assert.equal(R.pending(s.root).open_questions.length, 0);
  const g = GC.ownerRecord(s.root, s.decisions()[0].id, undefined, { about: { items: ['ex-1'] } });
  assert.equal(g.ok, false);
  assert.match(g.why, /is not one of the options .* that approve/);
  for (const [name, o, why] of [
    ['own words', { answer: 'Yes, but only from May' }, /words were typed in place of an option/],
    ['a typed yes', { answer: 'yes' }, /words were typed in place of an option/],
    ['a condition', { more: { annotations: { [`example: ${Q}`]: { notes: 'only from May' } } } }, /the owner added words to the answer \("only from May"\)/],
    ['closed by itself', { more: { afkTimeoutMs: 60000 } }, /closed by itself/],
  ]) { const x = setup(); session(x).tap(o); refusedBoth(x, why, name); }
});

test('older than 24 hours, given before the question was logged, or copied into a resumed session', () => {
  const old = setup({ asked: 26 * HOUR }); session(old).tap({ at: Date.now() - 25 * HOUR });
  refusedBoth(old, /more than 24 hours old/, 'old');
  const early = setup(); session(early).tap({ at: Date.now() - 60e3 });
  refusedBoth(early, /not opened after the question was logged/, 'early');
  const copied = setup({ asked: 2 * HOUR }); session(copied).tap({ at: Date.now() - HOUR });
  refusedBoth(copied, /copied from an earlier session/, 'copied');
});

test('a program that may have answered: a scripted run, a permission the user did not give, a test input', () => {
  const run = setup(); session(run, { first: { origin: undefined, promptSource: 'sdk', turnOrigin: 'sdk' } }).tap();
  refusedBoth(run, /nothing shows that a person tapped it/, 'a scripted run');
  // once the owner has typed there, their tap counts
  const joined = setup(); const t = session(joined, { first: { origin: undefined, promptSource: 'sdk', turnOrigin: 'sdk' } }); t.typed('I am here now.'); t.tap();
  assert.equal(joined.take().status, 0);
  const hook = setup(); session(hook).tap({ over: { permissionDecision: { decision: 'accept', source: 'hook' } } });
  refusedBoth(hook, /nothing shows that a person tapped it/, 'a hook');
  const mark = '[reality-check test input] yes';
  const check = setup({ options: [mark, 'No'], approves: [mark] }); session(check).tap({ options: [mark, 'No'], answer: mark });
  refusedBoth(check, /nothing shows that a person tapped it/, 'a test input');
});

test('a role\'s session, a subagent\'s and one of another machine do not count', () => {
  const role = /may be, a role session/;
  const marker = setup(); const dir = mk('outside-marked-'); fs.writeFileSync(path.join(dir, '.delivery-role.json'), '{}');
  // it left its folder before it asked: every directory the session ran in counts
  const m = session(marker, { cwd: dir }); m.tap({ over: { cwd: marker.cwd } });
  refusedBoth(marker, role, 'a role folder');
  const listed = setup(); fs.rmSync(path.join(listed.cos, '.delivery-role.json')); session(listed, { cwd: listed.cos }).tap();
  assert.match(byHand(listed).error, role, 'the roster names the folder');
  const RO = require('./lib/roster.js');
  const id = setup(); session(id).tap(); const ro = RO.readRoster(id.root); ro.instances['builder-1'] = { session_id: FROM }; RO.writeRoster(id.root, ro);
  refusedBoth(id, role, 'the roster names the session');
  const named = setup(); session(named, { cwd: '/srv/shop-team/builder-1' }).tap();
  refusedBoth(named, role, 'a team\'s folder by its name');
  const nowhere = setup(); session(nowhere, { cwd: null }).tap();
  refusedBoth(nowhere, role, 'no folder at all');
  const sub = setup(); session(sub, { stamp: { isSidechain: true } }).tap();
  refusedBoth(sub, /conversation of a subagent/, 'a subagent');
  const deep = setup(); session(deep, { dir: path.join('-plain', OTHER, 'subagents') }).tap();
  assert.match(deep.take().err, /its session was not found on this machine/);
  const away = good(); const file = T.transcriptOf(FROM); const tap = T.readHumanInputs(file).inputs.pop(); fs.rmSync(file);
  assert.match(away.take().err, /its session was not found on this machine/);
  assert.match(byHand(away, { tap }).error, /its session is not on this machine/);
});

test('one answer is used once: not in a second record, for a second question, or as another kind of record', () => {
  const s = good();
  assert.equal(s.take().status, 0);
  assert.match(byHand(s).error, /is already used in dec-chief-of-staff-/);
  const other = s.logged({ now: Date.now() - 60e3, scope: { beads: ['ex-2'] } });
  assert.match(byHand(s, { q: other }).error, /is already used in dec-chief-of-staff-/);
  const t = good();
  assert.match(byHand(t, { rec: { answers: undefined } }).error, /not recorded for one logged question/);
  const u = good();
  const v = byHand(u, { rec: { kind: 'delegation', id: 'del-chief-of-staff-000002', grant: 'All of it', limits: { until: null, max_uses: null } } });
  assert.match(v.error, /only the chief of staff records it, as a decision/);
  // the refusals above are the rules', not the way the record was made
  assert.equal(byHand(good()).ok, true);
});

test('two answers to the question: the same one counts, different ones are asked again', () => {
  const same = setup(); session(same).tap().tap();
  assert.equal(same.take().status, 0);
  const s = setup(); session(s).tap({ answer: OPTIONS[1] }).tap();
  refusedBoth(s, /answered more than once, and the answers differ/, 'there');
  // asked anew, only what came after counts
  const again = setup(); const t = session(again).tap({ answer: OPTIONS[1] }).tap();
  R.withdraw({ projectRoot: again.root, question: again.q, reason: 'asked anew', by: BY });
  again.q = again.logged(); t.tap();
  const r = again.take(); assert.equal(r.status, 0, r.err);
  // the other one was given to the Chief of Staff
  const here = setup(); session(here).tap();
  const cos = session(here, { id: OTHER, cwd: here.cos, dir: '-cos' }).tap({ answer: OPTIONS[1] });
  log.syncTranscript({ projectRoot: here.root, transcriptPath: cos.file, sessionId: OTHER, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  refusedBoth(here, /answered more than once, and the answers differ/, 'here');
});

test('only a session id names the session, and only the Chief of Staff records', () => {
  const s = good();
  const file = T.transcriptOf(FROM);
  for (const p of [file, `../-plain/${FROM}`, path.basename(file)]) assert.match(s.take(p).err, /its session was not found on this machine \(--from takes the id of a session, never a path\)/, p);
  const tap = T.readHumanInputs(file).inputs.pop();
  assert.match(byHand(s, { tap, input: { session_id: `../-plain/${FROM}` } }).error, /a session that can be named/);
  const pm = good();
  const v = byHand(pm, { rec: { by: { ...BY, role: 'product-manager' } } });
  assert.equal(v.ok, false);
  fs.writeFileSync(path.join(pm.cos, '.delivery-role.json'), JSON.stringify({ instance: 'product-manager', role: 'product-manager', host: 'pc', project_root: pm.root, actor: 't@pc/product-manager' }));
  assert.match(pm.take().err, /not_allowed/);
  // the answer alone is nobody's word: older versions and every reader of the owner's messages leave it out
  const [i] = log.listInputs(pm.root, { source: OB.SOURCE });
  assert.equal(R.verifyRecord(pm.root, i.id).code, 'not_human');
  assert.equal(R.pending(pm.root).inputs.length, 0);
});

test('the lane: the command is the Chief of Staff\'s alone', () => {
  const { classifySegment } = require('../hooks/scripts/lane.js');
  const groups = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'lane-groups.json'), 'utf8'));
  const pluginRoot = path.join(__dirname, '..');
  const command = `node ${pluginRoot}/scripts/operator.js outside-box --question q-1 --from ${FROM}`;
  assert.deepEqual(classifySegment(command, groups, { pluginRoot, roleDir: '/x', dirs: ['/x'], writes: [], projectRoot: '/y' }).filter((g) => g !== 'any'), ['outside-box']);
  const roles = path.join(pluginRoot, 'roles');
  assert.deepEqual(fs.readdirSync(roles).filter((f) => /^lane_bash:.*\boutside-box\b/m.test(fs.readFileSync(path.join(roles, f), 'utf8'))), ['chief-of-staff.md']);
});
