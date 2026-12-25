// scripts/lib/tapped-answer.test.js — a tapped answer is read in full before it counts.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const R = require('./operator-records.js');
const G = require('./gate-context.js');
const C = require('./confirmation.js');
const T = require('./transcript.js');
const log = require('./operator-log.js');
const { goalProject, COS } = require('../testing/goal-fixture.js');

const Q = 'Ship the export without the second check?';
const beads = (...b) => ({ beads: b, labels: [], initiatives: [] });
const OPTS = ['Ship it', 'Keep the check'];
function setup() {
  const t = goalProject();
  const ask = (text, bead, o = {}) => R.recordQuestion({ projectRoot: t.root, text, asker: { instance: 'chief-of-staff' }, scope: bead ? beads(bead) : undefined, options: OPTS, by: COS, ...o }).id;
  const box = (text, answer, more, o = {}) => t.askUser(text, answer, { options: OPTS, more, ...o });
  const rec = (cite, quote, scope, o = {}) => R.recordDecision({ projectRoot: t.root, cite, quote, statement: 'It ships', scope: scope || beads('x-1'), by: COS, ...o });
  const counts = (id, o) => G.ownerRecord(t.root, id, undefined, o);
  return { ...t, ask, box, rec, counts };
}
const code = (c) => (err) => err.code === c;

test('words added to an answer are kept, and the answer is asked again before it counts', () => {
  for (const more of [{ annotations: { [Q]: { notes: 'only after Friday' } } }, { response: 'only after Friday' }]) {
    const s = setup();
    const q = s.ask(Q, 'x-1');
    const input = s.box(Q, 'Ship it', more);
    assert.equal(log.listInputs(s.root, {}).pop().asked.note, 'only after Friday');
    for (const o of [{}, { answers: [q] }]) assert.throws(() => s.rec(input, 'Ship it', null, o), (e) => e.code === 'answer_unread' && /added words to the answer \("only after Friday"\)\. Ask the owner again in a question box/.test(e.message));
    assert.throws(() => R.recordDelegation({ projectRoot: s.root, cite: input, quote: 'Ship it', statement: 'x', grant: 'ship it', scope: beads('x-1'), by: COS, answers: [q] }), code('answer_unread'));
    const bare = s.counts(input);
    assert.equal(bare.ok, false);
    assert.match(bare.why, /does not count by itself/);
  }
  // an empty note is none
  const s = setup();
  s.ask(Q, 'x-1');
  assert.equal(s.counts(s.rec(s.box(Q, 'Ship it', { annotations: { [Q]: { notes: ' ', preview: 'p' } } }), 'Ship it').id).ok, true);
});

test('a box that closed by itself is marked, authorises nothing and is not the owner being there', () => {
  const s = setup();
  s.ask(Q, 'x-1');
  const input = s.box(Q, 'Ship it', { afkTimeoutMs: 60000 });
  assert.equal(log.listInputs(s.root, {}).pop().asked.closed, true);
  assert.throws(() => s.rec(input, 'Ship it'), (e) => e.code === 'answer_unread' && /closed by itself/.test(e.message));
  assert.equal(T.ownerHere(s.tr, { now: Date.now() + 120e3 }), false);
  s.box(Q, 'Ship it');
  assert.equal(T.ownerHere(s.tr, { now: Date.now() + 120e3 }), true);
});

test('the transcript is read again for a goal change: a stored answer without its note does not verify', () => {
  const s = setup();
  s.box(Q, 'Ship it', { response: 'not the prices' });
  const input = log.listInputs(s.root, {}).pop();
  delete input.asked.note;
  const c = C.check(s.root, input);
  assert.equal(c.verdict, 'refused');
  assert.match(c.reason, /added words/);
});

