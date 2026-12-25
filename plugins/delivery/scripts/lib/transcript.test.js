// scripts/lib/transcript.test.js — classify harness records by origin stamp, read incrementally.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const t = require('./transcript.js');

const SID = 'sess-1';
const ts = (n) => `2026-10-13T10:00:${String(n).padStart(2, '0')}.000Z`;

const R = {
  humanString: (text = 'Please use postgres', n = 1) => ({
    type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: text },
  }),
  humanBlocks: (text = 'Use the blocks', n = 2) => ({
    type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: [{ type: 'text', text }] },
  }),
  queued: (text = 'mid turn words', n = 3) => ({
    type: 'attachment', uuid: 'u' + n, sessionId: SID, timestamp: ts(n),
    attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, humanTurn: true,
      commandMode: 'prompt', source_uuid: 's' + n, delivery_id: 'd' + n, timestamp: ts(n) },
  }),
  peer: (n = 4) => ({
    type: 'user', isMeta: true, origin: { kind: 'peer', from: 'someone' }, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: 'Another Claude session sent a message: hi' },
  }),
  taskNote: (n = 5) => ({
    type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: '<task-notification>done</task-notification>' },
  }),
  humanSystemReminder: (n = 6) => ({
    type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: '  <system-reminder>The user toggled a thing</system-reminder>' },
  }),
  humanCommandName: (n = 7) => ({
    type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: '<command-name>/clear</command-name>' },
  }),
  humanLocalCommand: (n = 8) => ({
    type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' },
  }),
  metaHuman: (n = 9) => ({
    type: 'user', isMeta: true, origin: { kind: 'human' }, uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: 'Caveat: injected' },
  }),
  toolResult: (n = 10) => ({
    type: 'user', uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'out' }] },
  }),
  assistant: (n = 11) => ({
    type: 'assistant', uuid: 'u' + n, timestamp: ts(n), sessionId: SID,
    message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
  }),
  queueOp: (n = 12) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: ts(n), sessionId: SID, content: 'hi' }),
  noOrigin: (text = 'no origin here', n = 13) => ({
    type: 'user', uuid: 'u' + n, timestamp: ts(n), sessionId: SID, message: { role: 'user', content: text },
  }),
};

function writeJsonl(records) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tr-')), 't.jsonl');
  fs.writeFileSync(f, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
}

test('typed prompt with string content is human, ext_id promptId', () => {
  const c = t.classifyRecord(R.humanString());
  assert.strictEqual(c.source, 'human');
  assert.strictEqual(c.text, 'Please use postgres');
  assert.strictEqual(c.ext_id, 'p1');
  assert.strictEqual(c.timestamp, ts(1));
  assert.deepStrictEqual(c.origin, { kind: 'human' });
});

test('human prompt in a text block is human', () => {
  const c = t.classifyRecord(R.humanBlocks());
  assert.strictEqual(c.source, 'human');
  assert.strictEqual(c.text, 'Use the blocks');
});

test('ext_id falls back to uuid when there is no promptId', () => {
  const r = R.humanString(); delete r.promptId;
  assert.strictEqual(t.classifyRecord(r).ext_id, 'u1');
});

test('queued_command attachment from a human is human, text prompt, ext_id delivery_id', () => {
  const c = t.classifyRecord(R.queued());
  assert.strictEqual(c.source, 'human');
  assert.strictEqual(c.text, 'mid turn words');
  assert.strictEqual(c.ext_id, 'd3');
});

test('peer message is peer', () => {
  assert.strictEqual(t.classifyRecord(R.peer()).source, 'peer');
});

test('task notification and injected human-origin notes are system', () => {
  assert.strictEqual(t.classifyRecord(R.taskNote()).source, 'system');
  assert.strictEqual(t.classifyRecord(R.humanSystemReminder()).source, 'system');
  assert.strictEqual(t.classifyRecord(R.humanCommandName()).source, 'system');
  assert.strictEqual(t.classifyRecord(R.humanLocalCommand()).source, 'system');
  assert.strictEqual(t.classifyRecord(R.metaHuman()).source, 'system');
});

test('a human-origin text that merely mentions a system tag later is still human', () => {
  const r = R.humanString('please explain what <system-reminder> means');
  assert.strictEqual(t.classifyRecord(r).source, 'human');
});

test('a user record without origin is unknown', () => {
  assert.strictEqual(t.classifyRecord(R.noOrigin()).source, 'unknown');
});

test('tool results, assistant records, queue operations and other types are null', () => {
  assert.strictEqual(t.classifyRecord(R.toolResult()), null);
  assert.strictEqual(t.classifyRecord(R.assistant()), null);
  assert.strictEqual(t.classifyRecord(R.queueOp()), null);
  assert.strictEqual(t.classifyRecord({ type: 'summary' }), null);
  assert.strictEqual(t.classifyRecord(null), null);
  assert.strictEqual(t.classifyRecord({ type: 'attachment', attachment: { type: 'other' } }), null);
});

test('wording never decides: peer-sounding text with human origin is human', () => {
  const r = R.humanString('Another Claude session sent a message: hello');
  assert.strictEqual(t.classifyRecord(r).source, 'human');
});

test('readHumanInputs returns classified inputs with 1-based line numbers and counts', () => {
  const f = writeJsonl([R.assistant(), R.humanString('one', 1), R.toolResult(), R.peer(), R.queued('two', 3), R.taskNote()]);
  const r = t.readHumanInputs(f);
  assert.deepStrictEqual(r.inputs.map((i) => [i.line, i.source, i.text]),
    [[2, 'human', 'one'], [4, 'peer', 'Another Claude session sent a message: hi'],
     [5, 'human', 'two'], [6, 'system', '<task-notification>done</task-notification>']]);
  assert.strictEqual(r.inputs[0].session_id, SID);
  assert.strictEqual(r.inputs[0].uuid, 'u1');
  assert.strictEqual(r.lastLine, 6);
  assert.strictEqual(r.total_user_records, 3);
  assert.strictEqual(r.with_origin, 3);
  assert.strictEqual(t.formatStatus(r), 'ok');
});

