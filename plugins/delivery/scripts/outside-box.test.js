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

const nextMs = () => { const now = Date.now(); while (Date.now() <= now); };

// a project with its Chief of Staff, the logged question, and Claude Code's folder with the outside session's file
function setup({ options = OPTIONS, text = Q, asked = 0, by = BY, recommendation, ...more } = {}) {
  const approves = 'approves' in more ? more.approves : [OPTIONS[0]];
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
  // the question gets a millisecond of its own: an answer counts only when said after its question, and a fast machine
  // stamps what a test does in a row with one time
  s.logged = (o = {}) => { nextMs(); const { id } = R.recordQuestion({ projectRoot: root, text, options, approves, recommendation, asker: { instance: 'chief-of-staff' }, scope: { beads: ['ex-1'] }, by, now: Date.now() - asked, ...o }); nextMs(); return id; };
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
const labelled = (options) => options.map((label) => ({ label, description: label }));
function session(s, { id = FROM, cwd = s.cwd, first = {}, stamp = {}, dir = '-plain' } = {}) {
  const file = path.join(s.config, 'projects', dir, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = { file, n: 0 };
  t.add = (rec, at = Date.now()) => {
    t.n += 1;
    fs.appendFileSync(file, `${JSON.stringify({ parentUuid: t.n > 1 ? `${id}-u${t.n - 1}` : null, isSidechain: false, uuid: `${id}-u${t.n}`, timestamp: new Date(at).toISOString(), userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.357', ...stamp, ...rec })}\n`);
  };
  t.typed = (content, over = {}, at) => t.add({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', promptId: `${id}-p${t.n}`, message: { role: 'user', content }, ...over }, at);
  t.tap = ({ question = `example: ${Q}`, answer = OPTIONS[0], options = OPTIONS, header = 'example', opts = labelled(options), beside = [], multiSelect = false, at = Date.now(), more = {}, over = {} } = {}) => {
    const questions = [{ question, header, multiSelect, options: opts }, ...beside];
    t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${id}${t.n}`, name: 'AskUserQuestion', input: { questions } }] } }, at);
    t.add({ type: 'user', promptId: `${id}-p`, sourceToolAssistantUUID: `${id}-u${t.n}`, permissionDecision: { decision: 'accept', source: 'user_temporary', grantScope: 'once', reasonCode: 'unknown' },
      toolUseResult: { questions, answers: { [question]: answer }, ...more }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${id}${t.n - 1}`, content: `The user answered: "${question}"="${answer}".` }] }, ...over }, at);
    return t;
  };
  t.typed('Please look at the export.', first, Date.now());
  return t;
}
// the owner closes a box without an answer
const dismiss = (t, question = `example: ${Q}`, at = Date.now()) => {
  t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_x${t.n}`, name: 'AskUserQuestion', input: { questions: [{ question, multiSelect: false, options: labelled(OPTIONS) }] } }] } }, at);
  t.add({ type: 'user', toolDenialKind: 'user-rejected', toolUseResult: 'User rejected tool use', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_x${t.n - 1}`, is_error: true, content: 'rejected' }] } }, at);
  return t;
};
const good = (o) => { const s = setup(o); session(s).tap(); return s; };