test('an order to stop, and taking a decision back, hold whatever came with the tap', () => {
  const s = setup();
  const stop = s.rec(s.box('Stop the team now?', 'Ship it', { response: 'at once' }), 'Ship it', beads(), { statement: 'stop' });
  assert.equal(s.counts(stop.id, { stop: true }).ok, true);
  s.ask(Q, 'x-1');
  const dec = s.rec(s.box(Q, 'Ship it'), 'Ship it');
  R.revoke({ projectRoot: s.root, cite: s.box('Take it back?', 'Yes, take it back', { response: 'please' }), quote: 'Yes, take it back', target: dec.id, by: COS });
  assert.equal(s.counts(dec.id).takenBack, true);
});

test('with --approves, only an option that approves counts, in the box with that question\'s words', () => {
  const s = setup();
  s.ask(Q, 'x-1', { approves: ['Ship it'] });
  const by = (answer, o) => s.counts(s.rec(s.box(Q, answer, {}, o), answer).id);
  assert.equal(by('Ship it').ok, true);
  assert.equal(by('Ship it (Recommended)').ok, true);
  for (const other of ['Keep the check', 'Ship it on Friday, not before']) assert.match(by(other).why, /is not one of the options of q-chief-of-staff-\d+ that approve \(Ship it\)/);
  assert.equal(by('Ship it', { multiSelect: true }).ok, true);
  assert.equal(by('Ship it, Keep the check', { multiSelect: true }).ok, false);
  for (const approves of [['Go'], []]) assert.throws(() => s.ask('Another?', 'x-1', { approves }), code('invalid_question'));
  s.ask('Third?', 'x-1', { approves: ['Ship it'] });
  const [third] = R.pending(s.root).open_questions;
  assert.deepEqual([third.options, third.approves], [OPTS, ['Ship it']], 'the options as the owner reads them');
  // a record made by a version that did not compare the words
  const id = s.rec(s.box(Q, 'Ship it'), 'Ship it').id;
  const v = R.verifyRecord(s.root, id);
  v.chain[0].answers_questions[0].shown = 'Something else?';
  assert.match(G.ownerRecord(s.root, id, () => v).why, /the box the owner tapped had other words/);
});

