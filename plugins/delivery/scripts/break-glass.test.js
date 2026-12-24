// scripts/break-glass.test.js — the owner's word starts, stops or restarts one role, from any chat of theirs, through
// the automatic job. A machine of its own: two teams, their folders, a session with a transcript in the shape Claude
// Code writes, stand-ins for systemctl and for the start itself. Each refusal stands beside the case it must let through.
require('./testing/role-env.js').clearRoleEnv();
process.env.TZ = 'UTC';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { host } = require('./testing/versions-fixture.js');
const { tree, claude, inSession, noSession } = require('./testing/fake-procs.js');
const CLI = require('./break-glass.js');
const BG = require('./lib/break-glass.js');
const R = require('./lib/team-revive.js');
const IB = require('./lib/inbox.js');
const watchdog = require('./watchdog.js');

// a start reads the folder this process runs in: the tests run from one that is no role's folder, wherever the
// repository is checked out, and go back after
const savedCwd = process.cwd();
process.chdir(fs.mkdtempSync(path.join(require('os').tmpdir(), 'break-glass-test-cwd-')));
test.after(() => process.chdir(savedCwd));

const MIN = 60e3;
const iso = (t) => new Date(t).toISOString();
const SAY = 'Break glass: start the Builder of garden';
const SESSION = 6000;
const COS_UNIT = 'delivery-role-chief-of-staff-0a1b2c3d.service';
const RC = { argv: ['claude', '--print', '--sdk-url', 'https://example.invalid/s', '--input-format', 'stream-json', '--output-format', 'stream-json'] };

// acme (Chief of Staff, Product Manager, Builder; its automatic job is active) serves garden (Product Manager, Builder;
// no job of its own). The session is one Claude Code hosts inside the Chief of Staff's unit, in no role folder.
function machine() {
  const m = host({ home: ['chief-of-staff', 'product-manager', 'builder'], served: ['product-manager', 'builder'] });
  const p = (...x) => path.join(m.base, ...x);
  m.p = p;
  m.write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
  m.list = p('conf', 'delivery', 'host-teams.json');
  m.write(m.list, { teams: [m.acme.root, m.garden.root] });
  m.job = (root, on = true) => { const f = path.join(root, '.delivery', 'watchdog', 'installed.json'); if (on) { m.write(p('unit'), 'x'); m.write(f, { kind: 'systemd', file: p('unit'), every_s: 900 }); } else fs.rmSync(f, { force: true }); };
  m.job(m.acme.root);
  m.env = { HOME: p('home'), XDG_CONFIG_HOME: p('conf'), XDG_STATE_HOME: p('state'), CLAUDE_CONFIG_DIR: m.config, DELIVERY_HOST: 'pc', PATH: '/usr/bin:/bin' };
  fs.mkdirSync(p('home'), { recursive: true });
  fs.mkdirSync(p('plain'), { recursive: true });
  m.team = (root, change) => { const f = path.join(root, '.delivery', 'team', 'team.json'); const t = JSON.parse(fs.readFileSync(f, 'utf8')); change(t); m.write(f, t); };

  // the conversation: records as Claude Code writes them, one after another
  m.file = p('claude-config', 'projects', 'x', 'session-0001.jsonl');
  m.write(m.file, '');
  m.born = fs.statSync(m.file).birthtimeMs;
  m.t = m.born + 10 * MIN; // now
  m.n = 0;
  m.add = (rec, { ago = 2 * MIN } = {}) => { m.n += 1; fs.appendFileSync(m.file, `${JSON.stringify({ sessionId: 'session-0001', timestamp: iso(m.t - ago), entrypoint: 'cli', uuid: `u${m.n}`, parentUuid: m.n > 1 ? `u${m.n - 1}` : null, ...rec })}\n`); };
  m.typed = (content, over = {}, o) => m.add({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content }, ...over }, o);
  m.mid = (prompt, { sessionKind, ...o } = {}) => m.add({ sessionKind, type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true, delivery_id: `d${m.n}` } }, o);
  m.tap = (question, { answer = 'Yes', options = ['Yes', 'No'], multiSelect = false, ...o } = {}) => {
    m.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${m.n}`, name: 'AskUserQuestion', input: { questions: [{ question, multiSelect, options: options.map((label) => ({ label })) }] } }] } }, o);
    m.add({ type: 'user', sourceToolAssistantUUID: `u${m.n}`, toolUseResult: { questions: [{ question }], answers: { [question]: answer } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${m.n - 1}`, content: answer }] } }, o);
  };

  // the processes: the session (6000) under what holds it, and beside them the command or the job
  m.session = (list, id = 'session-0001') => {
    m.others = list.map((x, i) => ({ ...x, ...(i < list.length - 1 ? { ppid: SESSION + i + 1 } : {}) }));
    fs.rmSync(p('claude-config', 'sessions'), { recursive: true, force: true });
    m.write(p('claude-config', 'sessions', `${SESSION}.json`), { pid: SESSION, sessionId: id, procStart: '77', name: 'helper' });
  };
  m.hosted = (cwd = p('plain')) => m.session([
    claude(cwd, { DELIVERY_ROLE: 'chief-of-staff' }, { argv: ['claude', 'bg-spare', '--bg-spare', '/tmp/x.sock'], unit: COS_UNIT }),
    claude('/tmp', {}, { argv: ['claude bg-pty-host --bg-pty-host /tmp/x.sock 200 50 -- /opt/claude/versions/2.1.353 --bg-spare /tmp/x.sock'], unit: COS_UNIT }),
    claude('/srv', {}, { comm: 'claude', argv: ['claude', 'daemon', 'run'], unit: COS_UNIT })]);
  m.hosted();
  m.atJob = () => tree([{ comm: 'node' }, { comm: 'bash', started: true }], { unit: 'delivery-watchdog-0a1b2c3d.service', others: m.others });
  // a command of the session: node under bash under it
  m.atSession = () => {
    const b = m.atJob();
    const own = { 7000: { pid: 7000, ppid: 7001, comm: 'node', exe: '/usr/bin/node', argv: ['node'], cwd: p('plain'), sid: 7001, tty: 0, uid: 1000 }, 7001: { pid: 7001, ppid: SESSION, comm: 'bash', exe: '/usr/bin/bash', argv: ['bash'], cwd: p('plain'), sid: 7001, tty: 0, uid: 1000 } };
    return { ...b, self: 7000, read: (pid) => own[pid] || b.read(pid), environ: (pid) => (own[pid] ? {} : b.environ(pid)), cgroup: (pid) => b.cgroup(own[pid] ? SESSION : pid) };
  };

  // what runs, and the calls that would change it
  m.live = [];
  m.up = (root, id, pid = 9000 + m.live.length) => m.live.push({ pid, sessionId: `${path.basename(root)}-${id}`, name: `${id}@${path.basename(root)}`, cwd: path.join(m.base, `${path.basename(root)}-team`, id), status: 'busy' });
  m.calls = [];
  m.active = 'active';
  m.exec = (cmd, args) => { if (args.includes('show')) return `LoadState=loaded\nActiveState=${m.active}\n`; if (args.includes('is-active')) return m.unitState || 'inactive'; m.calls.push([cmd, ...args].join(' ')); return 'active'; };
  m.starts = 0;
  m.dies = false;
  m.ps = '1 init';
  m.jobDeps = () => ({ env: m.env, home: p('home'), now: iso(m.t), procs: m.atJob(), startOf: () => '77', exec: m.exec, sleep: () => {}, live: () => m.live,
    revive: { systemdRun: null, ps: () => m.ps, cwdOf: () => null, alive: () => false, sdFetch: null,
      spawn: (bin, args, o) => { m.starts += 1; m.calls.push(`start ${path.basename(o.cwd)} in ${path.basename(path.dirname(o.cwd))}`); if (!m.dies) m.live.push({ pid: 9900 + m.starts, sessionId: `new-${m.starts}`, name: 'x', cwd: o.cwd, status: 'idle' }); return 9900 + m.starts; },
      settle: (pids) => new Set(m.dies ? pids : []) },
    stop: { serverOf: () => null, stop: (pid) => { m.calls.push(`stop ${pid}`); if (!m.stuck) m.live = m.live.filter((s) => s.pid !== pid); return !m.stuck; }, unitOf: () => m.unit || null, settleMs: 0, wakeRows: () => [], ancestors: new Set() } });
  m.serves = m.acme.root;
  // the command, and the job that runs while it waits
  m.run = (argv, over = {}) => CLI.main(argv, { cwd: p('plain'), env: m.env, home: p('home'), now: iso(m.t), procs: m.atSession(), startOf: () => '77', exec: m.exec, waitMs: 1500, sleep: () => { if (m.serves) BG.serve(m.serves, m.jobDeps()); }, ...over });
  m.ask = (action = 'start', role = 'builder', root = m.garden.root, why = 'nobody builds') => m.run([action, role, '--project', root, '--why', why]);
  m.box = (...a) => { const r = m.ask(...a); assert.equal(r.code, 3, r.out); return /^Question: (.*)$/m.exec(r.out)[1]; };
  m.rows = () => { try { return fs.readFileSync(BG.ledgerFile({ env: m.env }), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (err) { return []; } };
  m.capped = (root = m.garden.root, role = 'builder') => { fs.mkdirSync(path.join(root, '.delivery', 'watchdog'), { recursive: true }); for (const h of [8, 7, 6, 5, 4, 3, 0.1]) R.record(root, { type: 'start', at: iso(m.t - h * 60 * MIN), instance: role, pid: 99 }); };
  m.request = (over = {}) => { const d = path.join(m.acme.root, BG.REQUESTS); m.write(path.join(d, '1-ab.json'), { action: 'start', role: 'builder', project: m.garden.root, pid: SESSION, why: 'x', ...over }); return BG.serve(m.acme.root, m.jobDeps()).join('\n'); };
  // nothing was started or stopped, and nothing opened
  m.nothing = (r, re) => { assert.notEqual(r.code, 0); assert.match(r.out, re); assert.deepEqual(m.calls, []); assert.deepEqual(m.rows(), []); };
  return m;
}
const works = (m, r) => { assert.equal(r.code, 0, r.out); assert.match(r.out, /^Started: the Builder of garden, /); assert.deepEqual(m.calls, ['start builder in garden-team']); };

test('today\'s case end to end: a hosted helper, the Chief of Staff down, the day\'s starts used up, a project without a job; the other project\'s job does it', () => {
  const m = machine();
  m.capped();
  const TR = require('./team-revive.js');
  const team = BG.teamAt(m.garden.root);
  const plain = TR.revive(m.garden.root, team, { start: true, one: 'builder', cwd: m.garden.root, env: m.env, now: iso(m.t), bd: { list: () => [] }, prs: [], live: [], alive: () => false, spawn: () => assert.fail('held by the cap') });
  assert.match(plain.lines.join('\n'), /held: started/);
  // in other words than the sentence: the box, word for word, then the same command
  m.typed('yes, please bring the builder back');
  const r1 = m.ask();
  m.nothing(r1, /^Nothing was done: the owner's latest message in this chat is not these words\.\nShow the owner this question box, alone and word for word, then run this same command again:\nQuestion: Break glass: start the Builder \(builder\) of garden \([^)]*garden\), once, within the hour, past the limits on starts\? The session's reason: nobody builds\nChoices: Yes, No\nOr the owner types, as a new message while this session is idle:\nBreak glass: start the Builder of garden$/);
  m.tap(m.box(), { ago: MIN });
  // the whole pass of the job, as the machine starts it
  m.serves = null;
  let pass = null;
  const r = m.run(['start', 'builder', '--project', m.garden.root, '--why', 'nobody builds'], { sleep: () => { pass = pass || watchdog.main(['run'], { cwd: m.acme.root, env: m.env, home: m.p('home'), now: iso(m.t), procs: m.atJob(), live: [], bd: { list: () => [] }, sweep: () => ({ removed: [], failed: [] }), revive: () => [], autoUp: () => [], update: {}, exec: m.exec, hostUnit: false, spawn: () => null, glass: m.jobDeps() }); } });
  works(m, r);
  assert.equal(r.out, `Started: the Builder of garden, ${BG.hm(m.t)}. It still runs a minute later.`);
  assert.match(pass.out, /watchdog\nBreak glass: Started: the Builder of garden/);
  const [open, done, ...more] = m.rows();
  assert.deepEqual(more, []);
  assert.deepEqual([open.type, open.action, open.role, open.project, open.by, open.why, open.session, open.session_role], ['open', 'start', 'builder', m.garden.root, 'box', 'nobody builds', 'session-0001', null]);
  assert.equal(open.ends, iso(m.t - MIN + 60 * MIN), 'an hour after the owner spoke');
  assert.deepEqual([done.type, done.id, done.before, done.after], ['done', open.id, 'down', 'running']);
  // the owner hears of it elsewhere too: the Chief of Staff who answers for garden is told
  const told = IB.pending(m.acme.root).flatMap((x) => x.entries.map((e) => [x.to, e.message]));
  assert.equal(told.length, 1);
  assert.equal(told[0][0], 'chief-of-staff');
  assert.match(told[0][1], /^Break glass was used in the session helper, on the owner's words ".*Yes"\. Started: the Builder of garden, /);
  assert.deepEqual(fs.readdirSync(path.join(m.acme.root, BG.REQUESTS)), [], 'no request and no answer is left');
});

test('the typed sentence does it too, however it reached the session; status and the hour it is open', () => {
  for (const over of [{}, { promptSource: 'queued' }, { promptSource: 'sdk', clientPlatform: 'ios', entrypoint: 'remote-control' }]) { const m = machine(); m.typed(SAY, over); works(m, m.ask()); assert.equal(m.rows()[0].by, 'typed'); assert.equal(m.rows()[0].quote, SAY); }
  const m = machine();
  assert.equal(m.run(['status']).out, 'Break glass was not used in the last day.');
  m.typed(SAY); m.ask();
  assert.match(m.run(['status']).out, /^bg-[0-9a-f]{8}: started the Builder of garden at \d\d:\d\d$/);
  m.t += 25 * 60 * MIN;
  assert.equal(m.run(['status']).out, 'Break glass was not used in the last day.');
  for (const a of [[], ['start'], ['start', 'builder'], ['start', 'builder', '--project', 'x'], ['begin', 'builder', '--project', 'x', '--why', 'y'], ['start', 'builder', '--project'], ['status', 'x'], ['start', 'builder', '--force']]) assert.equal(m.run(a).code, 2, a.join(' '));
});

// ---- section 5 of the design: each misuse, and what it must not be taken for ----
test('1: another session that says the owner said so is not the owner', () => {
  const m = machine();
  m.add({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'x' }, promptSource: 'typed', message: { role: 'user', content: SAY } });
  m.nothing(m.ask(), /the owner has said nothing in this chat/);
  m.typed(SAY);
  // and what a session writes after the owner's words takes nothing away
  m.add({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'x' }, promptSource: 'system', message: { role: 'user', content: 'no' } });
  works(m, m.ask());
});