// A record that did not come from the command: the input stored and the decision appended by hand. -> verify's answer
function byHand(s, { tap, input = {}, rec = {}, at = Date.now(), q = s.q, by = { ...BY, machine: R.machineId() }, store } = {}) {
  const t = tap || T.readHumanInputs(T.transcriptOf(FROM)).inputs.filter((i) => i.asked).pop();
  const i = { ...OB.inputOf(t), ...input };
  log.recordInputs({ projectRoot: s.root, host: 'pc', source: OB.SOURCE, inputs: [{ ...i, timestamp: i.ts, uuid: t.uuid }] });
  const e = log.listInputs(s.root).find((x) => x.asked && x.asked.event_id === i.asked.event_id);
  if (store) { // an entry of another shape, straight into the log
    const dir = path.join(log.opDir(s.root), 'inputs', 'pc');
    chain.appendEntry(path.join(dir, fs.readdirSync(dir).pop()), (last) => { const { prev, hash, ...x } = e; return { ...store(x), id: `in-pc-${String(log.parseId(last.id).seq + 1).padStart(6, '0')}` }; });
    Object.assign(e, log.listInputs(s.root).pop());
  }
  const stored = chain.appendEntry(recordsFile(s.root), (last) => ({ id: `dec-chief-of-staff-${String(Number(last.id.split('-').pop()) + 1).padStart(6, '0')}`, kind: 'decision', statement: 'The owner agreed', quote: e.text, cites: [e.id],
    cites_head: [{ id: e.id, host: e.host, seq: log.parseId(e.id).seq, hash: e.hash }], scope: { beads: ['ex-1'], labels: [], initiatives: [] }, supersedes: null, answers: [q], by, ts: new Date(at).toISOString(), ...rec }));
  return R.verifyRecord(s.root, stored.id);
}
// the same answer through the writer every record goes through, without the command
function written(s, tap = T.readHumanInputs(T.transcriptOf(FROM)).inputs.filter((i) => i.asked).pop()) {
  const i = OB.inputOf(tap);
  log.recordInputs({ projectRoot: s.root, host: 'pc', source: OB.SOURCE, inputs: [{ ...i, timestamp: i.ts, uuid: tap.uuid }] });
  return R.recordDecision({ projectRoot: s.root, cite: log.listInputs(s.root, { source: OB.SOURCE }).pop().id, quote: i.text, statement: 'The owner agreed', scope: { beads: ['ex-1'] }, by: BY, answers: [s.q] });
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
  assert.match(ask.out, new RegExp(`send "${s.q}" and your session id .* to the Chief of Staff of example with SendMessage, at the address that .*session-address\\.js chief-of-staff --project .* prints`));
  assert.match(ask.out, /In the same turn as the answer, before anything else, send "q-/);
  assert.match(ask.out, /If they say it cannot be taken, tell the owner so there/);
  session(s).tap({ question: box.question, options: box.options.map((o) => o.label) });
  const r = s.take();
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /On record from your other session: "Should the export hold cancelled orders\?" - "Yes, include them"/);
  const [d] = s.decisions();
  assert.deepEqual([d.answers, d.scope.beads, d.quote], [[s.q], ['ex-1'], OPTIONS[0]]);
  assert.equal(R.pending(s.root).open_questions.length, 0, 'not asked again');
  assert.match(s.op('verify', d.id).out, /VERIFIED[\s\S]*in the question box of a session outside the team/);
  // neither again, nor for another question with the same words
  assert.match(s.take().err, /is answered[\s\S]*settled already/);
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
  // a copy on this machine that never checked the session's file cannot check it now
  const gone = R.verifyRecord(s.root, id);
  assert.deepEqual([gone.ok, gone.code], [false, 'outside_box']);
  assert.equal(OB.wasRead(s.root, { session_id: FROM }), false, 'no note, and an answer without a hash');
  assert.match(gone.error, /its session's file is not here any more and this copy never checked it\. Ask the owner again/);
  assert.equal(GC.recordChecker(s.root, undefined, bead)(id), false);
  // a team whose Chief of Staff works on another machine: what is on this one says nothing of that session
  const far = { ...BY, host: 'laptop', machine: 'b'.repeat(12) };
  const t = setup({ by: far });
  session(t).tap();
  const v = byHand(t, { by: far });
  assert.equal(v.ok, true, v.error);
  fs.writeFileSync(T.transcriptOf(FROM), '{}\n');
  assert.equal(R.verifyRecord(t.root, v.id).ok, true, 'a file of the same name here is another one');
});

test('a record keeps counting when the product gets another name', () => {
  const s = good();
  assert.equal(s.take().status, 0);
  const { id } = s.decisions()[0];
  const f = path.join(s.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), project: 'renamed' }));
  assert.equal(R.verifyRecord(s.root, id).ok, true);
  fs.rmSync(path.join(log.opDir(s.root), 'cursors', `outside-${FROM}.json`));
  assert.equal(R.verifyRecord(s.root, id).ok, true, 'also when the file is read again');
});