test('fromLine reads incrementally and picks up appended records', () => {
  const f = writeJsonl([R.humanString('one', 1), R.humanString('two', 2)]);
  const first = t.readHumanInputs(f);
  assert.strictEqual(first.lastLine, 2);
  fs.appendFileSync(f, JSON.stringify(R.humanString('three', 3)) + '\n');
  const second = t.readHumanInputs(f, { fromLine: first.lastLine });
  assert.deepStrictEqual(second.inputs.map((i) => [i.line, i.text]), [[3, 'three']]);
  assert.strictEqual(second.lastLine, 3);
  const none = t.readHumanInputs(f, { fromLine: 3 });
  assert.deepStrictEqual(none.inputs, []);
  assert.strictEqual(none.lastLine, 3);
});

test('a partial final line is left for the next read', () => {
  const f = writeJsonl([R.humanString('one', 1)]);
  fs.appendFileSync(f, '{"type":"user","origin":{"ki');
  const r = t.readHumanInputs(f);
  assert.strictEqual(r.inputs.length, 1);
  assert.strictEqual(r.lastLine, 1);
});

test('a malformed complete line is skipped and counted as read', () => {
  const f = writeJsonl([R.humanString('one', 1)]);
  fs.appendFileSync(f, 'garbage\n' + JSON.stringify(R.humanString('two', 2)) + '\n');
  const r = t.readHumanInputs(f);
  assert.deepStrictEqual(r.inputs.map((i) => i.text), ['one', 'two']);
  assert.strictEqual(r.lastLine, 3);
});

test('missing file reads as empty', () => {
  const r = t.readHumanInputs('/nonexistent/x.jsonl');
  assert.deepStrictEqual(r.inputs, []);
  assert.strictEqual(r.lastLine, 0);
});

test('formatStatus reports format_unrecognised for user records without origin', () => {
  const f = writeJsonl([R.noOrigin('a', 1), R.noOrigin('b', 2), R.noOrigin('c', 3), R.toolResult()]);
  const r = t.readHumanInputs(f);
  assert.strictEqual(r.total_user_records, 3);
  assert.strictEqual(r.with_origin, 0);
  assert.strictEqual(t.formatStatus(r), 'format_unrecognised');
});

test('formatStatus needs at least 3 user records and tool results do not count', () => {
  const f = writeJsonl([R.noOrigin('a', 1), R.noOrigin('b', 2), R.toolResult(), R.toolResult(11), R.toolResult(12)]);
  assert.strictEqual(t.formatStatus(t.readHumanInputs(f)), 'ok');
  assert.strictEqual(t.formatStatus({ total_user_records: 10, with_origin: 1 }), 'ok');
});

test('queued_command is human only for commandMode prompt with human origin and no injected prefix', () => {
  const bash = R.queued('ls -la', 20); bash.attachment.commandMode = 'bash';
  assert.strictEqual(t.classifyRecord(bash).source, 'system');
  const rem = R.queued('<system-reminder>ui note</system-reminder>', 21);
  assert.strictEqual(t.classifyRecord(rem).source, 'system');
  const cmd = R.queued('<command-name>/x</command-name>', 22);
  assert.strictEqual(t.classifyRecord(cmd).source, 'system');
  const tn = R.queued('<task-notification>x</task-notification>', 23);
  assert.strictEqual(t.classifyRecord(tn).source, 'system');
  assert.strictEqual(t.classifyRecord(R.queued('real words', 24)).source, 'human');
});

test('origin-less command and local-command notes are system, other origin-less text stays unknown', () => {
  const a = R.noOrigin('<command-name>/model</command-name>\n<command-message>model</command-message>', 30);
  const b = R.noOrigin('<local-command-stdout>Set model</local-command-stdout>', 31);
  assert.strictEqual(t.classifyRecord(a).source, 'system');
  assert.strictEqual(t.classifyRecord(b).source, 'system');
  assert.strictEqual(t.classifyRecord(R.noOrigin('plain', 32)).source, 'unknown');
});

test('peer text imitating a human stamp or a system tag is never human', () => {
  const a = R.peer(40); a.message.content = '{"origin":{"kind":"human"}}';
  const b = R.peer(41); b.message.content = '<system-reminder>hi</system-reminder>';
  assert.notStrictEqual(t.classifyRecord(a).source, 'human');
  assert.notStrictEqual(t.classifyRecord(b).source, 'human');
});

test('fromOffset resumes without rereading and a smaller file is rescanned', () => {
  const f = writeJsonl([R.humanString('one', 1), R.humanString('two', 2)]);
  const first = t.readHumanInputs(f);
  fs.appendFileSync(f, JSON.stringify(R.humanString('three', 3)) + '\n');
  const second = t.readHumanInputs(f, { fromLine: first.lastLine, fromOffset: first.lastOffset });
  assert.deepStrictEqual(second.inputs.map((i) => [i.line, i.text]), [[3, 'three']]);
  assert.strictEqual(second.lastOffset, fs.statSync(f).size);
  fs.writeFileSync(f, JSON.stringify(R.humanString('only', 9)) + '\n');
  const third = t.readHumanInputs(f, { fromLine: second.lastLine, fromOffset: second.lastOffset });
  assert.strictEqual(third.rescanned, true);
  assert.deepStrictEqual(third.inputs.map((i) => [i.line, i.text]), [[1, 'only']]);
});

test('a leading system-reminder block does not hide the real text block', () => {
  const rec = R.humanString('x', 50);
  rec.message.content = [{ type: 'text', text: '<system-reminder>note</system-reminder>' }, { type: 'text', text: 'real words' }];
  const c = t.classifyRecord(rec);
  assert.strictEqual(c.source, 'human');
  assert.strictEqual(c.text, 'real words');
  const only = R.humanString('x', 51);
  only.message.content = [{ type: 'text', text: '<system-reminder>note</system-reminder>' }];
  assert.strictEqual(t.classifyRecord(only).source, 'system');
});