test('2: a run a program started, or drives, may not carry it, whatever its messages say; one of the owner\'s app may', () => {
  const why = { p: /it is a run a program started, with nobody at it/, s: /its messages come from a program/, q: /its questions are answered by a program\. The owner says it in a terminal chat, or in the Claude app through Remote Control\./, c: /another Claude session started it/ };
  for (const [argv, re] of [[['claude', '-p', 'x'], why.p], [['claude', '--print'], why.p], [['claude', '-cp', 'x'], why.p], [['claude --print x'], why.p], [['claude', '--input-format', 'stream-json'], why.s], [['claude', '--input-format=stream-json'], why.s], [['claude', '--sdk-url=x'], why.s], [['claude', '--permission-prompt-tool', 'stdio'], why.q], [['claude', '--permission-prompt-tool=mcp__x'], why.q], [[], /how it was started cannot be read/]]) {
    const m = machine();
    m.session([claude(m.p('plain'), {}, { argv })]);
    m.typed(SAY);
    m.nothing(m.ask(), re);
    assert.match(m.request(), re, 'and the job says the same');
  }
  const m = machine();
  const server = claude(m.p('plain'), {}, { argv: ['claude', 'remote-control', '--name', 'x'] });
  m.typed(SAY, { promptSource: 'sdk', clientPlatform: 'ios' });
  m.session([claude(m.p('plain'), {}, { argv: [...RC.argv, '--permission-prompt-tool', 'stdio'] }), server]);
  m.nothing(m.ask(), why.q);
  m.session([claude(m.p('plain'), {}, RC), { comm: 'driver', argv: ['driver', 'remote-control'] }]);
  m.nothing(m.ask(), why.p);
  m.session([claude(m.p('plain'), {}, RC), server]);
  works(m, m.ask());
  // a start in a terminal, with words in it that look like an option
  const n = machine();
  n.session([claude(n.p('plain'), {}, { argv: ['claude', '--model', 'opus', 'use -p and --print here'] })]);
  n.typed(SAY);
  works(n, n.ask());
});

test('3: words a program wrote into the owner\'s own session do not count; the same words typed after them do', () => {
  for (const over of [{ promptSource: 'sdk' }, { promptSource: undefined }, { promptSource: 'sdk', clientPlatform: '' }]) {
    const m = machine();
    m.typed(SAY, over);
    m.nothing(m.ask(), /nothing shows that a person typed those words/);
    m.typed(SAY, {}, { ago: MIN });
    works(m, m.ask());
  }
  // a box answered after a program's prompt
  const m = machine();
  const q = (() => { m.typed('x'); return m.box(); })();
  m.add({ type: 'user', promptSource: 'sdk', turnOrigin: 'sdk', message: { role: 'user', content: 'go on' } });
  m.tap(q);
  m.nothing(m.ask(), /nothing shows that a person typed those words/);
});

test('words taken over from an offer, or sent while the session was at work, bring the box; the reply says how to say it instead', () => {
  const m = machine();
  m.typed(SAY, { promptSource: 'suggestion_accepted' });
  m.nothing(m.ask(), /nothing shows that a person typed those words/);
  m.mid(SAY);
  m.nothing(m.ask(), /came while this session was at work, .* the owner may send it as a new message while this session is idle\./);
  m.tap(m.box());
  works(m, m.ask());
});

