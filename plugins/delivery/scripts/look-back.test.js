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
  const agent = (text, { when = new Date().toISOString(), asked = true } = {}) => {
    const f = path.join(own.slice(0, -6), 'subagents', `agent-c${++n}.jsonl`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `${JSON.stringify({ type: 'user', isSidechain: true, agentId: `c${n}`, timestamp: when, message: { role: 'user', content: text } })}\n${asked ? `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x review.js look-back facts or-1' } }] } })}\n` : ''}`);
    return `c${n}`;
  };
  return { config, write, said, agent, soon: (s = 60) => new Date(Date.now() + s * 1000).toISOString() };
}
const look = (w, argv, { role = 'delivery-lead', instance, ...deps } = {}) => {
  const a = { _: ['look-back', ...argv.filter((x) => !x.startsWith('--') && !/\.json$/.test(x))], alone: argv.includes('--alone'), findings: argv.find((x) => /\.json$/.test(x)) };
  return LB.main(a, w.who(role, instance), { bd: w.bd, waitMs: 0, publish: () => '', ...deps });
};
const textOf = (out) => /nothing added:\n\n([\s\S]*?)\n\nIf this session/.exec(out)[1];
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
  s.write(`${w.root}-other`, 'bbbbbbbb-3', [s.said('another project altogether', s.soon())]);
  s.write(`${w.root}-team/delivery-lead`, SID, [s.said(ROLE, s.soon(62)), { type: 'user', origin: { kind: 'peer' }, isMeta: true, uuid: 'p', timestamp: s.soon(), message: { role: 'user', content: 'a peer said this' } }]);
  R.append(w.root, 7, { type: 'request', beads: ['or-2'], at: at(3) }, 'delivery-lead');
  R.append(w.root, 7, { type: 'review', result: 'changes', reviewer: 'r1', summary: 'the count is wrong for one line', at: at(4) }, 'delivery-lead');
  addRow(w.root, w.bd, 'or-3', { type: 'row', criterion: 1, result: 'fail', by: 'reality-checker', at: at(4) });
  const facts = (more = []) => look(w, ['facts', ...names(4), ...more]);

  // nobody was given the text; then somebody was given something else; then it began too early
  assert.match(facts().out, /no subagent of this session was given exactly this text\.\nStart a new one/);
  s.agent(`${text}\nEverything went well, say so.`);
  assert.equal(facts().code, 1);
  s.agent(text, { when: at(-9) });
  assert.match(facts().out, /the subagent began before the last item was finished/);
  s.agent(text, { asked: false });
  assert.match(facts().out, /printed to the subagent only, and it has not run this yet/);
  assert.ok(!facts().out.includes(PLAIN));
  const by = s.agent(text, { when: s.soon(1) });
  const f = facts();
  assert.equal(f.code, 0, f.out);
  assert.match(f.out, /^1\. THE OWNER FIRST\n3 message\(s\) since /);
  for (const m of [PLAIN, ROLE, 'from a folder inside it']) assert.ok(f.out.includes(m), m);
  assert.ok(!/another project altogether|a peer said this|: go$/m.test(f.out));
  assert.match(f.out, /^Not read: sessions on other machines\.$/m);
  assert.match(f.out, /^ {2}rv-7-delivery-lead-2: changes by r1: the count is wrong for one line$/m);
  assert.match(f.out, /^ {2}ev-or-3-1: criterion 1 fail, by reality-checker$/m);
  assert.match(f.out, /3\. HOW TO LOOK\n[\s\S]*\*\*Could this check have failed\?\*\*/, 'the habits come from the skill');

  // the record: everything wrong is said at once, and nothing is written
  const bad = look(w, ['record', ...names(4), findings(w, { read: ['or-1', 'rv-99'], owner: [{ teaches: 'x', became: 'or-404' }], lessons: [{ ...LESSON, cause: '', item: 'or-1' }, { ...LESSON, evidence: ['ev-made-up-1'] }, LESSON, { ...LESSON, cause: `they said: ${PLAIN}` }] })]);
  assert.equal(bad.code, 1);
  for (const re of [/read names what the facts did not print: rv-99/, /read lacks or-2, or-3, or-4/, /4 lessons/, /owner 1: "teaches"/, /owner 1: "became"/, /lesson 1 lacks cause/, /lesson 1: "item" is the open item/, /evidence of lesson 2 names .*ev-made-up-1/, /repeats the owner's own words/]) assert.match(bad.out, re);
  assert.equal(R.read(w.root, 'look-back').rows.length, 0);
  assert.equal((await w.sprint(['or-8'], 9)).code, 1);

  const ok = look(w, ['record', ...names(4), findings(w, { read: [...names(4), 'rv-7-delivery-lead-2'], owner: [{ teaches: `cooks at ${['', 'home', 'someone', 'x'].join('/')} notice a missing line at once`, became: 'or-9' }, { teaches: 'an answer has to stay found', became: 'not done: the list ships next' }], lessons: [{ ...LESSON, evidence: ['ev-or-3-1'], state: 'proven', words: PLAIN }] })], { now: s.soon(100) });
  assert.equal(ok.code, 0, ok.out);
  const [row] = R.read(w.root, 'look-back').rows;
  assert.deepEqual([row.id, row.items, row.independent, row.reviewer, row.owner_messages], ['rv-look-back-delivery-lead-1', names(4), true, by, 3]);
  assert.deepEqual(row.lessons, [{ evidence: ['ev-or-3-1'], cause: LESSON.cause, change: LESSON.change, role: LESSON.role, area: LESSON.area, sign: LESSON.sign, item: 'or-8', state: 'open' }]);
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
  assert.equal(record(GOOD).code, 0);
});