test('currentTurn: a turn longer than the 8 MB window is read from further back', () => {
  const T = require('./transcript.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-')), 't.jsonl');
  const tool = (command) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
  const lines = [JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'is the import live?' } }), tool('node /p/scripts/evidence.js check ex-1')];
  const pad = tool(`echo ${'x'.repeat(100000)}`);
  for (let i = 0; i < 100; i++) lines.push(pad);
  fs.writeFileSync(f, `${lines.join('\n')}\n`);
  const t = T.currentTurn(f, { maxBytes: 1024 * 1024 });
  assert.equal(t.owner, 'is the import live?');
  assert.equal(t.commands[0], 'node /p/scripts/evidence.js check ex-1');
});

test('currentTurn: a slash-command prompt starts a new turn for the commands', () => {
  const T = require('./transcript.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-')), 't.jsonl');
  const tool = (command) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
  fs.writeFileSync(f, `${[JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'is it live?' } }), tool('node /p/scripts/evidence.js check ex-1'),
    JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: '<command-name>/delivery:status</command-name>' } }), tool('git status')].join('\n')}\n`);
  assert.deepEqual(T.currentTurn(f).commands, ['git status']);
});

test('readHumanInputs: an AskUserQuestion answer is an owner input bound to its question; the last assistant message is kept', () => {
  const T = require('./transcript.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-')), 't.jsonl');
  const questions = [{ question: "Pause the team's work now?", header: 'Goal change', multiSelect: false, options: [{ label: 'Yes', description: 'x' }, { label: 'No', description: 'y' }] }];
  fs.writeFileSync(f, `${[
    { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'One decision: Set the weekly budget to 5 units?' }] } },
    { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u1', promptId: 'p1', message: { role: 'user', content: 'yes' } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-11-02T15:40:02.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'AskUserQuestion', input: { questions } }] } },
    { type: 'user', uuid: 'u2', timestamp: '2026-11-02T15:41:10.000Z', sourceToolAssistantUUID: 'a2', toolUseResult: { questions, answers: { [questions[0].question]: 'Yes' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'answered' }] } },
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const r = T.readHumanInputs(f);
  const [typed, asked] = r.inputs.filter((i) => i.source === 'human');
  assert.equal(typed.text, 'yes');
  assert.match(typed.after_assistant.tail, /Set the weekly budget to 5 units\?$/);
  assert.equal(asked.text, 'Yes');
  // stored as a delivery.confirmation/1 record: what the operator saw and chose, and the harness's own ids
  assert.deepEqual(asked.asked, {
    contract: 'delivery.confirmation/1', question: "Pause the team's work now?", choices: ['Yes', 'No'], multi_select: false, answer: 'Yes',
    question_id: null, scope: null, event_id: 'claude:u2#q0', asked_at: '2026-11-02T15:40:02.000Z', answered_at: '2026-11-02T15:41:10.000Z',
    provenance: { provider: 'claude-code', mechanism: 'AskUserQuestion', native_ref: { tool_use_id: 'tu1', assistant_uuid: 'a2', result_uuid: 'u2' }, transcript_ref: { file: 't.jsonl', line: 4 } },
  });
});

test('readHumanInputs: the message before counts for one input only; a result that does not answer its tool_use is no input', () => {
  const T = require('./transcript.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-')), 't.jsonl');
  const q = (question) => [{ question, header: 'h', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }];
  fs.writeFileSync(f, `${[
    { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: "Pause the team's work now?" }] } },
    { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u1', promptId: 'p1', message: { role: 'user', content: 'hmm' } },
    { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u2', promptId: 'p2', message: { role: 'user', content: 'yes' } },
    { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'AskUserQuestion', input: { questions: q('Merge the export fix?') } }] } },
    { type: 'user', uuid: 'u3', sourceToolAssistantUUID: 'a2', toolUseResult: { questions: q("Pause the team's work now?"), answers: { "Pause the team's work now?": 'Yes' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x' }] } },
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const ins = T.readHumanInputs(f).inputs.filter((i) => i.source === 'human');
  assert.deepEqual(ins.map((i) => [i.text, !!i.after_assistant]), [['hmm', true], ['yes', false]]);
});

test('Copilot round 5: an answer needs its AskUserQuestion tool_use (kept across reads); an answer clears the message before', () => {
  const T = require('./transcript.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-'));
  const f = path.join(dir, 't.jsonl');
  const qs = [{ question: 'Q?', header: 'h', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }];
  const result = (id, src) => ({ type: 'user', uuid: `r${id}`, sourceToolAssistantUUID: src, toolUseResult: { questions: qs, answers: { 'Q?': 'Yes' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } });
  const lines = [
    { type: 'assistant', uuid: 'a0', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'other', name: 'Bash', input: {} }] } },
    result('other', 'a0'), // a tool result that merely carries questions/answers
    { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Q?' }, { type: 'tool_use', id: 'tu1', name: 'AskUserQuestion', input: { questions: qs } }] } },
  ];
  fs.writeFileSync(f, `${lines.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const r1 = T.readHumanInputs(f);
  assert.deepEqual(r1.inputs.filter((i) => i.source === 'human'), []);
  fs.appendFileSync(f, `${[result('tu1', 'a1'), { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'u9', promptId: 'p9', message: { role: 'user', content: 'yes' } }].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const r2 = T.readHumanInputs(f, { fromLine: r1.lastLine, fromOffset: r1.lastOffset, lastAssistant: r1.lastAssistant, pendingAsks: r1.pendingAsks });
  const ins = r2.inputs.filter((i) => i.source === 'human');
  assert.deepEqual(ins.map((i) => [i.text, !!i.asked, !!i.after_assistant]), [['Yes', true, false], ['yes', false, false]]);
});

// A prompt handed to a non-interactive run (claude -p: a watchdog wake, a relay, a fresh-session
// start) is stamped with no origin, promptSource and turnOrigin 'sdk' (Claude Code 2.1.312, 2.1.318).
// The owner's own typing at the session carries origin.kind 'human' (RS.owner).
const { WAKE_OPENING, wakePrompt } = require('./watchdog.js');
const RS = {
  owner: (text = 'ship it', n = 1) => ({
    type: 'user', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', version: '2.1.318', entrypoint: 'sdk-cli',
    userType: 'external', promptSource: 'sdk', turnOrigin: 'human', origin: { kind: 'human' }, turnPosition: { promptIndex: n, turnIndex: n },
    message: { role: 'user', content: text },
  }),
  // the prompt on the command line of `claude --bg "<prompt>"` (2.1.318): the harness stamps it typed
  // and human, though nobody typed it into the session
  bgStart: (text = 'Reply READY', n = 1, promptIndex = 1) => ({
    type: 'user', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', version: '2.1.318', entrypoint: 'sdk-cli',
    userType: 'external', promptSource: 'typed', turnOrigin: 'human', origin: { kind: 'human' }, sessionKind: 'bg',
    turnPosition: { promptIndex, turnIndex: promptIndex }, message: { role: 'user', content: text },
  }),
  typed: (text = 'ship it', n = 1) => ({
    type: 'user', promptId: 'p' + n, uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', version: '2.1.312', entrypoint: 'sdk-cli',
    userType: 'external', promptSource: 'sdk', turnOrigin: 'sdk', turnPosition: { promptIndex: 0, turnIndex: 1 },
    message: { role: 'user', content: text },
  }),
  peer: (n = 2) => ({
    type: 'user', isMeta: true, promptSource: 'system', turnOrigin: 'peer', origin: { kind: 'peer', name: 'product-manager', msg_id: 'm1' },
    uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', message: { role: 'user', content: 'merge request' },
  }),
  metaBlocks: (n = 3) => ({
    type: 'user', isMeta: true, uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', message: { role: 'user', content: [{ type: 'text', text: 'skill body' }] },
  }),
  launcher: (n = 4) => ({
    type: 'user', turnOrigin: 'sdk', uuid: 'u' + n, timestamp: ts(n), sessionId: 'S', message: { role: 'user', content: '<command-name>/start</command-name>' },
  }),
};

test('a prompt given to a non-interactive run (no origin, promptSource sdk) is a tool input, kept, never human', () => {
  const c = t.classifyRecord(RS.typed());
  assert.strictEqual(c.source, 'tool');
  assert.strictEqual(c.ext_id, 'p1');
  assert.strictEqual(c.text, 'ship it');
  // a relay or a fresh-session start given with claude -p
  const relay = RS.typed('From the host session (operator tooling, not the owner): you are delivery-lead, start fresh', 14);
  assert.strictEqual(t.classifyRecord(relay).source, 'tool');
  const plain = RS.typed('print the beads location and stop', 15);
  assert.strictEqual(t.classifyRecord(plain).source, 'tool');
});

test('a prompt stamped origin human is the owner\'s, ext_id promptId', () => {
  const c = t.classifyRecord(RS.owner('ship it', 3));
  assert.strictEqual(c.source, 'human');
  assert.strictEqual(c.ext_id, 'p3');
});

test('the command-line prompt of a background session is a tool input; a later typed prompt is the owner\'s', () => {
  // claude --bg probes started under a role directory
  assert.strictEqual(t.classifyRecord(RS.bgStart('answer OK and stop', 1)).source, 'tool');
  // typed by someone attached to the background session after its start
  assert.strictEqual(t.classifyRecord(RS.bgStart('now stop', 3, 2)).source, 'human');
  // the same first prompt in an interactive session is the owner's
  const interactive = RS.bgStart('answer OK', 4); delete interactive.sessionKind;
  assert.strictEqual(t.classifyRecord(interactive).source, 'human');
});

// Claude Code 2.1.318 numbers the prompts typed into a session from 1: in every transcript on this
// host its typed prompts read promptIndex 1, 2, 3 ..., and promptIndex 0 is only ever on prompts not
// typed (sdk, peer, task-notification). So a background session's command-line prompt is
// promptIndex 1, and the first prompt anyone types into it afterwards is promptIndex 2.
test('in a background session only promptIndex 1, the command line, is a tool input; the next typed prompt is the owner\'s', () => {
  assert.strictEqual(t.classifyRecord(RS.bgStart('answer OK and stop', 1, 1)).source, 'tool');
  // the owner's first typed prompt, at the harness's base, is never a tool input
  assert.strictEqual(t.classifyRecord(RS.bgStart('now stop', 2, 2)).source, 'human');
  assert.strictEqual(t.classifyRecord(RS.bgStart('and report', 3, 3)).source, 'human');
  // a typed human prompt numbered 0 is not the command line (the harness gives 0 only to untyped prompts)
  assert.strictEqual(t.classifyRecord(RS.bgStart('ship it', 4, 0)).source, 'human');
});

test('a prompt opening with the relay marker is never human, in any shape', () => {
  assert.strictEqual(t.RELAY_MARKER, '(operator tooling, not the owner');
  const marked = 'From the host session (operator tooling, not the owner): you are delivery-lead, start fresh';
  const semi = 'From the host session (operator tooling, not the owner; a relay): hi';
  for (const text of [marked, semi, `\n  ${marked}`]) {
    assert.strictEqual(t.classifyRecord(RS.owner(text, 5)).source, 'tool', text);
    assert.strictEqual(t.classifyRecord(RS.typed(text, 6)).source, 'tool', text);
    assert.strictEqual(t.classifyRecord(RS.bgStart(text, 7, 3)).source, 'tool', text);
    const att = { type: 'attachment', uuid: 'a1', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: text } };
    assert.strictEqual(t.classifyRecord(att).source, 'tool', text);
  }
  // quoted mid-text, or on a later line, the owner's own words stay theirs
  assert.strictEqual(t.classifyRecord(RS.owner('why did a prompt say (operator tooling, not the owner)?', 8)).source, 'human');
  assert.strictEqual(t.classifyRecord(RS.owner('look at this:\nFrom X (operator tooling, not the owner): hi', 9)).source, 'human');
});