test('which answers are a plain no and which are not; without --approves a plain no authorises nothing', () => {
  const no = ['No', 'No.', 'Not now', 'Not yet', 'Do not paint it', "Don’t ship it", 'No, never', 'No (Recommended)'];
  const yes = ['Yes', 'No, use blue (Recommended)', 'No, go without (Recommended)', 'Not clear, try both', 'None; paint the door', 'Stop the pumps', 'No, stop the fans', 'Yes, look, no tools', 'Not required', 'No reality check needed', 'Merge without the docs', 'Leave the door', 'A', ''];
  assert.deepEqual([...no, ...yes].filter(R.plainNo), no);
  const s = setup();
  // Yes and No say which approves; in a box with other words the answer is read as one without --approves
  s.ask('Oil it?', 'x-1', { options: ['Yes', 'No'] });
  const oil = (box, t) => s.counts(s.rec(s.box(box, t, {}, { options: ['Yes', 'No'] }), t, null, { answers: [R.ledger(s.root, {}).find((r) => r.question.text === 'Oil it?').question.id] }).id);
  for (const t of ['Yes', 'yes']) assert.equal(oil('Oil it?', t).ok, true, t);
  assert.match(oil('Oil it?', 'Wait until Friday').why, /is not one of the options of .* that approve \(Yes\)/);
  assert.equal(oil('Oil all of it?', 'Oil the hinge').ok, true);
  assert.equal(oil('Oil all of it?', 'No').ok, false);
  s.ask(Q, 'x-1');
  assert.match(s.counts(s.rec(s.box(Q, 'Do not paint it'), 'Do not paint it').id).why, /the owner's answer in dec-\S+ \("Do not paint it"\) is a no/);
  assert.equal(s.counts(s.rec(s.box(Q, 'No, use blue (Recommended)'), 'No, use blue (Recommended)').id).ok, true);
});

test('a record that cites a tap is linked to the question the box showed, and is about its item', () => {
  const s = setup();
  const [a, b] = ['x-1', 'x-2'].map((bead) => s.ask(Q, bead));
  const gone = s.ask('Gone?', 'x-1');
  R.withdrawQuestion ? R.withdrawQuestion({ projectRoot: s.root, question: gone, reason: 'not needed', by: COS }) : R.withdraw({ projectRoot: s.root, question: gone, reason: 'not needed', by: COS });
  assert.deepEqual(s.rec(s.box(`x: ${Q}`, 'Ship it'), 'Ship it', beads('x-2')).answers, [b], 'of two with the same words, the one it is about');
  assert.deepEqual(s.rec(s.box(Q, 'Ship it'), 'Ship it', beads('x-1')).answers, [a]);
  assert.throws(() => s.rec(s.box(Q, 'Ship it'), 'Ship it', beads('x-9')), code('scope_mismatch'));
  // what the question does not name is not decided by its answer; what its words name is, and so is a label a gate asks for
  const named = 'Ship x-3 with it, and the garden?';
  const both = s.ask(named, 'x-1');
  const scoped = (o) => ({ ...beads('x-1'), ...o });
  for (const [o, name] of [[{ beads: ['x-1', 'x-30'] }, 'bead:x-30'], [{ labels: ['shed'] }, 'label:shed'], [{ labels: ['project:other'] }, 'label:project:other'], [{ initiatives: ['roof'] }, 'initiative:roof'], [{ labels: ['spike:x-9'] }, 'label:spike:x-9'], [{ labels: ['assumption:A-9'] }, 'label:assumption:A-9']]) {
    assert.throws(() => s.rec(s.box(named, 'Ship it'), 'Ship it', scoped(o)), (e) => e.code === 'scope_mismatch' && e.message.includes(`does not name ${name}, so its answer does not decide that`));
  }
  assert.ok(s.rec(s.box(named, 'Ship it'), 'Ship it', scoped({ beads: ['x-1', 'x-3'], labels: ['garden', 'spike:x-1', 'assumption:x-3', 'permission:builder=git tag'] })).id);
  assert.ok(s.rec(s.box(named, 'Ship it'), 'Ship it', scoped({ beads: ['x-1', 'x-30'] }), { statement: 'stop', answers: [both] }).id, 'an order to stop');
  assert.equal(s.rec(s.box('Gone?', 'Ship it now please'), 'Ship it now please', beads('x-9')).answers, undefined);
  // a question logged after the tap is not what it answered
  const early = s.box('Late?', 'Ship it now please');
  const input = log.listInputs(s.root, {}).pop();
  R.recordQuestion({ projectRoot: s.root, text: 'Late?', asker: { instance: 'chief-of-staff' }, scope: beads('x-1'), by: COS, now: new Date(Date.parse(input.ts) + 60e3) });
  assert.equal(s.rec(early, 'Ship it now please', beads('x-9')).answers, undefined);
});

test('one tap decides one thing', () => {
  const s = setup();
  s.ask(Q, 'x-1');
  const input = s.box(Q, 'Ship it');
  const first = s.rec(input, 'Ship it');
  assert.throws(() => s.rec(input, 'Ship it', beads('x-1', 'x-2')), (e) => e.code === 'input_already_used' && e.message.includes(`already recorded as ${first.id}, which does not name bead:x-2`));
  assert.throws(() => R.recordDelegation({ projectRoot: s.root, cite: input, quote: 'Ship it', statement: 'x', grant: 'ship it', scope: beads('x-1', 'x-2'), by: COS }), code('input_already_used'));
  assert.ok(s.rec(input, 'Ship it').id, 'the same thing again');
  const u = setup();
  const loose = u.box('Never logged?', 'Ship it now please');
  const one = u.rec(loose, 'Ship it now please', beads('x-1'));
  assert.throws(() => u.rec(loose, 'Ship it now please', beads('x-2')), code('input_already_used'));
  assert.ok(u.rec(loose, 'Ship it now please', beads('x-2'), { supersedes: one.id }).id);
});

test('an inferred answer, or a delegation, is ratified by a tapped yes, not by a tapped plain no', () => {
  const s = setup();
  s.ask(Q, 'x-1');
  const dec = s.rec(s.box(Q, 'Ship it'), 'Ship it');
  const ans = R.recordAnswer({ projectRoot: s.root, cites: [dec.id], question: 'The summary too?', answer: 'Yes', confidence: 'inferred', rationale: 'The same export, easy to undo.', scope: beads('x-1'), by: COS, now: new Date(Date.now() + 90e3) });
  const ratify = (answer, box = 'Keep that answer?') => R.ratify({ projectRoot: s.root, cite: s.box(box, answer, {}, { laterMin: 5, options: ['Yes, keep it', 'Change it', 'Yes', 'No'] }), quote: answer, target: ans.id, by: COS });
  assert.throws(() => ratify('Yes, keep it'), (e) => e.code === 'question_not_logged' && /log the question about ans-.* \(operator\.js ask --approves/.test(e.message));
  s.ask('Keep that answer?', 'x-1', { options: ['Yes, keep it', 'Change it', 'Yes', 'No'], approves: ['Yes, keep it'] });
  for (const no of ['No', 'Do not paint it']) assert.throws(() => ratify(no), (e) => e.code === 'answer_is_no' && e.message.includes(`${ans.id} stays unratified`));
  assert.throws(() => ratify('Change it'), (e) => e.code === 'answer_not_yes' && /"Change it"\) is not an option of q-\S+ that approves/.test(e.message));
  assert.throws(() => ratify('Yes'), code('answer_not_yes'), 'an option that does not approve, whatever its words');
  // a question that names no options that approve takes Yes alone, and one about another item none
  s.ask('Keep the older one?', 'x-1');
  assert.throws(() => ratify('Change it', 'Keep the older one?'), code('answer_not_yes'));
  s.ask('Keep the shed?', 'x-2');
  assert.throws(() => ratify('Yes', 'Keep the shed?'), (e) => e.code === 'scope_mismatch' && e.message.includes('does not name bead:x-1'));
  assert.ok(ratify('Yes, keep it').id);
  const next = R.recordAnswer({ projectRoot: s.root, cites: [dec.id], question: 'And the index?', answer: 'Yes', confidence: 'inferred', rationale: 'The same export, easy to undo.', scope: beads('x-1'), by: COS, now: new Date(Date.now() + 90e3) });
  assert.ok(R.ratify({ projectRoot: s.root, cite: s.box('Keep the older one?', 'Yes', {}, { laterMin: 5 }), quote: 'Yes', target: next.id, by: COS }).id);
});

test('a typed plain yes is the yes where the one option that approves begins with Yes; other typed words and a tapped option that does not approve are not', () => {
  const input = (text, o = {}) => ({ text, asked: { contract: C.CONTRACT, choices: ['Paint it', 'Yes', 'Leave it'], multi_select: false, ...o } });
  const says = (approves, ...a) => R.saysYes(approves, input(...a));
  assert.equal(says(['Paint it'], 'Paint it'), true);
  for (const t of ['Yes', 'yes', 'ok', 'yes please, today', 'Leave it']) assert.equal(says(['Paint it'], t), false, t);
  const two = { choices: ['Yes, paint it (Recommended)', 'No, leave it'] };
  for (const t of ['Yes, paint it', 'yes', 'Y', 'YES!', 'yep', 'ok', 'Okay.', 'go', 'Go ahead', 'go for it!', 'do it', 'Approved', 'yes, go ahead', 'Yes go for it', 'ok. do it']) assert.equal(says(['Yes, paint it'], t, two), true, t);
  for (const t of ['Yes, but blue', 'go ahead tomorrow', 'yes please, today', 'ok?', 'go for the blue', 'do', 'later', 'no', '.', '']) assert.equal(says(['Yes, paint it'], t, two), false, t);
  // another option that has the word typed: it does not say which
  for (const [other, no, yes] of [['Go on without', 'go ahead', 'ok'], ['Do it later', 'yes, do it', 'yes, go ahead'], ['Not yet: go slowly', 'Go for it', 'do it']]) {
    const box = { choices: ['Yes, paint it', other] };
    assert.equal(says(['Yes, paint it'], no, box), false, no);
    assert.equal(says(['Yes, paint it'], yes, box), true, yes);
  }
  assert.equal(says(['No, leave it'], 'go ahead', two), false);
  assert.equal(says(['No, leave it'], 'yes', two), false, 'the yes is the other option');
  assert.equal(says(['No'], 'yes', { choices: ['Yes', 'No'] }), false);
  const both = { choices: ['Yes, red', 'Yes, blue', 'No'] };
  for (const approves of [['Yes, red'], ['Yes, red', 'Yes, blue']]) assert.equal(says(approves, 'yes', both), false, 'it does not say which');
  assert.equal(says(['Yes, red'], 'go ahead', both), false, 'nor does this');
  assert.equal(says(['Paint it'], 'ok', { choices: ['Paint it', 'Leave it'] }), false, 'no option begins with Yes');
  assert.equal(says(['Paint it', 'Yes'], 'Paint it, Yes', { multi_select: true }), true);
});

test('a tap stored without the words added to it is read again from its transcript while that is here', () => {
  for (const kept of [true, false]) {
    const s = setup();
    s.ask(Q, 'x-1');
    const cite = s.box(Q, 'Ship it');
    // the note is in the transcript, and the stored input has none
    fs.writeFileSync(s.tr, fs.readFileSync(s.tr, 'utf8').replace('"toolUseResult":{', '"toolUseResult":{"response":"after lunch",'));
    if (kept) assert.throws(() => s.rec(cite, 'Ship it'), (e) => e.code === 'answer_unread' && /after lunch/.test(e.message));
    else { fs.rmSync(s.tr); assert.equal(s.counts(s.rec(cite, 'Ship it').id).ok, true); }
  }
});

test('a typed answer is read before it counts: by the words the record quotes, and only what is clear is held', () => {
  const s = setup();
  const q = s.ask('Paint the shed?', 'x-1', { options: ['Yes', 'No'] });
  const typed = (text, quote = text, o = { answers: [q] }) => s.counts(s.rec(s.say(text), quote, null, o).id);
  // [the words, in answer to a logged question, with no question]: no: authorises nothing; asks: a question; warn: counts, and record says to read it
  const table = [
    ...['no', 'Not today', 'No thanks.', 'no, not now', "please don't", 'dont do it', 'never do this', "I don't want this", 'No, leave it as it is', 'nope, sorry', 'sorry, no', 'hold off',
      'wait until Friday', 'nah', 'nein', 'No, do not paint the door', 'No, leave the door alone', 'no keep the old one', 'No, not the red one',
      'definitely not', 'absolutely not', 'Of course not.', "I'd rather not", 'I said no', "let's not", 'No - leave it', 'No — not that one'].map((t) => [t, 'no', 'no']),
    ...['Do not paint this', "please don't paint it", 'dont paint the door', "Don't build this story", 'Do not test on Safari', 'Never paint on a Friday', "Don't ask them"].map((t) => [t, 'no', 'warn']),
    ...['is it safe?', 'why?', 'can you explain?', 'could you describe it?', 'and what does it cost?', 'What does it cost?'].map((t) => [t, 'asks']),
    ...['Why not?', 'What if you just did it?', 'What about painting it now?', 'What are you waiting for?', 'I said yes already, why ask again?', 'Can you just do it?', 'could you please go on?'].map((t) => [t, 'warn']),
    ...["Don't forget to tag it", 'Do not delay', "don't bother asking", "Don't wait", "Don't worry about it", "I don't mind", "don't see why not", "I don't see a problem", 'I do not care which', "Don't worry, it does not", 'No need to wait, paint it', "Don't hold it, go", 'No problem', 'No, use blue', 'No, keep going', 'Wait, paint it'].map((t) => [t, 'warn', 'warn']),
    ...['Yes, when it is dry', 'ok once it is dry', 'yes if the rain stops', 'what does it cost', 'how long'].map((t) => [t, 'warn', 'counts']),
    ...['yes', 'Yes, paint it when it is dry', 'later', 'Paint it, dry or not', 'And why not', 'It is ok no primer', 'Keep it green'].map((t) => [t, 'counts', 'counts']),
  ];
  const how = (t, answered) => { const w = R.typedWords(t, { answered }); return !w ? 'counts' : w.unsure ? 'warn' : w.no === 'a question' ? 'asks' : 'no'; };
  for (const [t, answer, alone] of table) {
    assert.equal(how(t, true), answer, t);
    if (alone) assert.equal(how(t, false), alone, `${t}, with no question`);
    const r = typed(t);
    assert.equal(r.ok, !['no', 'asks'].includes(answer), t);
    if (!r.ok) assert.match(r.why, answer === 'no' ? /^the owner's words in dec-\S+ \(".*"\) are a no, which authorises nothing$/ : /are a question/, t);
  }
  const both = 'Paint the shed on the left. Do not touch the fence';
  assert.equal(typed(both, both, {}).ok, true);
  assert.equal(typed('Some of the doors were painted and some of the doors were not', undefined, {}).ok, true, 'a report that answers no question');
  assert.equal(s.counts(s.rec(s.say(both), 'Do not touch the fence', null, { answers: [q] }).id).ok, false, 'the quote counts, not the whole message');
  // an option that approves is the yes, whatever its words
  const other = s.ask('Anything against it?', 'x-1', { approves: ['No'], options: ['Yes', 'No'] });
  assert.equal(typed('no', 'no', { answers: [other] }).ok, true);
  // what is recorded of a no holds: a stop, taking back, and the record itself
  const no = s.rec(s.say('Do not varnish it'), 'Do not varnish it');
  assert.equal(R.verifyRecord(s.root, no.id).ok, true);
  const ends = s.rec(s.say('Do not go on'), 'Do not go on', null, { statement: 'stop' });
  assert.equal(s.counts(ends.id, { stop: true }).ok, true);
  const yes = s.rec(s.say('Paint the door green'), 'Paint the door green');
  R.revoke({ projectRoot: s.root, cite: s.say('Do not paint it'), quote: 'Do not paint it', target: yes.id, by: COS });
  assert.equal(s.counts(yes.id).takenBack, true);
});

test('a typed no ratifies nothing, and a typed yes does', () => {
  const s = setup();
  const dec = s.rec(s.say('Paint the door green'), 'Paint the door green');
  const ans = R.recordAnswer({ projectRoot: s.root, cites: [dec.id], question: 'The shed too?', answer: 'Yes', confidence: 'inferred', rationale: 'The same paint, easy to undo.', scope: beads('x-1'), by: COS, now: new Date(Date.now() + 90e3) });
  const ratify = (t) => R.ratify({ projectRoot: s.root, cite: s.say(t, { laterMin: 5 }), quote: t, target: ans.id, by: COS });
  for (const t of ['No, do not paint the door', 'please do not paint the shed']) assert.throws(() => ratify(t), (e) => e.code === 'answer_is_no' && e.message.includes(`${ans.id} stays unratified`), t);
  assert.ok(ratify('Yes, paint the shed too').id);
});
