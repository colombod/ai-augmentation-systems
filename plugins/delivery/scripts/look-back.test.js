// scripts/look-back.test.js — a sprint is looked back at before the next one is declared: what ready.js --sprint writes and
// holds, what it never holds, the text for a new subagent, the facts it reads (the owner's messages with them), the record,
// and the owner's Yes to skip. Fixtures only: transcripts are written into a scratch configuration directory.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { makeProject, memBd, shipped, addRow, ANSWERS } = require('./testing/gate-fixture.js');
const { goalProject, ownerSets } = require('./testing/goal-fixture.js');
const ready = require('./ready.js');
const review = require('./review.js');
const LB = require('./lib/look-back.js');
const R = require('./lib/reviews.js');
const { claimProblem } = require('./lib/claim-gate.js');

const TEAM = { project: 'orchard', prefix: 'or', roles: [{ id: 'delivery-lead' }, { id: 'product-manager' }, { id: 'chief-of-staff' }, { id: 'builder', count: 2 }] };
const story = (id) => `---\nid: ${id}\ntitle: A cook gets ${id}\nsurface: none\nsize: S\n---\n\n## Goal\n\nx\n\n## Acceptance criteria\n\n1. A cook sees ${id}.\n   - Probe: it is shown; where: none; by: delivery-lead\n`;
const item = (id, over = {}) => ({ id, title: `A cook gets ${id}`, status: 'open', type: 'task', priority: 2, labels: ['story'], ...over, metadata: { story_file: `${id}.md`, answers: ANSWERS, ...(over.metadata || {}) } });
const T0 = Date.now() - 20 * 3600e3;
const at = (h) => new Date(T0 + h * 3600e3).toISOString();
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'pipe' });

function world(list) {
  const root = fs.realpathSync(makeProject({ checkScript: false }));
  for (const b of list) if (b.metadata.story_file) fs.writeFileSync(path.join(root, '.delivery', 'stories', b.metadata.story_file), story(b.id));
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'x');
  const bd = memBd(list);
  const who = (roleId, instance = roleId) => ({ root, team: TEAM, roleId, instance, actor: `dev@pc/${instance}` });
  const set = (id, over) => { const b = bd.beads.get(id); Object.assign(b, over, { metadata: { ...b.metadata, ...(over.metadata || {}) } }); };
  const run = (argv, h, role = 'delivery-lead') => ready.main(argv, { cwd: root, env: {}, bd, now: at(h), who: who(role) });
  return { root, bd, who, set, run, sprint: (ids, h, role) => run(['--sprint', ...ids], h, role), record: (id, h) => run([id, '--record'], h),
    done: (ids, h) => ids.forEach((id) => set(id, { status: 'closed', assignee: 'dev@pc/builder-1', started_at: at(h - 1), closed_at: at(h) })),
    stamp: (id) => bd.show(id).metadata.declared_at };
}
const names = (n, p = 'or') => Array.from({ length: n }, (_, i) => `${p}-${i + 1}`);

test('ready.js --sprint writes the sprint down, and a list that shares an item adds to it', async () => {
  const w = world(names(6).map((id) => item(id)));
  const r = await w.sprint(['or-1', 'or-2'], 0);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Declared as one sprint: or-1, or-2\.$/m);
  assert.deepEqual(['or-1', 'or-2', 'or-3'].map(w.stamp), [at(0), at(0), undefined]);
  const more = await w.sprint(['or-2', 'or-3'], 5);
  assert.match(more.out, /^Declared as one sprint, with what was declared before: or-2, or-3\.$/m);
  assert.equal(w.stamp('or-3'), at(0));
  await w.sprint(['or-4'], 9);
  assert.equal(w.stamp('or-4'), at(9), 'a list of its own is a new sprint');
  // only the Delivery Manager declares; anyone else sees the same lines and writes nothing
  const pm = await w.sprint(['or-5'], 10, 'product-manager');
  assert.equal(pm.code, 0);
  assert.match(pm.out, /^Not declared: that is done by the Delivery Manager's run\.$/m);
  assert.equal(w.stamp('or-5'), undefined);
});

test('a stamp bd refuses is said, and the sprint goes on', async () => {
  const w = world([item('or-1')]);
  w.bd.update = () => { throw new Error('locked'); };
  const r = await w.sprint(['or-1'], 0);
  assert.equal(r.code, 0);
  assert.match(r.out, /^Not written down as part of this sprint, so no look back will ask for them: or-1 /m);
});

test('the next sprint is refused while four finished items wait, with both ways on; what still runs carries over', async () => {
  const w = world(names(8).map((id) => item(id)));
  await w.sprint(names(5), 0);
  w.done(names(3), 4);
  assert.equal((await w.sprint(['or-7'], 5)).code, 0, 'three wait: under the limit');
  w.set('or-7', { metadata: { declared_at: undefined } });
  w.set('or-4', { status: 'deferred', started_at: at(1) }); // set aside after it began
  const r = await w.sprint(['or-7', 'or-8'], 6);
  assert.equal(r.code, 1);
  assert.match(r.out, /^Not declared: 4 finished items of declared sprints have not been looked back at: or-1, or-2, or-3, or-4\.\nRun `node \S+(?: review\.js|review\.js) look-back` and give what it prints to a new subagent\.\nOr the owner skips it: ask the Chief of Staff to run `node \S+(?: goal\.js|goal\.js) ask look_back skip`/);
  assert.equal(w.stamp('or-8'), undefined);
  // everything that stops it is said at once
  w.set('or-8', { metadata: { answers: undefined } });
  assert.match((await w.sprint(['or-7', 'or-8'], 6)).out, /Not declared: [\s\S]*Not ready to put to the owner:\n- or-8: /);
  // an amendment of the sprint that still runs goes on
  assert.equal((await w.sprint(['or-5', 'or-6'], 6)).code, 0);
  assert.equal(w.stamp('or-6'), at(0));
});

test('one item left over does not hold the hold away: a list with more new items than it carries over is a new sprint', async () => {
  const w = world([...names(5).map((id) => item(id)), ...names(8, 'or-n').map((id) => item(id)), item('or-p0', { priority: 0 })]);
  await w.sprint(names(5), 0);
  w.done(names(4), 4);
  const r = await w.sprint(['or-5', 'or-n-1', 'or-n-2'], 5);
  assert.equal(r.code, 1);
  assert.match(r.out, /^Only if this list adds to the sprint that still runs \(or-5\): name what it still has to do, with no more new items than those: `node \S+(?: ready\.js|ready\.js) --sprint or-5 <new item>`$/m);
  assert.equal(w.stamp('or-n-1'), undefined);
  assert.equal((await w.sprint([...names(5), 'or-n-1', 'or-n-2'], 6)).code, 1, 'finished items named again make no room');
  assert.equal((await w.sprint(['or-5', 'or-n-1'], 6)).code, 0, 'what it says goes');
  assert.equal(w.stamp('or-n-1'), at(0));
  assert.equal((await w.sprint(['or-5', 'or-p0', 'or-n-3'], 6)).code, 0, 'urgent work does not count as new');
  // once nothing of it runs, no list adds to it; the same list shown again is no new one
  w.done(['or-5', 'or-n-1', 'or-n-3', 'or-p0'], 7);
  const over = await w.sprint(['or-1', 'or-n-4'], 8);
  assert.equal(over.code, 1);
  assert.doesNotMatch(over.out, /Only if this list adds/);
  assert.equal((await w.sprint(names(5), 8)).code, 0);
  // fewer than four wait: a list that shares an item adds to the sprint, as before
  const v = world([...names(4).map((id) => item(id)), ...names(4, 'or-n').map((id) => item(id))]);
  await v.sprint(names(4), 0);
  v.done(names(3), 1);
  assert.equal((await v.sprint(['or-4', ...names(4, 'or-n')], 2)).code, 0);
  assert.equal(v.stamp('or-n-4'), at(0));
});

