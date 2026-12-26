// The owner's words about the whole machine (lib/go-back.js): go back to a version that worked, and install the newest.
// The machine, the marketplace and the installs are those of go-back.test.js, the session and its words those of
// break-glass.test.js, and the job is the watchdog's whole pass.
require('./testing/role-env.js').clearRoleEnv();
require('./testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { machine: held, git, put, json } = require('./testing/go-back-machine.js');
const { ownerSession, SESSION } = require('./testing/owner-session.js');
const VT = require('./lib/version-target.js');
const TV = require('./lib/team-versions.js');
const BG = require('./lib/break-glass.js');
const GB = require('./lib/go-back.js');
const L = require('./lib/launcher.js');
const CLI = require('./break-glass.js');
const watchdog = require('./watchdog.js');

const MIN = 60e3;
const HOUR = 60 * MIN;
const iso = (t) => new Date(t).toISOString();
const BACK = 'Break glass: go back to 0.99.1';
const NEWEST = 'Break glass: install the newest version';

// a machine on 0.99.2 where 0.99.1 ran for `hours`; acme has the active job
function machine({ hours = 6 } = {}) {
  const s = held();
  const m = { s, p: (first, ...x) => (first === 'claude-config' ? path.join(s.config, ...x) : path.join(s.base, first, ...x)), write: put, env: s.env };
  fs.mkdirSync(m.p('plain'), { recursive: true });
  ownerSession(m);
  if (hours) {
    assert.equal(s.back(), null);
    assert.equal(s.upgrade().code, 0);
    const snap = { released: '0.99.1', products: [{ folders: [{ installed: '0.99.1' }] }] };
    for (let n = 0; n <= hours; n++) VT.passed(s.config, { snap, failed: false, at: iso(m.t - 48 * HOUR + n * HOUR) });
    VT.endTarget();
    assert.equal(s.upgrade().code, 0);
  }
  fs.rmSync(s.ledger, { force: true });
  assert.deepEqual(s.on(), s.all('0.99.2'));
  put(m.p('unit'), 'x');
  put(path.join(s.roots.acme, '.delivery', 'watchdog', 'installed.json'), { kind: 'systemd', file: m.p('unit'), every_s: 900 });
  const exec = (cmd, args) => (args.includes('show') ? 'LoadState=loaded\nActiveState=active\n' : 'inactive');
  const claude = path.join(s.base, 'bin', 'claude');
  m.live = [];
  m.jobDeps = () => ({ env: s.env, home: s.base, now: iso(m.t), procs: m.atJob(), startOf: () => '77', exec, sleep: () => {}, live: m.live, ...m.over });
  m.pass = (root = s.roots.acme) => watchdog.main(['run'], { cwd: root, env: s.env, home: s.base, now: iso(m.t), procs: m.atJob(), live: m.live, bd: { list: () => [] }, sweep: () => ({ removed: [], failed: [] }), revive: () => [], exec, hostUnit: false, spawn: () => null, glass: m.jobDeps(),
    upgradeDeps: { live: m.live, paused: false, gh: () => { throw new Error('offline'); }, refresh: () => require('./plugin-local.js').refreshMarketplace({ env: s.env, bin: claude }), upgradeDeps: { identity: { kind: 'none' }, live: m.live, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: claude } } }).out;
  m.passes = [];
  m.run = (argv, over = {}) => { let done = false; return CLI.main(argv, { cwd: m.p('plain'), env: s.env, home: s.base, now: iso(m.t), procs: m.atSession(), startOf: () => '77', exec, waitMs: 1500, sleep: () => { if (!done && !m.idle) { done = true; m.passes.push(m.pass()); } }, ...over }); };
  m.back = (...v) => m.run(['go-back', ...v, '--why', 'the newest one is wrong']);
  m.newest = () => m.run(['newest', '--why', 'it is put right']);
  m.box = (r) => { assert.equal(r.code, 3, r.out); return /^Question: (.*)$/m.exec(r.out)[1]; };
  m.rows = () => { try { return fs.readFileSync(s.ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (err) { return []; } };
  m.nothing = (r, re, on = '0.99.2') => { assert.notEqual(r.code, 0); assert.match(r.out, re); assert.deepEqual(s.on(), s.all(on)); };
  // later in the same conversation
  m.later = (min) => { m.t += min * MIN; };
  return m;
}
// a new version on main; pr: the pull request its subject names
function publish(m, version, { pr } = {}) {
  const { src } = m.s;
  put(path.join(src, 'plugins', 'delivery', '.claude-plugin', 'plugin.json'), { name: 'delivery', version });
  put(path.join(src, '.claude-plugin', 'marketplace.json'), { name: 'ai-augmentation-systems', plugins: [{ name: 'delivery', version, source: './plugins/delivery' }] });
  git(src, 'commit', '-qam', `delivery ${version}${pr ? ` (#${pr})` : ''}`);
  const sha = git(src, 'rev-parse', 'HEAD');
  if (pr) {
    const f = path.join(m.s.roots.garden, '.delivery', 'team', 'team.json');
    put(f, { ...json(f), product_github: 'example/market' });
    require('./lib/reviews.js').append(m.s.roots.garden, pr, { type: 'merged', repo: 'example/market', head: 'abc', merged_at: iso(m.t), merge_commit: sha, beads: [], gated: true, by: 'delivery-lead', at: iso(m.t) }, 'delivery-lead');
  }
  return sha;
}
// the marketplace is shared by the machines of this file, so each test leaves it as it was
const restore = (m) => git(m.s.src, 'reset', '-q', '--hard', m.s.now);

test('one tap takes the whole machine back and holds it, the next one ends that and installs the newest; the box, the record, the answers', () => {
  const m = machine();
  m.typed('please go back to the one from this morning');
  const r = m.back();
  m.nothing(r, /^Nothing was done: the owner's latest message in this chat is not these words\.\nShow the owner this question box, alone and word for word/);
  const q = m.box(r);
  assert.match(q, /^Break glass: go back to the delivery plugin of \d+ \w+, \d\d:\d\d \(0\.99\.1\)\? It ran here for 6 hours without a failure\. All 2 projects go back and stay there until you say "install the newest"\. Open sessions restart when idle\. The session's reason: the newest one is wrong$/);
  assert.ok(BG.isBox(q));
  assert.match(r.out, /\nOr the owner types, .*:\nBreak glass: go back to 0\.99\.1$/);
  assert.deepEqual([m.rows(), m.passes], [[], []]);
  m.tap(q, { ago: MIN });
  const done = m.back();
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /^Going back to 0\.99\.1 began, \d\d:\d\d\.\nDone: 0\.99\.1 on 4 of 4 folders\. It is held until you say: install the newest\.$/);
  assert.deepEqual(m.s.on(), m.s.all('0.99.1'));
  const [open, end, ...more] = m.rows();
  assert.deepEqual([open.type, open.action, open.target, open.by, open.why, more], ['open', 'go-back', { commit: m.s.old, version: '0.99.1' }, 'box', 'the newest one is wrong', []]);
  assert.deepEqual([end.type, end.id], ['done', open.id]);
  assert.equal(json(m.s.file).opening, open.id);
  assert.match(m.run(['status']).out, /^Held on 0\.99\.1 since \d+ \w+, on your word; the newest is 0\.99\.2\.\nbg-[0-9a-f]{8}: went back to version 0\.99\.1 at \d\d:\d\d$/);
  // it stays, an hour after the yes too, and nobody but the owner ends it
  m.later(90);
  m.pass(); m.pass(m.s.roots.garden);
  assert.deepEqual(m.s.on(), m.s.all('0.99.1'));
  assert.equal(m.rows().length, 2, 'the end is recorded once');
  assert.match(m.run(['close', open.id]).out, /^Not closed: only the owner ends it/);
  // the newest is not on record as reviewed here: the box says so, and the sentence is not enough
  m.typed(NEWEST, {}, { ago: MIN });
  const n = m.newest();
  m.nothing(n, /^Nothing was done: the newest version is not on record as reviewed, and then the owner answers the box\./, '0.99.1');
  assert.match(m.box(n), /^Break glass: install the newest delivery plugin \(0\.99\.2\) now\? This ends the hold on 0\.99\.1\. Whether its last change was reviewed is not known here\. The session's reason: it is put right$/);
  assert.doesNotMatch(n.out, /Or the owner types/);
  m.tap(m.box(n), { ago: 0 });
  const up = m.newest();
  assert.equal(up.code, 0, up.out);
  assert.match(up.out, /^Installing 0\.99\.2 began, \d\d:\d\d\.\nDone: 0\.99\.2 on 4 of 4 folders\.$/);
  assert.deepEqual(m.s.on(), m.s.all('0.99.2'));
  assert.ok(!fs.existsSync(m.s.file));
  assert.deepEqual(m.rows().slice(2).map((x) => [x.type, x.action]), [['open', 'newest'], ['close', undefined], ['done', undefined]]);
  assert.match(m.newest().out, /^Not done: it runs the newest already \(0\.99\.2\)\.$/);
});

test('the typed sentence does it too; the newest one only when its last change is on record as reviewed', () => {
  const m = machine();
  try {
    for (const t of ['Break glass: go back to 0.99.2', 'Do not break glass: go back to 0.99.1', `${BACK}?`, 'Break glass: go back', 'Break glass: go back to 0.99.10']) { m.typed(t); m.nothing(m.back(), /is not these words/); }
    m.typed('Yes, break the glass, go back to version 0.99.1 now', {}, { ago: MIN });
    assert.equal(m.back().code, 0);
    m.later(5);
    publish(m, '0.99.3', { pr: 7 });
    m.typed('hello');
    assert.match(m.box(m.newest()), /\(0\.99\.3\) now\? This ends the hold on 0\.99\.1\. Its last change was reviewed\. /);
    // a change nobody reviewed came in since
    publish(m, '0.99.4');
    m.typed(NEWEST, {}, { ago: MIN });
    const r = m.newest();
    m.nothing(r, /not on record as reviewed/, '0.99.1');
    assert.match(m.box(r), /\(0\.99\.4\) now\? This ends the hold on 0\.99\.1\. It is not on record as reviewed\. /);
    publish(m, '0.99.5', { pr: 8 });
    const up = m.newest();
    assert.equal(up.code, 0, up.out);
    assert.deepEqual(m.s.on(), m.s.all('0.99.5'));
  } finally { restore(m); }
});

test('the yes names the version gone to: a newer newest asks again, a present version that changed does not', () => {
  const m = machine();
  try {
    m.typed('go');
    const q = m.box(m.back());
    m.tap(q, { ago: MIN });
    publish(m, '0.99.3');
    assert.equal(m.s.upgrade().code, 0);
    assert.deepEqual(m.s.on(), m.s.all('0.99.3'));
    assert.equal(m.back().code, 0);
    assert.deepEqual(m.s.on(), m.s.all('0.99.1'));
    m.later(5);
    m.typed('hello');
    m.tap(m.box(m.newest()), { ago: MIN });
    publish(m, '0.99.4');
    const r = m.newest();
    m.nothing(r, /is not these words/, '0.99.1');
    assert.match(m.box(r), /\(0\.99\.4\)/);
    assert.equal(json(m.s.file).version, '0.99.1');
  } finally { restore(m); }
});

test('no box where there is nothing to go back to, and no version that is not kept or has not worked, also when that changes before the job runs', () => {
  const none = machine({ hours: 0 });
  none.typed(BACK);
  none.nothing(none.back(), /^Not done: no earlier version has run here for an hour without a failure, so there is none to go back to\. It runs 0\.99\.2\.$/);
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  m.nothing(m.back('0.99.0'), /^Not done: 0\.99\.0 is not kept here as an earlier version that worked\. Kept: 0\.99\.1\.$/);
  // gone between the command and the job
  const good = path.join(path.dirname(m.s.file), 'good.json');
  const text = fs.readFileSync(good, 'utf8');
  const copies = good.replace(/json$/, 'git');
  fs.cpSync(copies, `${copies}.was`, { recursive: true });
  m.nothing(m.run(['go-back', '--why', 'x'], { sleep: () => { if (m.passes.length) return; put(good, { list: [] }); m.passes.push(m.pass()); } }), /^Not done: no earlier version has run here for an hour/);
  assert.deepEqual(m.rows(), []);
  // the pass dropped the copy as well
  fs.rmSync(copies, { recursive: true });
  fs.renameSync(`${copies}.was`, copies);
  put(good, text);
  assert.equal(m.back().code, 0);
  m.later(2);
  m.nothing(m.back(), /^Not done: it already runs the oldest version kept here that worked \(0\.99\.1\)\.$/, '0.99.1');
  for (const a of [['go-back'], ['go-back', '0.99.1', 'x', '--why', 'y'], ['newest', 'x', '--why', 'y'], ['newest', '--project', 'x', '--why', 'y']]) assert.equal(m.run(a).code, 2, a.join(' '));
});

test('words older than what was last done to the machine never begin or end a hold; each yes is used once', () => {
  const m = machine();
  // two chats: the older words wait in this one while the other acts
  m.typed(BACK, {}, { ago: 5 * MIN });
  BG.append(m.jobDeps(), { type: 'open', id: 'bg-9', action: 'newest', at: iso(m.t - 3 * MIN), target: { version: '0.99.2', commit: m.s.now }, words_key: 'other' });
  m.nothing(m.back(), /the owner's words are older than what was last done on this machine/);
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  // the hold is on, and an older word would end it
  const file = fs.readFileSync(m.s.file, 'utf8');
  put(m.s.ledger, `${fs.readFileSync(m.s.ledger, 'utf8').split('\n')[0]}\n{"x":1}\n{"y":2}\n`);
  m.typed('hello');
  const q = m.box(m.newest());
  m.tap(q, { ago: 2 * MIN });
  m.nothing(m.newest(), /older than what was last done/, '0.99.1');
  assert.equal(fs.readFileSync(m.s.file, 'utf8'), file);
  // used once: after both, the first yes is no yes
  m.later(1);
  m.tap(q, { ago: 0 });
  assert.equal(m.newest().code, 0);
  m.later(1);
  m.nothing(m.newest(), /it runs the newest already/);
});

test('the job alone decides: a request with no words, a stranger\'s process or a form of its own does nothing', () => {
  const m = machine();
  m.typed('hello');
  const ask = (over) => { put(path.join(m.s.roots.acme, BG.REQUESTS, '1-ab.json'), { kind: 'machine', action: 'go-back', pid: SESSION, why: 'x', ...over }); return BG.serve(m.s.roots.acme, m.jobDeps()).join('\n'); };
  assert.match(ask(), /^Break glass: Not done: the automatic job looked again, and the owner's latest message in this chat is not these words\.$/);
  assert.match(ask({ pid: 4242 }), /the session that asked is no longer open/);
  for (const over of [{ action: 'start' }, { action: 'toString' }, { version: '../x' }, { version: 7 }, { action: 'newest', version: '0.99.1' }, { why: undefined }]) assert.match(ask(over), /the request is not complete/, JSON.stringify(over));
  assert.deepEqual([m.rows(), fs.existsSync(m.s.file)], [[], false]);
});

test('a target whose opening carries no words of the owner is no hold', () => {
  const m = machine();
  const target = { version: '0.99.1', commit: m.s.old };
  put(m.s.file, { ...target, opening: 'bg-7', since: iso(m.t) });
  BG.append(m.jobDeps(), { type: 'open', id: 'bg-7', action: 'go-back', at: iso(m.t), target });
  assert.match(String(VT.readTarget().ignored), /no opening of break glass on record names it/);
  m.pass();
  assert.deepEqual(m.s.on(), m.s.all('0.99.2'));
});

test('from one hold to an earlier one: at no moment is the machine without a hold, and a target that cannot be set leaves the one before', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  const first = m.rows()[0].id;
  const was = fs.readFileSync(m.s.file, 'utf8');
  // an earlier one still, kept as one that worked
  const good = path.join(path.dirname(m.s.file), 'good.json');
  const older = (() => { put(path.join(m.s.src, 'plugins', 'delivery', '.claude-plugin', 'plugin.json'), { name: 'delivery', version: '0.99.0' }); git(m.s.src, 'commit', '-qam', 'older'); const c = git(m.s.src, 'rev-parse', 'HEAD'); git(path.join(path.dirname(good), 'good.git'), 'fetch', '-q', m.s.src, `+${c}:refs/good/${c}`); restore(m); return c; })();
  put(good, { ...json(good), list: [...json(good).list, { version: '0.99.0', commit: older, src: 'plugins/delivery', ran: 2 * HOUR }] });
  m.later(5);
  m.typed('Break glass: go back to 0.99.0', {}, { ago: MIN });
  // each write of the job, and what holds the machine right after it
  const seen = [];
  const watch = (name) => { const real = fs[name]; fs[name] = (...a) => { const r = real(...a); if (/target\.json$|ledger\.ndjson$/.test(String(a[name === 'renameSync' ? 1 : 0]))) seen.push((VT.readTarget() || {}).version || null); return r; }; return () => { fs[name] = real; }; };
  const undo = ['renameSync', 'appendFileSync', 'rmSync'].map(watch);
  let r;
  // the file is written and cannot be read back
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => { rename(a, b); if (/target\.json$/.test(b) && JSON.parse(fs.readFileSync(b, 'utf8')).version === '0.99.0') fs.writeFileSync(b, '{}'); };
  try { r = m.back(); } finally { fs.renameSync = rename; }
  assert.match(r.out, /^Not done: nothing is installed, because .* is not whole .*The version stays as it was\.$/);
  assert.equal(fs.readFileSync(m.s.file, 'utf8'), was);
  assert.equal(VT.readTarget().opening, first);
  seen.length = 0;
  try { r = m.back(); } finally { undo.reverse().forEach((f) => f()); }
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...new Set(seen)], ['0.99.1', '0.99.0'], 'one hold, then the other, and never none');
  assert.deepEqual(m.s.on(), m.s.all('0.99.0'));
  assert.equal(m.rows().filter((x) => x.type === 'close').map((x) => x.id).join(), first);
});

test('a job that ended after its opening and before the file: nothing was changed, and the same yes does it at the next request', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  const real = VT.setTarget;
  VT.setTarget = () => { throw new Error('the machine went down'); };
  let r;
  try { r = m.back(); } finally { VT.setTarget = real; }
  m.nothing(r, /The machine went down|the machine went down/);
  assert.equal(VT.readTarget(), null);
  assert.equal(m.back().code, 0);
  assert.deepEqual(m.rows().map((x) => x.type), ['open', 'refused', 'try', 'done']);
  assert.equal(new Set(m.rows().map((x) => x.id)).size, 1);
});

test('an update under way: the job waits, then says so, and the yes is still good', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  const lock = require('./lib/auto-upgrade.js').take(m.s.env, m.s.base, { now: iso(m.t) });
  assert.match(m.back().out, /^Not done: an update is under way\. The yes was not used: ask again in some minutes\.$/);
  assert.deepEqual(m.rows(), []);
  lock.release();
  assert.equal(m.back().code, 0);
});

test('one folder that fails: said with its reason, tried at every pass, and the end told once it is level', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  put(path.join(m.s.config, 'fail.json'), [m.s.dirs['garden/product-manager']]);
  const r = m.back();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\nNot done: 3 of 4 folders\. The Product Manager's of garden failed \(.+\); it starts nothing, and every pass tries again\.$/);
  const st = m.run(['status']);
  assert.equal(st.code, 3);
  assert.match(st.out, /began to go back to version 0\.99\.1 at \d\d:\d\d, and it is not done everywhere yet$/);
  // asked again on the same yes: no second opening and no further try is used
  const again = m.back();
  assert.equal(again.code, 1);
  assert.match(again.out, /^Going back to 0\.99\.1 began, /);
  fs.rmSync(path.join(m.s.config, 'fail.json'));
  m.later(15);
  assert.match(m.pass(m.s.roots.garden), /Break glass: Done: 0\.99\.1 on 4 of 4 folders\./);
  assert.deepEqual(m.rows().map((x) => x.type), ['open', 'refused', 'done']);
  assert.equal(m.run(['status']).code, 0);
  // the same on the way up
  m.typed('hello');
  m.tap(m.box(m.newest()), { ago: 0 });
  put(path.join(m.s.config, 'fail.json'), [m.s.dirs['garden/product-manager']]);
  for (let n = 0; n < 2; n++) { const up = m.newest(); assert.equal(up.code, 1, up.out); assert.match(up.out, /^Installing 0\.99\.2 began, .*\nNot done: 3 of 4 folders\./); }
  assert.deepEqual(m.rows().slice(3).map((x) => x.type), ['open', 'close', 'refused']);
});

test('open sessions: how many still run the version before, and which wait', () => {
  const m = machine();
  m.live = ['acme/chief-of-staff', 'acme/product-manager', 'garden/product-manager'].map((k, i) => ({ pid: 9000 + i, sessionId: `x${i}`, cwd: m.s.dirs[k], status: i === 2 ? 'busy' : 'idle', name: k }));
  m.over = { loadedOf: () => '0.99.2' };
  m.typed(BACK, {}, { ago: MIN });
  assert.match(m.back().out, /\nDone: 0\.99\.1 on 4 of 4 folders\. 3 sessions still run 0\.99\.2: 2 restart when idle, 1 is at work\. It is held until you say: install the newest\.$/);
});

test('a damaged record: the hold stands, the owner\'s yes still ends it, the damaged file is kept, and a stop still in force goes along', () => {
  for (const which of ['newest', 'back']) {
    const m = machine();
    const stop = (project, role, ends) => BG.append(m.jobDeps(), { type: 'open', id: `bg-${role}-${ends}`, action: 'stop', role, project, at: iso(m.t - 20 * MIN), ends: iso(m.t + ends * MIN) });
    if (which === 'newest') { m.typed(BACK, {}, { ago: MIN }); assert.equal(m.back().code, 0); m.later(3); }
    stop(m.s.roots.garden, 'product-manager', 30);
    stop(m.s.roots.acme, 'product-manager', -5);
    const lines = fs.readFileSync(m.s.ledger, 'utf8').trim().split('\n');
    lines.splice(lines.length - 2, 0, '{"not": "a row"}');
    put(m.s.ledger, `${lines.join('\n')}\n`);
    const before = fs.readFileSync(m.s.ledger, 'utf8');
    assert.match(BG.stoppedUntil(m.s.roots.garden, 'product-manager', m.jobDeps()), /the owner stopped it/);
    if (which === 'newest') { m.typed('hello'); m.tap(m.box(m.newest()), { ago: 0 }); } else m.typed(BACK, {}, { ago: MIN });
    const r = which === 'newest' ? m.newest() : m.back();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, / began, \d\d:\d\d\. The record of break glass was damaged: a new one is begun, and the old one is kept beside it\.\nDone: /);
    assert.deepEqual(m.s.on(), m.s.all(which === 'newest' ? '0.99.2' : '0.99.1'));
    assert.equal(BG.record(m.jobDeps()).damaged, null);
    assert.match(BG.stoppedUntil(m.s.roots.garden, 'product-manager', m.jobDeps()), /the owner stopped it/);
    assert.equal(m.rows().filter((x) => x.action === 'stop').length, 1);
    const kept = fs.readdirSync(path.dirname(m.s.ledger)).filter((f) => /\.damaged-/.test(f));
    assert.equal(fs.readFileSync(path.join(path.dirname(m.s.ledger), kept.join()), 'utf8'), before);
    assert.deepEqual(fs.readdirSync(path.dirname(m.s.ledger)).filter((f) => /\.new-|\.tmp$/.test(f)), []);
  }
});

test('a damaged record and a target that cannot be set: both are as they were, and nothing is installed', () => {
  const m = machine();
  put(m.s.ledger, '{"not": "a row"}\n{"nor": "this"}\n');
  m.typed(BACK, {}, { ago: MIN });
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => { rename(a, b); if (/target\.json$/.test(b)) fs.writeFileSync(b, '{}'); };
  try { m.nothing(m.back(), /The version stays as it was/); } finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), '{"not": "a row"}\n{"nor": "this"}\n');
  assert.ok(!fs.existsSync(m.s.file));
});