test('role-session peer message, isMeta text blocks and launcher record are never human', () => {
  assert.strictEqual(t.classifyRecord(RS.peer()).source, 'peer');
  assert.strictEqual(t.classifyRecord(RS.metaBlocks()).source, 'system');
  assert.strictEqual(t.classifyRecord(RS.launcher()).source, 'system');
  const meta = RS.typed('injected', 5); meta.isMeta = true;
  assert.notStrictEqual(t.classifyRecord(meta).source, 'human');
  // the role-session shape requires isMeta absent: a record that carries the flag at all is not it
  const metaFalse = RS.typed('flagged', 11); metaFalse.isMeta = false;
  assert.notStrictEqual(t.classifyRecord(metaFalse).source, 'human');
  const blocks = RS.typed('x', 6); blocks.message.content = [{ type: 'text', text: 'array content' }];
  assert.notStrictEqual(t.classifyRecord(blocks).source, 'human');
  const other = RS.typed('x', 7); other.promptSource = 'system';
  assert.notStrictEqual(t.classifyRecord(other).source, 'human');
});

test('role-session format with a SYSTEM_PREFIXES tag is not human', () => {
  for (const text of ['<system-reminder>note</system-reminder>', '<task-notification>done</task-notification>', '<local-command-stdout>ok</local-command-stdout>']) {
    assert.notStrictEqual(t.classifyRecord(RS.typed(text, 8)).source, 'human', text);
  }
});

