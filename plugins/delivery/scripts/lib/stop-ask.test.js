// scripts/lib/stop-ask.test.js — the owner's words that ask for a stop, or may, hold every start until they are settled,
// and the turn that heard them does not end in silence.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { goalProject, COS, SID } = require('../testing/goal-fixture.js');
const Goal = require('./goal.js');
const SA = require('./stop-ask.js');
const log = require('./operator-log.js');
const R = require('./operator-records.js');
const { loadManifest } = require('./manifest.js');
const RG = require('../../hooks/scripts/role-gate.js');

const WHO = { roleId: 'chief-of-staff', instance: 'chief-of-staff' };
const paused = (t) => Goal.activePause(t.root, { warn: false });
const ids = (t) => SA.unsettled(t.root).map((e) => e.id);
const role = (t, instance = 'chief-of-staff') => ({ identity: { kind: 'role', projectRoot: t.root, team: loadManifest(t.root).team, roleId: instance, instance } });
const event = (t) => ({ transcript_path: t.tr, session_id: SID });
const answer = (t, id, label) => { const { question, options } = SA.boxFor(log.getInput(t.root, id).text).questions[0]; return t.askUser(question, label, { options: options.map((o) => o.label) }); };
// said, and in the transcript only: no command of the session has read it
const typed = (t, content, over = {}) => fs.appendFileSync(t.tr, `${JSON.stringify({ sessionId: SID, type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: content, uuid: content, timestamp: new Date().toISOString(), message: { role: 'user', content }, ...over })}\n`);
const stopNow = (t, id, quote) => Goal.stopOnOwnerWords({ root: t.root, who: WHO, record: R.recordDecision({ projectRoot: t.root, cite: id, quote, statement: 'stop', scope: {}, by: COS }).id, store: t.root });

test('words near a stop hold starts, merges and claims until a person answers the box; an acknowledgement does not settle them', () => {
  const t = goalProject();
  t.say('build the shed');
  assert.deepEqual([paused(t).paused, Goal.mergePause(t.root)], [false, null]);
  const id = t.say('stop when the build is red');
  assert.equal(log.getInput(t.root, id).stop, 'ask');
  assert.deepEqual([paused(t).paused, paused(t).unsettled], [true, id]);
  assert.match(Goal.mergePause(t.root), new RegExp(`^the owner's words in ${id} may ask for a stop and are not settled yet$`));
  assert.equal(Goal.mergePause(t.root, { words: false }), null, 'break glass names one action itself');
  R.ack({ projectRoot: t.root, input: id, reason: 'read', by: COS });
  assert.deepEqual(ids(t), [id]);
  // another box is no answer to it
  t.askUser('Paint it red?', 'Yes');
  assert.deepEqual(ids(t), [id]);
  answer(t, id, 'No, go on');
  assert.deepEqual([ids(t), paused(t).paused, Goal.mergePause(t.root)], [[], false, null]);
  // the same with a goal sheet there
  t.confirmAsk('pause', 'off');
  Goal.set({ root: t.root, who: { root: t.root, ...WHO }, field: 'idle_minutes', value: '40', record: t.confirmAsk('idle_minutes', '40') });
  const again = t.say('hold on');
  assert.match(Goal.mergePause(t.root), new RegExp(`^the owner's words in ${again} `));
});

