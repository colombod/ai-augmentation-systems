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
    m.nothing(m.newest(), /^Not done: the newest version could not be read \(/, '0.99.1');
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