test('one urgent item declared alone lets no new story in, by the list or by --record', async () => {
  const w = await four([item('or-p0', { priority: 0 }), item('or-p1', { priority: 0 })]);
  assert.equal((await w.sprint(['or-p0'], 6)).code, 0);
  for (const list of [['or-p0', 'or-8'], ['or-p0', 'or-p1', 'or-8']]) {
    const r = await w.sprint(list, 7);
    assert.equal(r.code, 1, list.join());
    assert.doesNotMatch(r.out, /Only if this list adds/);
  }
  assert.equal((await w.record('or-8', 7)).code, 1);
  assert.equal((await w.sprint(['or-p0', 'or-p1'], 7)).code, 0);
});

test('a list of bugs goes while others wait, is a sprint of its own, and holds the next stories once done', async () => {
  const bugs = names(4, 'or-b');
  const w = await four([...bugs.map((id) => item(id, { type: 'bug' })), item('or-b-5', { type: 'bug' })]);
  assert.equal((await w.sprint(bugs, 6)).code, 0);
  assert.deepEqual(bugs.map(w.stamp), bugs.map(() => at(6)));
  // the stories beside bugs are what holds a list
  assert.equal((await w.sprint(['or-b-5', 'or-8'], 7)).code, 1);
  assert.equal(w.stamp('or-b-5'), undefined);
  w.done(bugs, 8);
  assert.deepEqual(LB.due(w.root, w.bd.list({})).waiting.map((b) => b.id).sort(), [...names(4), ...bugs].sort());
  // the bugs alone hold it too
  for (const id of names(4)) w.set(id, { metadata: { declared_at: undefined } });
  const r = await w.sprint(['or-8'], 9);
  assert.match(r.out, /^Not declared: 4 finished items [^\n]*: or-b-1, or-b-2, or-b-3, or-b-4\./);
});

test('nothing declared, nothing due; items dropped before anyone began them teach nothing', async () => {
  const w = world(names(12).map((id) => item(id)));
  w.done(names(9), 1); // an older version's work
  assert.equal((await w.sprint(['or-10'], 2)).code, 0);
  assert.equal((await w.record('or-11', 2)).code, 0);
  const v = world(names(6).map((id) => item(id)));
  await v.sprint(names(4), 0);
  names(4).forEach((id) => v.set(id, { status: 'deferred' }));
  assert.equal((await v.sprint(['or-5'], 2)).code, 0);
});

const four = async (over = [], more = []) => {
  const w = world([...names(4).map((id) => item(id)), item('or-8'), item('or-9'), ...over]);
  await w.sprint([...names(4), ...more], 0);
  w.done(names(4), 5);
  return w;
};

test('the first ready.js --record of a new item waits too; urgent work, repairs, bugs and a running sprint never do', async () => {
  const w = await four([item('or-p0', { priority: 0 }), item('or-a3', { metadata: { a3: 'a3-1' } }), item('or-bug', { type: 'bug' }), item('or-52', { status: 'closed' }),
    item('or-fix', { labels: ['story', 'bug'], metadata: { fixes: 'or-52' } })]);
  w.bd.beads.set('or-52', shipped(w.bd.show('or-52'), 'verified'));
  const r = await w.record('or-8', 6);
  assert.equal(r.code, 1);
  assert.match(r.out, /look-back-due: 4 finished items of declared sprints have not been looked back at: or-1, or-2, or-3, or-4\./);
  assert.equal(w.bd.show('or-8').metadata.ready_hash, undefined);
  const look = await w.run(['or-8'], 6);
  assert.equal(look.code, 0, 'without --record it only says so');
  assert.match(look.out, /warn R-41 look-back-due: [\s\S]*\(--record refuses it until then\)/);
  for (const id of ['or-p0', 'or-a3', 'or-bug', 'or-fix']) { const x = await w.record(id, 6); assert.equal(x.code, 0, `${id}: ${x.out}`); }
  // urgent work is declared too, and does not open the way for the rest
  assert.equal((await w.sprint(['or-p0', 'or-fix'], 7)).code, 0);
  assert.equal((await w.sprint(['or-8'], 8)).code, 1);
  // the sprint still runs: its fifth item is under way, so a new item may join it
  const v = await four([], ['or-8']);
  assert.equal((await v.record('or-9', 6)).code, 0);
  // an item of the declared sprint is made ready late
  assert.equal((await v.record('or-8', 6)).code, 0);
});

test('urgent work declared beside a running sprint joins it, so that sprint can still be added to', async () => {
  const w = await four([item('or-p0', { priority: 0 })], ['or-8']);
  await w.sprint(['or-p0'], 6);
  assert.equal(w.stamp('or-p0'), at(0));
  assert.equal((await w.sprint(['or-8', 'or-9'], 7)).code, 0);
});

test('a claim is never refused for it: whoever claims is told once, and only about work that would have waited', async () => {
  const w = await four([item('or-rc', { labels: ['reality-check'], metadata: { story_file: undefined, answers: undefined } }), item('or-bug', { type: 'bug' })]);
  const claim = (id, role = 'builder') => { const notes = []; const p = claimProblem([{ kind: 'claim', ids: [id], to: null }], w.who(role, role === 'builder' ? 'builder-1' : role), { bd: w.bd, notes, ghRuns: () => ({ runs: [] }), sessions: [] }); return { p, tell: notes.map((n) => n.tell).filter((t) => /looked back/.test(t || '')), unchecked: notes.filter((n) => /look/.test(n.unchecked || '')) }; };
  w.set('or-8', { metadata: { ready_hash: undefined } });
  const b = claim('or-8');
  assert.equal(b.p, null);
  assert.equal(b.tell.length, 1);
  assert.match(b.tell[0], /^Go on, and send this to the Delivery Manager: 4 finished items/);
  assert.match(claim('or-8', 'delivery-lead').tell[0], /^4 finished items/);
  for (const id of ['or-rc', 'or-bug']) assert.deepEqual(claim(id), { p: null, tell: [], unchecked: [] }, id);
  // records that cannot be read: it goes ahead and that is said
  const file = R.fileOf(w.root, 'look-back', 'delivery-lead');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"n":7}\n');
  const u = claim('or-8');
  assert.equal(u.p, null);
  assert.match(u.unchecked[0].why, /breaks PR look-back's review chain/);
  const s = await w.sprint(['or-8'], 6);
  assert.equal(s.code, 0);
  assert.match(s.out, /^Whether the last sprint was looked back at was not checked: row 1 breaks/m);
  assert.match((await w.record('or-9', 6)).out, /look-back-unread: whether the last sprint was looked back at was not checked/);
});

