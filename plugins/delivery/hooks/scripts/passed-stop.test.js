// hooks/scripts/passed-stop.test.js — words of the owner's that may ask for a stop end no turn in silence; the turn comes
// back once for each message, and nothing is held.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const OW = require('../../scripts/lib/owner-words.js');
const RG = require('./role-gate.js');

const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const user = (content, more = {}) => ({ type: 'user', origin: { kind: 'human' }, timestamp: ago(1), ...more, message: { role: 'user', content } });
const uses = (name, input, id = 't1') => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (content, id = 't1', more = {}) => ({ type: 'user', timestamp: ago(0), ...more, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const says = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const feedback = (reason) => user(`Stop hook feedback:\n${reason}`, { origin: undefined, isMeta: true });
const queued = (prompt) => ({ type: 'attachment', timestamp: ago(0), attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' } } });
const file = (records) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'passed-')), 't.jsonl'); fs.writeFileSync(f, records.map((r) => JSON.stringify(r)).join('\n')); return f; };
const end = (records, { role = 'chief-of-staff', kind = 'role', ...event } = {}) => { const o = RG.stop({ transcript_path: file(records), ...event }, { identity: { kind, roleId: role } }); return o ? JSON.parse(o).reason : ''; };
const STOP = uses('Bash', { command: 'node /p/scripts/goal.js stop --owner-record dec-chief-of-staff-000001' });
const LINE = 'The team is stopped because you wrote "stop it all". To resume, tell me to resume.';
const box = (text) => JSON.parse(OW.stopBox(text)).questions;

test('a message passed over gives the turn back once, with the three ways on; each way on is enough', () => {
  const heard = user('the page is nice, now stop it all');
  const r = end([heard, says('Thank you.')]);
  assert.match(r, /^The owner may be asking for a stop, and nothing was done about it\. They wrote: "the page is nice, now stop it all"/);
  assert.match(r, /operator\.js record --cite .*--statement stop`, then .*goal\.js stop --owner-record/);
  assert.ok(r.includes(OW.stopBox('the page is nice, now stop it all')));
  assert.match(r, /not about stopping the team: go on/);
  assert.equal(end([heard, STOP, result(LINE), says(LINE)]), '');
  assert.equal(end([heard, uses('AskUserQuestion', { questions: box('x') })]), '');
  assert.match(end([heard, uses('AskUserQuestion', { questions: [{ question: 'Which colour?' }] })]), /asking for a stop/);
  // given back once: at that turn's end, and at every later one, whatever the role did
  assert.equal(end([heard, says('x'), feedback(r), says('It is about the page.')], { stop_hook_active: true }), '');
  assert.equal(end([heard, says('x'), feedback(r), says('y'), user('thanks'), says('z')]), '');
  // a new message is a new one, also in the turn that was given back
  assert.match(end([heard, says('x'), feedback(r), queued('I said stop'), says('y')], { stop_hook_active: true }), /They wrote: "I said stop"/);
  // a turn given back whose record is not there does not go round
  assert.equal(end([heard, says('x')], { stop_hook_active: true }), '');
  // the owner broke off the turn that heard it: still not passed over
  assert.match(end([heard, user('and the title is wrong'), says('Fixed.')]), /now stop it all/);
});

test('what gives no turn back: other words, a peer\'s, old ones, a choice in another question, a session that is no role', () => {
  assert.equal(end([user('build the shed'), says('ok')]), '');
  assert.equal(end([user('stop it all', { timestamp: ago(61) }), says('ok')]), '');
  assert.equal(end([user('stop it all'), says('ok')], { kind: 'plain' }), '');
  assert.doesNotMatch(end([user('stop it all', { origin: { kind: 'peer', from: 'x', name: 'x' } }), says('ok')]), /asking for a stop/);
  const answer = (questions, text) => [uses('AskUserQuestion', { questions }), result('answered', 't1', { toolUseResult: { questions, answers: { [questions[0].question]: text } } }), says('ok')];
  const other = [{ question: 'The old job?', options: [{ label: 'Stop it' }, { label: 'Keep it' }] }];
  assert.equal(end(answer(other, 'Stop it')), '');
  assert.match(end(answer(other, 'no, stop it all')), /asking for a stop/, 'typed under Other');
  assert.match(end(answer(box('hm'), 'Yes, stop the team now')), /asking for a stop/, 'the Yes in the box is carried out');
  assert.equal(end(answer(box('hm'), 'No, go on')), '');
});

test('a role that may not stop the team passes the words on; that settles it', () => {
  const heard = user('stop it all');
  const r = end([heard, says('ok')], { role: 'builder' });
  assert.match(r, /to the Chief of Staff with SendMessage, and tell the owner so/);
  assert.doesNotMatch(r, /goal\.js/);
  const sent = uses('SendMessage', { to: 'chief-of-staff', message: 'x' });
  assert.equal(end([heard, sent], { role: 'builder' }), '');
  assert.match(end([heard, sent]), /asking for a stop/, 'the Chief of Staff carries it out itself');
  assert.match(end([heard, says('ok')], { role: 'host-manager' }), /goal\.js stop/);
});

test('a stop carried out and not told to the owner gives the turn back once', () => {
  const heard = user('stop it all');
  const r = end([heard, STOP, result(LINE), says('Done.')]);
  assert.match(r, /^The stop is carried out, and the owner is not told\.\nEnd your reply now with the last line goal\.js stop printed/);
  assert.equal(end([heard, STOP, result(LINE), says('Done.'), feedback(r), says('Done.')], { stop_hook_active: true }), '');
  assert.equal(end([heard, STOP, result(LINE)], { last_assistant_message: LINE }), '');
  assert.equal(end([heard, STOP, result('goal.js: refused'), says('It was refused.')]), '');
});

test('owner words: what plainly says not to stop, and what does not', () => {
  for (const t of ['do not stop', "don't stop, keep going", 'never pause the team', 'No, go on', 'dont ever stop']) assert.equal(OW.clearNo(t), true, t);
  for (const t of ['stop', "stop everything, don't start anything", 'do not stop the site, stop the team', 'do not start anything new', 'no, stop', 'not now']) assert.equal(OW.clearNo(t), false, t);
});