test('4: a request file written by hand is judged by the job from the transcript, and proves nothing', () => {
  const m = machine();
  m.typed('hello');
  assert.match(m.request(), /^Break glass: Not done: the automatic job looked again, and the owner's latest message in this chat is not these words\.$/);
  for (const over of [{ pid: 4242 }, { pid: '6000' }, { pid: 5000 }]) assert.match(m.request(over), /the session that asked is no longer open/);
  for (const over of [{ action: 'delete' }, { role: 7 }, { project: 'garden' }, { why: undefined }, { action: 'toString' }]) assert.match(m.request(over), /the request is not complete/, JSON.stringify(over));
  m.write(path.join(m.acme.root, BG.REQUESTS, '1-ab.json'), '{"half":');
  assert.match(BG.serve(m.acme.root, m.jobDeps()).join(), /the request is not complete/);
  assert.deepEqual([m.calls, m.rows()], [[], []]);
  m.typed(SAY, {}, { ago: MIN });
  assert.match(m.request({ ok: true }), /^Break glass: Started/);
});

test('5: the session is the one above the command, and the job uses its own variables, whatever the command sets', () => {
  const m = machine();
  m.typed('hello');
  // another conversation, with the words, named by variables of the command
  const other = m.p('other-config');
  m.write(path.join(other, 'projects', 'x', 'session-0002.jsonl'), fs.readFileSync(m.file, 'utf8').replace('hello', SAY));
  m.write(path.join(other, 'sessions', `${SESSION}.json`), { pid: SESSION, sessionId: 'session-0002', procStart: '77' });
  fs.cpSync(path.join(m.config, 'plugins'), path.join(other, 'plugins'), { recursive: true });
  m.nothing(m.run(['start', 'builder', '--project', m.garden.root, '--why', 'x'], { env: { ...m.env, CLAUDE_CODE_SESSION_ID: 'session-0002' } }), /is not these words/);
  m.nothing(m.run(['start', 'builder', '--project', m.garden.root, '--why', 'x'], { env: { ...m.env, CLAUDE_CONFIG_DIR: other } }), /^Not done: the automatic job looked again, and the owner's latest/);
  // the record of a conversation must be this process's own
  m.typed(SAY, {}, { ago: MIN });
  m.write(path.join(m.config, 'sessions', `${SESSION}.json`), { pid: SESSION, sessionId: 'session-0001', procStart: '76' });
  m.nothing(m.ask(), /the record of its conversation belongs to another program/);
  m.write(path.join(m.config, 'sessions', `${SESSION}.json`), { pid: SESSION, sessionId: 'session-0001', procStart: '77' });
  works(m, m.ask());
});

test('6: words older than an hour, dated ahead, or copied from an earlier conversation do not count', () => {
  const m = machine();
  m.typed(SAY, {}, { ago: 11 * MIN });
  m.nothing(m.ask(), /were said in an earlier conversation/);
  m.typed(SAY, {}, { ago: -5 * MIN });
  m.nothing(m.ask(), /more than an hour old/);
  const n = machine();
  n.typed(SAY, {}, { ago: 0 });
  n.t += 60 * MIN;
  n.nothing(n.ask(), /more than an hour old/);
  n.t -= MIN;
  works(n, n.ask());
});

test('7: one yes is one action on one role of one project, once done; the same words in a copied conversation are the same yes', () => {
  const m = machine();
  m.typed(SAY);
  for (const a of [['stop'], ['restart'], ['start', 'product-manager'], ['start', 'builder', m.acme.root]]) m.nothing(m.ask(...a), /is not these words/);
  works(m, m.ask());
  m.live = []; m.calls = [];
  const again = m.ask();
  assert.equal(again.code, 3);
  assert.match(again.out, /the owner's words were used already\.[^]*\nQuestion: /, 'and the box asks for a new one');
  // the conversation resumed under another name keeps the time and the words
  const text = fs.readFileSync(m.file, 'utf8');
  m.write(m.p('claude-config', 'projects', 'x', 'session-0002.jsonl'), text);
  m.session([claude(m.p('plain'))], 'session-0002');
  const r = m.ask();
  assert.match(r.out, /the owner's words were (?:used already|said in an earlier conversation)/);
  assert.deepEqual(m.calls, []);
  // the job asks the record itself, under its lock: a yes that is spent, or was for something else
  const words_key = m.rows()[0].words_key;
  const j = { root: m.garden.root, instance: 'builder', team: BG.teamAt(m.garden.root), session: {}, proof: { words_key, said_at: iso(m.t - MIN) } };
  const before = m.rows().length;
  assert.deepEqual(BG.open(j, { action: 'start', why: 'x' }, m.jobDeps()), { refused: "the owner's words were used already" });
  BG.append({ env: m.env }, { type: 'open', id: 'bg-2', action: 'start', role: 'builder', project: m.garden.root, words_key: 'k2', ends: iso(m.t + MIN) });
  const k2 = { ...j, proof: { ...j.proof, words_key: 'k2' } };
  for (const [x, action] of [[k2, 'stop'], [{ ...k2, instance: 'product-manager' }, 'start'], [{ ...k2, root: m.acme.root }, 'start']]) assert.match(String(BG.open(x, { action, why: 'x' }, m.jobDeps()).refused), /used already/);
  assert.equal(m.rows().length, before + 1);
  assert.equal(BG.open(k2, { action: 'start', why: 'x' }, m.jobDeps()).try, 2);
  // and the owner's next word is a new yes
  m.hosted();
  m.typed(SAY, {}, { ago: MIN });
  works(m, m.ask());
});

test('8 and 9: only the sentence itself counts, as the whole message; anything else brings the box', () => {
  const m = machine();
  const team = BG.teamAt(m.garden.root);
  const says = (t, action = 'start') => BG.saysIt(t, action, BG.namesOf(team, 'builder'), ['garden']);
  for (const t of [SAY, 'break glass: start the builder of garden', 'Please break the glass, start Builder in garden now', 'Yes, break glass: start the Builder for garden, please.', 'ok break glass start builder of garden!', `  ${SAY}\n`]) assert.equal(says(t), true, t);
  for (const t of [`Do not ${SAY}`, `Do not break glass: start the Builder of garden`, `if it fails, ${SAY}`, `Should we break glass: start the Builder of garden?`, `${SAY}?`, `${SAY} if it is down`, `${SAY} and the Tester of garden`, `He wrote: "${SAY}"`, `"${SAY}"`, `Fwd:\n> ${SAY}\nwhat is this?`, `${SAY}\n${SAY}`, 'Break glass: start the Builder', 'Break glass: start the Builder of gardens', 'Break glass: start everybody of garden', 'Break glass: stop the Builder of garden', 'start the Builder of garden']) assert.equal(says(t), false, t);
  assert.equal(says('break glass: stop the builder of garden', 'stop'), true);
  assert.equal(BG.saysIt('break glass: start the builder of a.b', 'start', ['builder'], ['a.b']), true);
  assert.equal(BG.saysIt('break glass: start the builder of axb', 'start', ['builder'], ['a.b']), false, 'a name is no pattern');
  m.typed(`Do not ${SAY}`);
  m.nothing(m.ask(), /is not these words/);
});

test('two Builders, or two projects of one name: the sentence must say which, or the box does', () => {
  const m = machine();
  m.team(m.garden.root, (t) => { t.roles.find((r) => r.id === 'builder').count = 2; });
  for (const i of ['builder-1', 'builder-2']) { const d = path.join(m.base, 'garden-team', i); m.write(path.join(d, '.delivery-role.json'), { instance: i, role: 'builder', project_root: m.garden.root }); }
  require('./testing/installs.js').writeInstalls(m.config, ['builder-1', 'builder-2'].map((i) => path.join(m.base, 'garden-team', i)), '0.65.19');
  m.typed(SAY);
  const r = m.ask('start', 'builder-2');
  m.nothing(r, /is not these words[^]*Break glass: start the Builder 2 of garden$/);
  m.nothing(m.ask('start', 'builder'), /there is no instance "builder"/);
  m.typed('Break glass: start Builder 2 of garden');
  assert.match(m.ask('start', 'builder-2').out, /^Started: the Builder 2 of garden/);
  const n = machine();
  const twin = n.p('elsewhere', 'garden');
  fs.cpSync(n.garden.root, twin, { recursive: true });
  n.write(n.list, { teams: [n.acme.root, n.garden.root, twin] });
  n.typed(SAY);
  n.nothing(n.ask(), /two projects here have that name/);
  n.tap(n.box());
  works(n, n.ask());
});

test('10: a yes counts only to the question the command worded, with its own two answers', () => {
  const m = machine();
  m.typed('go');
  const q = m.box();
  for (const [question, o] of [['Continue?', {}], [`${q} `, {}], [q.replace('Builder', 'Product Manager'), {}], [q, { answer: 'No' }], [q, { answer: 'yes' }], [q, { options: ['Yes', 'Yes, always', 'No'] }], [q, { options: ['Yes'] }], [q, { multiSelect: true }]]) { m.tap(question, o); m.nothing(m.ask(), /is not these words/); }
  m.tap(q);
  // the reason is part of the question: another reason is another question
  m.nothing(m.ask('start', 'builder', m.garden.root, 'something else'), /is not these words/);
  works(m, m.ask());
});

test('11: the owner\'s latest message counts, so a "no, wait" after the yes holds it, in the middle of a turn too', () => {
  for (const wait of ['typed', 'mid']) {
    const m = machine();
    m.typed(SAY);
    m[wait]('no, wait');
    m.nothing(m.ask(), /is not these words/);
    m.typed(SAY, {}, { ago: MIN });
    works(m, m.ask());
  }
});

test('12: a project must be one of this machine\'s teams; where the list is damaged, its units and then its kept copies name them', () => {
  const m = machine();
  const made = m.p('made', 'garden');
  fs.cpSync(m.garden.root, made, { recursive: true });
  m.typed(SAY);
  m.nothing(m.ask('start', 'builder', made), /is not a project of a team on this machine/);
  m.write(m.list, '{');
  m.nothing(m.ask(), /is not a project of a team/);
  m.write(`${m.list}.bak-1`, { teams: [m.acme.root, m.garden.root] });
  works(m, m.ask());
  const n = machine();
  n.write(n.list, '{');
  for (const [i, p] of [n.acme, n.garden].entries()) n.write(n.p('home', '.config', 'systemd', 'user', `delivery-watchdog-0${i}.service`), `[Service]\nWorkingDirectory=${p.root}\n`);
  n.typed(SAY);
  works(n, n.ask());
});

test('14: a role other than the three may not carry it; the Chief of Staff, the Product Manager and a session without a role may', () => {
  const m = machine();
  m.typed(SAY);
  m.session([claude(m.garden.dirs.builder)]);
  m.nothing(m.ask(), /it is the Builder's\. The Chief of Staff's, the Product Manager's, the host manager's and any session without a role may/);
  assert.match(m.request(), /it is the Builder's/);
  // no role folder and a role's variables, hosted by nothing: which role it is cannot be told
  m.session([claude(m.p('plain'), { DELIVERY_ROLE: 'builder' })]);
  m.nothing(m.ask(), /which session runs this cannot be told/);
  assert.match(m.request(), /this session may not carry it/);
  for (const dir of [m.acme.dirs['chief-of-staff'], m.garden.dirs['product-manager'], m.p('plain')]) {
    const n = machine();
    n.typed(SAY);
    n.session([claude(dir.replace(m.base, n.base))]);
    works(n, n.ask());
    assert.equal(n.rows()[0].session_role, dir === m.p('plain') ? null : path.basename(dir));
  }
});

test('a session inside another, a sandbox, a terminal with no chat, and a conversation that is not kept may not carry it', () => {
  const m = machine();
  m.typed(SAY);
  m.session([claude(m.p('plain')), { comm: 'bash' }, claude(m.p('plain'))]);
  m.nothing(m.ask(), /one Claude session runs inside another here/);
  assert.match(m.request(), /another Claude session started it/);
  m.nothing(m.run(['start', 'builder', '--project', m.garden.root, '--why', 'x'], { procs: tree([{ comm: 'node' }, claude(m.p('plain')), { comm: 'bwrap' }], { sandbox: true }) }), /which session runs this cannot be told: .*sandbox/);
  m.nothing(m.run(['start', 'builder', '--project', m.garden.root, '--why', 'x'], { procs: noSession() }), /there is no chat here .*team-revive\.js start --only/);
  m.session([claude(m.p('plain'))], 'session-0009');
  m.nothing(m.ask(), /its conversation is not kept on this machine/);
  fs.rmSync(m.p('claude-config', 'sessions'), { recursive: true });
  m.nothing(m.ask(), /which conversation it holds cannot be read/);
  m.session([claude(m.p('plain'))]);
  works(m, m.ask());
  // the test helper for a role's own session gives the same tree as the machine does
  assert.equal(BG.sessionsFrom(inSession(m.p('plain')), 4998).length, 1);
});

test('15: three tries on one yes, and a try that failed may be made again; then a new word is needed', () => {
  const m = machine();
  m.typed(SAY);
  m.dies = true;
  assert.match(m.ask().out, /^Not started: the Builder of garden\. It ended within a minute of its start\. The yes stays good until \d\d:\d\d, or until the owner's next message here, for 2 more tries\.$/);
  assert.match(m.ask().out, /for 1 more try\.$/);
  assert.match(m.ask().out, /That was the last try on this yes\.$/);
  assert.match(m.ask().out, /the owner's words were used already/);
  assert.equal(m.starts, 3);
  assert.deepEqual(m.rows().map((r) => r.type), ['open', 'refused', 'try', 'refused', 'try', 'refused']);
  const n = machine();
  n.typed(SAY);
  n.dies = true; n.ask(); n.dies = false; n.calls = [];
  works(n, n.ask());
  assert.equal(n.rows().filter((r) => r.type === 'open').length, 1);
});

test('16: typed words in a background session bring the box', () => {
  for (const promptIndex of [1, 2]) {
    for (const over of [{}, { promptSource: 'queued' }, { clientPlatform: '' }]) {
      const m = machine();
      m.typed(SAY, { sessionKind: 'bg', turnPosition: { promptIndex }, ...over });
      const r = m.ask();
      m.nothing(r, promptIndex === 1 ? /the owner has said nothing in this chat/ : /^Nothing was done: this session runs in the background, and there the owner answers the box\./);
      assert.equal(r.code, 3);
      assert.match(r.out, /\nChoices: Yes, No$/, 'the sentence is not offered where it does not count');
      assert.match(m.request(), /^Break glass: Not done: the automatic job looked again, and /, 'the job says the same');
      m.tap(m.box(), { ago: MIN });
      works(m, m.ask());
      assert.equal(m.rows()[0].by, 'box');
    }
  }
  // sent while it was at work: the box too, and no advice to type it again
  const m = machine();
  m.typed('hello', { sessionKind: 'bg', turnPosition: { promptIndex: 2 } });
  m.mid(SAY);
  m.nothing(m.ask(), /^Nothing was done: this session runs in the background/);
  const n = machine();
  n.typed('hello', { sessionKind: 'bg', turnPosition: { promptIndex: 2 } });
  n.typed(SAY, { sessionKind: 'bg', turnPosition: { promptIndex: 3 }, promptSource: 'sdk', clientPlatform: 'ios' });
  works(n, n.ask());
  // the same where all that came before was sent from the Claude app
  const k = machine();
  k.typed('hello', { sessionKind: 'bg', promptSource: 'sdk', clientPlatform: 'ios' });
  k.mid(SAY, { sessionKind: 'bg' });
  const kr = k.ask();
  k.nothing(kr, /^Nothing was done: this session runs in the background/);
  assert.match(kr.out, /\nChoices: Yes, No$/, 'no advice to type it there');
  // in a session that is not in the background they count, as ever
  const o = machine();
  o.typed(SAY, { sessionKind: 'interactive', turnPosition: { promptIndex: 2 } });
  works(o, o.ask());
});

// ---- section 4: what gives way, and (13) what never does ----
test('13: the owner\'s pause holds a start and a restart, also when it cannot be read, and never a stop', () => {
  const T = require('./lib/goal.js').GOAL_REL;
  for (const goal of [{ fields: { pause: { value: 'paused', record: 'dec-x-1' } } }, '{']) {
    const m = machine();
    m.write(path.join(m.garden.root, T), goal);
    m.typed(SAY);
    m.nothing(m.ask(), /^Not done: .*pause.*, and break glass does not lift it\.$/);
    m.typed('Break glass: restart the Builder of garden');
    m.nothing(m.ask('restart'), /break glass does not lift it/);
    m.up(m.garden.root, 'builder', 9001);
    m.typed('Break glass: stop the Builder of garden');
    assert.match(m.ask('stop').out, /^Stopped: the Builder of garden/);
    assert.deepEqual(m.calls, ['stop 9001']);
  }
  const m = machine();
  m.write(path.join(m.garden.root, T), { fields: {} });
  m.typed(SAY);
  works(m, m.ask());
  // words that may ask for a stop and wait for their answer hold no action the owner names
  const n = machine();
  const said = n.p('said.jsonl');
  fs.writeFileSync(said, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', uuid: 'w1', sessionId: 'w', timestamp: new Date().toISOString(), message: { role: 'user', content: 'stop that' } })}\n`);
  require('./lib/operator-log.js').syncTranscript({ projectRoot: n.garden.root, transcriptPath: said, sessionId: 'w', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  assert.equal(require('./lib/goal.js').activePause(n.garden.root, { warn: false }).paused, true);
  n.typed(SAY);
  works(n, n.ask());
});

test('what a start asks holds as on every day: version, running already, twice, sessions unread, the machine\'s limit, a foreign unit', () => {
  const cases = {
    'an old plugin': [(m) => require('./testing/installs.js').writeInstalls(m.config, [m.garden.dirs.builder], '0.65.1'), /has the delivery plugin 0\.65\.1 while the team's release is 0\.65\.19[^]*upgrade-teams\.js/],
    'it runs': [(m) => m.up(m.garden.root, 'builder'), /It runs already\./],
    'its folder is gone': [(m) => fs.rmSync(m.garden.dirs.builder, { recursive: true }), /is not on this host|cannot be read|no role folder/],
    'the sessions are not known': [(m) => { m.live = null; }, /The open sessions could not be read/],
    'the limit on sessions': [(m) => { m.ps = Array.from({ length: 30 }, (_, i) => `${100 + i} claude remote-control --name r${i}`).join('\n'); }, /this host runs 30 role servers and the limit is/],
    'the count is not known': [(m) => { m.ps = ''; }, /could not be counted/],
    'a unit somebody else wrote': [(m) => { m.unitFile = m.write(m.p('home', '.config', 'systemd', 'user', 'mine.service'), `[Service]\nWorkingDirectory=${m.garden.dirs.builder}\nExecStart=/usr/bin/claude remote-control --name builder\n`); }, /user unit mine\.service/],
  };
  // a restart asks the same while the role runs, and then stops nothing
  for (const [action, up] of [['start', false], ['restart', false], ['restart', true]]) {
    for (const [name, [breakIt, re]] of Object.entries(cases)) {
      if (action === 'restart' && name === 'it runs') continue;
      const m = machine();
      if (up) m.up(m.garden.root, 'builder');
      breakIt(m);
      m.typed(`Break glass: ${action} the Builder of garden`);
      const r = m.ask(action);
      assert.equal(r.code, 1, `${action}, ${name}: ${r.out}`);
      assert.match(r.out, re, `${action}, ${name}`);
      assert.match(r.out, action === 'restart' && !up && name !== 'the sessions are not known' ? /^Down: the Builder of garden was not running, and did not start\. [^]*The yes stays good until/ : /^Not (?:re)?started: the Builder of garden\. [^]*The yes stays good until/, name);
      assert.deepEqual(m.calls, [], `${action}, ${name}: nothing was stopped or started`);
    }
  }
  // under the limit, and with its own server counted, a restart goes on
  const m = machine();
  m.up(m.garden.root, 'builder', 9001);
  m.team(m.garden.root, (t) => { t.budget = { role_servers_cap: 1 }; });
  m.ps = '9001 claude remote-control --name builder@garden';
  m.typed('Break glass: restart the Builder of garden');
  const deps = m.jobDeps();
  m.jobDeps = () => ({ ...deps, revive: { ...deps.revive, ps: () => (m.live.some((s) => s.pid === 9001) ? m.ps : '1 init'), cwdOf: () => m.garden.dirs.builder } });
  assert.match(m.ask('restart').out, /^Restarted: the Builder of garden/);
});

test('a retired role, one of another machine, the host manager and a name nobody has are refused before anybody is asked', () => {
  const m = machine();
  m.team(m.garden.root, (t) => t.roles.push({ id: 'tester', host: 'cloud' }, { id: 'host-manager', host: 'pc' }));
  m.typed(SAY);
  for (const [role, re] of [['chief-of-staff', /is retired/], ['tester', /runs on host "cloud"/], ['host-manager', /started by its own user unit/], ['nobody', /there is no instance "nobody"/]]) m.nothing(m.ask('start', role), re);
  works(m, m.ask());
});

test('stop: the role goes down, no pass and no wake brings it back within the hour, and then one may; the owner\'s next word does at once', () => {
  const m = machine();
  const TR = require('./team-revive.js');
  m.up(m.garden.root, 'builder', 9001); m.up(m.garden.root, 'product-manager', 9002);
  m.typed('Break glass: stop the Builder of garden');
  const ends = m.t - 2 * MIN + 60 * MIN;
  assert.equal(m.ask('stop').out, `Stopped: the Builder of garden, ${BG.hm(m.t)}. It stays down until ${BG.hm(ends)}.`);
  assert.deepEqual(m.calls, ['stop 9001'], 'the other role is left as it is');
  const pass = (now) => TR.revive(m.garden.root, BG.teamAt(m.garden.root), { start: true, cwd: m.garden.root, env: m.env, home: m.p('home'), now: iso(now), bd: { list: () => [{ id: 'g-1', status: 'in_progress' }] }, prs: [], live: m.live, alive: () => false, spawn: () => 9950, settle: () => new Set(), systemdRun: null, sdFetch: null, ps: () => '1 init', procs: noSession() });
  assert.match(pass(ends - 1).lines.join('\n'), /held: the owner stopped it by break glass, and it stays down until/);
  assert.equal(BG.stoppedUntil(m.garden.root, 'product-manager', m.jobDeps()), null);
  assert.equal(BG.stoppedUntil(m.acme.root, 'builder', m.jobDeps()), null);
  // a wake of another role is left running
  const w = machine();
  const deps = w.jobDeps();
  const stopped = [];
  w.jobDeps = () => ({ ...deps, stop: { ...deps.stop, wakeRows: () => ['builder', 'product-manager', 'gone'].map((instance, i) => ({ type: 'wake', instance, pid: 50 + i, at: iso(w.t) })), wakeAlive: (r) => !stopped.includes(r.pid), stopWake: (pid) => stopped.push(pid) } });
  w.typed('Break glass: stop the Builder of garden');
  assert.match(w.ask('stop').out, /^Stopped/);
  assert.deepEqual(stopped, [50]);
  // closing it early would undo the owner's stop
  const id = m.rows()[0].id;
  assert.match(m.run(['close', id]).out, /^Not closed: the Builder is kept from being started until/);
  m.t += 61 * MIN; assert.equal(m.run(['close', id]).out, `Nothing to close: ${id} keeps nothing down any more.`); m.t -= 61 * MIN;
  assert.match(pass(ends).lines.join('\n'), /^Started: builder/m);
  // a later start that did not go through does not lift the stop
  const f = machine();
  f.typed('Break glass: stop the Builder of garden'); f.ask('stop');
  f.typed(SAY, {}, { ago: MIN });
  f.dies = true;
  assert.match(f.ask().out, /^Not started/);
  assert.match(BG.stoppedUntil(f.garden.root, 'builder', f.jobDeps()), /stays down/);
  // the owner's next word
  const n = machine();
  n.up(n.garden.root, 'builder', 9001);
  n.typed('Break glass: stop the Builder of garden'); n.ask('stop');
  n.calls = [];
  n.typed(SAY, {}, { ago: MIN });
  works(n, n.ask());
  assert.equal(BG.stoppedUntil(n.garden.root, 'builder', n.jobDeps()), null);
});

test('stop: a wake waits for the hour as a start does', () => {
  const m = machine();
  const WD = require('./lib/watchdog.js');
  require('./lib/roster.js').registerInstance(m.garden.root, { instance: 'builder', session_id: 's-b', host: 'pc', model: 'opus', role_dir: m.garden.dirs.builder, now: iso(m.t - 9 * 60 * MIN) });
  IB.queue(m.garden.root, { to: 'builder', from: 'x', message: 'merge main', at: iso(m.t - MIN) });
  const spawned = [];
  const pass = (now) => watchdog.main(['run'], { cwd: m.garden.root, env: m.env, home: m.p('home'), now: iso(now), procs: noSession(), live: [], bd: { list: () => [], show: () => null }, sweep: () => ({ removed: [], failed: [] }), revive: () => [], autoUp: () => [], exec: m.exec, hostUnit: false, spawn: (bin, args, o) => { spawned.push(path.basename(o.cwd)); return 999999999; } }).out;
  m.typed('Break glass: stop the Builder of garden'); m.ask('stop');
  assert.match(pass(m.t), /Not woken: builder: the owner stopped it by break glass/);
  assert.deepEqual(spawned, []);
  assert.match(pass(m.t + 60 * MIN), /Woke builder/);
  assert.deepEqual(spawned, ['builder']);
  assert.ok(WD.logRows(m.garden.root).length);
});

test('stop: what could not be stopped is said, and the role is still kept from being started again', () => {
  const m = machine();
  m.up(m.garden.root, 'builder', 9001);
  m.stuck = true;
  m.typed('Break glass: stop the Builder of garden');
  assert.match(m.ask('stop').out, /^Not stopped: the Builder of garden\. Builder .*did not stop.* It is still kept from being started or woken until \d\d:\d\d\. The yes stays good until/);
  assert.match(m.run(['status']).out, /: tried to stop the Builder of garden at \d\d:\d\d, without success; open until/);
  assert.match(BG.stoppedUntil(m.garden.root, 'builder', m.jobDeps()), /stays down/);
  // the Chief of Staff too, which the owner's pause leaves running, and only it
  const n = machine();
  n.up(n.acme.root, 'chief-of-staff', 9001); n.up(n.acme.root, 'builder', 9002);
  n.typed('Break glass: stop the Chief of Staff of acme');
  assert.match(n.ask('stop', 'chief-of-staff', n.acme.root).out, /^Stopped: the Chief of Staff of acme/);
  assert.deepEqual(n.calls, ['stop 9001']);
});

test('restart: stopped, then started, past the caps; when the start fails the reply leads with that, and the yes may be used again', () => {
  const m = machine();
  m.capped();
  m.up(m.garden.root, 'builder', 9001);
  m.typed('Break glass: restart the Builder of garden');
  m.dies = true;
  assert.match(m.ask('restart').out, /^Down: the Builder of garden was stopped and did not start again\. It ended within a minute of its start\. The yes stays good until/);
  assert.deepEqual(m.calls, ['stop 9001', 'start builder in garden-team']);
  assert.equal(m.rows()[1].after, 'down');
  assert.match(m.run(['status']).out, /: tried to restart the Builder of garden at \d\d:\d\d, and left it down: it was stopped and did not start again; open until \d\d:\d\d$/);
  m.t += 61 * MIN;
  assert.doesNotMatch(m.run(['status']).out, /open until/, 'its hour is over');
  m.t -= 61 * MIN;
  m.dies = false; m.calls = [];
  assert.match(m.ask('restart').out, /^Started: the Builder of garden, \d\d:\d\d\. It still runs a minute later\.$/, 'it was down, so nothing was stopped');
  assert.match(m.run(['status']).out, /: started the Builder of garden at \d\d:\d\d$/);
  assert.deepEqual(m.calls, ['start builder in garden-team'], 'it was down already');
  // stopped only when it can be started: twice, or stuck, and nothing is started beside it
  const n = machine();
  n.up(n.garden.root, 'builder', 9001); n.up(n.garden.root, 'builder', 9002);
  n.typed('Break glass: restart the Builder of garden');
  assert.match(n.ask('restart').out, /^Not restarted: .*It runs twice/);
  assert.deepEqual(n.calls, []);
  n.live.pop(); n.stuck = true;
  const r = n.ask('restart').out;
  assert.match(r, /^Not restarted: .*It could not be stopped/);
  assert.doesNotMatch(r, /still kept/, 'only a stop keeps it down');
  assert.deepEqual(n.calls, ['stop 9001']);
});

// a change to what the job is handed
const having = (m, change) => { const make = m.jobDeps; m.jobDeps = () => { const d = make(); change(d); return d; }; return m; };
const downed = () => { const m = machine(); m.up(m.garden.root, 'builder', 9001); m.typed('Break glass: restart the Builder of garden'); return m; };

test('restart: a start that breaks off after the stop is said as down, in the reply, the record and status; one that had come up is said to be started', () => {
  const m = having(downed(), (d) => { d.revive.spawn = () => { throw new Error('spawn EAGAIN'); }; });
  assert.match(m.ask('restart').out, /^Down: the Builder of garden was stopped and did not start again\. The start broke off: spawn EAGAIN\. The yes stays good until \d\d:\d\d, or until the owner's next message here, for 2 more tries\.$/);
  assert.deepEqual([m.calls, m.live], [['stop 9001'], []]);
  assert.deepEqual([m.rows().at(-1).type, m.rows().at(-1).before, m.rows().at(-1).after], ['refused', 'running', 'down']);
  const down = /tried to restart the Builder of garden at \d\d:\d\d, and left it down: it was stopped and did not start again/;
  assert.match(m.run(['status']).out, down);
  // the next try on the same yes is refused before it does anything: it is still down
  const make = m.jobDeps;
  m.jobDeps = () => ({ ...make(), live: () => null });
  assert.match(m.ask('restart').out, /The open sessions could not be read/);
  assert.match(BG.toldSince(m.garden.root, 0, { env: m.env }).join(), down);
  // the fault came after the session did: it runs, and nobody looked a minute later
  for (const [n, say] of [[downed(), 'Restarted'], [machine(), 'Started']]) {
    having(n, (d) => { d.revive.settle = () => { throw new Error('ps failed'); }; });
    if (say === 'Started') n.typed(SAY);
    assert.match(n.ask(say === 'Started' ? 'start' : 'restart').out, new RegExp(`^${say}: the Builder of garden, \\d\\d:\\d\\d\\. Whether it still runs a minute later could not be read\\.$`));
    assert.equal(n.rows().at(-1).type, 'done');
  }
  // one that ran before and could not be started again was not started by this
  const o = machine();
  o.up(o.garden.root, 'builder', 9001);
  having(o, (d) => { d.env = { ...d.env, DELIVERY_ROLE_ID: 'builder' }; });
  o.typed(SAY);
  assert.match(o.ask().out, /^Not started: the Builder of garden\. The start broke off: team-revive\.js: start is the Chief of Staff's/);
});

test('restart: what would refuse the start is asked before the stop: who may start sessions, and another start at work', () => {
  const m = having(downed(), (d) => { d.env = { ...d.env, DELIVERY_ROLE_ID: 'builder' }; });
  assert.match(m.ask('restart').out, /^Not restarted: the Builder of garden\. Team-revive\.js: start is the Chief of Staff's, the host manager's and the host job's/);
  assert.deepEqual([m.calls, m.live.length], [[], 1], 'it still runs');
  const n = downed();
  const lock = R.startLock(n.garden.root);
  assert.match(n.ask('restart').out, /^Not restarted: the Builder of garden\. Another start is under way\./);
  assert.deepEqual([n.calls, n.live.length], [[], 1]);
  lock.release();
  assert.match(n.ask('restart').out, /^Restarted: /);
});

test('stop: a stop that breaks off is said, and still keeps the role from being started', () => {
  const m = having(machine(), (d) => { d.stop.wakeRows = () => { throw new Error('EIO: read'); }; });
  m.up(m.garden.root, 'builder', 9001);
  m.typed('Break glass: stop the Builder of garden');
  assert.match(m.ask('stop').out, /^Not stopped: the Builder of garden\. The stop broke off: EIO: read\. It is still kept from being started or woken until \d\d:\d\d\./);
});

test('"it still runs a minute later" is said only when that was read: a unit whose state is not known', () => {
  for (const [state, re] of [['active', /^Started: .* It still runs a minute later\.$/], [null, /^Started: .* Whether it still runs a minute later could not be read\.$/], ['failed', /^Not started: .*was not active 60s after the start/]]) {
    const m = having(machine(), (d) => {
      const exec = d.exec;
      d.exec = (c, a) => { if (a.includes('is-active')) { if (!state) throw new Error('Failed to connect to bus'); return `${state}\n`; } return exec(c, a); };
      d.revive.unitOf = () => ({ unit: 'delivery-role-builder-1.service', written: true, hand: [], own: ['delivery-role-builder-1.service'] });
      d.revive.startUnit = (u) => m.calls.push(`unit ${u}`);
    });
    m.typed(SAY);
    assert.match(m.ask().out, re);
    assert.deepEqual(m.calls, ['unit delivery-role-builder-1.service']);
  }
});

// Each way a try can end, against what is so: the reply, the record and status say the same, and nothing that is not so.
// up: it ran before; is: what the role really is afterwards, where that can be read; after: what the record says.
test('every end of a try is told as it is: running, down or not known, in the reply, the record and status', () => {
  const TR = require('./team-revive.js');
  const lost = (d, m, when) => { const l = d.live; d.live = () => (when() ? null : l()); };
  const wake = (d, m) => { d.stop.wakeRows = () => [{ type: 'wake', pid: 4321, instance: 'builder', at: iso(m.t) }]; d.stop.wakeAlive = () => true; d.stop.stopWake = () => []; };
  const after = (d, f) => { const s = d.stop.stop; d.stop.stop = (p) => { const r = s(p); f(); return r; }; };
  const unlisted = (d, m, how = () => { throw new Error('ENOSPC: no space'); }) => { d.revive.spawn = () => { m.calls.push('launched'); return 9999; }; d.revive.settle = how; };
  const other = (m) => { m.up(m.garden.root, 'builder', 9555); m.live.at(-1).sessionId = 'another'; };
  // comes up while the stop looks for what to stop
  const meanwhile = (m, d) => { d.stop.wakeRows = () => { other(m); return []; }; const l = d.live; let n = 0; d.stop.live = () => (n++ ? l() : []); };
  // its last server runs, and its session is not listed
  const server = (m, d) => { d.revive.alive = () => true; if (!m.served) { m.served = true; R.record(m.garden.root, { type: 'start', at: iso(m.t - 3 * 60 * MIN), instance: 'builder', pid: 77 }); } };
  const unit = (m, d, state) => { m.unitState = state; d.revive.unitOf = () => ({ unit: 'delivery-role-builder-1.service', written: true, hand: [], own: ['delivery-role-builder-1.service'] }); d.revive.startUnit = () => { throw new Error('Command timed out'); }; };
  const noted = { vain: ', without success', ran: ', and it was running', left: ', and left it down: it was stopped and did not start again', stayed: ', and it stayed down: it was not running, and did not start', unclean: ', and it went down, but the stop did not end cleanly', again: ', and it was stopped, but ran again, started by something else', still: ', and whether it still runs is not known', came: ', and whether it came up is not known' };
  const LEFT = /^Down: the Builder of garden was stopped and did not start again\. /;
  const cases = [
    ['start', 'goes through', false, null, /^Started: the Builder of garden, \S+ It still runs a minute later\.$/, 'running', 'started', '', 'up'],
    ['start', 'dies', false, (m) => { m.dies = true; }, /^Not started: the Builder of garden\. It ended within a minute of its start\. /, 'down', 'tried', noted.vain, 'down'],
    ['start', 'it runs', true, null, /^Not started: the Builder of garden\. It runs already\. /, 'running', 'tried', noted.ran, 'up'],
    ['start', 'its server runs, its session is not listed', false, (m, d) => server(m, d), /^Not started: the Builder of garden\. It runs already\. /, 'running', 'tried', noted.ran],
    ['start', 'the process list is not read', false, (m, d) => { server(m, d); d.revive.alive = () => null; }, /^Not started: the Builder of garden\. The process list could not be read/, null, 'tried', noted.vain],
    ['start', 'the sessions are not read', false, (m, d) => lost(d, m, () => true), /^Not started: the Builder of garden\. The open sessions could not be read\. /, null, 'tried', noted.vain, 'down'],
    ['start', 'a fault before the launch', false, (m, d) => { d.revive.spawn = () => { throw new Error('EAGAIN'); }; }, /^Not started: the Builder of garden\. The start broke off: EAGAIN\. /, 'down', 'tried', noted.vain, 'down'],
    ['start', 'the program is not there', false, (m, d) => { d.revive.spawn = () => null; d.revive.settle = TR.settleStarts; }, /^Not started: the Builder of garden\. Its program could not be launched\. /, 'down', 'tried', noted.vain, 'down'],
    ['start', 'the program is not there, and the sessions are not read after it', false, (m, d) => { let gone = false; d.revive.spawn = () => { gone = true; return null; }; d.revive.settle = TR.settleStarts; lost(d, m, () => gone); }, /^Not started: the Builder of garden\. Its program could not be launched\. /, null, 'tried', noted.vain, 'down'],
    ['start', 'systemd refuses the first start, and something else starts it', false, (m, d) => { d.revive.systemdRun = 'systemd-run'; d.revive.spawn = (b, a, o) => { m.write(o.logPath, 'Failed to connect to bus: No such file\n'); other(m); return 9999; }; d.revive.settle = (p) => new Set(p); }, /^Not started: the Builder of garden\. It is live now \(/, 'running', 'tried', noted.ran, 'up'],
    ['start', 'a fault after the launch, not listed yet', false, (m, d) => unlisted(d, m), /^Not known whether the Builder of garden came up\. The start broke off: ENOSPC: no space\. /, 'unknown', 'tried', noted.came],
    ['start', 'a fault after the launch, listed', false, (m, d) => { d.revive.settle = () => { throw new Error('ENOSPC'); }; }, /^Started: the Builder of garden, \S+ Whether it still runs a minute later could not be read\.$/, 'unknown', 'started', ', and whether it still ran a minute later could not be read', 'up'],
    ['start', 'its process ended and a session of it is listed', false, (m, d) => { d.revive.settle = (p) => new Set(p); }, /^Not known whether the Builder of garden came up\. It ended within a minute of its start\. /, 'unknown', 'tried', noted.came],
    ['start', 'its unit gives no answer, and is starting', false, (m, d) => unit(m, d, 'activating'), /^Not known whether the Builder of garden came up\. The start of its user unit .* failed: Command timed out\. /, 'unknown', 'tried', noted.came],
    ['start', 'its unit fails', false, (m, d) => unit(m, d, 'failed'), /^Not started: the Builder of garden\. The start of its user unit .* failed: Command timed out\. /, 'down', 'tried', noted.vain, 'down'],
    ['start', 'the service directory refuses its unit', false, (m, d) => { unit(m, d, 'activating'); d.revive.startUnit = () => { throw Object.assign(new Error('not started: held'), { refused: true }); }; }, /^Not started: the Builder of garden\. .* was not started: held\. /, null, 'tried', noted.vain, 'down'],
    ['restart', 'goes through', true, null, /^Restarted: the Builder of garden, \S+ It still runs a minute later\.$/, 'running', 'restarted', '', 'up'],
    ['restart', 'of a role that was down', false, null, /^Started: the Builder of garden, \S+ It still runs a minute later\.$/, 'running', 'started', '', 'up'],
    ['restart', 'dies', true, (m) => { m.dies = true; }, LEFT, 'down', 'tried', noted.left, 'down'],
    ['restart', 'of a role that was down, dies', false, (m) => { m.dies = true; }, /^Down: the Builder of garden was not running, and did not start\. It ended within a minute of its start\. /, 'down', 'tried', noted.stayed, 'down'],
    ['restart', 'a fault after the launch, not listed yet', true, (m, d) => unlisted(d, m), /^Not known whether the Builder of garden came up\. /, 'unknown', 'tried', noted.came],
    ['restart', 'the sessions are not read after the stop', true, (m, d) => lost(d, m, () => !m.live.length), /^Not known whether the Builder of garden still runs\. The stop did not end cleanly, so no start was made: the open sessions could not be listed again/, 'unknown', 'tried', noted.still],
    ['restart', 'the sessions are not read once', true, (m, d) => { let n = 0; lost(d, m, () => !m.live.length && ++n === 1); }, /^Down: the Builder of garden was stopped and did not start again\. The stop did not end cleanly, so no start was made: /, 'down', 'tried', noted.left, 'down'],
    ['restart', 'the sessions are not read at the start', true, (m, d) => { let n = 0; lost(d, m, () => !m.live.length && ++n > 2); }, /^Not known whether the Builder of garden still runs\. /, 'unknown', 'tried', noted.still],
    ['restart', 'a wake of it does not stop', true, (m, d) => wake(d, m), LEFT, 'down', 'tried', noted.left, 'down'],
    ['restart', 'a wake of a role that was down does not stop', false, (m, d) => wake(d, m), /^Down: the Builder of garden was not running, and did not start\. /, 'down', 'tried', noted.stayed, 'down'],
    ['restart', 'another start is at work', true, (m) => R.startLock(m.garden.root), /^Not restarted: the Builder of garden\. Another start is under way\. /, 'running', 'tried', noted.vain, 'up'],
    ['restart', 'of a role that was down, something else starts it meanwhile', false, (m, d) => meanwhile(m, d), /^Not restarted: the Builder of garden\. Something else started it meanwhile: session builder@garden in \S+ is open\. /, 'running', 'tried', noted.ran, 'up'],
    ['stop', 'of a role that was down, something else starts it meanwhile', false, (m, d) => meanwhile(m, d), /^Not stopped: the Builder of garden\. Something else started it meanwhile: /, 'running', 'tried', noted.ran, 'up'],
    ['restart', 'does not stop', true, (m) => { m.stuck = true; }, /^Not restarted: the Builder of garden\. It could not be stopped: /, 'running', 'tried', noted.vain, 'up'],
    ['restart', 'its server runs, its session is not listed', false, (m, d) => server(m, d), /^Not restarted: the Builder of garden\. It could not be stopped: its Remote Control server .* still runs\. /, 'running', 'tried', noted.vain],
    ['restart', 'whether it runs is not read', false, (m, d) => { server(m, d); d.revive.alive = () => null; }, /^Not restarted: the Builder of garden\. Whether it runs could not be read\. /, null, 'tried', noted.vain],
    ['restart', 'another start takes the lock after the stop', true, (m, d) => after(d, () => R.startLock(m.garden.root)), /^Down: the Builder of garden was stopped and did not start again\. Another start is under way\. /, 'down', 'tried', noted.left, 'down'],
    ['restart', 'something else starts it after the stop', true, (m, d) => after(d, () => other(m)), /^Stopped, but running again, started by something else: the Builder of garden\. Session builder@garden in \S+ is open\. /, 'running', 'tried', noted.again, 'up'],
    ['restart', 'something else starts it just before the start', true, (m, d) => { let n = 0; const l = d.live; d.live = () => { if (!m.live.length && ++n === 3) other(m); return l(); }; }, /^Stopped, but running again, started by something else: the Builder of garden\. It runs already\. /, 'running', 'tried', noted.again, 'up'],
    ['stop', 'goes through', true, null, /^Stopped: the Builder of garden, \S+ It stays down until /, 'down', 'stopped', '', 'down'],
    ['stop', 'of a role that was down', false, null, /^Down already: the Builder of garden did not run, \S+ It stays down until /, 'down', 'asked', ', which was down already', 'down'],
    ['stop', 'does not stop', true, (m) => { m.stuck = true; }, /^Not stopped: the Builder of garden\. /, 'running', 'tried', noted.vain, 'up'],
    ['stop', 'the sessions are not read after it', true, (m, d) => lost(d, m, () => !m.live.length), /^Not known whether the Builder of garden still runs\. The open sessions could not be listed again/, 'unknown', 'tried', noted.still],
    ['stop', 'a wake of it does not stop', true, (m, d) => wake(d, m), /^Down, but the stop did not end cleanly: the Builder of garden\. Wake of builder \(pid 4321\): still running after the stop\. /, 'down', 'tried', noted.unclean, 'down'],
    ['stop', 'a wake of a role that was down does not stop', false, (m, d) => wake(d, m), /^Not stopped: the Builder of garden\. Wake of builder/, 'down', 'tried', noted.vain, 'down'],
    ['stop', 'a fault after it', true, (m, d) => after(d, () => { throw new Error('EIO'); }), /^Down, but the stop did not end cleanly: the Builder of garden\. The stop broke off: EIO\. /, 'down', 'tried', noted.unclean, 'down'],
    ['stop', 'its server runs, its session is not listed', false, (m, d) => server(m, d), /^Not stopped: the Builder of garden\. Its Remote Control server .* still runs\. /, 'running', 'tried', noted.vain],
    ['stop', 'its unit is still ending', false, (m, d) => unit(m, d, 'deactivating'), /^Not known whether the Builder of garden still runs\. Its unit \S+ is deactivating\. /, 'unknown', 'tried', noted.still],
    ['stop', 'the state of its unit is not read', false, (m, d) => unit(m, d, ' '), /^Not known whether the Builder of garden still runs\. The state of its unit \S+ could not be read\. /, 'unknown', 'tried', noted.still],
    ['stop', 'its unit runs', false, (m, d) => unit(m, d, 'active'), /^Not stopped: the Builder of garden\. Its unit \S+ is active\. /, 'running', 'tried', noted.vain],
    ['stop', 'something else starts it at once', true, (m, d) => after(d, () => other(m)), /^Stopped, but running again, started by something else: /, 'running', 'tried', noted.again, 'up'],
  ];
  for (const [action, name, up, change, re, state, began, ending, really] of cases) {
    const what = `${action}: ${name}`;
    const m = machine();
    if (up) m.up(m.garden.root, 'builder', 9001);
    if (change) { const make = m.jobDeps; let d = null; m.jobDeps = () => { if (!d) { d = make(); change(m, d); } return d; }; }
    m.typed(`Break glass: ${action} the Builder of garden`);
    const r = m.ask(action);
    assert.match(r.out, re, what);
    const row = m.rows().at(-1);
    assert.equal(row.after, state, what);
    const say = { tried: `tried to ${action}`, asked: `asked to ${action}` }[began] || began;
    const at = new RegExp(`^bg-\\w+: ${say} the Builder of garden at \\d\\d:\\d\\d${ending}(?:; open until \\d\\d:\\d\\d)?$`);
    assert.match(m.run(['status']).out, at, what);
    assert.deepEqual([row.type, r.code], began === 'tried' ? ['refused', 1] : ['done', 0], what);
    // what is said to be so is so
    if (really) { assert.equal(m.live.length > 0, really === 'up', what); if (['running', 'down'].includes(state)) assert.equal(state === 'running', really === 'up', what); }
    if (action === 'stop' && began === 'tried') assert.match(r.out, /It is still kept from being started or woken until/, what);
    else assert.doesNotMatch(r.out, /still kept/, what);
  }
});

test('a later try that learned nothing takes back nothing the one before it said', () => {
  const m = having(downed(), (d) => { if (m.blind) d.live = () => null; });
  const said = (re) => assert.match(m.run(['status']).out, re);
  m.dies = true;
  assert.match(m.ask('restart').out, /^Down: the Builder of garden was stopped/);
  said(/left it down: it was stopped/);
  m.blind = true;
  assert.match(m.ask('restart').out, /^Not restarted: .*The open sessions could not be read/);
  said(/left it down: it was stopped/);
  m.blind = false;
  assert.match(m.ask('restart').out, /^Down: the Builder of garden was not running, and did not start\. .* That was the last try on this yes\.$/);
  said(/left it down: it was stopped/);
  // one that learned something does
  const n = having(machine(), (d) => { if (!n.quietly) { d.revive.spawn = () => 9999; d.revive.settle = () => { throw new Error('x'); }; } });
  n.typed(SAY);
  assert.match(n.ask().out, /^Not known whether/);
  n.quietly = true; n.dies = true;
  assert.match(n.ask().out, /^Not started/);
  assert.match(n.run(['status']).out, /, without success; open until/);
});

test('an hour that ended while the job was at work is not promised', () => {
  for (const [action, up, re] of [['stop', true, /^Stopped: .* The hour of this yes is over, so it may be started again\.$/], ['start', true, /^Not started: .* It runs already\. The hour of this yes is over\.$/], ['stop', 'stuck', /^Not stopped: .*did not stop \(pid 9001\)\. The hour of this yes is over\.$/]]) {
    const m = machine();
    m.up(m.garden.root, 'builder', 9001);
    m.stuck = up === 'stuck';
    m.typed(`Break glass: ${action} the Builder of garden`, {}, { ago: 0 });
    m.t += 59 * MIN;
    const chain = require('./lib/chain.js'); const append = chain.appendEntry;
    // the clock of the job moves on once the opening is written
    const d = m.jobDeps(); m.jobDeps = () => d;
    chain.appendEntry = (...a) => { const x = append(...a); d.now = iso(m.t + 2 * MIN); return x; };
    try { assert.match(m.ask(action).out, re); } finally { chain.appendEntry = append; }
  }
});

test('while a try is under way, its first or a later one, status says how it ended is not recorded yet', () => {
  const m = machine();
  let during = null;
  having(m, (d) => { const settle = d.revive.settle; d.revive.settle = (p) => { during = m.run(['status']).out; return settle(p); }; });
  m.typed(SAY);
  m.dies = true;
  for (let i = 0; i < 2; i++) { m.ask(); assert.match(during, /: began to start the Builder of garden at \d\d:\d\d, and how it ended is not recorded yet; open until/); }
  assert.match(m.run(['status']).out, /: tried to start the Builder of garden at \d\d:\d\d, without success; open until/);
});

test('one yes touches one role: the pass after a stop or a start, in either project, starts and wakes nobody else, and the message goes with the next wake', () => {
  const TR = require('./team-revive.js');
  const RO = require('./lib/roster.js');
  // the pass of a project's job: its wakes and its starts, by the code that makes them
  const pass = (m, root, now = m.t) => {
    const woke = []; const started = [];
    const team = BG.teamAt(root);
    const revive = () => TR.revive(root, team, { start: true, cwd: root, env: m.env, home: m.p('home'), now: iso(now), bd: { list: () => [] }, prs: [], live: m.live, alive: () => false, systemdRun: null, settle: () => new Set(), sdFetch: null, procs: m.atJob(), ps: () => '1 init', cwdOf: () => null, spawn: (b, a, o) => { started.push(path.basename(o.cwd)); return 5; } }).lines;
    const { out } = watchdog.main(['run'], { cwd: root, env: m.env, home: m.p('home'), now: iso(now), procs: m.atJob(), live: m.live, bd: { list: () => [], show: () => null }, sweep: () => ({ removed: [], failed: [] }), revive, autoUp: () => [], update: {}, exec: m.exec, hostUnit: false, glass: m.jobDeps(), spawn: (b, a, o) => { woke.push({ role: path.basename(o.cwd), said: a.join(' ') }); return 999999999; } });
    return { woke, started, out };
  };
  for (const action of ['stop', 'start']) {
    for (const project of ['garden', 'acme']) {
      const m = machine();
      const { root } = m[project];
      for (const p of [m.acme, m.garden]) for (const [instance, role_dir] of Object.entries(p.dirs)) RO.registerInstance(p.root, { instance, session_id: `s-${instance}`, host: 'pc', model: 'opus', role_dir, now: iso(m.t - 9 * 60 * MIN) });
      if (action === 'stop') m.up(root, 'builder');
      m.typed(`Break glass: ${action} the Builder of ${project}`);
      assert.equal(m.ask(action, 'builder', root).code, 0);
      const name = `${action} in ${project}`;
      for (const p of [m.acme, m.garden]) for (const later of [0, 6 * MIN]) { const r = pass(m, p.root, m.t + later); assert.deepEqual([r.started, r.woke.filter((w) => w.role !== 'builder')], [[], []], `${name}, the pass of ${path.basename(p.root)}\n${r.out}`); }
      assert.equal(IB.pending(m.acme.root).length, 1, 'the message still waits for the Chief of Staff');
      // something else wakes it: the message goes along, once
      IB.queue(m.acme.root, { to: 'product-manager', from: 'x', message: 'ordinary', at: iso(m.t) });
      const other = pass(m, m.acme.root, m.t + 7 * MIN);
      assert.deepEqual(other.woke.map((w) => w.role), ['product-manager'], name);
      assert.doesNotMatch(other.woke[0].said, /Break glass was used/);
      const WD = require('./lib/watchdog.js');
      const res = { stalls: [{ kind: 'handoff', key: 'handoff:h1', target: 'chief-of-staff', handoff: 'h1', due: true, line: 'x', prompt: 'the other matter.' }], quiet: WD.read(m.acme.root, { now: iso(m.t), bd: { list: () => [], show: () => null } }).quiet };
      const [w] = WD.plan(res, { root: m.acme.root, now: iso(m.t) }).wakes;
      assert.match(w.prompt, /the other matter\.[^]*Break glass was used in /);
      assert.deepEqual([w.handoffs, w.delivers], [['h1'], [{ to: 'chief-of-staff', upTo: 1 }]]);
      const [stall] = WD.plan({ ...res, stalls: [{ kind: 'p0', key: 'p0:a-1', target: 'chief-of-staff', due: true, line: 'x', prompt: 'the stall.' }] }, { root: m.acme.root, now: iso(m.t) }).wakes;
      assert.match(stall.prompt, /the stall\.[^]*Break glass was used in /);
    }
  }
  // an ordinary message to the same role wakes it, carries both, and starts what is missing, as ever
  const m = machine();
  RO.registerInstance(m.acme.root, { instance: 'chief-of-staff', session_id: 's-c', host: 'pc', model: 'opus', role_dir: m.acme.dirs['chief-of-staff'], now: iso(m.t - 9 * 60 * MIN) });
  m.typed(SAY); m.ask();
  IB.queue(m.acme.root, { to: 'chief-of-staff', from: 'x', message: 'ordinary', at: iso(m.t) });
  const r = pass(m, m.acme.root);
  assert.deepEqual(r.woke.map((w) => w.role), ['chief-of-staff']);
  assert.match(r.woke[0].said, /Break glass was used in [^]*ordinary/);
  assert.deepEqual(IB.pending(m.acme.root), []);
  // handed on to the project that answers for a retired Chief of Staff, it stays news
  const n = machine();
  IB.queue(n.garden.root, { to: 'chief-of-staff', from: 'break glass (host job)', message: 'news', quiet: true });
  IB.forwardServed(n.garden.root, BG.teamAt(n.garden.root), { deps: { gitShow: () => JSON.stringify(BG.teamAt(n.garden.root)) } });
  assert.deepEqual([IB.pending(n.acme.root)[0].entries.map((e) => e.quiet), IB.toActOn(IB.pending(n.acme.root)), require('./lib/kick.js').waiting(n.acme.root)], [[true], [], 0]);
  // a role that runs twice: Staffing is told by an ordinary pass, not by the owner's word on that role
  const o = machine();
  o.up(o.garden.root, 'builder'); o.up(o.garden.root, 'builder');
  o.typed(SAY);
  assert.match(o.ask().out, /^Not started: /);
  assert.deepEqual(IB.pending(o.garden.root), []);
  pass(o, o.garden.root);
  assert.equal(IB.pending(o.garden.root).length, 1);
});

test('a damaged record keeps the owner\'s stops that can be read, and only what stands before the damage lifts one', () => {
  const stopped = () => { const m = machine(); m.typed(SAY, {}, { ago: 4 * MIN }); m.ask(); m.typed('Break glass: stop the Builder of garden', {}, { ago: 3 * MIN }); assert.match(m.ask('stop').out, /^Stopped/); m.file2 = BG.ledgerFile({ env: m.env }); return m; };
  const held = (m, instance = 'builder') => BG.stoppedUntil(m.garden.root, instance, m.jobDeps());
  const change = (m, a, b) => { const text = fs.readFileSync(m.file2, 'utf8'); assert.ok(text.includes(a)); m.write(m.file2, text.replace(a, b)); assert.throws(() => BG.openings(m.jobDeps()), /damaged/); };
  // before the stop, a row changed; a row that is no row at all; the stop itself changed
  for (const [a, b] of [['nobody builds', 'somebody'], ['{"type":"open"', '{"type":"op'], ['"stop","role":"builder"', '"stop","role":"product-manager"']]) {
    const m = stopped();
    change(m, a, b);
    assert.match(held(m, b.includes('product-manager') ? 'product-manager' : 'builder'), /stays down until/, b);
    assert.equal(held({ ...m, garden: m.acme }), null);
    m.t += 61 * MIN;
    assert.equal(held(m), null, 'for its hour, as ever');
  }
  // a stop row whose end cannot be read is passed over: the latest that can be read counts
  const e = stopped();
  change(e, 'nobody builds', 'x');
  const until = held(e);
  const last = e.rows().find((r) => r.type === 'open' && r.action === 'stop');
  fs.appendFileSync(e.file2, [{ ...last, ends: undefined }, { ...last, ends: 'soon' }, { ...last, ends: iso(Date.parse(last.ends) - 5 * MIN) }].map((r) => `${JSON.stringify(r)}\n`).join(''));
  assert.ok(until);
  assert.equal(held(e), until);
  // rows with nothing in them, and one with no project, take nothing away
  const n = stopped();
  change(n, 'nobody builds', 'x');
  fs.appendFileSync(n.file2, 'null\n7\n{"type":"open","action":"stop","role":"builder"}\n');
  assert.match(held(n), /stays down/);
  // a later start by the owner lifts it where the record is whole up to there, and not where it cannot be trusted
  for (const [where, lifted] of [['after', true], ['before', false]]) {
    const m = stopped();
    m.typed(SAY, {}, { ago: 2 * MIN });
    assert.match(m.ask().out, /^Started/);
    if (where === 'after') { m.typed('Break glass: stop the Product Manager of garden', {}, { ago: MIN }); m.ask('stop', 'product-manager'); change(m, '"stop","role":"product-manager"', '"stop","role":"tester"'); } else change(m, 'nobody builds', 'x');
    assert.equal(held(m) === null, lifted, where);
  }
  // not readable at all: nothing is known to hold
  const m = stopped();
  fs.rmSync(m.file2); fs.mkdirSync(m.file2);
  assert.equal(held(m), null);
});

// ---- section 6: what may be broken ----
test('it works with the Chief of Staff, the tracker, GitHub, the records and the launcher broken', () => {
  const m = machine();
  for (const x of ['operator', 'watchdog/logs']) m.write(path.join(m.garden.root, '.delivery', x), 'not a folder');
  m.write(path.join(m.garden.root, '.delivery', 'bin', 'delivery'), 'exit 1');
  m.write(path.join(m.garden.root, '.beads'), 'damaged');
  fs.rmSync(path.join(m.garden.root, '.delivery', 'watchdog'), { recursive: true });
  m.write(path.join(m.garden.root, '.delivery', 'team', 'roster.json'), { instances: {} });
  m.typed(SAY);
  works(m, m.ask());
});

test('the project\'s own job is asked first; another one serves; none active is refused with the step, before a box is shown', () => {
  const m = machine();
  const kicks = (p) => require('./lib/kick.js').waiting(p.root);
  m.job(m.garden.root);
  m.serves = m.garden.root;
  m.typed(SAY);
  works(m, m.ask());
  assert.deepEqual([kicks(m.acme), kicks(m.garden)], [0, 1], 'the request starts a run; the message to the Chief of Staff does not');
  const n = machine();
  n.active = 'inactive';
  n.typed('hello');
  n.nothing(n.ask(), /^Not done: no automatic job is active on this machine, and only that job does it\. The Chief of Staff installs one: node \S*watchdog\.js install --apply --project \S*garden\.$/);
  // a machine with no systemd: its job takes it at the next pass, and the request stays
  n.write(path.join(n.acme.root, '.delivery', 'watchdog', 'installed.json'), { kind: 'cron', every_s: 900 });
  n.typed(SAY);
  const r = n.ask();
  assert.equal(r.code, 3);
  assert.match(r.out, /^Handed over\. .*at its next pass/);
  assert.match(BG.serve(n.acme.root, n.jobDeps()).join(), /^Break glass: Started/);
});

test('a job that does not answer: the request is taken back and its log is named; one at work is said to be', () => {
  const m = machine();
  m.typed(SAY);
  m.serves = null;
  const r = m.ask();
  m.nothing(r, /^Not done: the automatic job did not answer, and the request was taken back\. Its log is \S*acme\S*job\.log\.$/);
  assert.deepEqual(fs.readdirSync(path.join(m.acme.root, BG.REQUESTS)), []);
  assert.equal(require('./lib/kick.js').waiting(m.acme.root), 1, 'it was asked to run at once');
  const dir = path.join(m.acme.root, BG.REQUESTS);
  const at = m.run(['start', 'builder', '--project', m.garden.root, '--why', 'x'], { sleep: () => { for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f)); } });
  assert.deepEqual([at.code, /still at it/.test(at.out)], [3, true]);
});

test('the team file unreadable is refused and named; a record that cannot be read, was changed or cannot be written stops it before anything is done', () => {
  const m = machine();
  const file = BG.ledgerFile({ env: m.env });
  m.typed(SAY);
  const team = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  const good = fs.readFileSync(team, 'utf8');
  m.write(team, '{');
  m.nothing(m.ask(), /the file that says who is on the team cannot be read/);
  m.write(team, good);
  fs.mkdirSync(file, { recursive: true });
  m.nothing(m.ask(), /^Not done: the record of break glass cannot be read \(EISDIR/);
  fs.rmdirSync(file); fs.rmdirSync(path.dirname(file));
  // not writable: the folder of the record is a file
  m.write(path.dirname(file), 'x');
  let r = m.ask();
  assert.match(r.out, /^Not done: the record of break glass cannot be read/);
  assert.deepEqual(m.calls, []);
  fs.rmSync(path.dirname(file));
  // changed after it was written
  works(m, m.ask());
  m.live = []; m.calls = [];
  m.typed(SAY, {}, { ago: MIN });
  const text = fs.readFileSync(file, 'utf8');
  m.write(file, text.replace('"builder"', '"tester"'));
  r = m.ask();
  assert.match(r.out, /^Not done: the record of break glass is damaged/);
  assert.deepEqual(m.calls, []);
  // a last line cut short by a crash is mended, not refused
  m.write(file, `${text}{"type":"ope`);
  works(m, m.ask());
  assert.equal(m.rows().filter((x) => x.type === 'open').length, 2);
});

test('the record is written before anything is changed, or nothing is', () => {
  const m = machine();
  m.typed(SAY);
  const chain = require('./lib/chain.js');
  const real = chain.appendEntry;
  chain.appendEntry = () => { throw new Error('ENOSPC: no space left on device'); };
  try { assert.match(m.ask().out, /^Not done: the record of break glass could not be written, and without it nothing is done \(ENOSPC/); } finally { chain.appendEntry = real; }
  assert.deepEqual(m.calls, []);
  works(m, m.ask());
});

test('two requests at once on one yes: one goes on. A job that died in the middle does not lose the yes, and the try counts', () => {
  const m = machine();
  m.typed(SAY);
  const spawn = m.jobDeps().revive.spawn;
  let inner = null;
  const deps = m.jobDeps();
  m.jobDeps = () => ({ ...deps, alive: () => true, revive: { ...deps.revive, spawn: (...a) => { if (!inner) { inner = 'asked'; inner = m.request(); } return spawn(...a); } } });
  works(m, m.ask());
  assert.match(inner, /^Break glass: Not done: the same request is being done now\.$/);
  // the job is killed after the opening
  const n = machine();
  n.typed(SAY);
  const d = n.jobDeps();
  const chain = require('./lib/chain.js');
  const real = chain.appendEntry;
  chain.appendEntry = (...a) => { real(...a); throw new Error('killed'); };
  try { n.request(); } finally { chain.appendEntry = real; }
  assert.deepEqual([n.rows().map((r) => r.type), n.calls], [['open'], []]);
  assert.match(n.run(['status']).out, /: began to start the Builder of garden at \d\d:\d\d, and how it ended is not recorded yet; open until \d\d:\d\d$/);
  n.jobDeps = () => ({ ...d, alive: () => false });
  works(n, n.ask());
  assert.deepEqual(n.rows().map((r) => r.type), ['open', 'try', 'done']);
  assert.equal(n.rows()[1].try, 2);
});

test('close ends an opening before its hour; an unknown one is said', () => {
  const m = machine();
  m.typed(SAY);
  m.dies = true;
  m.ask();
  assert.equal(m.run(['close', 'bg-none']).out, 'There is no opening bg-none.');
  const { id } = m.rows()[0];
  assert.equal(m.run(['close', id]).out, `Closed: ${id}.`);
  assert.doesNotMatch(m.run(['status']).out, /open until/);
  m.dies = false;
  assert.match(m.ask().out, /the owner's words were used already/);
  assert.equal(m.starts, 1);
});

test('a fault while it is served never stops the pass of the job; an answer nobody fetched goes after a day', () => {
  const m = machine();
  const run = (glass) => watchdog.main(['run'], { cwd: m.acme.root, env: m.env, home: m.p('home'), now: iso(m.t), procs: m.atJob(), live: [], bd: { list: () => [] }, sweep: () => ({ removed: [], failed: [] }), revive: () => [], autoUp: () => [], exec: m.exec, hostUnit: false, spawn: () => null, glass }).out;
  const dir = path.join(m.acme.root, BG.REQUESTS);
  m.write(path.join(dir, '1-ab.json'), { action: 'start', role: 'builder', project: m.garden.root, pid: SESSION, why: 'x' });
  m.write(path.join(dir, '0-aa.answer'), '{}'); m.write(path.join(dir, '0-bb.answer'), '{}');
  const old = Date.now() / 1000 - 25 * 3600;
  fs.utimesSync(path.join(dir, '0-aa.answer'), old, old);
  const out = run({ ...m.jobDeps(), procs: { read: () => { throw new Error('broken'); } } });
  assert.match(out, /Break glass: Not done: broken\./);
  const serve = BG.serve;
  BG.serve = () => { throw new Error('worse'); };
  try { assert.match(run({}), /Break glass: not served \(worse\)[^]*(?:Nothing to wake\.|No stall)/); } finally { BG.serve = serve; }
  assert.match(out, /Nothing to wake\.|No stall/);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /^0/.test(f)), ['0-bb.answer']);
  assert.match(fs.readFileSync(path.join(dir, '1-ab.answer'), 'utf8'), /Not done: broken/, 'the one that waits is told');
  // a dry run serves nothing
  m.write(path.join(dir, '1-ab.json'), '{}');
  watchdog.main(['run', '--dry-run'], { cwd: m.acme.root, env: m.env, home: m.p('home'), now: iso(m.t), procs: m.atJob(), live: [], bd: { list: () => [] }, exec: m.exec, hostUnit: false, glass: m.jobDeps() });
  assert.ok(fs.existsSync(path.join(dir, '1-ab.json')));
});

test('the next briefing says what was opened since the last, for the teams its Chief of Staff answers for', () => {
  const m = machine();
  m.typed(SAY); m.ask();
  const d = { env: m.env };
  assert.match(BG.toldSince(m.garden.root, m.t - MIN, d).join(), /^started the Builder of garden at/);
  assert.equal(BG.toldSince(m.acme.root, m.t - MIN, d).length, 1, 'the one that serves it');
  assert.equal(BG.toldSince(m.acme.root, m.t + 1, d).length, 0, 'told already');
  assert.equal(BG.toldSince(m.p('plain'), 0, d).length, 0);
});