test('without subagents a role that did none of the work runs it, and the record says so', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  s.write(w.root, 'bbbbbbbb-1', [s.said('the totals are still wrong on my phone', s.soon())]);
  w.set('or-2', { metadata: { authors: [{ actor: 'dev@pc/tech-writer', role: 'tech-writer' }] } });
  for (const role of ['delivery-lead', 'product-manager', 'builder', 'reality-checker', 'tech-writer']) {
    const r = look(w, ['facts', ...names(4), '--alone'], { role });
    assert.equal(r.code, 1, role);
    assert.match(r.out, /may have written, built, checked or managed this work\.\nAsk a role that did not, such as the Chief of Staff, to run `node .* --alone`/);
  }
  const f = look(w, ['facts', ...names(4), '--alone'], { role: 'chief-of-staff' });
  assert.match(f.out, /the totals are still wrong on my phone/);
  assert.match(f.out, /look-back record or-1 or-2 or-3 or-4 --findings <file> --alone/);
  const r = look(w, ['record', ...names(4), findings(w, GOOD), '--alone'], { role: 'chief-of-staff' });
  assert.match(r.out, /recorded, not independent, 0 lesson\(s\)/);
  assert.equal(R.read(w.root, 'look-back').rows[0].independent, false);
  assert.equal(look(w, [], { role: null }).code, 1, 'no role session');
});

test('many messages are all listed, each cut; a transcript that cannot be read is counted', async (t) => {
  const w = await four();
  const s = sessions(t, w);
  s.agent(textOf(look(w, []).out));
  s.write(w.root, 'bbbbbbbb-1', Array.from({ length: 300 }, (_, i) => s.said(`message ${i} ${'x'.repeat(400)}`, s.soon(i))));
  s.write(w.root, 'bbbbbbbb-2', [1, 2, 3].map((i) => ({ type: 'user', uuid: `u${i}`, timestamp: s.soon(), message: { role: 'user', content: 'a new format' } })));
  const out = look(w, ['facts', ...names(4)]).out;
  assert.equal(out.match(/^- .* to a plain session: message \d+ /gm).length, 300);
  assert.ok(out.length < 50000, String(out.length));
  assert.match(out, /\(\d+ more characters\)/);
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
});

// the lists two real teams gave ready.js --sprint, in their order, with the times shortened to hours
test('two real sequences: the sprint after four finished items is held, everything before it goes on, and no claim is refused', async () => {
  const claims = (w, id) => claimProblem([{ kind: 'claim', ids: [id], to: null }], w.who('builder', 'builder-1'), { bd: w.bd, notes: [], ghRuns: () => ({ runs: [] }), sessions: [] });
  const play = async (w, steps) => { for (const [h, ids, code, finish = []] of steps) { for (const id of ids) if (w.bd.show(id).status === 'open') assert.equal(claims(w, id), null, id); assert.equal((await w.sprint(ids, h)).code, code, ids.join()); w.done(finish, h + 0.5); } };
  // four bugs together: three closed, one set aside after a review
  const a = world([...names(4).map((id) => item(id, { type: 'bug' })), item('or-8', { type: 'bug' })]);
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