test('a watchdog wake built by the watchdog is never human; the prefix mid-text is', () => {
  const wake = RS.typed(wakePrompt(['Continue bead x.'], 'did'), 9);
  assert.ok(wake.message.content.startsWith(WAKE_OPENING));
  assert.strictEqual(t.classifyRecord(wake).source, 'system');
  const mention = RS.owner(`why did the ${WAKE_OPENING} wake me?`, 10);
  assert.strictEqual(t.classifyRecord(mention).source, 'human');
  // the classifier takes the prefix from the watchdog's export, not a copy
  assert.strictEqual(t.WAKE_OPENING, WAKE_OPENING);
});

test('every wake the watchdog sends is never human, in each mode it wakes a session', () => {
  const { wakeCommand, FRESH_ABOVE } = require('./watchdog.js');
  const s = { instance: 'chief-of-staff', role: 'chief-of-staff', roleDir: os.tmpdir(), session: 'sess-w', context: 1000 };
  const prompt = wakePrompt(['[from delivery-lead: merge it] please merge the branch.'], 'did');
  const cases = {
    resume: wakeCommand(s, prompt, []),
    continue: wakeCommand({ ...s, session: null }, prompt, []),
    fresh: wakeCommand({ ...s, context: FRESH_ABOVE + 1 }, prompt, []),
  };
  for (const [mode, c] of Object.entries(cases)) {
    assert.strictEqual(c.mode, mode);
    const text = c.args[c.args.indexOf('-p') + 1];
    assert.strictEqual(t.classifyRecord(RS.typed(text, 12)).source, 'system', mode);
  }
  // an open idle session is handed the same prompt as a message (hjx.1.6.17): no command, the prompt itself
  const message = wakeCommand(s, prompt, [{ sessionId: 'sess-w', status: 'idle' }]);
  assert.strictEqual(message.mode, 'message');
  assert.strictEqual(message.args, undefined);
  assert.strictEqual(t.classifyRecord(RS.typed(prompt, 12)).source, 'system', 'message');
  // the fresh session's preamble follows the opening, and the carried message is still there
  const fresh = cases.fresh.args[cases.fresh.args.indexOf('-p') + 1];
  assert.match(fresh, /^Watchdog \(a host job, not the owner\): You are chief-of-staff, starting a fresh session.*please merge the branch/);
});

test('a wake with leading whitespace is still a wake', () => {
  assert.strictEqual(t.classifyRecord(RS.typed(`\n  ${wakePrompt(['Continue bead x.'], 'did')}`, 13)).source, 'system');
});

test('formatStatus is ok for 3+ non-interactive prompts with no peer message; none is human', () => {
  const f = writeJsonl([RS.launcher(), RS.typed('a', 1), RS.typed('b', 2), RS.typed('c', 3)]);
  const r = t.readHumanInputs(f);
  assert.strictEqual(r.total_user_records, 4);
  assert.strictEqual(r.recognised, 3);
  assert.strictEqual(t.formatStatus(r), 'ok');
  assert.deepStrictEqual(r.inputs.filter((i) => i.source === 'human').map((i) => i.ext_id), []);
  assert.deepStrictEqual(r.inputs.filter((i) => i.source === 'tool').map((i) => i.ext_id), ['p1', 'p2', 'p3']);
});

test('formatStatus without a recognised count (an old cursor) falls back to with_origin', () => {
  assert.strictEqual(t.formatStatus({ total_user_records: 5, with_origin: 0 }), 'format_unrecognised');
  assert.strictEqual(t.formatStatus({ total_user_records: 5, with_origin: 0, recognised: 2 }), 'ok');
});

// chief-of-staff-11: a test input the Reality Checker types into a role session opens with the fixed
// marker. It is kept apart from the operator's words whatever stamp the harness gives it; system
// records stay system, and a quoted marker changes nothing.
test('an input opening with the test marker is a test input, in every shape but system', () => {
  assert.strictEqual(t.TEST_MARKER, '[reality-check test input]');
  const marked = '[reality-check test input] test decision: record that the test label is t1';
  for (const text of [marked, `   ${marked}`, `\n\n${marked}`]) {
    assert.strictEqual(t.classifyRecord(R.humanString(text, 1)).source, 'test', `typed: ${JSON.stringify(text)}`);
    assert.strictEqual(t.classifyRecord(R.humanBlocks(text, 2)).source, 'test', 'typed in a text block');
    assert.strictEqual(t.classifyRecord(R.queued(text, 3)).source, 'test', 'queued mid-turn');
    assert.strictEqual(t.classifyRecord(RS.owner(text, 5)).source, 'test', 'a role session owner prompt');
    assert.strictEqual(t.classifyRecord(RS.typed(text, 6)).source, 'test', 'a non-interactive run prompt (tool)');
  }
  // a peer send (another session's), on both peer branches: a user record and a queued_command attachment
  const peerUser = RS.peer(7); peerUser.message.content = marked;
  assert.strictEqual(t.classifyRecord(peerUser).source, 'test', 'peer user record');
  const peerAtt = { type: 'attachment', uuid: 'a2', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'peer', pid: 1, verifiedLocal: true }, prompt: marked } };
  assert.strictEqual(t.classifyRecord(peerAtt).source, 'test', 'peer attachment (Remote Control target)');
  // an input with no origin at all is a test input too
  const bare = R.humanString(marked, 8); delete bare.origin;
  assert.strictEqual(t.classifyRecord(bare).source, 'test', 'unknown');
  // system stays system: the marker never makes a harness record an input
  const meta = R.humanString(marked, 9); meta.isMeta = true;
  assert.strictEqual(t.classifyRecord(meta).source, 'system');
  // quoted, or on a later line, the operator's words stay the operator's
  assert.strictEqual(t.classifyRecord(R.humanString('he wrote [reality-check test input] there', 10)).source, 'human');
  assert.strictEqual(t.classifyRecord(R.humanString('see:\n[reality-check test input] hi', 11)).source, 'human');
  // and an ordinary input is unchanged
  assert.strictEqual(t.classifyRecord(R.humanString('use postgres', 12)).source, 'human');
});

