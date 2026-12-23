// scripts/privacy.test.js — committed and pushed delivery data names no person and holds no key.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const P = require('./lib/pii.js');

// put together at run time, so that this file holds none of them itself
const HOME = ['', 'home', 'zed', 'work', 'notes.md'].join('/');
const MAIL = ['zed.q', 'corp-mail.com'].join('@');
const KEY = `ghp_${'Zq9'.repeat(12)}`;
const SAID = `see ${HOME} and write ${MAIL} with ${KEY}`;
const CLEAN = 'see ~/work/notes.md and write <email> with <key>';
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('decision-record: what names a person or a key is replaced, and identifiers and made-up values are left', () => {
  assert.equal(P.scrub(SAID), CLEAN);
  assert.deepEqual(P.findings(SAID), ['home folder', 'email address', 'access key']);
  assert.equal(P.scrub(`C:\\\\${'Users'}\\\\zed\\\\x`), '~\\\\x');
  for (const left of ['dev@trial/builder-9', 'git@github.com:o/r.git', 't@example.test', 'a@example.com', 'x@users.noreply.github.com',
    'noreply@anthropic.com', 't@t.com', ['https://docs.example.com/docs', 'home', 'observability'].join('/'), ['docs', 'Users', 'guide'].join('/'), 'see spec@attractor-spec.md', 'user@1000.service', '"x\\n@app.get"', 'C:\\\\Users\\\\Alice', 'pc.local', 'dev@pc.local/builder', ['', 'home', 'runner', 'work'].join('/'), ['', 'home', 'u', 'x'].join('/'), 'react@18.2.0', 'sk-short', 'in the home/ folder']) {
    assert.equal(P.scrub(left), left, left);
  }
  assert.equal(P.scrub(`file://${HOME} HOME=${HOME} (${HOME})`), 'file://~/work/notes.md HOME=~/work/notes.md (~/work/notes.md)');
  assert.equal(P.scrub(['someone', 'anthropic.com'].join('@')), '<email>');
  assert.deepEqual(P.scrubDeep({ a: [SAID, 3, null], [MAIL]: { b: SAID } }), { a: [CLEAN, 3, null], [MAIL]: { b: CLEAN } });
});