test('a file of the plugin somebody changed: the same box says it is written anew, and the old text is kept beside it', () => {
  const m = machine();
  const job = path.join(m.s.roots.garden, '.delivery', 'watchdog', 'job.js');
  const gate = path.join(m.s.roots.acme, '.delivery', 'bin', 'role-gate.js');
  const launcher = path.join(m.s.roots.garden, L.LAUNCHER_REL);
  for (const f of [job, gate, launcher]) put(f, '// mine\n');
  m.typed('go');
  const q = m.box(m.back());
  assert.match(q, /restart when idle\. 3 files of the plugin in these projects were changed and are written anew; the old text is kept beside it\. The session's reason: /);
  for (const f of [job, gate, launcher]) assert.equal(fs.readFileSync(f, 'utf8'), '// mine\n', 'not before the yes');
  m.tap(q, { ago: MIN });
  assert.equal(m.back().code, 0);
  for (const f of [job, gate, launcher]) {
    assert.match(fs.readFileSync(f, 'utf8'), /function readTarget\(/);
    const kept = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith(`${path.basename(f)}.old-`));
    assert.equal(fs.readFileSync(path.join(path.dirname(f), kept.join()), 'utf8'), '// mine\n');
  }
  for (const r of Object.values(m.s.roots)) assert.deepEqual(L.oldTexts(r), []);
});

test('no network: a kept version is gone back to all the same; the newest cannot be read, and the hold stays', () => {
  const m = machine();
  fs.renameSync(m.s.src, `${m.s.src}.off`);
  try {
    m.typed(BACK, {}, { ago: MIN });
    assert.equal(m.back().code, 0);
    m.later(5);
    m.typed(NEWEST, {}, { ago: MIN });
    m.nothing(m.newest(), /^Not done: the newest version could not be fetched\. The machine stays on 0\.99\.1\. /, '0.99.1');
    assert.equal(VT.readTarget().version, '0.99.1');
  } finally { fs.renameSync(`${m.s.src}.off`, m.s.src); }
});

test('a request that comes while a pass runs is done by that same run, with its installs', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  let n = 0;
  const pass = m.pass;
  // the request lands after the first look at the folder
  const real = BG.serve;
  BG.serve = (...a) => { const r = real(...a); if (!n++) { put(path.join(m.s.roots.acme, BG.REQUESTS, '1-ab.json'), { kind: 'machine', action: 'go-back', pid: SESSION, why: 'x' }); require('./lib/kick.js').kick(m.s.roots.acme, 'break glass'); } return r; };
  try { assert.match(pass(), /Going back to 0\.99\.1 began[^]*Done: 0\.99\.1 on 4 of 4 folders/); } finally { BG.serve = real; }
  assert.equal(n, 2);
});