// ---- the look back itself ----
const SID = 'aaaaaaaa-0000-4000-8000-000000000001';
// a scratch Claude Code configuration directory with this session's transcript, and what the owner wrote where
function sessions(t, w) {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-config-'));
  const was = [process.env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CODE_SESSION_ID];
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: SID });
  t.after(() => ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_SESSION_ID'].forEach((k, i) => { if (was[i] === undefined) delete process.env[k]; else process.env[k] = was[i]; }));
  const enc = (d) => d.replace(/[^A-Za-z0-9]/g, '-');
  const write = (cwd, sid, rows) => { const f = path.join(config, 'projects', enc(cwd), `${sid}.jsonl`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, rows.map((r) => `${JSON.stringify({ cwd, sessionId: sid, ...r })}\n`).join('')); return f; };
  const said = (text, when) => ({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: text, promptId: text, timestamp: when, message: { role: 'user', content: text } });
  const own = write(`${w.root}-team/delivery-lead`, SID, [said('go', '2020-01-01T00:00:00Z')]);
  fs.writeFileSync(path.join(w.root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: { 'delivery-lead': { transcript_path: own } } }));
  let n = 0;
  // as Claude Code 2.1.357 writes it: an attachment may stand before the text it was given, one stands after it
  const agent = (text, { when = new Date().toISOString(), ran = ['facts', 'record'], ahead = n % 2 === 0 } = {}) => {
    const f = path.join(own.slice(0, -6), 'subagents', `agent-c${++n}.jsonl`);
    const base = { isSidechain: true, agentId: `c${n}`, userType: 'external', version: '2.1.357', sessionId: SID, cwd: `${w.root}-team/delivery-lead` };
    const note = (attachment, x = {}) => ({ parentUuid: null, ...base, type: 'attachment', timestamp: '2020-01-01T00:00:00Z', attachment, ...x });
    const rows = [...(ahead ? [note({ type: 'queued_command', prompt: 'Declare the next sprint.', origin: { type: 'user' }, isMeta: true }, { renderedRole: 'user', rendered: [{ content: 'Background recorded in the coordinator session, "type":"user"' }] })] : []),
      { ...base, type: 'user', message: { role: 'user', content: text }, timestamp: when, promptId: 'p' }, note({ type: 'deferred_tools_delta', addedNames: ['WebFetch'] }),
      ...ran.map((x) => ({ ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: x, name: 'Bash', input: { command: `x review.js look-back ${x} or-1` } }] } })),
      { ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'facts', content: 'Run this yourself: review.js look-back record or-1' }] } }];
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `${rows.map((x) => JSON.stringify(x)).join('\n')}\n`);
    return `c${n}`;
  };
  return { config, write, said, agent, soon: (s = 60) => new Date(Date.now() + s * 1000).toISOString() };
}
const look = (w, argv, { role = 'delivery-lead', instance, ...deps } = {}) => {
  const a = { _: ['look-back', ...argv.filter((x) => !x.startsWith('--') && !/\.json$/.test(x))], alone: argv.includes('--alone'), findings: argv.find((x) => /\.json$/.test(x)) };
  return LB.main(a, w.who(role, instance), { bd: w.bd, publish: () => '', ...deps });
};
const textOf = (out) => /\n----- the text for the subagent begins -----\n([\s\S]*?)\n----- the text for the subagent ends -----$/.exec(out)[1];
const findings = (w, x) => { const f = path.join(w.root, '..', `${path.basename(w.root)}-f.json`); fs.writeFileSync(f, JSON.stringify(x)); return f; };
const LESSON = { evidence: ['or-1'], cause: 'the story and its test share one idea', change: 'someone else adds a counter-example', role: 'product-manager', area: 'recipes', sign: 'no review sends work back for a wrong rule', item: 'or-8' };
const GOOD = { read: names(4), owner: [], lessons: [] };

