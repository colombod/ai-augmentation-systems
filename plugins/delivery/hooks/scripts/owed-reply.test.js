// hooks/scripts/owed-reply.test.js — an answer a peer asked for is sent: the turn comes back once, and only then.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { owedReply, asksSomething, reaches } = require('./owed-reply.js');
const RG = require('./role-gate.js');

const PEER = 'uds:/run/x/builder-1.sock';
const wrap = (text, name = 'builder-1', from = PEER) => `<cross-session-message from="${from}" from-name="${name}">\n${text}\n</cross-session-message>`;
const user = (text, origin, more = {}) => ({ type: 'user', ...(origin ? { origin } : {}), ...more, message: { role: 'user', content: text } });
const peer = (text) => user(wrap(text), { kind: 'peer', from: PEER, name: 'builder-1' });
const owner = (text) => user(text, { kind: 'human' });
const says = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const sends = (to, name = 'SendMessage') => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input: { to, message: 'It waits for the owner.' } }] } });
const file = (...records) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'owed-')), 't.jsonl'); fs.writeFileSync(f, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')); return f; };

test('D: a peer asked, the turn ends in final text only: it is owed; a message to that peer settles it', () => {
  const ask = peer('PR 41 is green. Can you merge it today?');
  const o = owedReply(file(ask, says('It waits for the owner.')));
  assert.match(o.reason, /^builder-1 asked you something and got no message: it does not see your final text\.\nSend the answer now with SendMessage to "uds:/);
  assert.equal(o.reason.split('\n').length, 2);
  for (const to of ['builder-1', PEER, 'builder-1@pc', '']) assert.equal(owedReply(file(ask, sends(to), says('done'))), null, `sent to "${to}"`);
  assert.ok(owedReply(file(ask, sends('chief-of-staff'), says('done'))), 'a message to someone else answers nobody');
  assert.ok(owedReply(file(ask, sends('builder-1'), says('x'), peer('And who reviews it?'), says('builder-2'))), 'only this turn\'s messages count');
});

test('D: silence is right for a message that asks nothing, a turn the owner started or joined, and anything unreadable', () => {
  const ask = peer('Can you merge it today?');
  assert.equal(owedReply(file(peer('PR 41 merged, CI green.'), says('noted'))), null);
  assert.equal(owedReply(file(peer('Should be fine? No reply needed.'), says('noted'))), null);
  assert.equal(owedReply(file(ask, says('x'), owner('What is the state?'), says('All green.'))), null);
  assert.equal(owedReply(file(ask, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'hold on', commandMode: 'prompt', origin: { kind: 'human' } } }, says('Held.'))), null);
  for (const f of [undefined, '/none', file('not json', '{')]) assert.equal(owedReply(f), null);
});

// the records the harness writes for the watchdog's wake and a subagent's hand-back: marked as a peer's, and neither has
// a session that could read an answer
test('D: a watchdog wake and a subagent\'s hand-back owe nobody a message, whatever they ask', () => {
  const NAME = 'Watchdog (a host job, not the owner)';
  const body = `${NAME}: two stories are ready. Please run the loop and tell me what you started. Can you do it now?`;
  const wake = (origin, text = body) => user(text, origin, { isMeta: true, promptSource: 'system' });
  const none = [wake({ kind: 'peer', from: 'watchdog:host-job', name: NAME, body }), wake({ kind: 'peer', from: 'watchdog:host-job' }, 'Is anything stuck?'), wake({ kind: 'peer', from: PEER, body }),
    user(wrap('Done. Can you review it?', 'agent-7', 'agent-7'), { kind: 'peer', from: 'agent-7', name: 'agent-7', handback: true }),
    user(wrap('Please review the branch.', 'agent-7', 'agent-7'), { kind: 'peer', from: 'agent-7', name: 'agent-7', senderTaskId: 'agent-7' })];
  none.forEach((r, i) => assert.equal(owedReply(file(r, says('Started two.'))), null, `record ${i}`));
  assert.ok(owedReply(file(wake({ kind: 'peer', from: PEER, name: 'builder-1' }, wrap('Can you review it?')), says('Later.'))), 'a real peer still gets its answer');
});

test('D: an answer, a status line, a courtesy or a quoted question is not an ask, so two sessions do not keep each other talking', () => {
  for (const t of ['In reply to your question: merged.', 'I will reply when it is done.', 'Let me know if you need more.', 'Please don\'t wait for me.', 'Please do not merge yet.', 'Let me finish the tests first.',
    'Answer: send the report to the Delivery Manager.', 'Done. Tell the owner it is live.', 'You asked "is it merged?" and it is.', 'The check answered the question.', '> can you merge it?\nMerged at abc1234.', 'I could not confirm the sha.']) assert.ok(!asksSomething(t), t);
  for (const t of ['In reply to your question: merged. Is the deploy yours?', 'Merged. Could you check the run?', 'CI is red. Please rebase it.', 'Two things:\n- Confirm the sha.\n- Close or-52.', 'Let me know which one you take.']) assert.ok(asksSomething(t), t);
});

test('D: what asks and what does not', () => {
  for (const t of ['Is it merged?', 'Please close or-52.', 'Tell me when it is done', 'Could you review PR 4', 'Confirm the sha.']) assert.ok(asksSomething(t), t);
  for (const t of ['Deployed at abc1234.', 'See https://x.example/a?b=c for the run', 'Please note: main is frozen', '`grep "why?" x` found nothing', '']) assert.ok(!asksSomething(t), t);
  assert.ok(reaches('uds:/other.sock', { from: PEER, name: 'builder-1' }), 'an address whose holder is not known here counts');
  assert.ok(!reaches('chief-of-staff', { from: PEER, name: 'builder-1' }));
});

test('D: the hook gives the turn back in a role session, once only, and says nothing outside one or on any error', () => {
  const f = file(peer('Can you merge it today?'), says('It waits.'));
  const role = { identity: { kind: 'role' } };
  const ev = { hook_event_name: 'Stop', transcript_path: f };
  const o = JSON.parse(RG.stop(ev, role));
  assert.equal(o.decision, 'block');
  assert.match(o.reason, /Send the answer now/);
  assert.equal(RG.stop({ ...ev, stop_hook_active: true }, role), '');
  for (const kind of ['none', 'unclear', 'unknown']) assert.equal(RG.stop(ev, { identity: { kind } }), '');
  assert.equal(RG.stop(ev, { get identity() { throw new Error('x'); } }), '');
  assert.equal(RG.stop(null, role), '');
});