test('the lowest version: while there is none, nothing is asked, and the newest can still be installed', () => {
  const text = `const GB = require(${JSON.stringify(path.join(__dirname, 'lib', 'go-back.js'))}); const BG = require(${JSON.stringify(path.join(__dirname, 'lib', 'break-glass.js'))}); BG.sessionAt = () => ({ pid: 1 });
    console.log(JSON.stringify(GB.judge({ action: 'go-back', pid: 1, why: 'x' }, {})));`;
  if (!/^const FLOOR = null;$/m.test(fs.readFileSync(path.join(__dirname, 'lib', 'version-target.js'), 'utf8'))) return;
  const r = require('child_process').spawnSync(process.execPath, ['-e', text], { env: machine({ hours: 0 }).env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), { refused: 'no version of the plugin can be gone back to yet' }, r.stderr);
});

test('a role\'s request and one about the machine do not take each other\'s words, and what lists the openings knows both', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  assert.deepEqual(BG.toldSince(m.s.roots.garden, 0, m.jobDeps()), []);
  assert.match(BG.toldSince(m.s.roots.acme, 0, m.jobDeps()).join(), /^went back to version 0\.99\.1 at \d\d:\d\d$/);
  assert.equal(BG.stoppedUntil(m.s.roots.acme, 'chief-of-staff', m.jobDeps()), null);
  const { words_key } = m.rows()[0];
  const j = { root: m.s.roots.acme, instance: 'chief-of-staff', team: {}, session: {}, proof: { words_key, said_at: iso(m.t) } };
  assert.match(BG.open(j, { action: 'start', why: 'x' }, m.jobDeps()).refused, /used already/);
  assert.ok(TV.validVersion(GB.holdOf(m.jobDeps()).version));
});