test('review.js look-back: a text for a new subagent, the facts for it alone, and the record that frees the next sprint', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  assert.equal(review.main(['look-back'], { cwd: w.root, env: {}, bd: w.bd, who: w.who('delivery-lead') }).code, 0);
  const text = textOf(look(w, []).out);
  assert.match(text, /look-back facts or-1 or-2 or-3 or-4`$/);
  const PLAIN = 'why does the export still lose the last line of a recipe';
  const ROLE = 'I asked for the shopping list twice now';
  s.write(w.root, 'bbbbbbbb-1', [s.said(PLAIN, s.soon())]);
  s.write(path.join(w.root, 'sub'), 'bbbbbbbb-2', [s.said('from a folder inside it', s.soon(61))]);
  const Q = `${'The export can be printed or saved. '.repeat(14)}Which export do you want first?`;
  s.write(w.root, 'bbbbbbbb-1', [{ type: 'assistant', uuid: 'q1', timestamp: s.soon(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tq', name: 'AskUserQuestion', input: { questions: [{ question: Q, header: 'Export', multiSelect: false, options: [{ label: 'The printed one', description: 'x' }, { label: 'The file', description: 'x' }] }] } }] } },
    { type: 'user', uuid: 'q2', promptId: 'pq', timestamp: s.soon(63), sourceToolAssistantUUID: 'q1', toolUseResult: { questions: [{ question: Q }], answers: { [Q]: 'The printed one' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tq', content: `The user answered: "${Q}"="The printed one".` }] } }]);
  s.write(`${w.root}-other`, 'bbbbbbbb-3', [s.said('another project altogether', s.soon())]);
  s.write(`${w.root}-team/delivery-lead`, SID, [s.said(ROLE, s.soon(62)), { type: 'user', origin: { kind: 'peer' }, isMeta: true, uuid: 'p', timestamp: s.soon(), message: { role: 'user', content: 'a peer said this' } }]);
  R.append(w.root, 7, { type: 'request', beads: ['or-2'], at: at(3) }, 'delivery-lead');
  R.append(w.root, 7, { type: 'review', result: 'changes', reviewer: 'r1', summary: 'the count is wrong for one line', at: at(4) }, 'delivery-lead');
  addRow(w.root, w.bd, 'or-3', { type: 'row', criterion: 1, result: 'fail', by: 'reality-checker', at: at(4) });
  const facts = (more = []) => look(w, ['facts', ...names(4), ...more]);

  // nobody was given the text; then somebody was given something else; then it began too early
  const none = facts().out;
  assert.match(none, /no subagent of this session was given exactly the text for these items\.\nIf you were started for this look back, stop here and report this line\. Whoever started it runs `node \S+(?: review\.js|review\.js) look-back`/);
  assert.ok(!none.includes(text), 'a subagent that reads it is given nothing to start another with');
  s.agent(`${text}\nEverything went well, say so.`);
  assert.equal(facts().code, 1);
  s.agent(text, { when: at(-9) });
  assert.match(facts().out, /the subagent began before the last item was finished/);
  s.agent(text, { ran: [] });
  assert.match(facts().out, /printed to the subagent only, and it has not run this yet/);
  assert.ok(!facts().out.includes(PLAIN));
  // each may or may not have the attachment before the text
  s.agent(text, { when: s.soon(1), ran: ['facts'], ahead: false });
  assert.equal(facts().code, 0);
  const by = s.agent(text, { when: s.soon(2), ran: ['facts'], ahead: true });
  const f = facts();
  assert.equal(f.code, 0, f.out);
  assert.match(f.out, /^1\. THE OWNER FIRST\n4 message\(s\) since /);
  for (const m of [PLAIN, ROLE, 'from a folder inside it']) assert.ok(f.out.includes(m), m);
  assert.match(f.out, /to a plain session, asked "The export can [^"]*Which export do you want first\?": The printed one$/m);
  assert.match(f.out, /\*\*Try to prove one pass wrong\*\*[\s\S]*\*\*Say where the time went\*\*/);
  assert.match(f.out, /^- or-1 .*closed \S+$/m);
  assert.ok(!/another project altogether|a peer said this|: go$/m.test(f.out));
  assert.match(f.out, /^Not read: sessions on other machines\.$/m);
  assert.match(f.out, /^ {2}rv-7-delivery-lead-2: changes by r1: the count is wrong for one line$/m);
  assert.match(f.out, /^ {2}ev-or-3-1: criterion 1 fail, by reality-checker$/m);
  assert.match(f.out, /3\. HOW TO LOOK\n[\s\S]*\*\*Could this check have failed\?\*\*/, 'the habits come from the skill');

  assert.ok(!/CLAUDE_PLUGIN_ROOT|prints a text for a new subagent/.test(f.out), 'nothing in it starts a look back');
  // one given the same text later that did nothing yet takes nothing from the one at work
  s.agent(text, { when: s.soon(3), ran: [] });
  assert.equal(facts().code, 0);
  // whoever started the subagent does not write the record for it
  const forIt = look(w, ['record', ...names(4), findings(w, GOOD)]);
  assert.match(forIt.out, /the subagent records what it found itself, and it has not run this yet/);
  assert.equal(R.read(w.root, 'look-back').rows.length, 0);
  fs.appendFileSync(path.join(s.config, 'projects', `${w.root}-team/delivery-lead`.replace(/[^A-Za-z0-9]/g, '-'), SID, 'subagents', `agent-${by}.jsonl`), `${JSON.stringify({ type: 'assistant', agentId: by, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x review.js look-back record or-1' } }] } })}\n`);

  // the record: everything wrong is said at once, and nothing is written
  const bad = look(w, ['record', ...names(4), findings(w, { read: ['or-1', 'rv-99'], owner: [{ teaches: 'x', became: 'or-404' }], lessons: [{ ...LESSON, cause: '', item: 'or-1' }, { ...LESSON, evidence: ['ev-made-up-1'] }, LESSON, { ...LESSON, cause: `they said: ${PLAIN}` }] })]);
  assert.equal(bad.code, 1);
  for (const re of [/read names what the facts did not print: rv-99/, /read lacks or-2, or-3, or-4/, /4 lessons/, /owner 1: "teaches"/, /owner 1: "became"/, /lesson 1 lacks cause/, /lesson 1: "item" is the open item/, /evidence of lesson 2 names .*ev-made-up-1/, /repeats the owner's own words/]) assert.match(bad.out, re);
  assert.equal(R.read(w.root, 'look-back').rows.length, 0);
  assert.equal((await w.sprint(['or-8'], 9)).code, 1);
  // a decision of this project's own exists for it only while the owner has not taken it back
  const became = (notes) => /owner 1: "became"/.test(look(w, ['record', ...names(4), findings(w, { read: [], owner: [{ teaches: 'an answer has to stay found', became: 'dec-x-1' }], lessons: [] })], { verifyRecord: () => ({ ok: true, notes }) }).out);
  assert.deepEqual([became([]), became(['dec-x-1 was revoked by rev-x-2 at 2026-10-13T09:00:00Z'])], [false, true]);

  const ok = look(w, ['record', ...names(4), findings(w, { read: [...names(4), 'rv-7-delivery-lead-2'], owner: [{ teaches: `cooks at ${['', 'home', 'someone', 'x'].join('/')} notice a missing line at once`, became: 'or-9' }, { teaches: 'an answer has to stay found', became: 'not done: the list ships next' }], lessons: [{ ...LESSON, evidence: ['ev-or-3-1'], state: 'proven', words: PLAIN }] })], { now: s.soon(100) });
  assert.equal(ok.code, 0, ok.out);
  const [row] = R.read(w.root, 'look-back').rows;
  assert.deepEqual([row.id, row.items, row.independent, row.reviewer, row.owner_messages], ['rv-look-back-delivery-lead-1', names(4), true, by, 4]);
  assert.deepEqual(row.lessons, [{ evidence: ['ev-or-3-1'], cases: 1, cause: LESSON.cause, change: LESSON.change, role: 'Product Manager', area: LESSON.area, sign: LESSON.sign, item: 'or-8', state: 'open' }]);
  assert.match(ok.out, /^Noted on or-8: lesson rv-look-back-delivery-lead-1\/1\.$/m);
  assert.equal(row.owner[0].teaches, 'cooks at ~/x notice a missing line at once', 'scrubbed');
  // no message of the owner's anywhere in the project
  const kept = spawnSync('grep', ['-rlF', '-e', PLAIN, '-e', ROLE, w.root], { encoding: 'utf8' });
  assert.deepEqual([kept.status, kept.stdout], [1, '']);
  // the next sprint may be declared, and nothing waits
  assert.match(look(w, []).out, /No finished item of a declared sprint waits/);
  assert.equal((await w.sprint(['or-8'], 30)).code, 0);
  assert.match(review.main(['show', 'look-back'], { cwd: w.root, env: {}, bd: w.bd, who: w.who('delivery-lead') }).out, /"type":"look-back"/);
  // an item reopened and declared again waits again
  w.set('or-1', { metadata: { declared_at: at(31) } });
  assert.deepEqual(LB.due(w.root, w.bd.list({})).waiting.map((b) => b.id), ['or-1']);
});

test('no lesson is a valid result when every item was read; what is no JSON or no list is said', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  s.agent(textOf(look(w, []).out));
  const record = (x) => look(w, ['record', ...names(4), findings(w, x)]);
  assert.match(record({ lessons: [] }).out, /it needs the lists "read", "owner" and "lessons"/);
  assert.match(record({ ...GOOD, read: ['or-1'] }).out, /read lacks or-2, or-3, or-4/);
  assert.match(look(w, ['record', ...names(4), '/nowhere/x.json']).out, /not JSON that can be read \(ENOENT/);
  assert.equal(look(w, ['record', ...names(4)]).code, 2);
  assert.match(look(w, ['facts', 'or-1', 'or-9']).out, /not the items that wait now \(or-1, or-2, or-3, or-4\)/);
  // nothing was read of the owner, so nothing was learnt from them
  assert.match(look(w, ['facts', ...names(4)]).out, /Leave "owner" empty: no message was read\./);
  assert.match(record({ ...GOOD, owner: [{ teaches: 'an answer has to stay found', became: 'or-9' }] }).out, /"owner" must be empty: no message of the owner was read/);
  assert.equal(record(GOOD).code, 0);
});

// ---- what becomes of a lesson ----
// the first row a real team recorded, with version 0.65.50; ids, names and paths are made up
const FIRST = { id: 'rv-look-back-delivery-lead-1', pr: null, n: 1, prev: 'start', type: 'look-back', items: ['or-m', 'or-u'], independent: true, reviewer: 'a1', read: ['or-m', 'or-u', 'rv-40-delivery-lead-3', 'ev-or-u-1'], owner_messages: 2,
  owner: [{ teaches: 'A user needs one place to understand the parts.', became: 'or-9' }],
  lessons: [{ evidence: ['or-m', 'rv-40-delivery-lead-3', 'ev-or-m-1'], cause: 'Named runs need two settings, and this team has neither.', change: 'Set the two keys for this team, and make the plugin supply or ask for them.', role: 'Delivery Manager', area: 'team-runtime', sign: 'A review of a plugin pull request runs named files after its one full run; second full runs stop', item: 'or-8', state: 'open' },
    { evidence: ['or-u', 'ev-or-u-1'], cause: 'The spending report counts role transcripts only.', change: 'Product Manager to decide whether work on a product by other sessions counts.', role: 'Product Manager', area: 'team-runtime', sign: 'The owner is not shown a fraction of a product\'s cost as its cost', item: 'or-parent', state: 'open' }], by: 'delivery-lead', actor: 'dev@pc/delivery-lead', at: at(-1) };
const [L1, L2] = [1, 2].map((n) => `${FIRST.id}/${n}`);
async function second(t, more = []) {
  const w = await four([item('or-parent', { type: 'feature' }), item('or-new'), ...more]);
  const file = R.fileOf(w.root, 'look-back', 'delivery-lead');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(FIRST)}\n`);
  sessions(t, w);
  const as = { role: 'chief-of-staff' };
  const waiting = () => LB.due(w.root, w.bd.list({})).waiting.map((b) => b.id);
  return { w, file, facts: () => look(w, ['facts', ...waiting(), '--alone'], as).out, answer: (judged, o = {}, deps = {}) => { const ids = waiting(); return look(w, ['record', ...ids, findings(w, { ...GOOD, read: ids, judged, ...o }), '--alone'], { ...as, ...deps }); } };
}
const OWNER = 'The spending report now counts all the work';

test('the next look back prints the lessons an older version recorded, and needs one answer to each; the owner reads what came of them once', async (t) => {
  const { w, file, facts, answer } = await second(t, [item('or-late', { metadata: { declared_at: at(0), merged_pr: '7', merged_at: at(0) } })]);
  const f = facts();
  assert.match(f, /^3\. LESSONS OF EARLIER LOOK BACKS, STILL OPEN\n- rv-look-back-delivery-lead-1\/1 \(\S+, for the Delivery Manager\): Set the two keys[^\n]*\n {2}Its sign: A review of a plugin[^\n]*\n {2}Its item: or-8 "A cook gets or-8", open\. Nothing of it has shipped\.\n- rv-look-back-delivery-lead-1\/2 /m);
  assert.match(f, /^4\. HOW TO LOOK$[\s\S]*^5\. HAND IT IN$[\s\S]*"judged": \[<one answer/m);
  assert.match(f, /^Declared too, and left out because they are not finished: or-late \(open, merged\)\./m);
  assert.match(answer(undefined).out, /"judged" is missing: one answer for each open lesson \(rv-look-back-delivery-lead-1\/1, rv-look-back-delivery-lead-1\/2\)/);
  const bad = answer([{ lesson: L1, now: 'kept', owner: OWNER }, { lesson: L2, now: 'changed', evidence: ['or-nowhere'], owner: 'see `goal.js`' }, { lesson: 'rv-x/1', now: 'kept' }]);
  for (const re of [/\/1: "kept" needs evidence/, /\/2: its evidence names what does not exist here: or-nowhere/, /\/2: "changed" says what changed/, /\/2: "owner" is one plain sentence/, /"rv-x\/1", which is no open lesson/]) assert.match(bad.out, re);
  assert.equal(R.read(w.root, 'look-back').rows.length, 1);
  // what the new parts print may be named as read; an item they do not print may not
  assert.match(answer([], { read: [...names(4), 'or-8', 'or-parent', 'or-late', 'or-9'] }).out, /read names what the facts did not print: or-9$/m);
  const before = fs.readFileSync(file, 'utf8');
  const ok = answer([{ lesson: L1, now: 'not made yet', why: 'nobody has taken it up' }, { lesson: L2, now: 'changed', item: 'or-new', evidence: ['or-new'], owner: OWNER, why: 'not stored' }]);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /, 2 earlier one\(s\) judged\.[^\n]*\nLeft out, not finished: or-late \(open, merged\)\.\nNoted on or-new: lesson rv-look-back-delivery-lead-1\/2\.$/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the older row is as it was');
  const row = R.read(w.root, 'look-back').rows[1];
  assert.deepEqual([row.unfinished, row.judged], [['or-late'], [{ lesson: L1, now: 'not made yet', why: 'nobody has taken it up' }, { lesson: L2, now: 'changed', evidence: ['or-new'], owner: OWNER, item: 'or-new' }]]);
  // the owner reads it with the next sprint, again when the same list is shown again, and not with the one after
  const line = new RegExp(`^What the team learned from earlier sprints: changed: ${OWNER}\\.$`, 'm');
  const h = (Date.now() - T0) / 3600e3 + 1;
  assert.match((await w.sprint(['or-8'], h)).out, line);
  assert.match((await w.sprint(['or-8'], h + 1)).out, line);
  assert.doesNotMatch((await w.sprint(['or-9'], h + 2)).out, /What the team learned/);
  // the changed one names its new item at the next look back
  w.done(['or-late'], h + 3);
  assert.match(facts(), /\/2 [^\n]*\n[^\n]*\n {2}Its item: or-new /);
});

test('too early is an answer until three finished items could have shown the sign; not made yet only while the item is open', async (t) => {
  const { w, facts, answer } = await second(t, [...names(4, 'or-c').map((id) => item(id)), item('or-x')]);
  const rest = { lesson: L2, now: 'dropped', why: 'decided and done elsewhere', owner: OWNER };
  const early = (could, x = {}) => ({ lesson: L1, now: 'too early', missing: 'no review ran since', could, ...x });
  const next = (id, h) => { w.set(id, { metadata: { declared_at: at(h) } }); w.done([id], h); };
  assert.match(answer([early([]), rest]).out, /\/1: nothing of or-8 has shipped: say "not made yet", "changed" or "dropped"/);
  w.set('or-8', { status: 'closed', started_at: at(1), closed_at: at(6), metadata: { merged_at: at(6) } });
  assert.match(answer([{ lesson: L1, now: 'not made yet', why: 'nobody took it' }, rest]).out, /\/1: or-8 is closed, so "not made yet" is no answer/);
  w.done(['or-c-1', 'or-c-2'], 7);
  assert.match(facts(), /Shipped \S+; finished since: or-c-1, or-c-2\.$/m);
  assert.match(answer([early(['or-1', 'or-c-1']), rest]).out, /names what is no later work \(finished after or-8, not that item, not a reality check\): or-1\.$/m);
  assert.match(answer([early(['or-c-1'], { missing: '' }), rest]).out, /"too early" needs "missing"/);
  assert.equal(answer([early(['or-c-1', 'or-c-2']), rest]).code, 0);
  // dropped: not asked again. The chances named count on, however many look backs it takes
  next('or-x', 30);
  assert.match(facts(), /Named before as chances to show the sign: or-c-1, or-c-2$/m);
  assert.ok(!facts().includes(L2));
  assert.equal(answer([early(['or-c-1'])]).code, 0, 'the same one is no new chance');
  next('or-x', 40);
  w.done(['or-c-3'], 41);
  assert.match(answer([early(['or-c-3'])]).out, /3 finished items could have shown its sign \(or-c-1, or-c-2, or-c-3\), so it is not too early: kept, changed or dropped/);
  assert.equal(answer([{ lesson: L1, now: 'kept', evidence: ['or-c-3'], owner: 'Reviews no longer repeat the whole check' }]).code, 0);
  next('or-x', 50);
  assert.doesNotMatch(facts(), /LESSONS OF EARLIER|"judged"/);
  assert.equal(answer(undefined).code, 0, 'nothing open, nothing asked');
});

test('an item that was cut has not shipped, one closed with no merge on record is said to be that, and neither it nor a reality check is later work', async (t) => {
  const { w, facts, answer } = await second(t, [item('or-c-1'), item('or-rc', { labels: ['reality-check'] })]);
  const [own, early] = [(now) => ({ lesson: L2, now, why: 'decided elsewhere', owner: OWNER }), (could) => ({ lesson: L1, now: 'too early', missing: 'a review', could })];
  w.set('or-8', { status: 'closed', started_at: at(1), closed_at: at(6), close_reason: 'duplicate of or-9' });
  w.done(['or-c-1', 'or-rc'], 7);
  assert.match(facts(), new RegExp(`Its item: or-8 "A cook gets or-8", closed\\. Closed ${at(6).slice(0, 16)}, no merge on record \\(reason given: duplicate of or-9\\); finished since: or-c-1\\.$`, 'm'));
  assert.match(answer([early(['or-rc', 'or-c-1']), own('dropped')]).out, /no later work [^\n]*: or-rc\.$/m);
  w.set('or-8', { metadata: { merged_at: at(5) } });
  assert.match(facts(), /Shipped \S+; finished since: or-c-1\.$/m);
  assert.match(answer([early(['or-8']), own('dropped')]).out, /no later work [^\n]*: or-8\.$/m, 'merged first, closed later: still not its own chance');
  w.set('or-8', { labels: ['story', 'state-cut'] });
  assert.match(facts(), /Its item: or-8 [^\n]*, closed, cut\. Nothing of it has shipped\.$/m);
  assert.match(answer([early([]), own('dropped')]).out, /nothing of or-8 has shipped: say "changed" or "dropped"\.$/m);
  w.set('or-8', { labels: ['story'], metadata: { merged_at: undefined } });
  assert.equal(answer([early(['or-c-1']), own('dropped')]).code, 0);
});

test('the owner\'s sentence is refused when too long and never cut; "changed" changes something; a missing answer is refused with the forms', async (t) => {
  const { w, facts, answer } = await second(t);
  const long = `${'It was shown and then counted with the rest of the work '.repeat(4)}but that is not built yet`;
  const rest = { lesson: L1, now: 'not made yet', why: 'nobody took it up' };
  const changed = (x) => ({ lesson: L2, now: 'changed', evidence: ['or-1'], owner: OWNER, ...x });
  assert.match(facts(), /in at most 200 characters/);
  const r = answer([rest, changed({ item: 'or-new', owner: long })]).out;
  assert.match(r, new RegExp(`/2: "owner" has ${long.length} characters: at most 200`));
  assert.doesNotMatch(r, /Give each one answer/);
  assert.match(answer([rest, changed({ item: 'or-parent' })]).out, /\/2: "changed" says what changed: a "change", "sign" or "item" that is not the one it has/);
  assert.match(answer([rest, changed({ change: FIRST.lessons[1].change })]).out, /\/2: "changed" says what changed/);
  for (const none of [undefined, [rest]]) assert.match(answer(none).out, /\nGive each one answer in "judged"\.[\s\S]*"now": "not made yet"[\s\S]*\nCorrect these and run the same command again$/);
  const whole = `${'a'.repeat(3)} ${'b '.repeat(97)}c`.trim();
  assert.equal(answer([rest, changed({ item: 'or-parent', sign: 'the owner sees all of it', owner: whole })]).code, 0);
  assert.ok((await w.sprint(['or-8'], (Date.now() - T0) / 3600e3 + 1)).out.includes(`changed: ${whole}.`));
  // an item that is gone is not made later
  w.bd.beads.delete('or-8');
  w.set('or-9', { metadata: { declared_at: at(90) } });
  w.done(['or-9'], 90);
  const gone = answer([{ lesson: L1, now: 'too early', missing: 'a review', could: [] }, changed({ change: 'count it' })]).out;
  assert.match(gone, /nothing of or-8 has shipped: say "changed" or "dropped"\.$/m);
});

test('the owner reads it once: urgent work added to the running sprint leaves it to the next one', async (t) => {
  const { w, answer } = await second(t, [item('or-run', { metadata: { declared_at: at(0) } }), item('or-p0', { priority: 0 })]);
  assert.equal(answer([{ lesson: L1, now: 'not made yet', why: 'nobody took it up' }, { lesson: L2, now: 'dropped', why: 'decided elsewhere', owner: OWNER }]).code, 0);
  const h = (Date.now() - T0) / 3600e3 + 1;
  assert.doesNotMatch((await w.sprint(['or-p0'], h)).out, /What the team learned/);
  w.done(['or-run', 'or-p0'], h + 1);
  assert.match((await w.sprint(['or-8'], h + 2)).out, /What the team learned/);
  assert.doesNotMatch((await w.sprint(['or-new'], h + 3)).out, /What the team learned/);
});

test('the owner reads it with the next sprint when that carries an unfinished item over', async (t) => {
  const { w, answer } = await second(t, [item('or-run', { metadata: { declared_at: at(0) } }), item('or-p0', { priority: 0 })]);
  assert.equal(answer([{ lesson: L1, now: 'not made yet', why: 'nobody took it up' }, { lesson: L2, now: 'dropped', why: 'decided elsewhere', owner: OWNER }]).code, 0);
  const h = (Date.now() - T0) / 3600e3 + 1;
  assert.doesNotMatch((await w.sprint(['or-p0'], h)).out, /What the team learned/);
  const next = await w.sprint(['or-run', 'or-8'], h + 1);
  assert.match(next.out, /with what was declared before: or-run, or-8\.[\s\S]*What the team learned/);
  assert.equal(w.stamp('or-8'), at(0), 'the list keeps the older time');
});

test('after a note that bd does not answer in time no other is tried, and the command for each is printed', async (t) => {
  const { w, answer } = await second(t);
  let calls = 0;
  w.bd.update = () => { calls++; throw Object.assign(new Error('spawnSync bd ETIMEDOUT'), { code: 'ETIMEDOUT' }); };
  const r = answer([{ lesson: L1, now: 'not made yet', why: 'nobody took it up' }, { lesson: L2, now: 'dropped', why: 'decided elsewhere', owner: OWNER }], { lessons: [LESSON, { ...LESSON, item: 'or-9' }] });
  assert.deepEqual([r.code, calls], [0, 1]);
  assert.match(r.out, /^Not noted on or-8: bd refused it \(bd did not answer within 30 s \(timed out\)\)\. The record stands\. To add it: bd update or-8 /m);
  assert.match(r.out, /^Not noted on or-9: not tried after that\. The record stands\. To add it: bd update or-9 --append-notes 'Lesson /m);
});

test('a lesson is a note on its item; when bd refuses it, that and the command are said, and the record stands', async (t) => {
  const { w, answer } = await second(t);
  const notes = [];
  const update = w.bd.update;
  w.bd.update = (id, x) => { if (x.appendNotes) { notes.push([id, x.appendNotes]); if (id === 'or-9') throw new Error(`bd update ${id} --append-notes ${x.appendNotes}: Error: database is locked`); } return update(id, x); };
  const judged = [{ lesson: L1, now: 'not made yet', why: 'nobody took it up' }, { lesson: L2, now: 'dropped', why: 'decided elsewhere', owner: OWNER }];
  const limits = [];
  w.bd.setTimeout = (ms) => limits.push(ms);
  const r = answer(judged, { lessons: [{ ...LESSON, evidence: ['or-1', 'or-2'] }, { ...LESSON, item: 'or-9' }] }, { publish: () => { notes.push('published'); return ''; } });
  assert.equal(r.code, 0, r.out);
  assert.equal(notes.shift(), 'published', 'before any note');
  assert.equal(limits.pop(), 30000, 'the limit a refusal names');
  assert.deepEqual(notes[0], ['or-8', 'Lesson rv-look-back-chief-of-staff-1/1 (advice: it changes no rule, rests on 2 cases): someone else adds a counter-example. It helped if: no review sends work back for a wrong rule']);
  assert.equal(notes.length, 2, 'what was not changed is not noted again');
  assert.match(r.out, /^Not noted on or-9: bd refused it \(Error: database is locked\)\. The record stands\. To add it: bd update or-9 --append-notes 'Lesson rv-look-back-chief-of-staff-1\/2 \(advice[^\n]*rests on 1 case\)[^\n]*'$/m);
  assert.equal(R.read(w.root, 'look-back').rows.length, 2);
});

test('a slow tracker is said, with no usage line, and a list that takes longer than a hook waits is read', async () => {
  const w = await four();
  const slow = { ...w.bd, list: () => { throw Object.assign(new Error('spawnSync bd ETIMEDOUT'), { code: 'ETIMEDOUT' }); } };
  const r = review.main(['look-back'], { cwd: w.root, env: {}, bd: slow, who: w.who('delivery-lead') });
  assert.deepEqual([r.code, r.out], [1, 'review.js: the tracker is slow or cannot be read: bd did not answer within 60 s (timed out).\nNothing was recorded. Run the same command again']);
  const limits = [];
  let before;
  look({ ...w, bd: { ...w.bd, setTimeout: (ms) => limits.push(ms), list: (o) => { before = before || limits.length; return w.bd.list(o); } } }, []);
  assert.equal(before, 0, 'the one list has its own time limit, not a hook\'s');
});

test('an item declared after it was closed is said to be, so nobody looks into it', async (t) => {
  const w = await four();
  sessions(t, w);
  w.set('or-1', { metadata: { declared_at: at(6) } });
  const out = look(w, ['facts', ...names(4), '--alone'], { role: 'chief-of-staff' }).out;
  assert.match(out, /^- or-1 .*\. Declared after it was closed: only written down late, nothing to look into$/m);
  assert.equal(out.match(/Declared after it was closed/g).length, 1);
});

test('without subagents a role that did none of the work runs it, and the record says so', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  s.write(w.root, 'bbbbbbbb-1', [s.said('the totals are still wrong on my phone', s.soon())]);
  w.set('or-2', { metadata: { authors: [{ actor: 'dev@pc/tech-writer', role: 'tech-writer' }] } });
  for (const role of ['delivery-lead', 'product-manager', 'builder', 'reality-checker', 'tech-writer']) {
    const r = look(w, ['facts', ...names(4), '--alone'], { role });
    assert.equal(r.code, 1, role);
    assert.match(r.out, /may have written, built, checked or managed this work\.\nAsk a role that did not write, build, check or manage the work, such as the Chief of Staff, to run `node .* --alone`/);
  }
  const f = look(w, ['facts', ...names(4), '--alone'], { role: 'chief-of-staff' });
  assert.match(f.out, /the totals are still wrong on my phone/);
  assert.match(f.out, /look-back record or-1 or-2 or-3 or-4 --findings <file> --alone/);
  const r = look(w, ['record', ...names(4), findings(w, GOOD), '--alone'], { role: 'chief-of-staff' });
  assert.match(r.out, /recorded, not independent, 0 lesson\(s\)/);
  assert.equal(R.read(w.root, 'look-back').rows[0].independent, false);
  assert.equal(look(w, [], { role: null }).code, 1, 'no role session');
});

test('many messages are all listed, a long one is cut; a transcript that cannot be read is counted', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  s.agent(textOf(look(w, []).out));
  s.write(w.root, 'bbbbbbbb-1', Array.from({ length: 300 }, (_, i) => s.said(`message ${i} ${'x'.repeat(i ? 90 : 4000)}`, s.soon(i))));
  s.write(w.root, 'bbbbbbbb-2', [1, 2, 3].map((i) => ({ type: 'user', uuid: `u${i}`, timestamp: s.soon(), message: { role: 'user', content: 'a new format' } })));
  const out = look(w, ['facts', ...names(4)]).out;
  assert.equal(out.match(/^- .* to a plain session: message \d+ /gm).length, 300);
  assert.ok(out.length < 50000, String(out.length));
  assert.equal(out.match(/\(\d+ more characters\)/g).length, 1);
  assert.match(out, /^Not read: sessions on other machines, and 1 here that could not be read\.$/m);
});

test('the owner\'s Yes skips it for what was declared until then, and only that', async () => {
  const w = await four();
  const g = goalProject();
  fs.cpSync(path.join(w.root, '.delivery', 'stories'), path.join(g.root, '.delivery', 'stories'), { recursive: true });
  const run = (argv) => ready.main(argv, { cwd: g.root, env: {}, bd: w.bd, who: { root: g.root, team: TEAM, roleId: 'delivery-lead', instance: 'delivery-lead' } });
  assert.equal((await run(['--sprint', 'or-8'])).code, 1);
  // a skip nobody can prove is none
  fs.writeFileSync(path.join(g.root, '.delivery', 'goal.json'), JSON.stringify({ version: 2, fields: { look_back: { value: 'skip', at: new Date().toISOString() } }, history: [] }));
  assert.equal((await run(['--sprint', 'or-8'])).code, 1);
  fs.rmSync(path.join(g.root, '.delivery', 'goal.json'));
  assert.equal(require('./lib/goal.js').questionText('look_back', 'skip'), 'Start the next sprint without looking back at the last one?');
  const yes = ownerSets(g, 'look_back', 'skip');
  assert.equal(yes.ok, true, yes.error);
  assert.equal(require('./lib/goal.js').set({ root: g.root, who: { roleId: 'chief-of-staff' }, field: 'look_back', value: 'always', record: 'dec-x' }).error, 'look_back takes only skip');
  const next = await run(['--sprint', 'or-8']);
  assert.equal(next.code, 0, next.out);
  assert.deepEqual(LB.due(g.root, w.bd.list({})).last.map((b) => b.id), ['or-8'], 'what is declared after the skip counts again');
  // the transcript that holds the Yes is removed later: the skip stands
  const before = LB.due(g.root, w.bd.list({}));
  fs.unlinkSync(g.tr);
  assert.deepEqual(LB.due(g.root, w.bd.list({})), before);
});

// ---- a project whose Chief of Staff lives in another one ----
test('the serving Chief of Staff: both ways on are printed as they type them and act on the served project, and what the owner told them is read', async (t) => {
  const goal = require('./goal.js');
  const Goal = require('./lib/goal.js');
  const w = await four();
  const s = sessions(t, w);
  const home = goalProject();
  const file = path.join(w.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  const chief = { id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus', retired: true, served_by: home.root };
  fs.writeFileSync(file, JSON.stringify({ ...team, roles: [...team.roles.filter((r) => r.id !== 'chief-of-staff'), chief] }));
  const cos = { root: home.root, team: TEAM, roleId: 'chief-of-staff', instance: 'chief-of-staff', actor: 'dev@pc/chief-of-staff' };
  const typed = (out, script, verb) => { const m = new RegExp(`\`(?:node \\S+(?: |/))?${script} (${verb}[^\`]*)\``).exec(out); assert.ok(m, `${script} ${verb} in:\n${out}`); return m[1].split(' '); };
  const at2 = (argv, who = cos) => review.main(argv, { cwd: home.root, env: {}, bd: w.bd, who });
  // served_by counts only when it is committed
  const held = await w.sprint(['or-8'], 9);
  const skip = typed(held.out, 'goal\\.js', 'ask');
  assert.deepEqual(skip, ['ask', 'look_back', 'skip', '--project', w.root]);
  assert.ok(held.out.includes(`ask the Chief of Staff of ${path.basename(home.root)} (who serves this project) to run`));
  const facts = typed(look(w, []).out, 'review\\.js', 'look-back facts[^\`]*--alone');
  assert.deepEqual(facts.slice(-3), ['--alone', '--project', w.root]);
  assert.match(at2(facts).out, /is not a product this session serves/);
  git(w.root, 'add', '-A'); git(w.root, 'commit', '-qm', 'served');

  // what the owner told them since the sprint before, marked, and with it what to leave out; none of it is stored
  const MINE = 'the recipe export dropped a line again today';
  home.say(MINE);
  home.say('a word about another product altogether');
  const f = at2(facts);
  assert.equal(f.code, 0, f.out);
  assert.match(f.out, new RegExp(`to the Chief of Staff, who also serves other products: ${MINE}$`, 'm'));
  assert.match(f.out, new RegExp(`leave out what is not about ${path.basename(w.root)}\\.$`, 'm'));
  const record = typed(f.out, 'review\\.js', 'look-back record');
  assert.deepEqual(record.slice(-3), ['--alone', '--project', w.root]);
  const hand = (x) => at2(record.map((v) => (v === '<file>' ? findings(w, x) : v)));
  assert.match(hand({ ...GOOD, owner: [{ teaches: MINE, became: 'or-9' }] }).out, /repeats the owner's own words/);
  // only a Chief of Staff, and only a project it serves
  assert.match(at2(facts, { ...cos, roleId: 'staffing', instance: 'staffing' }).out, /only a Chief of Staff does/);

  // the owner's Yes to skip it, asked by the serving Chief of Staff
  const run = (argv) => goal.main(argv, { cwd: home.root, env: {}, who: cos, recordQuestion: ({ text }) => home.ask('look_back', 'skip', { text }).q });
  const asked = run(skip);
  assert.equal(asked.code, 0, asked.out);
  const q = JSON.parse(asked.out.split('\n')[1]).questions[0].question;
  assert.equal(q, `Start the next sprint of ${path.basename(w.root)} (${w.root}) without looking back at the last one?`);
  const yes = home.decide(home.askUser(q, 'Yes'), 'Yes', 'goal:look_back=skip', [/Question (\S+):/.exec(asked.out)[1]]);
  const set = typed(asked.out, 'goal\\.js', 'set') .map((v) => (v === '<dec-id>' ? yes : v));
  assert.match(run(set.slice(0, -2)).out, /answers a question that is not goal\.js's question/, 'not for its own project');
  const done = run(set);
  assert.match(done.out, /: look_back = skip under dec-\S+; this project's own goal sheet is unchanged\.$/);
  assert.deepEqual([Goal.value(w.root, 'look_back'), Goal.value(home.root, 'look_back')], ['skip', null]);
  assert.match(run(set).out, /already used/);
  assert.equal((await w.sprint(['or-8'], 30)).code, 0);

  // an unproved skip written by hand is none, and the record they make goes to the served project
  fs.rmSync(path.join(w.root, '.delivery', 'goal.json'));
  assert.match(hand({ ...GOOD, owner: [{ teaches: 'an export has to stay whole', became: 'dec-chief-of-staff-999999' }] }).out, /"became" is an item or decision that exists/);
  assert.match(hand({ ...GOOD, owner: [{ teaches: 'an export has to stay whole', became: yes }] }).out, /recorded, not independent, 0 lesson/, 'a decision in the store of the serving project');
  assert.deepEqual([R.read(w.root, 'look-back').rows.length, R.read(home.root, 'look-back').rows.length], [1, 0]);
  const kept = spawnSync('grep', ['-rlF', MINE, w.root], { encoding: 'utf8' });
  assert.deepEqual([kept.status, kept.stdout], [1, '']);
});

test('what the owner told the serving Chief of Staff and cannot be read is said in one line', async (t) => {
  const w = await four();
  sessions(t, w).agent(textOf(look(w, []).out));
  const file = path.join(w.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.doesNotMatch(look(w, ['facts', ...names(4)]).out, /Chief of Staff who serves/);
  fs.writeFileSync(file, JSON.stringify({ ...team, roles: [...team.roles.filter((r) => r.id !== 'chief-of-staff'), { id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus', retired: true, served_by: '/nowhere/kitchen' }] }));
  // nobody who cannot be reached is named, and the way that is left is
  const held = (await w.sprint(['or-8'], 9)).out;
  assert.match(held, /review\.js look-back` and give what it prints[^\n]*\nThe owner cannot skip it now: the Chief of Staff's project that \.delivery\/team\/team\.json names in served_by is not there \(\/nowhere\/kitchen\)\.$/);
  for (const o of [held, look(w, []).out]) assert.doesNotMatch(o, /ask the Chief of Staff|such as/);
  const out = look(w, ['facts', ...names(4)]).out;
  assert.match(out, /^Not read, or not whole: what the owner wrote to the Chief of Staff who serves this project \(\/nowhere\/kitchen\)\.$/m);
});

test('the owner\'s Yes skips it for a product whose path the store saves filtered', async () => {
  const goal = require('./goal.js');
  const { scrub } = require('./lib/pii.js');
  const home = goalProject();
  const served = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lb-'))), 'cooks+', 'home', 'someone', 'orchard');
  fs.mkdirSync(path.join(served, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(served, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'orchard', prefix: 'or', roles: [{ id: 'chief-of-staff', retired: true, served_by: home.root }] }));
  git(served, 'init', '-q'); git(served, 'add', '-A'); git(served, 'commit', '-qm', 'x');
  assert.notEqual(scrub(served), served);
  // operator.js ask stores the question filtered; the owner reads it whole
  const run = (argv) => goal.main([...argv, '--project', served], { cwd: home.root, env: {}, who: { root: home.root, team: TEAM, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, recordQuestion: ({ text }) => home.ask('look_back', 'skip', { text: scrub(text) }).q });
  const asked = run(['ask', 'look_back', 'skip']);
  assert.equal(asked.code, 0, asked.out);
  const yes = home.decide(home.askUser(JSON.parse(asked.out.split('\n')[1]).questions[0].question, 'Yes'), 'Yes', 'goal:look_back=skip', [/Question (\S+):/.exec(asked.out)[1]]);
  const set = run(['set', 'look_back', 'skip', '--record', yes]);
  assert.equal(set.code, 0, set.out);
  assert.equal(require('./lib/goal.js').value(served, 'look_back'), 'skip');
  fs.unlinkSync(home.tr);
  assert.equal(require('./lib/goal.js').value(served, 'look_back'), 'skip');
});

// the lists two real teams gave ready.js --sprint, in their order, with the times shortened to hours
test('two real sequences: the sprint after four finished items is held, everything before it goes on, and no claim is refused', async () => {
  const claims = (w, id) => claimProblem([{ kind: 'claim', ids: [id], to: null }], w.who('builder', 'builder-1'), { bd: w.bd, notes: [], ghRuns: () => ({ runs: [] }), sessions: [] });
  const play = async (w, steps) => { for (const [h, ids, code, finish = []] of steps) { for (const id of ids) if (w.bd.show(id).status === 'open') assert.equal(claims(w, id), null, id); assert.equal((await w.sprint(ids, h)).code, code, ids.join()); w.done(finish, h + 0.5); } };
  // four bugs together: three closed, one set aside after a review
  const a = world([...names(4).map((id) => item(id, { type: 'bug' })), item('or-8')]);
  await play(a, [[0, names(4), 0, names(3)]]);
  a.set('or-4', { status: 'deferred', started_at: at(1) });
  await play(a, [[8, ['or-8'], 1]]);
  // one, then two, then one asked twice; the tracker kept no start for three of them
  const b = world([...names(4).map((id) => item(id)), item('or-8')]);
  await play(b, [[0, ['or-1'], 0, ['or-1']], [1, ['or-2', 'or-3'], 0, ['or-2', 'or-3']], [2, ['or-4'], 0], [3, ['or-4'], 0, ['or-4']], [4, ['or-8'], 1]]);
  for (const id of names(3)) b.set(id, { started_at: undefined });
  assert.equal((await b.sprint(['or-8'], 5)).code, 1);
});

test('700 items through the real scripts and a slow bd: short ids are placed as bd places them, and the tracker is read once', (t) => {
  const { harness } = require('./testing/role-harness.js');
  const root = makeProject({ checkScript: false });
  const big = (id, over = {}) => [id, { id, title: `Item ${id}`, status: 'open', type: 'task', priority: 2, labels: [], ...over, metadata: { story_file: `${id}.md`, answers: ANSWERS, ...(over.metadata || {}) } }];
  const beads = Object.fromEntries(Array.from({ length: 700 }, (_, i) => big(`or-${i}`, i && i < 5 ? { status: 'closed', assignee: 'dev@pc/builder-1', closed_at: at(1), metadata: { declared_at: at(0) } } : {})));
  Object.assign(beads, Object.fromEntries([big('other-9')])); // another prefix: only bd can say which 9 is meant
  for (const id of ['or-8', 'or-9']) fs.writeFileSync(path.join(root, '.delivery', 'stories', `${id}.md`), story(id));
  const h = harness({ root, beads });
  const calls = path.join(root, 'calls.log');
  Object.assign(process.env, { BD_FAKE_DELAY_MS: '1200', BD_FAKE_CALLS: calls });
  t.after(() => { delete process.env.BD_FAKE_DELAY_MS; delete process.env.BD_FAKE_CALLS; });
  const run = (args) => { fs.rmSync(calls, { force: true }); const r = h.bash('delivery-lead', `${h.script(args.split(' ')[0])} ${args.slice(args.indexOf(' ') + 1)}`); assert.equal(r.deny, null, args); return r; };
  const held = run('ready.js --sprint or-8 9');
  assert.equal(held.code, 1, held.out);
  assert.match(held.out, /4 finished items of declared sprints have not been looked back at: or-1, or-2, or-3, or-4\./);
  assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ['list --json --limit 0 --all', 'show 9 --json']);
  assert.match(run('review.js look-back').out, /look-back facts or-1 or-2 or-3 or-4`/);
  // a claim is not refused, on the same one reading
  const c = h.bash('builder-1', 'bd update or-20 --claim', { run: false });
  assert.equal(c.deny, null);
  h.setBead('or-1', (b) => { delete b.metadata.declared_at; });
  const ok = run('ready.js --sprint or-8 9');
  assert.equal(ok.code, 0, ok.out);
  assert.equal(h.db().issues['or-9'].metadata.declared_at, h.db().issues['or-8'].metadata.declared_at);
  assert.ok(h.db().issues['or-9'].metadata.declared_at);
});