test('a malformed answer or a file that cannot be read costs that record alone', () => {
  const s = good();
  assert.equal(s.take().status, 0);
  const { id } = s.decisions()[0];
  const tap = T.readHumanInputs(T.transcriptOf(FROM)).inputs.pop();
  const bad = (n, asked) => {
    s.q = s.logged({ scope: { beads: [`ex-${n}`] }, text: `Another one, ${n}?` });
    const v = byHand(s, { store: (e) => ({ ...e, asked, ext_id: `bad-${n}`, uuid: `bad-${n}` }), rec: { scope: { beads: [`ex-${n}`], labels: [], initiatives: [] } } });
    assert.deepEqual([v.ok, v.code], [false, 'outside_box'], JSON.stringify(v));
  };
  bad(2, null);
  bad(3, { contract: 'delivery.confirmation/1', answer: OPTIONS[0], question: 5 });
  bad(4, { ...tap.asked, choices: 7 });
  bad(5, { ...tap.asked, question: { a: 1 } });
  const u = good(); const file = T.transcriptOf(FROM); const mine = T.readHumanInputs(file).inputs.pop();
  fs.rmSync(file); fs.mkdirSync(file);
  assert.match(u.take().err, /the answer or the session's file could not be read/);
  assert.match(byHand(u, { tap: mine }).error, /could not be read/);
  process.env.CLAUDE_CONFIG_DIR = s.config;
  assert.equal(R.verifyRecord(s.root, id).ok, true);
  const p = s.op('pending');
  assert.equal(p.status, 1, p.out + p.err);
  assert.match(p.out, /is excluded: outside_box/);
});

test('the box is the one that was printed: descriptions, spaces, one question, and nothing filled in', () => {
  const s = () => setup({ recommendation: OPTIONS[0] });
  const opts = [{ label: OPTIONS[0], description: 'Recommended' }, { label: OPTIONS[1], description: OPTIONS[1] }];
  const ok = s(); session(ok).tap({ opts });
  assert.equal(ok.take().status, 0);
  const other = /the box had other options, or other words beside them, than the logged question/;
  for (const [name, o] of [
    ['a description', { opts: [{ ...opts[0], description: 'Only after the tests are green, and only for May' }, opts[1]] }],
    ['a preview', { opts: [{ ...opts[0], preview: 'only for May' }, opts[1]] }],
    ['outer spaces', { opts: [{ ...opts[0], label: `${OPTIONS[0]} ` }, opts[1]], answer: `${OPTIONS[0]} ` }],
  ]) { const x = s(); session(x).tap(o); refusedBoth(x, other, name); }
  const two = s(); session(two).tap({ opts, beside: [{ question: 'And only for May?', multiSelect: false, options: labelled(['Yes', 'No']) }] });
  refusedBoth(two, /the box held more than the logged question/, 'a second question');
  // what the box showed counts, also where it was changed on its way to the owner
  const changed = s(); session(changed).tap({ opts, over: { toolUseResult: { questions: [{ question: `example: ${Q}`, header: 'example', multiSelect: false, options: labelled(OPTIONS) }], answers: { [`example: ${Q}`]: OPTIONS[0] } } } });
  refusedBoth(changed, other, 'changed on its way');
  const asked = s(); session(asked).tap({ opts: labelled(OPTIONS), over: { toolUseResult: { questions: [{ question: `example: ${Q}`, header: 'example', multiSelect: false, options: opts }], answers: { [`example: ${Q}`]: OPTIONS[0] } } } });
  refusedBoth(asked, other, 'asked in other words');
  // logged with an option that has spaces inside: the printed one counts
  const spaced = setup({ options: ['Yes,  include them', OPTIONS[1]], approves: ['Yes,  include them'] }); session(spaced).tap();
  assert.equal(spaced.take().status, 0);
  // the records leave out an address: the printed box has the mark in its place, and only that box counts
  const mail = ['jo', 'acme-shop.com'].join('@');
  const printed = setup({ text: 'Write to <email> now?' }); session(printed).tap({ question: 'example: Write to <email> now?' });
  assert.equal(printed.take().status, 0);
  const filled = setup({ text: 'Write to <email> now?' }); session(filled).tap({ question: `example: Write to ${mail} now?` });
  const r = filled.take();
  assert.equal(r.status, 1);
  assert.match(r.err, /the box showed a home folder, an address or a key that the logged question leaves out/);
  assert.ok(!r.err.includes(mail));
  // and the words before the question are the product's name
  const before = s(); session(before).tap({ question: `Only for May: ${Q}`, opts });
  assert.throws(() => written(before), /the box had other words than the logged question/);
  // so is the heading
  const head = s(); session(head).tap({ header: 'Only for May', opts });
  assert.throws(() => written(head), /the box had another heading than the printed one/);
  assert.match(head.take().err, /Tell the owner here: ".*the box had another heading than the printed one/);
  // slightly other words are named as that, to the owner too
  const curly = setup({ text: "Use the owner's list?" }); session(curly).tap({ question: 'example: Use the owner\u2019s list?' });
  assert.match(curly.take().err, /Tell the owner here: ".*no answer in a box with exactly these words was found there/);
});

test('any later sign of the owner in that session stops the yes, whatever it says', () => {
  const later = /something was said or done there after the answer/;
  // each case by the clock of its own start: the session's file is made then, and an answer much older than it is a copy
  const then = (act, stamp = {}) => { const now = Date.now(); const s = setup({ asked: HOUR }); const t = session(s, { stamp }); t.tap({ at: now - 20e3 }); act(t, now - 10e3, now); return s; };
  const queued = (prompt, origin) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', ...(origin ? { origin } : {}) } });
  const enqueue = (content) => ({ type: 'queue-operation', operation: 'enqueue', content });
  const scheduled = (t, words, at) => t.typed(words, { origin: undefined, promptSource: 'system', turnOrigin: 'scheduled', isMeta: true }, at);
  const other = { question: 'example: Which colour?', options: ['Blue', 'Red'], answer: 'Blue' };
  const none = { origin: undefined, promptSource: undefined, turnOrigin: undefined };
  const stops = {
    ...Object.fromEntries(['No, wait', 'Actually, leave them out', 'Scratch that', 'We shouldn\u2019t include them', 'What is the state now?', 'Any updates?', 'Which tests failed?', 'The new version is installed'].map((w) => [w, (t, at) => t.typed(w, {}, at)])),
    'an answer in another box': (t, at) => t.tap({ ...other, answer: 'No, take that back', at }),
    'an option in another box': (t, at) => t.tap({ ...other, at }),
    'the same box closed': (t, at) => dismiss(t, undefined, at),
    'another box closed': (t, at) => dismiss(t, 'example: Which colour?', at),
    'an interrupt': (t, at) => t.typed([{ type: 'text', text: '[Request interrupted by user]' }], none, at),
    'sent while the session was busy': (t, at) => t.add(queued('Thanks', { kind: 'human' }), at),
    'a shell command sent while it was busy': (t, at) => t.add({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'ls', commandMode: 'bash', origin: { kind: 'human' } } }, at),
    'waiting to be read': (t, at) => t.add(enqueue('Thanks'), at),
    'waiting, while another session writes a word that holds it': (t, at) => { t.add(enqueue('no'), at); t.add(queued('nothing', { kind: 'peer' }), at); },
    'waiting, while another session writes the same': (t, at) => { t.add(enqueue('no'), at); t.typed('no', { origin: { kind: 'peer' }, promptSource: undefined, turnOrigin: 'peer', isMeta: true }, at); },
    'waiting, while a longer scheduled prompt is read': (t, at) => { t.add(enqueue('no'), at); scheduled(t, 'Is there nothing to do?', at); },
    'two that wait with the same words, one of them read as a scheduled prompt': (t, at) => { t.add(enqueue('Go on'), at); t.add(enqueue('Go on'), at); scheduled(t, 'Go on', at); },
    'marked as a person\'s, though a program handed it over': (t, at) => t.typed('Thanks', { promptSource: 'sdk' }, at),
    'a command waiting to be read': (t, at) => t.add(enqueue('<command-name>/compact</command-name>'), at),
    'a picture': (t, at) => t.typed([{ type: 'image', source: {} }], {}, at),
    'a command': (t, at) => t.typed('<command-name>/compact</command-name>', none, at),
    'words with no word on who wrote them': (t, at) => t.typed('Thanks', none, at),
  };
  for (const [name, act] of Object.entries(stops)) { const s = then(act); refusedBoth(s, later, name, { tap: T.readHumanInputs(T.transcriptOf(FROM)).inputs.find((i) => i.asked) }); }
  refusedBoth(then((t, at) => t.typed('Thanks', {}, at), { sessionKind: 'bg' }), later, 'a background session');
  const passes = {
    'before the yes': (t, at, now) => t.typed('No, wait', {}, now - 25e3),
    'another session\'s message': (t, at) => { t.add(enqueue('<cross-session-message from="x">No, wait</cross-session-message>'), at); t.typed('No, wait', { origin: { kind: 'peer' }, promptSource: undefined, turnOrigin: 'peer', isMeta: true }, at); },
    'the same while the session was busy': (t, at) => t.add(queued('No, wait', { kind: 'peer' }), at),
    'a scheduled prompt': (t, at) => { t.add(enqueue('Look at the queue.\n  Then go on.'), at); scheduled(t, 'Look at the queue. Then go on.', at); },
    'two scheduled prompts with the same words': (t, at) => { for (let i = 0; i < 2; i++) t.add(enqueue('Go on'), at); for (let i = 0; i < 2; i++) scheduled(t, 'Go on', at); },
    'a program\'s prompt': (t, at) => t.typed('Go on.', { promptSource: 'sdk', turnOrigin: 'sdk' }, at),
    // what Claude Code writes by itself after an answered box and the message that follows it, in the order seen
    'its own records of the turn': (t, at) => {
      for (const type of ['api-request', 'data-flow-records', 'last-prompt', 'custom-title', 'agent-name', 'mode', 'permission-mode', 'session-owner', 'file-history-snapshot', 'pr-link']) t.add({ type }, at);
      for (const type of ['date', 'hook_additional_context', 'silent_turn_reminder', 'task_reminder', 'environment', 'edited_text_file']) t.add({ type: 'attachment', attachment: { type, content: 'No, wait' } }, at);
      t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'No, wait' }, { type: 'tool_use', id: 'toolu_z', name: 'SendMessage', input: {} }] } }, at);
      t.add({ type: 'user', turnOrigin: 'human', toolUseResult: { success: true }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_z', content: 'sent' }] } }, at);
      for (const operation of ['dequeue', 'remove']) t.add({ type: 'queue-operation', operation }, at);
      for (const subtype of ['stop_hook_summary', 'turn_duration', 'informational', 'compact_boundary']) t.add({ type: 'system', subtype, content: 'No, wait' }, at);
    },
    'a reminder': (t, at) => t.typed('<system-reminder>No, wait</system-reminder>', { ...none, isMeta: true }, at),
    'a notice': (t, at) => { t.add(enqueue('<task-notification>done</task-notification>'), at); t.typed('<task-notification>done</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system', turnOrigin: 'task_notification' }, at); },
    'a summary': (t, at) => t.typed('The conversation so far.', { ...none, isCompactSummary: true }, at),
    'the result of a tool': (t, at) => t.add({ type: 'user', toolUseResult: { stdout: 'No, wait' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_y', content: 'No, wait' }] } }, at),
    'a box that closed by itself': (t, at) => t.tap({ ...other, more: { afkTimeoutMs: 60000 }, at }),
    'the same answer to the same box again': (t, at) => t.tap({ at }),
  };
  for (const [name, act] of Object.entries(passes)) { const s = then(act); const r = s.take(); assert.equal(r.status, 0, `${name}: ${r.err}`); }
  const closed = setup(); dismiss(session(closed)).tap(); assert.equal(closed.take().status, 0, 'a box closed before the yes');
  const bg = then(passes['its own records of the turn'], { sessionKind: 'bg' }); assert.equal(bg.take().status, 0, 'its own records in a background session');
  // after the record: it stands, and is taken back in its own way
  const s = setup(); const t = session(s).tap(); assert.equal(s.take().status, 0);
  t.typed('No, wait', {}, Date.now() + 5); dismiss(t, undefined, Date.now() + 5);
  fs.rmSync(path.join(log.opDir(s.root), 'cursors', `outside-${FROM}.json`));
  assert.equal(R.verifyRecord(s.root, s.decisions()[0].id).ok, true);
});

test('a newer decision of the owner on the same item or question stops the yes; one that follows the record does not', () => {
  const newer = /the owner decided on the same item again after this answer, in (?:dec|rev)-chief-of-staff-/;
  // the owner's words to the Chief of Staff, on record
  const decide = (s, { at = Date.now(), scope = { beads: ['ex-1'] }, words = 'Leave the export as it is today', ...more } = {}) => {
    const cos = session(s, { id: OTHER, cwd: s.cwd, dir: '-cos' }); cos.typed(words, {}, at);
    log.syncTranscript({ projectRoot: s.root, transcriptPath: cos.file, sessionId: OTHER, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
    const cite = log.listInputs(s.root, { source: 'human' }).find((i) => i.text === words).id;
    return R.recordDecision({ projectRoot: s.root, cite, quote: words, statement: words, scope, by: BY, ...more });
  };
  const answered = (o = {}) => { const s = setup({ asked: HOUR, ...o }); session(s).tap({ at: Date.now() - 20e3 }); return s; };
  const stopped = (s, name) => {
    const n = s.decisions().length;
    const r = s.take();
    assert.equal(r.status, 1, name);
    assert.match(r.err, newer, name);
    assert.match(r.err, /To ask again, withdraw q-/, name);
    assert.equal(s.decisions().length, n, name);
    const v = byHand(s);
    assert.deepEqual([v.ok, v.code], [false, 'outside_box'], name);
    assert.match(v.error, newer, name);
  };
  const item = answered(); decide(item); stopped(item, 'the same item');
  const label = answered(); label.q = label.logged({ now: Date.now() - HOUR / 2, scope: { labels: ['goal:idle_minutes=45'] } });
  decide(label, { scope: { labels: ['goal:idle_minutes=30'] } }); stopped(label, 'the same setting, with another value');
  const later = answered(); decide(later, { answers: [later.q], scope: { beads: ['ex-1'], labels: [R.NOT_YET] } }); stopped(later, 'the same question, left open');
  const bare = answered(); bare.q = bare.logged({ now: Date.now() - HOUR / 2, scope: {} });
  decide(bare, { answers: [bare.q], scope: { labels: [R.NOT_YET] } }); stopped(bare, 'the same question, which names no item');
  // a decision on the item that the owner took back after the yes
  const back = setup({ asked: HOUR });
  const first = decide(back, { at: Date.now() - 25e3 });
  session(back).tap({ at: Date.now() - 20e3 });
  const w = 'Take back what I said about the export today';
  const cos = session(back, { id: OTHER.replace(/b$/, 'c'), cwd: back.cwd, dir: '-cos' }); cos.typed(w, {}, Date.now() + 5);
  log.syncTranscript({ projectRoot: back.root, transcriptPath: cos.file, sessionId: OTHER.replace(/b$/, 'c'), instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  R.revoke({ projectRoot: back.root, cite: log.listInputs(back.root, { source: 'human' }).find((i) => i.text === w).id, quote: w, target: first.id, by: BY });
  stopped(back, 'a decision taken back');
  // another item, and words older than the yes that were only recorded after it
  const other = answered(); decide(other, { scope: { beads: ['ex-2'] } }); assert.equal(other.take().status, 0);
  const old = answered(); decide(old, { at: Date.now() - 25e3 }); assert.equal(old.take().status, 0);
  // what follows a good record leaves it as it is
  const good1 = answered(); assert.equal(good1.take().status, 0);
  const { id } = good1.decisions()[0];
  decide(good1);
  assert.equal(R.verifyRecord(good1.root, id).ok, true);
  assert.deepEqual(R.viewProblems(good1.root), []);
});

test('the refusal says what to do next: ask there again, or put it to the owner yourself', () => {
  const old = setup(); session(old).tap({ answer: 'yes' });
  assert.match(old.take().err, /You will be asked once more/);
  for (const o of [{ cwd: '/srv/shop-team/builder-1' }, { stamp: { isSidechain: true } }]) {
    const x = setup(); session(x, o).tap();
    const r = x.take().err;
    assert.doesNotMatch(r, /once more|log the question anew/);
    assert.match(r, /put q-chief-of-staff-\d+ to the owner yourself/);
    assert.match(r, /The Chief of Staff will ask you/);
  }
  const real = T.startedAt;
  T.startedAt = () => null;
  try {
    const none = good();
    assert.throws(() => written(none), (e) => OB.LASTING.includes(e.why) && /does not keep when a file was made/.test(e.why));
  } finally { T.startedAt = real; }
});

test('a question that is not open is named for what it is, and one with no approving option is not put', () => {
  const s = good();
  R.withdraw({ projectRoot: s.root, question: s.q, reason: 'not needed', by: BY });
  const w = s.take().err;
  assert.match(w, /is withdrawn[\s\S]*no answer is needed/);
  assert.doesNotMatch(w, /settled/);
  const u = s.op('outside-box', '--question', 'q-chief-of-staff-000099').err;
  assert.match(u, /is not a logged question/);
  assert.doesNotMatch(u, /settled/);
  const n = setup({ approves: undefined });
  assert.match(n.op('outside-box', '--question', n.q).err, /does not say which options approve/);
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
  session(o).tap({ question: drill, options: ['Yes', 'No'], answer: 'Yes' });
  assert.equal(o.take().status, 0);
  const c = require('./outage-drill.js').consent(o.root, o.decisions()[0].id, undefined, 'pc');
  assert.equal(c.ok, true, c.why);
});

test('a session\'s message that the owner agreed is no record, and neither is a typed yes there', () => {
  const s = setup();
  const t = session(s);
  t.typed('Yes, include them');
  t.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `The owner agreed: ${OPTIONS[0]}` }] } });
  assert.match(s.take().err, /no answer in a box with exactly these words was found there/);
  const tap = { session_id: FROM, uuid: 'made#q0', timestamp: new Date().toISOString(), text: OPTIONS[0], asked: { contract: 'delivery.confirmation/1', question: Q, choices: OPTIONS, multi_select: false, answer: OPTIONS[0], question_id: null, scope: null, event_id: 'claude:made#q0',
    asked_at: new Date().toISOString(), answered_at: null, provenance: { provider: 'claude-code', mechanism: 'AskUserQuestion', native_ref: {}, transcript_ref: { file: `${FROM}.jsonl`, line: 3 } } } };
  tap.asked.answered_at = tap.timestamp;
  assert.match(byHand(s, { tap }).error, /its session does not hold this answer/);
  assert.equal(s.decisions().length, 0);
});