test('decision-record: a captured message and the decision citing it are written without them', () => {
  const root = mk('pii-proj-');
  const log = require('./lib/operator-log.js');
  const file = path.join(mk('pii-tr-'), 't.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: '2099-10-13T10:00:00.000Z', sessionId: 's1', message: { role: 'user', content: SAID } })}\n`);
  assert.equal(log.syncTranscript({ projectRoot: root, transcriptPath: file, sessionId: 's1', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' }).added, 1);
  const stored = log.getInput(root, 'in-pc-000001');
  assert.equal(stored.text, CLEAN);
  // nowhere under the project, the private store included
  assert.equal(cp.spawnSync('grep', ['-r', '-l', '-F', MAIL, root], { encoding: 'utf8' }).status, 1);
});

test('review-run: review, warning, evidence and invocation rows are written without them', (t) => {
  const root = mk('pii-rows-');
  fs.mkdirSync(path.join(root, '.delivery', 'stories'), { recursive: true });
  const R = require('./lib/reviews.js');
  const W = require('./lib/warnings.js');
  const G = require('./lib/gates.js');
  const rv = R.append(root, 7, { type: 'review', summary: SAID, reviewer: 'dev@pc/builder-2' }, 'builder-2');
  assert.deepEqual([rv.summary, rv.reviewer], [CLEAN, 'dev@pc/builder-2']);
  assert.equal(W.record(root, { kind: 'k', bead: 'ex-1', detail: SAID, instance: 'builder-1' }).detail, CLEAN);
  assert.equal(G.appendEvidence(root, 'ex-1', { run: SAID }).run, CLEAN);
  const target = path.join(root, '.delivery', 'stories', 'a.md');
  fs.writeFileSync(target, 'x');
  require('../hooks/scripts/record-invocation.js').recordArtifactWrite({ tool_name: 'Write', hook_event_name: 'PostToolUse', session_id: 's9', cwd: HOME, tool_input: { file_path: target } });
  const row = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'invocations', 's9.ndjson'), 'utf8').trim());
  assert.equal(row.cwd, '~/work/notes.md');
  // a skill call is a row of its own kind
  process.env.DELIVERY_LEDGER = '1';
  t.after(() => { delete process.env.DELIVERY_LEDGER; });
  const called = require('../hooks/scripts/record-invocation.js').recordInvocation({ tool_name: 'Skill', hook_event_name: 'PostToolUse', session_id: 's10', cwd: HOME, tool_input: { skill: 'delivery:map' } }, { cwd: root });
  assert.equal(called.record.cwd, '~/work/notes.md');
});

test('decision-record: a question box answer is captured without them', () => {
  const root = mk('pii-ask-');
  const file = path.join(mk('pii-tr-'), 't.jsonl');
  const question = `Ship ${HOME}?`;
  const rows = [
    { type: 'assistant', uuid: 'a1', timestamp: '2099-10-13T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }] }] } }] } },
    { type: 'user', uuid: 'u2', timestamp: '2099-10-13T10:00:01.000Z', sessionId: 's1', sourceToolAssistantUUID: 'a1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] },
      toolUseResult: { questions: [{ question }], answers: { [question]: `Yes, from ${MAIL}` } } },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const log = require('./lib/operator-log.js');
  assert.equal(log.syncTranscript({ projectRoot: root, transcriptPath: file, sessionId: 's1', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' }).added, 1);
  const kept = JSON.stringify(log.getInput(root, 'in-pc-000001'));
  assert.match(kept, /Ship ~\/work\/notes\.md\?/);
  assert.ok(!kept.includes(MAIL) && !kept.includes(HOME), kept);
  // and the redacted record still verifies against the transcript, which holds the words as said
  const C = require('./lib/confirmation.js');
  const checked = C.check(root, log.getInput(root, 'in-pc-000001'));
  assert.equal(checked.verdict, 'verified', checked.reason);
  // a typed answer keeps the message it answered without them too
  const typed = [
    { type: 'assistant', uuid: 'a9', timestamp: '2099-10-13T11:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: `Shall I ask ${MAIL}?` }] } },
    { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p9', uuid: 'u9', timestamp: '2099-10-13T11:00:01.000Z', sessionId: 's2', message: { role: 'user', content: 'yes' } },
  ];
  const second = path.join(mk('pii-tr-'), 't2.jsonl');
  fs.writeFileSync(second, typed.map((r) => JSON.stringify(r)).join('\n') + '\n');
  log.syncTranscript({ projectRoot: root, transcriptPath: second, sessionId: 's2', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  assert.equal(log.getInput(root, 'in-pc-000002').after_assistant.tail, 'Shall I ask <email>?');
  // an input captured raw, before this, is quoted either way, and the excerpt holds none of it
  const quote = require('./lib/operator-records.js').quoteCheck;
  for (const q of [SAID, CLEAN]) {
    const r = quote(SAID, q);
    assert.ok(r.ok && !r.excerpt.includes(MAIL) && !r.excerpt.includes(HOME), JSON.stringify(r));
  }
});

test('decision-record: the committed files of this repository name no home folder or email address, and hold no key', (t) => {
  const repo = path.resolve(__dirname, '..', '..', '..');
  const listed = cp.spawnSync('git', ['-C', repo, '-c', 'safe.directory=*', 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) return t.skip('not a git checkout');
  const bad = [];
  for (const file of listed.stdout.split('\0').filter(Boolean)) {
    let text;
    try { text = fs.readFileSync(path.join(repo, file), 'utf8'); } catch (err) { continue; }
    // tests carry made-up keys to prove they are refused; a name or address there is refused all the same
    const found = P.findings(text).filter((k) => !(k === 'access key' && /\.test\.[jt]s$/.test(file)));
    if (found.length) bad.push(`${file}: ${found.join(', ')}`);
  }
  assert.deepEqual(bad, [], 'replace each with ~, <email> or <key> (scripts/lib/pii.js scrub)');
});