test('"stop" in the box waits for its stop, and carrying it out settles all that was said before', () => {
  const t = goalProject();
  const first = t.say('stop that');
  const yes = answer(t, first, 'Stop the team now');
  assert.deepEqual([ids(t), log.getInput(t.root, yes).stop], [[yes], 'stop']);
  assert.match(SA.due({ root: t.root, ...WHO }), /not carried out/);
  assert.equal(stopNow(t, yes, 'Stop the team now').ok, true);
  assert.deepEqual([ids(t), paused(t).unsettled], [[], undefined]);
  assert.match(Goal.mergePause(t.root), /^the owner's pause is in force/);
});

test('a stop put as a question can be recorded as the stop, and as nothing else', () => {
  const t = goalProject();
  const words = 'can you stop everything?';
  const id = t.say(words);
  assert.throws(() => R.recordDecision({ projectRoot: t.root, cite: id, quote: words, statement: 'close the shed', scope: {}, by: COS }), { code: 'quote_is_question' });
  assert.equal(stopNow(t, id, words).ok, true);
});

test('an answer that no person gave settles nothing', () => {
  const t = goalProject();
  const id = t.say('stop that');
  const { question, options } = SA.boxFor('stop that').questions[0];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-')), 'p.jsonl');
  const at = new Date().toISOString();
  const q = { question, multiSelect: false, options };
  fs.writeFileSync(file, [{ type: 'user', promptSource: 'sdk', turnOrigin: 'sdk', uuid: 'p1', message: { role: 'user', content: 'go on' } },
    { type: 'assistant', uuid: 'p2', parentUuid: 'p1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 'AskUserQuestion', input: { questions: [q] } }] } },
    { type: 'user', uuid: 'p3', parentUuid: 'p2', sourceToolAssistantUUID: 'p2', toolUseResult: { questions: [q], answers: { [question]: 'No, go on' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: 'x' }] } }]
    .map((r) => JSON.stringify({ sessionId: 'p', timestamp: at, ...r })).join('\n') + '\n');
  log.syncTranscript({ projectRoot: t.root, transcriptPath: file, sessionId: 'p', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  assert.equal(log.listInputs(t.root, { source: 'human' }).pop().by_person, false);
  assert.deepEqual(ids(t), [id]);
});

test('what is marked: a tap on another question\'s choice is not; words read late are asked, and after a day they are past', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const of = (text, o = {}) => SA.markOf({ source: 'human', text, timestamp: now.toISOString(), ...o }, now);
  const choices = ['Yes, stop it', 'No'];
  assert.deepEqual([of('stop everything'), of('stop that'), of('build it')], ['stop', 'ask', null]);
  assert.equal(of('stop everything', { source: 'peer' }), null);
  assert.equal(of('Yes, stop it', { asked: { question: 'Stop the old job?', choices, answer: 'Yes, stop it' } }), null);
  assert.equal(of('stop everything', { asked: { question: 'Stop the old job?', choices, answer: 'stop everything' } }), 'stop', 'typed under Other');
  const ago = (h) => ({ timestamp: new Date(now - h * 3600e3).toISOString() });
  assert.deepEqual([of('stop everything', ago(0.9)), of('stop everything', ago(1.1)), of('stop everything', ago(25))], ['stop', 'ask', null]);
  // said before the session became the role
  const t = goalProject();
  typed(t, 'stop everything', { timestamp: new Date(Date.now() - 600e3).toISOString() });
  log.syncTranscript({ projectRoot: t.root, transcriptPath: t.tr, sessionId: SID, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc', roleSince: new Date(Date.now() - 60e3).toISOString() });
  assert.deepEqual([log.listInputs(t.root, {}).length, ids(t)], [1, []]);
});

test('the turn that heard them comes back once: the box word for word, the stop\'s commands, or the Chief of Staff', () => {
  const t = goalProject();
  assert.equal(RG.stop(event(t), role(t)), '');
  typed(t, 'stop when the build is red');
  assert.equal(log.listInputs(t.root, {}).length, 0, 'no command read it');
  const back = () => { const o = RG.stop(event(t), role(t)); return o && JSON.parse(o); };
  const o = back();
  const [e] = log.listInputs(t.root, {});
  assert.deepEqual([o.decision, e.host], ['block', 'pc']);
  assert.ok(o.reason.endsWith(`exactly this input: ${JSON.stringify(SA.boxFor(e.text))}`), o.reason);
  assert.match(back().reason, /may ask for a stop/, 'the next turn too, until it is settled');
  assert.equal(RG.stop({ ...event(t), stop_hook_active: true }, role(t)), '');
  assert.equal(RG.stop(event(t), { identity: { ...role(t).identity, kind: 'plain' } }), '');
  assert.equal(RG.stop(event(t), role(t, 'product-manager')), '', 'the session that heard it asks');
  answer(t, e.id, 'No, go on');
  assert.equal(back(), '');
  typed(t, "stop everything, it's late");
  const s = back().reason;
  assert.match(s, /record --cite in-pc-\d+ --quote 'stop everything, it'\\''s late' --statement stop/);
  assert.match(s, /goal\.js stop --owner-record/);
  // a role that carries out no stop hands it on
  const pm = goalProject();
  typed(pm, 'stop everything');
  assert.match(JSON.parse(RG.stop(event(pm), role(pm, 'product-manager'))).reason, /Send that id to the Chief of Staff now/);
});

test('a claim in the very turn that heard them is held, before any command read them', () => {
  const t = goalProject();
  const pre = () => RG.pre({ ...event(t), tool_name: 'Bash', tool_input: { command: 'bd update x-1 --claim' } }, { ...role(t), bd: { show: () => null, list: () => [] } });
  assert.doesNotMatch(pre(), /may ask for a stop/);
  typed(t, 'stop that');
  assert.match(pre(), /claim of x-1 refused: the owner's words in in-pc-000001 may ask for a stop/);
});

test('a stop carried out for a product this project serves settles the words in this project\'s store', () => {
  const t = goalProject();
  const id = t.say('pause the team');
  assert.deepEqual(ids(t), [id]);
  SA.carriedOut(t.root, [id]);
  assert.deepEqual(ids(t), []);
});

test('team-revive.js start in the very turn that heard them starts nothing', () => {
  const t = goalProject();
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cfg-'));
  const session = 'session-0001';
  fs.mkdirSync(path.join(config, 'projects', 'x'), { recursive: true });
  t.tr = path.join(config, 'projects', 'x', `${session}.jsonl`);
  const team = loadManifest(t.root).team;
  const start = () => require('../team-revive.js').main(['start', '--dry-run'], { cwd: t.root, env: { DELIVERY_HOST: 'pc', CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: session }, home: config, bd: { list: () => [{ id: 'x-1' }] }, live: [], prs: [], alive: () => false, configDir: config, who: { root: t.root, team, ...WHO } }).out;
  typed(t, 'build the shed');
  assert.doesNotMatch(start(), /no role session is started/);
  typed(t, 'stop that');
  assert.match(start(), /Paused by the owner: no role session is started/);
});