test('another question, changed words, changed options and a box for several options are refused', () => {
  for (const [name, o] of [['another question', { question: 'Should we ship it?' }], ['changed words', { question: `example: ${Q.replace('cancelled', 'all')}` }]]) {
    const s = setup(); session(s).tap(o);
    assert.match(s.take().err, /no answer in a box with exactly these words was found there/, name);
    assert.match(byHand(s).error, /the box had other words than the logged question/, name);
  }
  for (const [name, o] of [['one more', { options: [...OPTIONS, 'Later'] }], ['reworded', { options: [OPTIONS[0], 'No'] }], ['another order', { options: [...OPTIONS].reverse() }], ['several', { multiSelect: true }]]) {
    const s = setup(); session(s).tap(o);
    refusedBoth(s, /the box had other options than the logged question/, name);
  }
  // the labels are the printed ones: a mark on an option counts only where the logged question has it
  const mark = `${OPTIONS[0]} (Recommended)`;
  const s = setup(); session(s).tap({ opts: [{ label: mark, description: OPTIONS[0] }, ...labelled([OPTIONS[1]])], answer: mark });
  refusedBoth(s, /the box had other options than the logged question/, 'a mark that was not logged');
  assert.throws(() => written(s), /the box had other options than the logged question/);
  const t = setup({ options: [mark, OPTIONS[1]], approves: [mark] }); session(t).tap({ options: [mark, OPTIONS[1]], answer: mark });
  const r = t.take(); assert.equal(r.status, 0, r.err);
  assert.equal(GC.ownerRecord(t.root, t.decisions()[0].id, undefined, { about: { items: ['ex-1'] } }).ok, true);
  const u = setup({ options: [mark, OPTIONS[1]], approves: [mark] }); session(u).tap();
  refusedBoth(u, /the box had other options than the logged question/, 'a logged mark that was left out');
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
  const lost = away.take().err;
  assert.match(lost, /its session was not found on this machine[\s\S]*If the id is right, it would be the same each time, so put q-chief-of-staff-\d+ to the owner yourself[\s\S]*The Chief of Staff will ask you/);
  assert.doesNotMatch(lost, /once more/);
  assert.throws(() => written(away, tap), /its session was not found on this machine/);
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
  for (const p of [file, `../-plain/${FROM}`, path.basename(file)]) assert.match(s.take(p).err, /its session was not found on this machine[\s\S]*--from takes the id of a session, never a path/, p);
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