test('a question-box answer opening with the test marker is a test input; a plain answer is the operator\'s', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-mark-')), 't.jsonl');
  const qs = [{ question: 'One?', multiSelect: false, options: [{ label: 'A' }] }, { question: 'Two?', multiSelect: false, options: [{ label: 'B' }] }];
  fs.writeFileSync(f, `${[
    { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'AskUserQuestion', input: { questions: qs } }] } },
    { type: 'user', uuid: 'u1', sourceToolAssistantUUID: 'a1', toolUseResult: { questions: qs, answers: { 'One?': '[reality-check test input] use mysql', 'Two?': 'B' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x' }] } },
  ].map((r) => JSON.stringify(r)).join('\n')}\n`);
  assert.deepStrictEqual(t.readHumanInputs(f).inputs.map((i) => [i.text, i.source]), [['[reality-check test input] use mysql', 'test'], ['B', 'human']]);
});

// chief-of-staff-11.1: the shape a SendMessage is logged in: the harness's wrapper, the sender's words in origin.body
test('a peer message whose own words open with the test marker is a test input; one quoting it is a peer', () => {
  const wrap = (body) => `Another Claude session sent a message:\n<cross-session-message from="uds:/x.sock" from-name="reality-checker" from-mode="prompting">\n${body}\n</cross-session-message>`;
  const rec = (body, over = {}) => ({ type: 'user', isMeta: true, promptSource: 'system', uuid: 'p1', timestamp: ts(1), sessionId: SID,
    origin: { kind: 'peer', from: 'uds:/x.sock', name: 'reality-checker', body }, message: { role: 'user', content: wrap(body) }, ...over });
  const mark = '[reality-check test input] test decision: record that the test label is t1';
  assert.strictEqual(t.classifyRecord(rec(mark)).source, 'test');
  assert.strictEqual(t.classifyRecord(rec(`  ${mark}`)).source, 'test', 'leading whitespace, as on a prompt');
  assert.strictEqual(t.classifyRecord(rec(`the check types ${mark}`)).source, 'peer', 'quoted mid-message');
  // no body to read: the wrapper is not the sender's words, so it stays a peer
  const { body, ...noBody } = rec(mark).origin;
  assert.strictEqual(t.classifyRecord(rec(mark, { origin: noBody })).source, 'peer');
  // the same message queued while the session was busy
  const queued = (b) => ({ type: 'attachment', uuid: 'q1', timestamp: ts(2), sessionId: SID, attachment: { type: 'queued_command', commandMode: 'prompt', prompt: wrap(b), origin: { kind: 'peer', from: 'uds:/x.sock', body: b } } });
  assert.strictEqual(t.classifyRecord(queued(mark)).source, 'test');
  assert.strictEqual(t.classifyRecord(queued(`see ${mark}`)).source, 'peer');
  // a body on anything but a peer record is not read: the record's own text decides
  assert.strictEqual(t.classifyRecord({ ...R.humanString('use postgres', 3), origin: { kind: 'human', body: mark } }).source, 'human');
});