// ---- what the owner hears ----
const inbox = (m, name) => { try { return fs.readFileSync(path.join(m.s.roots[name], '.delivery', 'watchdog', 'inbox', 'chief-of-staff.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => /break glass/.test(x.from)); } catch (err) { return []; } };

test('each begin and end is told to the owner once, by one Chief of Staff of the machine, whoever asked for it', () => {
  const m = machine();
  m.live = [{ pid: 9000, sessionId: 'x', cwd: m.s.dirs['acme/chief-of-staff'], status: 'idle', name: 'x' }];
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  m.pass(m.s.roots.garden); m.pass();
  assert.deepEqual([inbox(m, 'acme').length, inbox(m, 'garden').length], [1, 0]);
  const [x] = inbox(m, 'acme');
  assert.ok(!x.quiet, 'an open role is woken');
  assert.match(x.message, /^Tell the owner now, in one line: Going back to 0\.99\.1 began, \d\d:\d\d\. Done: 0\.99\.1 on 4 of 4 folders\. It is held until you say: install the newest\. It was asked for in .+, on the owner's words "Break glass: go back to 0\.99\.1"\. If the owner says they did not ask for it, tell the host manager\.$/);
  m.live = [];
  m.later(90);
  m.pass();
  m.typed('hello');
  m.tap(m.box(m.newest()), { ago: 0 });
  assert.equal(m.newest().code, 0);
  m.pass(m.s.roots.garden);
  assert.deepEqual(inbox(m, 'acme').slice(1).map((y) => y.summary), ['the version of the plugin on this machine: newest']);
  assert.equal(inbox(m, 'acme')[1].quiet, true, 'nobody is started for it');
  assert.match(inbox(m, 'acme')[1].message, /Installing 0\.99\.2 began, .* Done: 0\.99\.2 on 4 of 4 folders\./);
});

test('while held: one line in status, in one briefing and first in look.js, with the newest version once it is known', () => {
  const m = machine();
  try {
    assert.equal(GB.heldLine(m.jobDeps()), null);
    m.typed(BACK, {}, { ago: MIN });
    assert.equal(m.back().code, 0);
    publish(m, '0.99.3');
    m.later(90);
    m.pass();
    assert.deepEqual(m.s.on(), m.s.all('0.99.1'));
    const line = /^Held on 0\.99\.1 since \d+ \w+, on your word; the newest is 0\.99\.3\.$/;
    assert.match(m.run(['status']).out.split('\n')[0], line);
    assert.equal(GB.teller(m.jobDeps()).root, m.s.roots.acme);
    const told = (name) => BG.toldSince(m.s.roots[name], 0, m.jobDeps()).join();
    assert.match(told('acme'), /^went back to version 0\.99\.1 at /);
    assert.equal(told('garden'), '');
    // the installed program, and its parts as programs of their own
    for (const more of [[], ['--answer']]) {
      const r = require('child_process').spawnSync(process.execPath, [path.join(m.s.config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.99.1', 'scripts', 'look.js'), '--project', m.s.roots.garden, ...more], { env: m.s.env, encoding: 'utf8' });
      assert.match(r.stdout.split('\n')[0], line, r.stderr);
    }
    // a file that cannot be read says so, and is no hold on a made-up version
    fs.writeFileSync(m.s.file, '{');
    assert.match(m.run(['status']).out, /^Which version this machine is held on cannot be read, so nothing is installed\./);
  } finally { restore(m); }
});

test('a version newer than the one that was left is asked about once, at most one a day, and not when it is known as not reviewed', () => {
  const m = machine();
  try {
    m.typed(BACK, {}, { ago: MIN });
    assert.equal(m.back().code, 0);
    const asks = () => inbox(m, 'acme').filter((x) => /while this machine is held/.test(x.summary)).map((x) => /Ask the owner once whether to install version (\S+) /.exec(x.message)[1]);
    const hour = () => { m.later(65); m.pass(m.s.roots.garden); m.pass(); };
    hour();
    assert.deepEqual(asks(), [], 'the one that was left is no news');
    publish(m, '0.99.3', { pr: 7 });
    hour(); hour();
    assert.deepEqual(asks(), ['0.99.3']);
    const { message } = inbox(m, 'acme').pop();
    assert.match(message, /It is newer than 0\.99\.2, which the owner left; the machine is held on 0\.99\.1\. Its last change was reviewed\. Run .*break-glass\.js.* newest --why 'a newer version is out', and show the owner the question box/);
    publish(m, '0.99.4', { pr: 8 });
    hour();
    assert.deepEqual(asks(), ['0.99.3'], 'one a day');
    m.later(24 * 60);
    publish(m, '0.99.5');
    hour();
    assert.deepEqual(asks(), ['0.99.3'], 'not reviewed');
    publish(m, '0.99.6', { pr: 9 });
    hour();
    assert.deepEqual(asks(), ['0.99.3', '0.99.6']);
    m.later(25 * 60);
    hour();
    assert.deepEqual(asks(), ['0.99.3', '0.99.6'], 'once for each');
    assert.deepEqual(m.s.on(), m.s.all('0.99.1'));
  } finally { restore(m); }
});

test('the briefing says the hold in the one project whose Chief of Staff tells it', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  assert.match(GB.heldFor(m.s.roots.acme, m.jobDeps()), /^Held on 0\.99\.1 since /);
  assert.equal(GB.heldFor(m.s.roots.garden, m.jobDeps()), null);
});

// ---- dates that cannot be compared ----
const role = (m, action = 'start') => m.run([action, 'product-manager', '--project', m.s.roots.garden, '--why', 'x']);
test('a row on the record without a usable date lets no word from before the hold end it', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  BG.append(m.jobDeps(), { type: 'open', id: 'bg-7', action: 'newest', at: 'soon', target: { version: '0.99.2', commit: m.s.now }, words_key: 'other' });
  m.typed('hello');
  const q = m.box(m.newest());
  m.tap(q, { ago: 2 * MIN });
  m.nothing(m.newest(), /older than what was last done/, '0.99.1');
  m.later(1);
  m.tap(q, { ago: 0 });
  assert.equal(m.newest().code, 0);
});

test('a date ahead of the clock locks nobody out: only a new answer to the box counts, and it says why', () => {
  for (const which of ['row', 'file']) {
    const m = machine();
    try {
      m.typed(BACK, {}, { ago: MIN });
      assert.equal(m.back().code, 0);
      m.later(3);
      publish(m, '0.99.3', { pr: 7 });
      m.typed('hello');
      const before = m.box(m.newest());
      const row = { type: 'open', id: 'bg-7', action: 'newest', at: iso(m.t + 72 * HOUR), target: { version: '0.99.2', commit: m.s.now }, words_key: 'other' };
      if (which === 'row') BG.append(m.jobDeps(), row);
      else {
        // the opening is on the part of the record that cannot be read, and the file has a date somebody changed
        put(m.s.file, { ...json(m.s.file), since: iso(m.t + 72 * HOUR) });
        const l = fs.readFileSync(m.s.ledger, 'utf8').trim().split('\n');
        put(m.s.ledger, `${[l[0].replace('"open"', '"0pen"'), ...l.slice(1), l[1]].join('\n')}\n`);
      }
      m.typed(NEWEST, {}, { ago: 0 });
      const r = m.newest();
      m.nothing(r, /date of what was last done here cannot be used \(there is none, or it is ahead of the clock\)/, '0.99.1');
      assert.doesNotMatch(r.out, /Or the owner types/);
      m.tap(before, { ago: 0 });
      m.nothing(m.newest(), /is not these words/, '0.99.1');
      const q = m.box(r);
      assert.match(q, /was reviewed\. The date of what was last done here cannot be used, so only an answer to this question counts \[[0-9a-f]{8}\]\. The session's reason: /);
      m.tap(q, { ago: 0 });
      const done = m.newest();
      assert.equal(done.code, 0, done.out);
      assert.deepEqual(m.s.on(), m.s.all('0.99.3'));
    } finally { restore(m); }
  }
});

test('the date in the file of a hold does not make up for a later row without one', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  m.later(3);
  m.typed('hello');
  const before = m.box(m.newest());
  // the hold's own opening cannot be read, and what was done after it has no date
  const l = fs.readFileSync(m.s.ledger, 'utf8').trim().split('\n');
  put(m.s.ledger, `${[l[0].replace('"open"', '"0pen"'), ...l.slice(1), JSON.stringify({ type: 'open', id: 'bg-7', action: 'newest', at: 'soon', target: { version: '0.99.2' }, words_key: 'other' })].join('\n')}\n`);
  m.tap(before, { ago: 0 });
  const r = m.newest();
  m.nothing(r, /is not these words; the date of what was last done here cannot be used/, '0.99.1');
  m.tap(m.box(r), { ago: 0 });
  assert.equal(m.newest().code, 0);
});

test('an opening with no usable end is over after its hour', () => {
  const m = machine();
  const now = m.t;
  assert.equal(BG.spent({ tries: 1, at: iso(now - 2 * HOUR), ends: 'later' }, now), true);
  assert.equal(BG.spent({ tries: 1, at: 'x', ends: 'later' }, now), true);
  assert.equal(BG.spent({ tries: 1, at: iso(now - 1), ends: iso(now + 5) }, now), false);
});

// ---- how it ended ----
test('the end of an earlier try is not told as the end of this one', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  const real = VT.setTarget;
  VT.setTarget = () => 'the disk is full';
  try { m.nothing(m.back(), /^Not done: the disk is full\. The version stays as it was\.$/); } finally { VT.setTarget = real; }
  // the command looks between the job's answer and the installs
  let n = 0;
  const looks = (over) => m.run(['go-back', '--why', 'the newest one is wrong'], { waitMs: 5000, sleep: () => { n += 1; if (n === 1) BG.serve(m.s.roots.acme, m.jobDeps()); if (n === 3) m.pass(); }, ...over });
  const r = looks();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Going back to 0\.99\.1 began, .*\nDone: 0\.99\.1 on 4 of 4 folders/);
  assert.deepEqual(m.rows().map((x) => x.type), ['open', 'refused', 'try', 'done']);
});

test('only what this pass could not do is told as its failure, to the owner through the one teller as well', () => {
  const m = machine();
  require('./lib/watchdog.js').log(m.s.roots.garden, { type: 'upgrade', result: 'failed', at: iso(m.t - 90 * 24 * HOUR), failed: ['garden/product-manager: the disk was full'] });
  m.typed(BACK, {}, { ago: MIN });
  BG.serve(m.s.roots.acme, m.jobDeps());
  put(path.join(m.s.roots.acme, BG.REQUESTS, '1-ab.json'), { kind: 'machine', action: 'go-back', pid: SESSION, why: 'x' });
  assert.match(BG.serve(m.s.roots.acme, m.jobDeps()).join(), /Going back to 0\.99\.1 began/);
  // the other project's pass comes first, and an upgrade is under way there
  const lock = require('./lib/auto-upgrade.js').take(m.s.env, m.s.base, { now: iso(m.t) });
  const out = m.pass(m.s.roots.garden);
  lock.release();
  assert.doesNotMatch(out, /Not done/);
  assert.deepEqual(m.rows().map((x) => x.type), ['open']);
  assert.doesNotMatch(inbox(m, 'acme').map((x) => x.message).join('\n'), /Not done|disk/);
  assert.match(m.pass(m.s.roots.garden), /Done: 0\.99\.1 on 4 of 4 folders/);
  assert.match(inbox(m, 'acme').pop().message, /Done: 0\.99\.1 on 4 of 4 folders/);
});

test('an error after the change is told as begun, with what is left; one before it as not done', () => {
  const m = machine();
  const breaks = (f, fn) => { const real = f[0][f[1]]; f[0][f[1]] = f[2](real); try { return fn(); } finally { f[0][f[1]] = real; } };
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  // the new hold stands, and closing the one before it fails
  const good = path.join(path.dirname(m.s.file), 'good.json');
  put(path.join(m.s.src, 'plugins', 'delivery', '.claude-plugin', 'plugin.json'), { name: 'delivery', version: '0.99.0' });
  git(m.s.src, 'commit', '-qam', 'older');
  const older = git(m.s.src, 'rev-parse', 'HEAD');
  git(path.join(path.dirname(good), 'good.git'), 'fetch', '-q', m.s.src, `+${older}:refs/good/${older}`);
  restore(m);
  put(good, { ...json(good), list: [...json(good).list, { version: '0.99.0', commit: older, src: 'plugins/delivery', ran: 2 * HOUR }] });
  m.later(5);
  m.typed('Break glass: go back to 0.99.0', {}, { ago: MIN });
  const noClose = (real) => (d, row) => { if (row.type === 'close') throw new Error('the disk is full'); return real(d, row); };
  const r = breaks([BG, 'append', noClose], () => m.back());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Going back to 0\.99\.0 began, \d\d:\d\d\. One step after it is left \(the disk is full\)/);
  assert.deepEqual(m.s.on(), m.s.all('0.99.0'));
  // the hold is over, and its file cannot be removed
  m.later(5);
  m.typed('hello');
  m.tap(m.box(m.newest()), { ago: 0 });
  const up = breaks([VT, 'endTarget', (real) => () => { real(); throw new Error('the disk is full'); }], () => m.newest());
  assert.match(up.out, /^Installing 0\.99\.2 began, .*One step after it is left/);
  assert.equal(up.code, 0, up.out);
  // nothing was changed: said so by status as well, and no installs are waited for
  m.later(5);
  m.typed('Break glass: go back to 0.99.0', {}, { ago: MIN });
  const no = breaks([VT, 'setTarget', () => () => 'the disk is full'], () => m.back());
  assert.match(no.out, /^Not done: the disk is full\. The version stays as it was\.$/);
  const st = m.run(['status']);
  assert.equal(st.code, 0);
  assert.match(st.out.split('\n').pop(), /: tried to go back to version 0\.99\.0 at \d\d:\d\d, and nothing was changed$/);
  assert.doesNotMatch(inbox(m, 'acme').pop().message, /began/);
});

test('after a damaged record is begun anew, no word from before it counts for a role', () => {
  const m = machine();
  const start = 'Break glass: start the Product Manager of garden';
  m.typed(start, {}, { ago: 5 * MIN });
  const j = BG.judge({ action: 'start', role: 'product-manager', project: m.s.roots.garden, pid: SESSION, why: 'x' }, m.jobDeps());
  assert.equal(j.ok, true, JSON.stringify(j));
  BG.append(m.jobDeps(), { type: 'open', id: 'bg-1', action: 'start', role: 'product-manager', project: m.s.roots.garden, at: iso(m.t - 4 * MIN), ends: iso(m.t + 50 * MIN), ...j.proof });
  BG.append(m.jobDeps(), { type: 'done', id: 'bg-1' });
  fs.appendFileSync(m.s.ledger, '{"not": "a row"}\n{"nor": "this"}\n');
  const words = fs.readFileSync(m.file, 'utf8');
  m.typed(BACK, {}, { ago: MIN });
  assert.match(m.back().out, /a new one is begun/);
  fs.writeFileSync(m.file, words);
  const again = role(m);
  assert.match(again.out, /the owner's words are older than what was last done on this machine/);
  m.later(1);
  m.typed(start, {}, { ago: 0 });
  assert.equal(BG.judge({ action: 'start', role: 'product-manager', project: m.s.roots.garden, pid: SESSION, why: 'x' }, m.jobDeps()).ok, true);
});

// ---- a damaged record with nothing to move ----
const NO_PATH = /[~\w.]*\/[\w.-]+\/|ndjson|\.json|ENOENT|ENOSPC|EACCES|prev|hash|at line|entry \d/;
const plainly = (out) => { assert.doesNotMatch(out, NO_PATH); return out; };
const RENEW = 'Break glass: begin the record of break glass anew? It is damaged, and until then no role can be started, stopped or restarted by break glass. No version changes. Stops that can still be read stay in force, the damaged record is kept, and nothing you said before counts any more. The session\'s reason: it is put right';
const dir = (m) => fs.readdirSync(path.dirname(m.s.ledger));
// on the newest, with no version to go back to; a stop in force and one that is over, and a row that is none before them
function broken(m = machine({ hours: 0 })) {
  const stop = (role, ends) => BG.append(m.jobDeps(), { type: 'open', id: `bg-${role}`, action: 'stop', role, project: m.s.roots.garden, name: BG.first(role), at: iso(m.t - 20 * MIN), ends: iso(m.t + ends * MIN), words_key: `key-${role}` });
  stop('chief-of-staff', -5);
  stop('product-manager', 30);
  put(m.s.ledger, `{"not": "a row"}\n${fs.readFileSync(m.s.ledger, 'utf8')}`);
  return m;
}
const held30 = (m) => BG.stoppedUntil(m.s.roots.garden, 'product-manager', m.jobDeps());

test('a damaged record and nothing to move: one tap begins it anew, a stop in force stays, nothing is installed, and break glass works again', () => {
  const m = broken();
  const before = fs.readFileSync(m.s.ledger, 'utf8');
  const until = held30(m);
  assert.match(until, /the owner stopped it/);
  m.typed('Break glass: start the Product Manager of garden', {}, { ago: 3 * MIN });
  assert.match(plainly(role(m).out), /^Not done: the record of break glass is damaged\. The owner says "install the newest" and answers the question box to put that right\.$/);
  assert.match(plainly(m.run(['status']).out), /^The record of break glass is damaged, .*The owner says "install the newest" to put that right: .*; stops that can still be read stay in force\.$/);
  m.nothing(m.back(), /there is none to go back to/);
  // the sentence for the newest version does not name this, so it is not enough
  m.typed(NEWEST, {}, { ago: 2 * MIN });
  const r = m.newest();
  assert.match(plainly(r.out), /^Nothing was done: the record of break glass is damaged, and then the owner answers the box\.\n/);
  assert.doesNotMatch(r.out, /Or the owner types/);
  assert.equal(m.box(r), RENEW);
  assert.ok(BG.isBox(RENEW));
  assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), before);
  m.tap(RENEW, { ago: MIN });
  const calls = m.s.calls().length;
  const done = m.newest();
  assert.equal(done.code, 0, done.out);
  assert.match(plainly(done.out), /^Done: the record of break glass is begun anew, \d\d:\d\d\. The damaged one is kept, and stops that can still be read stay in force\. No version was changed\. What the owner said before this counts no more\.$/);
  assert.deepEqual([m.s.on(), m.s.calls().slice(calls).filter((x) => !/^marketplace /.test(x)), fs.existsSync(m.s.file)], [m.s.all('0.99.2'), [], false]);
  assert.deepEqual(m.rows().map((x) => [x.type, x.action, x.how]), [['renewed', undefined, undefined], ['open', 'stop', undefined], ['open', 'newest', undefined], ['done', undefined, 'renewed']]);
  assert.deepEqual([BG.record(m.jobDeps()).damaged, held30(m)], [null, until]);
  const kept = dir(m).filter((f) => /\.damaged-/.test(f));
  assert.equal(fs.readFileSync(path.join(path.dirname(m.s.ledger), kept.join()), 'utf8'), before);
  assert.deepEqual(dir(m).filter((f) => /\.new-|\.tmp$/.test(f)), []);
  // status, and what the one Chief of Staff passes on
  const st = m.run(['status']);
  assert.equal(st.code, 0, st.out);
  assert.match(plainly(st.out), /: began the damaged record of break glass anew at \d\d:\d\d$/);
  const told = inbox(m, 'acme').filter((x) => /record of break glass/.test(x.summary));
  assert.equal(told.length, 1);
  assert.match(plainly(told[0].message), /^Tell the owner now, in one line: Done: the record of break glass is begun anew/);
  // a new word on a role is judged as ever
  m.later(1);
  m.typed('Break glass: start the Product Manager of garden', {}, { ago: 0 });
  assert.equal(BG.judge({ action: 'start', role: 'product-manager', project: m.s.roots.garden, pid: SESSION, why: 'x' }, m.jobDeps()).ok, true);
});

test('no older answer counts after the record was begun anew: not the yes itself, not one to the machine, not one that was used for a stop carried over', () => {
  const m = machine();
  const say = 'Break glass: stop the Product Manager of garden';
  const ask = { action: 'stop', role: 'product-manager', project: m.s.roots.garden, pid: SESSION, why: 'x' };
  m.typed(BACK, {}, { ago: 9 * MIN });
  const back = fs.readFileSync(m.file, 'utf8');
  m.typed(say, {}, { ago: 8 * MIN });
  const stop = fs.readFileSync(m.file, 'utf8');
  const j = BG.judge(ask, m.jobDeps());
  assert.equal(j.ok, true, JSON.stringify(j));
  BG.append(m.jobDeps(), { type: 'open', id: 'bg-1', action: 'stop', role: 'product-manager', project: m.s.roots.garden, at: iso(m.t - 7 * MIN), ends: iso(m.t + 50 * MIN), ...j.proof });
  put(m.s.ledger, `{"not": "a row"}\n${fs.readFileSync(m.s.ledger, 'utf8')}`);
  m.tap(RENEW, { ago: MIN });
  const yes = fs.readFileSync(m.file, 'utf8');
  assert.equal(m.newest().code, 0);
  const rows = m.rows();
  assert.equal(rows.filter((x) => x.words_key === j.proof.words_key).length, 1, 'the stop went along');
  m.nothing(m.newest(), /it runs the newest already/);
  fs.writeFileSync(m.file, back);
  m.nothing(m.back(), /the owner's words are older than what was last done on this machine/);
  fs.writeFileSync(m.file, stop);
  assert.match(BG.judge(ask, m.jobDeps()).why, /older than what was last done/);
  assert.deepEqual(m.rows(), rows);
  // damaged once more: the yes that is on it was used, and a new one is needed
  put(m.s.ledger, `{"not": "a row"}\n${fs.readFileSync(m.s.ledger, 'utf8')}`);
  const text = fs.readFileSync(m.s.ledger, 'utf8');
  fs.writeFileSync(m.file, yes);
  assert.equal(m.box(m.newest()), RENEW);
  assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), text);
  m.later(1);
  m.tap(RENEW, { ago: 0 });
  assert.equal(m.newest().code, 0);
});

// the owner's stop on record, by a yes typed 8 minutes ago; alter: what is done to its row, as text. A row that is none
// stands before it when the row itself stays whole
const STOP = { action: 'stop', role: 'product-manager', pid: SESSION, why: 'x' };
function stopped(m, alter) {
  m.typed('Break glass: stop the Product Manager of garden', {}, { ago: 8 * MIN });
  const words = fs.readFileSync(m.file, 'utf8');
  const ask = { ...STOP, project: m.s.roots.garden };
  const j = BG.judge(ask, m.jobDeps());
  assert.equal(j.ok, true, JSON.stringify(j));
  const o = BG.open(j, ask, m.jobDeps());
  BG.append(m.jobDeps(), { type: 'done', id: o.id, try: 1, at: iso(m.t - 7 * MIN), how: 'done', before: 'running', after: 'down' });
  const [row, end] = fs.readFileSync(m.s.ledger, 'utf8').trim().split('\n');
  const bad = alter(row);
  put(m.s.ledger, `${bad === row ? '{"not": "a row"}\n' : ''}${bad}\n${end}\n`);
  assert.ok(BG.record(m.jobDeps()).damaged, bad);
  return { row: JSON.parse(row), judge: () => { fs.writeFileSync(m.file, words); return BG.judge(ask, m.jobDeps()); } };
}
const renewIt = (m) => { m.tap(RENEW, { ago: 0 }); const r = m.newest(); assert.equal(r.code, 0, r.out); assert.match(r.out, /begun anew/); };

test('a stop in force survives damage to any field of its own row, name or value, wherever it still says which role is stopped and until when', () => {
  const m = machine({ hours: 0 });
  const start = [m.t, fs.readFileSync(m.file, 'utf8')];
  const reset = () => { [m.t] = start; fs.writeFileSync(m.file, start[1]); fs.rmSync(path.dirname(m.s.ledger), { recursive: true, force: true }); };
  const { row } = stopped(m, (r) => r);
  // without one of these four the row names no stop any more, before the renewal as after it
  const names = ['action', 'role', 'project', 'ends'];
  assert.ok(['type', 'id', 'at', 'words_key', 'hash', 'prev', ...names].every((k) => k in row));
  for (const k of Object.keys(row)) {
    for (const part of ['name', 'value']) {
      reset();
      stopped(m, (text) => {
        const r = JSON.parse(text);
        const v = typeof r[k] === 'string' ? `~${r[k].slice(1)}` : 7e9;
        return JSON.stringify(Object.fromEntries(Object.entries(r).map(([x, y]) => (x !== k ? [x, y] : part === 'name' ? [`~${x.slice(1)}`, y] : [x, v]))));
      });
      const before = held30(m);
      assert.equal(Boolean(before), !names.includes(k), `${k} ${part}`);
      renewIt(m);
      assert.equal(held30(m), before, `${k} ${part}`);
      if (before) assert.equal(BG.openings(m.jobDeps()).filter((o) => o.action === 'stop').length, 1, `${k} ${part}`);
    }
  }
});

test('two stops whose rows have lost their ids are both carried over', () => {
  const m = machine({ hours: 0 });
  for (const role of ['chief-of-staff', 'product-manager']) BG.append(m.jobDeps(), { type: 'open', action: 'stop', role, project: m.s.roots.garden, at: iso(m.t - 20 * MIN), ends: iso(m.t + 30 * MIN) });
  put(m.s.ledger, `{"not": "a row"}\n${fs.readFileSync(m.s.ledger, 'utf8')}`);
  renewIt(m);
  for (const role of ['chief-of-staff', 'product-manager']) assert.match(BG.stoppedUntil(m.s.roots.garden, role, m.jobDeps()), /the owner stopped it/, role);
});

test('the answer that was used for a stop carried over does not count again, whatever its date became', () => {
  for (const at of ['~026-', '9026-', null]) {
    const m = machine({ hours: 0 });
    const s = stopped(m, (row) => (at ? row.replace(/"at":"\d{4}-/, `"at":"${at}`) : row));
    renewIt(m);
    assert.match(held30(m), /the owner stopped it/);
    const j = s.judge();
    assert.deepEqual([j.ok, j.why], [undefined, "the owner's words are older than what was last done on this machine"], String(at));
  }
});

test('no role begins the record anew on its own word, and the job alone decides', () => {
  const m = broken();
  const before = fs.readFileSync(m.s.ledger, 'utf8');
  const same = () => { assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), before); assert.deepEqual(dir(m), ['ledger.ndjson']); };
  const ask = (over) => { put(path.join(m.s.roots.acme, BG.REQUESTS, '1-ab.json'), { kind: 'machine', action: 'newest', pid: SESSION, why: 'it is put right', ...over }); return BG.serve(m.s.roots.acme, m.jobDeps()).join('\n'); };
  // the session is the Chief of Staff's: it may carry the owner's answer, and has none
  m.typed('hello');
  assert.equal(m.box(m.newest()), RENEW);
  assert.match(ask(), /Not done: the automatic job looked again, and the owner's latest message in this chat is not these words\.$/);
  same();
  // what a program wrote, a No, another question and other answers are no yes
  m.add({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: RENEW } });
  ask(); same();
  for (const [q, o] of [[RENEW, { answer: 'No' }], [`${RENEW} or not`, {}], [RENEW, { options: ['Yes', 'No', 'Later'] }], [RENEW.replace('it is put right', 'another reason'), {}]]) { m.tap(q, o); assert.match(ask(), /Not done/); same(); }
  assert.match(ask({ pid: 4242 }), /the session that asked is no longer open/);
  for (const over of [{ action: 'renew' }, { renews: true, action: 'renewed' }]) assert.match(ask(over), /the request is not complete/);
  same();
  // a role that may not carry the owner's words may not with a yes either
  m.tap(RENEW, { ago: 0 });
  m.session([require('./testing/fake-procs.js').claude(m.p('plain'), { DELIVERY_ROLE: 'builder' }, { argv: ['claude'] })]);
  assert.match(ask(), /this session may not carry it/);
  same();
});

test('a hold is never lost with a damaged record: only the newest version ends it, and offline nothing is begun anew', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back().code, 0);
  m.later(3);
  fs.appendFileSync(m.s.ledger, '{"not": "a row"}\n{"nor": "this"}\n');
  const before = fs.readFileSync(m.s.ledger, 'utf8');
  assert.match(m.box(m.newest()), /^Break glass: install the newest delivery plugin \(0\.99\.2\) now\? This ends the hold on 0\.99\.1\./);
  m.tap(RENEW, { ago: 0 });
  m.nothing(m.newest(), /is not these words/, '0.99.1');
  const off = `${m.s.src}.off`;
  fs.renameSync(m.s.src, off);
  try { m.nothing(m.newest(), /could not be fetched/, '0.99.1'); } finally { fs.renameSync(off, m.s.src); }
  assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), before);
  assert.match(plainly(m.run(['status']).out), /^Held on 0\.99\.1 .*\n.*A Yes to installing the newest also begins a new record and keeps the damaged one; stops that can still be read stay in force\.$/);
});

test('with no hold the newest need not be known; a new record that cannot be put in place leaves the damaged one, and the yes', () => {
  const m = broken();
  const before = fs.readFileSync(m.s.ledger, 'utf8');
  const off = `${m.s.src}.off`;
  fs.renameSync(m.s.src, off);
  try {
    m.tap(RENEW, { ago: MIN });
    const rename = fs.renameSync;
    fs.renameSync = (a, b) => { if (b === m.s.ledger) throw new Error(`ENOSPC: no space left on device, rename '${a}'`); rename(a, b); };
    let r;
    try { r = m.newest(); } finally { fs.renameSync = rename; }
    assert.equal(r.code, 1);
    assert.match(plainly(r.out), /^Not done: a new record of break glass could not be written, and the damaged one stays as it was\./);
    assert.equal(fs.readFileSync(m.s.ledger, 'utf8'), before);
    assert.deepEqual(dir(m).filter((f) => /\.new-/.test(f)), []);
    m.later(1);
    assert.equal(m.newest().code, 0);
    assert.match(held30(m), /the owner stopped it/);
  } finally { fs.renameSync(off, m.s.src); }
});

// ---- the way out ----
test('what stands in the way is said in plain words, with what the machine stays on and the next step', () => {
  const plain = (out) => { assert.doesNotMatch(out, /git |fatal|Command failed|ENOENT|\/tmp|\.json/); return out; };
  // the kept copy is gone: fetched again, and without the network said so
  const m = machine();
  const copies = path.join(path.dirname(m.s.file), 'good.git');
  fs.rmSync(copies, { recursive: true });
  // nor is it in the marketplace's copy any more
  for (const f of ['ORIG_HEAD', 'FETCH_HEAD']) fs.rmSync(path.join(m.s.clone, '.git', f), { force: true });
  git(m.s.clone, 'reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all'); git(m.s.clone, 'gc', '-q', '--prune=now');
  m.typed('go');
  const off = `${m.s.src}.off`;
  fs.renameSync(m.s.src, off);
  try {
    m.nothing(m.back(), /^Not done: version 0\.99\.1 worked here, but the copy kept of it is gone and could not be fetched again\. The machine stays on 0\.99\.2\. Try again when the network is back, or ask for the newest version\.$/);
    assert.match(plain(m.newest().out), /^Not done: the newest version could not be fetched\. The machine stays on 0\.99\.2\. Try again when the network is back\.$/);
  } finally { fs.renameSync(off, m.s.src); }
  m.box(m.back());
  const known = path.join(m.s.config, 'plugins', 'known_marketplaces.json');
  const was = fs.readFileSync(known, 'utf8');
  put(known, {});
  for (const r of [m.newest(), m.back()]) assert.match(plain(r.out), /^Not done: this machine has no copy of the plugin's marketplace that updates come from .*Ask the host manager to add the marketplace of the plugin again; then say it once more\.$/);
  put(known, was);
  // a damaged record
  put(m.s.ledger, '{"not": "a row"}\n{"nor": "this"}\n');
  const st = m.run(['status']);
  assert.equal(st.code, 1);
  assert.match(plain(st.out), /^The record of break glass is damaged, so what was done is not listed\. The owner says "install the newest" to put that right/);
  put(m.s.file, { version: '0.99.1', commit: m.s.old, opening: 'bg-1' });
  assert.match(plain(m.run(['status']).out), /^Which version this machine is held on cannot be read, so nothing is installed\. The owner says "install the newest" to put that right\.\nThe record/);
});

test('a version that does not know by its own text how to be held cannot be gone back to', () => {
  const m = machine();
  const file = path.join(m.s.src, 'plugins', 'delivery', 'scripts', 'lib', 'version-target.js');
  try {
    for (const floor of ['null', "'9.0.0'", 'FLOORS']) {
      put(file, fs.readFileSync(file, 'utf8').replace(/^const FLOOR = .*;$/m, `const FLOOR = ${floor};`));
      const commit = publish(m, '0.99.1');
      git(m.s.src, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      assert.match(VT.problem(m.s.config, { commit, version: '0.99.1' }), /^version 0\.99\.1 does not know how to be held/, floor);
    }
    fs.rmSync(file);
    assert.match(VT.problem(m.s.config, { commit: publish(m, '0.99.1'), version: '0.99.1' }), /does not know how to be held/);
  } finally { restore(m); }
});

// ---- what a refusal and the line to the owner say ----
test('earlier versions that worked here and cannot be held are not told as none', () => {
  const m = machine({ hours: 0 });
  put(path.join(path.dirname(m.s.file), 'good.json'), { list: [{ version: '0.65.0', commit: m.s.old, src: 'plugins/delivery', ran: 2 * HOUR }] });
  m.typed(BACK);
  m.nothing(m.back(), /^Not done: the earlier versions that worked here are from before "go back" existed, so there is none to go back to yet; it is possible from the next release on\. It runs 0\.99\.2\.$/);
});

test('while the machine is held, an earlier version from before "go back" is not promised for the next release', () => {
  const m = machine();
  const good = path.join(path.dirname(m.s.file), 'good.json');
  put(good, { ...json(good), list: [...json(good).list, { version: '0.65.0', commit: m.s.twin, src: 'plugins/delivery', ran: 2 * HOUR }] });
  m.typed(BACK, {}, { ago: MIN });
  assert.equal(m.back('0.99.1').code, 0);
  m.later(5);
  m.typed(BACK, {}, { ago: MIN });
  m.nothing(m.back(), /^Not done: it already runs the oldest version kept here that worked \(0\.99\.1\)\.$/, '0.99.1');
});

test('a second try that has begun is told as begun, not with the refusal of the first', () => {
  const m = machine();
  m.typed(BACK, {}, { ago: MIN });
  const ask = () => { put(path.join(m.s.roots.acme, BG.REQUESTS, '1-ab.json'), { kind: 'machine', action: 'go-back', pid: SESSION, why: 'x' }); return BG.serve(m.s.roots.acme, m.jobDeps()).join('\n'); };
  const real = VT.setTarget;
  VT.setTarget = () => 'the disk is full';
  try { assert.match(ask(), /Not done: the disk is full/); } finally { VT.setTarget = real; }
  assert.match(ask(), /Going back to 0\.99\.1 began/);
  assert.equal(VT.readTarget().version, '0.99.1');
  GB.tell(m.jobDeps());
  assert.match(inbox(m, 'acme').pop().message, /^Tell the owner now, in one line: Going back to 0\.99\.1 began, \d\d:\d\d\. It was asked for in /);
});

test('held on the oldest one and asked for a later one: only "install the newest" leads up again', () => {
  const m = machine();
  const good = path.join(path.dirname(m.s.file), 'good.json');
  put(path.join(m.s.src, 'plugins', 'delivery', '.claude-plugin', 'plugin.json'), { name: 'delivery', version: '0.99.0' });
  git(m.s.src, 'commit', '-qam', 'older');
  const older = git(m.s.src, 'rev-parse', 'HEAD');
  git(path.join(path.dirname(good), 'good.git'), 'fetch', '-q', m.s.src, `+${older}:refs/good/${older}`);
  restore(m);
  put(good, { ...json(good), list: [...json(good).list, { version: '0.99.0', commit: older, src: 'plugins/delivery', ran: 2 * HOUR }] });
  m.typed('Break glass: go back to 0.99.0', {}, { ago: MIN });
  assert.equal(m.back('0.99.0').code, 0);
  m.later(5);
  m.typed(BACK, {}, { ago: MIN });
  m.nothing(m.back('0.99.1'), /^Not done: it already runs the oldest version kept here that worked \(0\.99\.0\)\. From here only "install the newest" leads up again\.$/, '0.99.0');
});