// ---- by_person: what counts as the owner's word. The shapes are those of real records; the words are made up. ----
const chainOf = (...recs) => recs.map((r, i) => ({ sessionId: SID, timestamp: ts(i + 1), entrypoint: 'cli', uuid: `c${i + 1}`, parentUuid: i ? `c${i}` : null, ...r }));
const W = {
  typed: (over = {}) => ({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: 'build the shed' }, ...over }),
  program: (over = {}) => ({ type: 'user', promptSource: 'sdk', turnOrigin: 'sdk', message: { role: 'user', content: 'go on' }, ...over }),
  peer: () => ({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'x' }, promptSource: 'system', turnOrigin: 'peer', message: { role: 'user', content: 'a session wrote' } }),
  note: () => ({ type: 'user', isMeta: true, message: { role: 'user', content: 'a companion note' } }),
  slash: () => ({ type: 'user', message: { role: 'user', content: '<command-name>/status</command-name>' } }),
  command: (over = {}, tag = 'name') => ({ ...W.typed({ promptSource: undefined }), message: { role: 'user', content: `<command-${tag}>/status</command-${tag}>` }, ...over }),
  says: () => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
  result: () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'out' }] } }),
  mid: (over = {}) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'paint it red', commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true, delivery_id: 'd1' }, ...over }),
};
const box = (n) => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_b', name: 'AskUserQuestion', input: { questions: [{ question: 'Red?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }] } }] } },
  { type: 'user', sourceToolAssistantUUID: `c${n}`, toolUseResult: { questions: [{ question: 'Red?' }], answers: { 'Red?': 'Yes' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b', content: 'Yes' }] } },
];
const last = (recs, opts) => { const all = t.readHumanInputs(writeJsonl(recs), opts).inputs; const i = all[all.length - 1]; assert.strictEqual(i.source, 'human'); return i.by_person; };

test('by_person: a message that opens a turn counts with the mark of a prompt box, and with nothing else', () => {
  for (const over of [{}, { promptSource: 'queued' }, { promptSource: 'suggestion_accepted' }, { promptSource: 'sdk', clientPlatform: 'ios' }, { promptSource: 'sdk', clientPlatform: 'desktop_app', entrypoint: 'claude-desktop' }]) assert.strictEqual(last(chainOf(W.typed(over))), true, JSON.stringify(over));
  for (const over of [{ promptSource: 'sdk' }, { promptSource: 'sdk', clientPlatform: '' }, { promptSource: 'sdk', clientPlatform: true }, { promptSource: undefined }, { promptSource: 'system' }, { promptSource: 'system', clientPlatform: 'ios' }, { promptSource: 'sdk', entrypoint: 'remote-control' }]) assert.strictEqual(last(chainOf(W.typed(over))), false, JSON.stringify(over));
  // the mark says how it came in, not who sent it: a peer's message is none of the owner's under any mark
  const p = t.readHumanInputs(writeJsonl(chainOf({ ...W.peer(), promptSource: 'typed' }))).inputs[0];
  assert.deepStrictEqual([p.source, p.by_person], ['peer', false]);
  assert.strictEqual(last(chainOf({ ...W.peer(), promptSource: 'typed' }, W.mid())), false, 'and no person before a mid-turn message');
  const q = t.readHumanInputs(writeJsonl(chainOf(W.typed(), W.mid({ attachment: { ...W.mid().attachment, origin: { kind: 'peer', from: 'x' } } })))).inputs[1];
  assert.deepStrictEqual([q.source, q.by_person], ['peer', false]);
});

test('by_person: a mid-turn message counts when a person spoke last before it, whatever Claude Code or other sessions put between', () => {
  assert.strictEqual(last(chainOf(W.typed(), W.says(), W.result(), W.mid())), true);
  assert.strictEqual(last(chainOf(W.typed(), W.peer(), W.says(), W.note(), W.slash(), W.mid())), true);
  assert.strictEqual(last(chainOf(W.typed({ promptSource: 'sdk', clientPlatform: 'ios' }), W.says(), W.mid())), true);
  assert.strictEqual(last(chainOf(W.program(), W.typed(), W.mid())), true, 'a person came into a session a program had woken');
  // a compaction starts a new chain that names the old one
  const c = chainOf(W.typed(), W.says(), { type: 'system', subtype: 'compact_boundary', parentUuid: null, logicalParentUuid: 'c2' }, { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'so far' } }, W.mid());
  assert.strictEqual(last(c), true);
  // a slash command of the terminal carries no promptSource; the words and the tap after it are a person's
  for (const tag of ['name', 'message']) assert.strictEqual(last(chainOf(W.program(), W.command({}, tag), W.says(), W.mid())), true, tag);
  assert.strictEqual(last(chainOf(W.program(), W.command(), ...box(3))), true);
  // one mid-turn message is no proof for the next
  assert.strictEqual(last(chainOf(W.program(), W.mid(), W.mid())), false);
});

test('by_person: a mid-turn message does not count after a program\'s prompt, in another kind of session, or with nobody before it', () => {
  for (const [what, rec] of Object.entries({
    prompt: W.program(), unmarked: W.typed({ promptSource: 'sdk' }), 'no mark': W.typed({ promptSource: undefined }), command: W.program({ promptSource: undefined }),
    platform: W.program({ turnOrigin: undefined }), host: { ...W.peer(), turnOrigin: 'host_synthetic' }, 'not typed': { ...W.peer(), turnOrigin: undefined, hostSaysNotTyped: true },
  })) assert.strictEqual(last(chainOf(W.typed(), W.says(), rec, W.says(), W.mid())), false, what);
  assert.strictEqual(last(chainOf(W.typed(), W.peer(), W.mid({ entrypoint: 'sdk-cli' }))), false);
  assert.strictEqual(last(chainOf(W.typed(), { ...W.peer(), entrypoint: 'sdk-cli' }, W.mid())), false, 'it changed in between');
  assert.strictEqual(last(chainOf(W.peer(), W.says(), W.mid())), false);
  // followed from record to parent: another run's lines in the same file do not lend it a person
  const two = chainOf(W.typed(), W.program({ parentUuid: 'c1' }), W.typed({ parentUuid: 'c1' }), W.mid({ parentUuid: 'c2' }));
  assert.strictEqual(last(two), false);
  two[3].parentUuid = 'c3';
  assert.strictEqual(last(two), true);
});

test('by_person: an answer in a question box counts unless a program\'s prompt came last', () => {
  assert.strictEqual(last(chainOf(W.typed(), ...box(2))), true);
  assert.strictEqual(last(chainOf(W.peer(), ...box(2))), true, 'nobody spoke before');
  assert.strictEqual(last(chainOf(W.typed(), W.program(), ...box(3))), false);
  assert.strictEqual(last(chainOf(W.program(), W.typed(), ...box(3))), true);
});

test('by_person: a slash command counts only as the terminal writes it; from any other kind of session the owner\'s next message does', () => {
  for (const over of [{ entrypoint: 'remote-control' }, { entrypoint: 'sdk-cli' }, { turnOrigin: 'sdk' }, { promptSource: 'sdk' }, { message: { role: 'user', content: 'see <command-name>/status</command-name>' } }]) {
    const e = over.entrypoint ? { entrypoint: over.entrypoint } : {};
    const c = [W.command(over), { ...W.says(), ...e }];
    assert.strictEqual(last(chainOf(...c, W.mid(e))), false, JSON.stringify(over));
    const [ask, res] = box(3);
    assert.strictEqual(last(chainOf(...c, { ...ask, ...e }, { ...res, ...e })), false, JSON.stringify(over));
    // the way out the refusal names: a new message once the turn has ended, and what follows it
    const anew = W.typed({ promptSource: 'sdk', clientPlatform: 'ios', ...e });
    assert.strictEqual(last(chainOf(...c, anew)), true);
    assert.strictEqual(last(chainOf(...c, anew, W.mid(e))), true);
  }
});

test('by_person: words typed in a background session bring the box; what the Claude app sends there and a tap count', () => {
  const bg = { sessionKind: 'bg' };
  const entry = (recs) => t.readHumanInputs(writeJsonl(recs)).inputs.pop();
  const app = { ...bg, promptSource: 'sdk', clientPlatform: 'ios' };
  for (const rec of [W.typed(bg), W.typed({ ...bg, promptSource: 'queued' }), W.typed({ ...bg, promptSource: 'suggestion_accepted' }), W.mid(bg)]) {
    const e = entry(chainOf(W.typed(), rec));
    assert.deepStrictEqual([e.source, e.by_person, e.background], ['human', false, true], JSON.stringify(rec));
  }
  assert.strictEqual(last(chainOf(W.typed(app), W.mid(bg))), false, 'nothing shows where a mid-turn message there came from');
  const e = entry(chainOf(W.typed(app)));
  assert.deepStrictEqual([e.by_person, 'background' in e], [true, false]);
  assert.strictEqual('background' in entry(chainOf(W.typed())), false);
  assert.strictEqual('background' in entry(chainOf({ ...W.peer(), ...bg })), false, 'another session\'s message is none of the owner\'s');
  // typed there it brings the box: what follows does not count, a tap does, also after a program's prompt
  assert.strictEqual(last(chainOf(W.typed(bg), W.mid())), false);
  assert.strictEqual(last(chainOf(W.typed(bg), ...box(2).map((r) => ({ ...r, ...bg })))), true);
  assert.strictEqual(last(chainOf(W.program(), W.typed(bg), ...box(3))), true);
});

test('by_person: a program\'s prompt says nothing of the session that continues it in another kind', () => {
  const start = { ...W.program(), entrypoint: 'sdk-cli' };
  const [ask, res] = box(3);
  assert.strictEqual(last(chainOf(start, W.peer(), ask, res)), true);
  assert.strictEqual(last(chainOf(start, { ...W.peer(), entrypoint: 'sdk-cli' }, { ...ask, entrypoint: 'sdk-cli' }, { ...res, entrypoint: 'sdk-cli' })), false, 'the same kind');
  assert.strictEqual(last(chainOf(start, W.peer(), W.mid())), false, 'a mid-turn message still needs a person before it');
  assert.strictEqual(last(chainOf(start, W.peer(), W.typed(), W.mid())), true);
  // a line that names no kind changes nothing
  assert.strictEqual(last(chainOf(start, { ...W.says(), entrypoint: undefined }, { ...ask, entrypoint: 'sdk-cli' }, { ...res, entrypoint: 'sdk-cli' })), false);
});

test('by_person: the message before is found when the read starts after it', () => {
  for (const [first, want] of [[W.typed(), true], [W.program(), false]]) {
    const recs = chainOf(first, W.says(), W.mid());
    const f = writeJsonl(recs.slice(0, 2));
    const a = t.readHumanInputs(f);
    fs.appendFileSync(f, `${JSON.stringify(recs[2])}\n`);
    const b = t.readHumanInputs(f, { fromLine: a.lastLine, fromOffset: a.lastOffset });
    assert.deepStrictEqual(b.inputs.map((i) => i.by_person), [want]);
  }
});

test('ownerHere: the owner\'s words and taps of the last ten minutes count; other sessions, wakes, schedules and programs do not', () => {
  const now = Date.parse('2026-10-13T12:00:00.000Z');
  const at = (min) => new Date(now - min * 60e3).toISOString();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'here-')), 't.jsonl');
  const here = (...recs) => { fs.writeFileSync(file, recs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')); return t.ownerHere(file, { now }); };
  const old = { ...R.humanString(), timestamp: at(30) };
  const with_ = (r, min, over = {}) => ({ ...r, timestamp: at(min), ...over });
  const text = (o) => ({ type: 'user', uuid: 'x', timestamp: at(1), message: { role: 'user', content: 'some words here' }, ...o });
  assert.strictEqual(here(old), false);
  assert.strictEqual(here(with_(R.humanString(), 9)), true);
  assert.strictEqual(here(with_(R.humanString(), 11)), false);
  assert.strictEqual(here(old, text({ origin: { kind: 'human' }, promptSource: 'sdk', clientPlatform: 'ios' })), true, 'from the Claude app');
  assert.strictEqual(here(old, text({ origin: { kind: 'human' }, promptSource: 'typed', sessionKind: 'bg', turnPosition: { promptIndex: 2 } })), true, 'typed in a background session');
  assert.strictEqual(here(old, { ...R.queued(), attachment: { ...R.queued().attachment, timestamp: at(2) } }), true, 'sent while the session worked');
  // a message that is only a picture
  const picture = { role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'x' } }] };
  assert.strictEqual(here(old, text({ origin: { kind: 'human' }, promptSource: 'typed', message: picture })), true, 'a picture');
  assert.strictEqual(here(old, { ...R.queued(), attachment: { ...R.queued().attachment, prompt: picture.content, timestamp: at(2) } }), true, 'a picture sent while the session worked');
  for (const o of [{ promptSource: 'sdk' }, { turnOrigin: 'sdk' }, { promptSource: 'typed', sessionKind: 'bg', turnPosition: { promptIndex: 1 } }, { isMeta: true }]) assert.strictEqual(here(old, text({ origin: { kind: 'human' }, message: picture, ...o })), false, 'a picture from a program');
  const tap = (answers) => text({ toolUseResult: { questions: [{ question: 'Q?' }], answers }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'x' }] } });
  assert.strictEqual(here(old, tap({ 'Q?': 'A' })), true);
  assert.strictEqual(here(old, tap({})), false, 'a box nobody answered');
  for (const [name, r] of Object.entries({
    peer: with_(R.peer(), 1), notice: with_(R.taskNote(), 1), reminder: text({ isMeta: true }),
    schedule: text({ isMeta: true, promptSource: 'system', clientPlatform: 'scheduled_trigger' }),
    wake: text({ promptSource: 'sdk' }), program: text({ origin: { kind: 'human' }, turnOrigin: 'sdk' }), handed: text({ origin: { kind: 'human' }, promptSource: 'sdk' }),
    relay: text({ origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: `From the host session ${t.RELAY_MARKER}): go on` } }),
    summary: text({ isCompactSummary: true }), own: { type: 'assistant', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } },
  })) assert.strictEqual(here(old, r), false, name);
  // what cannot be told is null, never false
  assert.strictEqual(here(old, text({})), null, 'words with no origin');
  assert.strictEqual(here('not json', '{}'), null);
  assert.strictEqual(t.ownerHere(path.join(path.dirname(file), 'none.jsonl'), { now }), null);
});
