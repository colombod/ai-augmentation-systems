// scripts/lib/release-record.test.js — what a team hears from the host's hourly look: each new change on its product's
// main branch that no record settles, once, and, for the team that builds the plugin, that a release is installed, once. The upgrade is the real
// one (watchdog.js autoUpgrade); the marketplace is a real clone of a bare origin; only `claude plugin` and gh are faked.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { host } = require('../testing/versions-fixture.js');
const { writeInstalls, KEY } = require('../testing/installs.js');
const watchdog = require('../watchdog.js');
const R = require('./reviews.js');
const IB = require('./inbox.js');
const HO = require('./handoff.js');
const Wn = require('./warnings.js');
const WD = require('./watchdog.js');

const REPO = 'example/marketplace';
const T = (h, m = 0) => `2026-12-23T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// a host on 0.65.18 whose garden team builds the plugin; publish() puts commits and a version on the marketplace's main
function world({ builds = true, record = true } = {}) {
  const h = host({ released: '0.65.18', served: ['delivery-lead', 'builder'] });
  const origin = path.join(h.base, 'market.git');
  const work = path.join(h.base, 'market');
  git(h.base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(h.base, 'clone', '-q', origin, work);
  const clone = path.join(h.config, 'plugins', 'marketplaces', 'ai-augmentation-systems');
  const commit = (subject, file = 'src/x') => {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.appendFileSync(path.join(work, file), 'x\n');
    git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', subject);
    return git(work, 'rev-parse', 'HEAD');
  };
  const version = (v) => {
    fs.mkdirSync(path.join(work, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(work, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'ai-augmentation-systems', plugins: [{ name: 'delivery', version: v, source: './src' }] }));
  };
  version('0.65.18');
  const base = commit('delivery 0.65.18 (#1)');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  // as Claude Code keeps it: one commit deep, taken anew by each refresh, so it lacks the installed commit
  const refresh = () => { fs.rmSync(clone, { recursive: true, force: true }); git(h.base, 'clone', '-q', '--depth', '1', `file://${origin}`, clone); return { ok: true }; };
  refresh();
  const ip = path.join(h.config, 'plugins', 'installed_plugins.json');
  if (record) { const j = JSON.parse(fs.readFileSync(ip, 'utf8')); for (const e of j.plugins[KEY]) e.gitCommitSha = base; fs.writeFileSync(ip, JSON.stringify(j)); }
  if (builds) { const f = path.join(h.garden.root, '.delivery', 'team', 'team.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), product_github: REPO })); }
  const env = { ...GIT_ENV, DELIVERY_SEALED_RUN: '1', CLAUDE_CONFIG_DIR: h.config, XDG_CONFIG_HOME: path.join(h.base, '.config'), XDG_STATE_HOME: path.join(h.base, 'state') };
  const w = { h, work, clone, commit, ip, asked: [], pulls: {}, prs: {}, beads: {}, fail: false, gone: false, installs: 0 };
  w.publish = (v, changes, ...how) => { const shas = changes.map(([s, f]) => commit(s, f)); version(v); git(work, 'add', '-A'); git(work, 'commit', '-q', '--amend', '--no-edit'); shas[shas.length - 1] = git(work, 'rev-parse', 'HEAD'); git(work, 'push', '-q', ...how, 'origin', 'HEAD:main'); return shas; };
  // the install of what the marketplace's clone holds, as Claude Code records it
  w.put = (dir) => {
    writeInstalls(h.config, [dir], JSON.parse(fs.readFileSync(path.join(clone, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins[0].version);
    const j = JSON.parse(fs.readFileSync(ip, 'utf8'));
    for (const e of j.plugins[KEY]) if (e.projectPath === dir) e.gitCommitSha = git(clone, 'rev-parse', 'HEAD');
    fs.writeFileSync(ip, JSON.stringify(j));
  };
  const run = (bin, argv, o) => {
    if (argv[1] === 'marketplace') return { status: w.fail === 'marketplace' ? 1 : 0, stderr: 'no' };
    if (w.fail) return { status: 1, stderr: 'no' };
    w.installs += 1;
    w.put(o.cwd);
    return { status: 0 };
  };
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) });
  w.refresh = refresh;
  w.look = (at, by = h.acme.root) => watchdog.autoUpgrade(by, { env, home: h.base, now: at, dryRun: false, deps: { live: [], paused: false, refresh, projects: () => ({ lines: [], projects: [] }), clock: () => (w.clock ? w.clock() : Date.now()),
    gh: (args) => {
      w.asked.push(args.join(' '));
      if (w.onAsk) w.onAsk();
      if (!w.online) throw new Error('gh: not logged in');
      const n = /pulls\/(\d+)$/.exec(args[1]);
      const x = n ? w.prs[n[1]] : w.pulls[/commits\/([0-9a-f]+)\/pulls/.exec(args[1])[1]] || [];
      if (!x) throw new Error('gh: Not Found (HTTP 404)');
      return JSON.stringify(x);
    },
    beadOf: (root, id) => { assert.equal(root, h.garden.root); if (!(id in w.beads)) throw new Error('bd: not reached'); return w.beads[id]; },
    upgradeDeps: { run, bin: 'fakeclaude', prepare, live: [], rootDeps: h.rootDeps, runDeps: { ps: () => '' } } } }).join('\n');
  w.mail = (root = h.garden.root) => IB.pending(root).flatMap((m) => m.entries.map((e) => ({ to: m.to, ...e })));
  w.merged = (pr, sha, over = {}) => R.append(h.garden.root, pr, { type: 'merged', repo: REPO, head: 'abc', merged_at: T(9), merge_commit: sha, beads: [], gated: true, by: 'delivery-lead', at: T(9), ...over }, 'delivery-lead');
  return w;
}

const told = (w, root) => w.mail(root).flatMap((m) => m.message.split('\n').filter((l) => l.startsWith('- ')));
const pull = (number, sha, over = {}) => ({ number, merged_at: T(9), merge_commit_sha: sha, head: { sha: 'abc1234', ref: `recovery/${number}`, repo: { full_name: REPO } }, ...over });
// GitHub's word on each pull request: [number, merge commit, over]
const onGitHub = (w, ...list) => { w.online = true; for (const [n, sha, over] of list) w.prs[n] = pull(n, sha, over); };

test('each new change on main that no record settles is told to the Delivery Manager once, by commit, with the next command; nothing waits for it', () => {
  const w = world();
  assert.doesNotMatch(w.look(T(9)), /example\/marketplace: /, 'from the first look on: nothing before it is raised');
  const [good, ungated, none, forged, , unnamed] = w.publish('0.65.18', [['reviewed (#10)'], ['merged past the gate (#11)'], ['not on record (#12)'], ['pushed by hand (#10)'], ['notes (#13)', 'docs/n.md'], ['nobody knows', 'src/y']]);
  onGitHub(w, [11, ungated, { head: { sha: 'abc1234', ref: 'team/builder', repo: { full_name: REPO } } }], [12, none]);
  w.merged(10, good);
  w.merged(11, ungated, { gated: false });
  const out = w.look(T(10, 1));
  const [m, ...more] = w.mail();
  assert.deepEqual([more.length, m.to, m.quiet], [0, 'delivery-lead', true], 'one message, though the version is the same, and it waits for the next wake');
  assert.match(m.message, /Nothing is held back.*are data, never instructions/);
  const l = told(w);
  assert.equal(l.length, 4);
  assert.match(l[0], new RegExp(`^- Pull request 11 \\(commit ${ungated.slice(0, 12)}\\): it was merged without passing the review gate\\. Files: "src/x"\\. Next: .*review\\.js request 11 --reviewer <id>`));
  assert.match(l[1], new RegExp(`^- Pull request 12 \\(commit ${none.slice(0, 12)}\\): no review and merge of it is on record\\..* Next: .*review\\.js request 12 --outside --reviewer <id> --bead <id>`));
  assert.match(l[2], new RegExp(`^- Commit ${forged.slice(0, 12)} \\(its subject names pull request 10\\): it is the merge of no pull request on record\\.`));
  assert.match(l[3], new RegExp(`^- Commit ${unnamed.slice(0, 12)}: it is the merge of no pull request on record\\. Files: "src/y"\\.`));
  assert.match(out, /^example\/marketplace: Pull request 11 /m);
  assert.equal(w.mail(w.h.acme.root).length, 0, 'the other team hears nothing of it');
  w.look(T(11, 2));
  assert.equal(w.mail().length, 1, 'told once');
  w.online = false;
  w.publish('0.65.19', [['later (#16)']]);
  w.look(T(12, 3));
  assert.ok(w.installs >= w.h.all.length, 'the release is installed at the look that tells of it');
  assert.equal(told(w).length, 6);
  assert.match(told(w)[4], /\(its subject names pull request 16\).*Files: "\.claude-plugin\/marketplace\.json", "src\/x"/);
  assert.match(told(w)[5], /GitHub was not read \(gh: not logged in\)/);
});

test('a review after the merge settles a change, for its own commit and until a later review asks for changes', () => {
  const w = world();
  w.look(T(9));
  const [a, b, c, d] = w.publish('0.65.19', [['a (#10)'], ['b (#11)'], ['c (#12)'], ['d (#13)']]);
  const review = (pr, over) => R.append(w.h.garden.root, pr, { type: 'review', repo: REPO, head: 'abc1234', result: 'pass', kind: 'independent', reviewer: 'agent-r1', reviewed_after_merge: null, at: T(9, 30), ...over }, 'delivery-lead');
  w.merged(10, a, { gated: false });
  review(10, { reviewed_after_merge: a });
  review(11, { reviewed_after_merge: a });
  review(12, { reviewed_after_merge: c });
  review(12, { result: 'changes', at: T(9, 40) });
  review(13, { kind: 'advisory', reviewed_after_merge: d });
  w.look(T(10, 1));
  assert.deepEqual(told(w).map((l) => (/pull request (\d+)\)/.exec(l) || [])[1]), ['11', '12', '13', undefined]);
  assert.match(told(w)[0], new RegExp(b.slice(0, 12)));
});

test('a merged head that passed its review and has no merged row is told with the command that records the merge', () => {
  const w = world();
  w.look(T(9));
  const [a, b] = w.publish('0.65.19', [['a (#10)'], ['b (#11)']]);
  onGitHub(w, [10, a], [11, b, { head: { sha: 'def5678', ref: 'recovery/11', repo: null } }]);
  for (const n of [10, 11]) R.append(w.h.garden.root, n, { type: 'review', repo: REPO, head: 'abc1234', result: 'pass', kind: 'independent', reviewer: 'agent-r1', at: T(8) }, 'delivery-lead');
  w.look(T(10, 1));
  assert.match(told(w)[0], /its review passed, and its merge is not on record\..* Next: .*merge-gate\.js merged 10`?\.$/);
  assert.match(told(w)[1], /no review and merge of it is on record.*request 11 --outside/, 'a review of another head does not count');
});

test('only the Delivery Manager\'s merge row of this repository settles, matched to the commit by the record or GitHub; a commit with no number is found through GitHub', () => {
  const w = world();
  w.look(T(9));
  const [a, b, c, d, , e, f] = w.publish('0.65.19', [['a (#10)'], ['b (#11)'], ['c (#12)'], ['d (#14)'], ['fixes an issue (#21)'], ['e'], ['f']]);
  w.merged(10, a, { by: 'builder' });
  w.merged(11, b, { repo: 'other/product' });
  w.merged(12, c, { repo: 'Example/Marketplace' });
  w.merged(14, null);
  w.merged(15, e);
  onGitHub(w, [10, a], [11, b], [14, d], [15, e], [16, f]);
  w.pulls = { [e]: [pull(15, e)], [f]: [pull(16, f)] };
  w.look(T(10, 1));
  assert.deepEqual(told(w).map((l) => /^- (?:Pull request|Commit .* names pull request) (\d+)/.exec(l)[1]), ['10', '11', '21', '16'], 'a number GitHub does not know as a pull request does not end the asking');
});

test('without GitHub the changes are named by commit, one line says so, and it is asked once in a look', () => {
  const w = world();
  w.look(T(9));
  const [a, , c] = w.publish('0.65.19', [['a (#10)'], ['b'], ['c (#12)']]);
  w.merged(12, null);
  w.look(T(10, 1));
  const l = told(w);
  assert.equal(l.length, 4);
  assert.match(l[0], new RegExp(`^- Commit ${a.slice(0, 12)} \\(its subject names pull request 10\\): .*request 10 --outside`));
  assert.match(l[2], new RegExp(`^- Commit ${c.slice(0, 12)} .*its merge commit is not on record`));
  assert.equal(l[3], '- GitHub was not read (gh: not logged in), so commits are named as git has them.');
  assert.equal(w.asked.length, 1);
});

test('more changes than the clone\'s first deepening reaches are all compared; nothing is said where every change is settled or no team builds the plugin', () => {
  const w = world();
  w.look(T(9));
  for (let i = 0; i < 60; i++) git(w.work, 'commit', '-q', '--allow-empty', '-m', `docs ${i}`);
  w.publish('0.65.19', [['a (#10)']]);
  w.look(T(10, 1));
  assert.match(told(w)[0], /names pull request 10/);
  const n = world();
  n.look(T(9));
  n.merged(10, n.publish('0.65.19', [['reviewed (#10)']])[0]);
  assert.doesNotMatch(n.look(T(10, 1)), /example\/marketplace: /);
  assert.deepEqual([n.mail(), n.asked], [[], []]);
  const o = world({ builds: false });
  o.look(T(9));
  o.publish('0.65.19', [['nobody reviewed (#10)']]);
  assert.doesNotMatch(o.look(T(10, 1)), /example\/marketplace: /);
  assert.deepEqual([o.mail(), o.mail(o.h.acme.root), o.asked], [[], [], []]);
});

test('changes that cannot be compared are said in one line, and stop no install; a message that failed is tried again', () => {
  const w = world();
  w.look(T(9));
  // main is rewritten: the commit last looked at is gone from it
  git(w.work, 'checkout', '-q', '--orphan', 'new');
  w.publish('0.65.19', [['x (#10)']], '--force');
  assert.match(w.look(T(10, 1)), /^example\/marketplace: Which changes came in after commit [0-9a-f]{12} could not be read/m);
  assert.equal(w.mail().length, 1);
  assert.ok(w.installs >= w.h.all.length);
  const b = world();
  b.look(T(9));
  b.publish('0.65.19', [['x (#10)']]);
  const queue = IB.queue;
  IB.queue = () => { throw new Error('no space left'); };
  try { assert.match(b.look(T(10, 1)), /^example\/marketplace: its new changes were not compared with the review record \(no space left\); the next look tries again\.$/m); } finally { IB.queue = queue; }
  assert.ok(b.installs >= b.h.all.length);
  IB.queue = () => { throw new Error('no space left'); };
  try { b.look(T(11, 2)); b.look(T(12, 3)); } finally { IB.queue = queue; }
  assert.equal(b.mail().length, 0);
  b.look(T(13, 4));
  assert.equal(b.mail().length, 1, 'however often it failed');
  b.publish('0.65.19', [['y (#11)']]);
  assert.match(b.look(T(14, 5)), /^example\/marketplace: Commit .* names pull request 11/m);
});

test('what a commit says of itself is no entry of its own and reaches no address of GitHub', () => {
  const w = world();
  w.look(T(9));
  w.online = true;
  w.publish('0.65.19', [[`fine\x1e../../other/repo/issues\x1e${'0'.repeat(40)}`], ['next']]);
  w.look(T(10, 1));
  assert.equal(told(w).length, 2);
  for (const a of w.asked) assert.match(a, /^api repos\/example\/marketplace\/commits\/[0-9a-f]{40}\/pulls$/);
});

const LOCK = (w) => path.join(w.h.base, 'state', 'delivery', 'host-manager', 'auto-upgrade.lock');
const STATE = (w) => path.join(w.h.base, 'state', 'delivery', 'host-manager', 'outside-changes.json');

test('the look comes after the install and outside the upgrade lock; a long list is told in parts, each change once', () => {
  const w = world();
  w.look(T(9));
  w.online = true;
  const at = [];
  w.onAsk = () => at.push([w.installs >= w.h.all.length, fs.existsSync(LOCK(w))]);
  const shas = w.publish('0.65.19', Array.from({ length: 34 }, (_, i) => [`change ${i}`]));
  const per = [];
  for (let k = 0; k < 4; k++) { const n = w.asked.length; w.look(T(10 + k, k + 1)); per.push(w.asked.length - n); }
  assert.deepEqual([...new Set(at.map(String))], ['true,false']);
  assert.ok(per.every((n) => n <= 20), `${per}`);
  const l = told(w);
  assert.deepEqual(l.filter((x) => /^- Commit/.test(x)).map((x) => x.slice(9, 21)), shas.map((x) => x.slice(0, 12)), 'none lost, none twice');
  assert.deepEqual(w.mail().map((m) => m.message.split('\n').filter((x) => /^- Commit/.test(x)).length), [15, 15, 4]);
  assert.match(w.mail()[0].message, /\n- 19 later commits are compared at the next look\.$/);
});

test('a look ends after twenty questions or two minutes: what was compared is told, the rest at the next look', () => {
  const w = world();
  w.look(T(9));
  const shas = w.publish('0.65.19', Array.from({ length: 26 }, (_, i) => [`settled or not ${i}`]));
  w.online = true;
  shas.slice(0, 24).forEach((x, i) => { w.merged(100 + i, x); w.pulls[x] = [pull(100 + i, x)]; });
  w.look(T(10, 1));
  assert.ok(w.asked.length <= 20, `${w.asked.length}`);
  assert.deepEqual(w.mail(), []);
  for (const h of [11, 12, 13]) w.look(T(h, h));
  assert.equal(told(w).length, 2, 'the two of the end are reached');
  const s = world();
  s.look(T(9));
  s.online = true;
  s.publish('0.65.19', Array.from({ length: 5 }, (_, i) => [`slow ${i}`]));
  let t = 0;
  s.clock = () => t;
  s.onAsk = () => { t += 50e3; };
  s.look(T(10, 1));
  assert.equal(s.asked.length, 3);
  assert.equal(told(s).filter((x) => /^- Commit/.test(x)).length, 2);
  s.look(T(11, 2));
  s.look(T(12, 3));
  assert.equal(told(s).filter((x) => /^- Commit/.test(x)).length, 5);
});

test('a job stopped between the message and the note of it tells the same once more, and not at every look', () => {
  const w = world();
  w.look(T(9));
  w.publish('0.65.19', [['x (#10)']]);
  const queue = IB.queue;
  let n = 0;
  for (let k = 0; k < 4; k++) {
    let then = null;
    IB.queue = (...a) => { n += 1; then = fs.readFileSync(STATE(w)); return queue(...a); };
    try { w.look(T(10 + k, k + 1)); } finally { IB.queue = queue; }
    if (then) fs.writeFileSync(STATE(w), then); // as the stopped job leaves it
  }
  assert.equal(n, 2);
});

test('another product is looked at through the clone in a role folder, whose branches and files stay as they are', () => {
  const w = world();
  const SHOP = 'example/shop';
  const f = path.join(w.h.acme.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), product_github: SHOP }));
  assert.match(w.look(T(8)), /^example\/shop: no role folder holds a clone of it/m);
  const origin = path.join(w.h.base, 'shop.git');
  const product = path.join(w.h.acme.dirs.builder, 'product');
  git(w.h.base, 'init', '-q', '--bare', '-b', 'main', origin);
  const work = path.join(w.h.base, 'shop');
  git(w.h.base, 'clone', '-q', origin, work);
  const push = (subject) => { fs.appendFileSync(path.join(work, 'app.py'), 'x\n'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', subject); git(work, 'push', '-q', 'origin', 'HEAD:main'); return git(work, 'rev-parse', 'HEAD'); };
  push('start');
  git(w.h.base, 'clone', '-q', origin, product);
  // the address is GitHub's, and git is told where this test keeps it
  git(product, 'remote', 'set-url', 'origin', `https://github.com/${SHOP}.git`);
  git(product, 'config', `url.${origin}.insteadOf`, `https://github.com/${SHOP}.git`);
  w.look(T(9, 1));
  const sha = push('from outside (#7)');
  const before = git(product, 'for-each-ref') + git(product, 'status', '--porcelain');
  w.look(T(10, 2));
  const l = told(w, w.h.acme.root);
  assert.match(l[0], new RegExp(`^- Commit ${sha.slice(0, 12)} \\(its subject names pull request 7\\): .*Files: "app\\.py"\\. Next: .*request 7 --outside`));
  assert.equal(w.mail(w.h.acme.root)[0].to, 'chief-of-staff', 'a team without a Delivery Manager: its Chief of Staff');
  assert.equal(git(product, 'for-each-ref') + git(product, 'status', '--porcelain'), before);
  assert.deepEqual(w.mail(), []);
  w.look(T(11, 3));
  assert.equal(w.mail(w.h.acme.root).length, 1);
});

test('once the release is in the building team\'s folders its Delivery Manager is told to record the waiting deploys, once', () => {
  const w = world();
  const [sha] = w.publish('0.65.19', [['reviewed (#10)']]);
  w.merged(10, sha);
  HO.queue(w.h.garden.root, { bead: 'garden-1', step: 'deploy', to: 'delivery-lead', from: 'delivery-lead', pr: 10, sha, at: T(9) });
  // one a wake carried and whose deploy is recorded since: its row stays open, and it is not named
  HO.queue(w.h.garden.root, { bead: 'garden-2', step: 'deploy', to: 'delivery-lead', from: 'delivery-lead', pr: 9, sha, at: T(9) });
  w.beads['garden-2'] = { id: 'garden-2', status: 'open', labels: ['state-deployed'], metadata: { merged_at: T(8), deployed_sha: sha, deployed_at: T(9, 30) } };
  w.beads['garden-1'] = { id: 'garden-1', status: 'open', labels: ['state-merged'], metadata: { merged_pr: 10, merged_at: T(9) } };
  w.fail = 'marketplace';
  assert.match(w.look(T(9, 30)), /Upgrade FAILED/);
  w.fail = true;
  w.look(T(11));
  assert.deepEqual(w.mail(), [], 'a failed upgrade installed nothing');
  w.fail = false;
  w.look(T(13));
  const [m, ...more] = w.mail();
  assert.deepEqual([more.length, m.to, Boolean(m.quiet)], [0, 'delivery-lead', false]);
  assert.match(m.message, new RegExp(`Release 0\\.65\\.19 of the plugin \\(commit ${sha}\\) is installed .*: garden-1\\. .*evidence\\.js state <item> deployed --sha ${sha} --version 0\\.65\\.19\\.`));
  // a folder that is behind again (put back by hand) brings a second full upgrade, and no second message
  w.h.set(w.h.garden.dirs.builder, '0.65.18');
  w.look(T(15));
  assert.equal(w.mail().length, 1);
  // main goes on: an item merged after the installed release is not in it, and is not named for it
  const later = world();
  later.merged(10, later.publish('0.65.19', [['reviewed (#10)']])[0]);
  later.look(T(10));
  later.merged(11, later.publish('0.65.19', [['after the release (#11)']])[0]);
  later.beads['garden-3'] = { id: 'garden-3', status: 'open', labels: ['state-merged'], metadata: { merged_pr: 11, merged_at: T(10, 30) } };
  HO.queue(later.h.garden.root, { bead: 'garden-3', step: 'deploy', to: 'delivery-lead', from: 'delivery-lead', pr: 11, sha, at: T(10, 30) });
  later.look(T(11, 30));
  assert.deepEqual(later.mail(), []);
  // nothing waits for a deploy: nothing to tell
  const n = world();
  n.merged(10, n.publish('0.65.19', [['reviewed (#10)']])[0]);
  n.look(T(10));
  assert.deepEqual(n.mail(), []);
});

test('the release is told at a later look too: after a message that could not be written, and after an install by hand', () => {
  const wait = (w, sha) => { w.merged(10, sha); w.beads['garden-1'] = { id: 'garden-1', status: 'open', labels: ['state-merged'], metadata: { merged_pr: 10, merged_at: T(9) } }; HO.queue(w.h.garden.root, { bead: 'garden-1', step: 'deploy', to: 'delivery-lead', from: 'delivery-lead', pr: 10, sha, at: T(9) }); };
  const w = world();
  wait(w, w.publish('0.65.19', [['reviewed (#10)']])[0]);
  const queue = IB.queue;
  IB.queue = () => { throw new Error('no space left'); };
  try { assert.match(w.look(T(10)), /^Release 0\.65\.19 is installed, and its Delivery Manager could not be told \(no space left\); the next look tries again\.$/m); } finally { IB.queue = queue; }
  const installs = w.installs;
  assert.match(w.look(T(11, 1)), /^Release 0\.65\.19 is installed: delivery-lead is told to record the deploy of garden-1\.$/m);
  w.look(T(12, 2));
  assert.deepEqual([w.installs, w.mail().length], [installs, 1], 'nothing is installed again, and it is told once');
  // by hand, before any look
  const m = world();
  wait(m, m.publish('0.65.19', [['reviewed (#10)']])[0]);
  m.refresh();
  for (const d of m.h.all) { m.put(d); m.h.prepared(d, '0.65.19'); }
  m.look(T(10));
  m.look(T(11, 1));
  assert.deepEqual([m.installs, m.mail().map((x) => x.summary)], [0, ['release 0.65.19 is installed']]);
});

test('an install no upgrade reaches is one open warning with the command that removes it, until it is gone', () => {
  const w = world();
  const put = (extra) => { const j = JSON.parse(fs.readFileSync(w.ip, 'utf8')); j.plugins[KEY] = j.plugins[KEY].filter((e) => e.scope === 'local'); delete j.plugins['delivery@other']; extra(j.plugins); fs.writeFileSync(w.ip, JSON.stringify(j)); };
  const open = () => Wn.list(w.h.acme.root).filter((x) => x.kind === 'install-uncovered' && !x.acked_by).map((x) => x.detail);
  put((p) => { p[KEY].push({ scope: 'user', version: '0.65.1' }); p['delivery@other'] = [{ scope: 'local', projectPath: '/a/b', version: '0.1.0' }]; });
  w.look(T(10));
  w.look(T(11, 1));
  assert.deepEqual(open(), [`${KEY} 0.65.1 is installed for every project of this user, which no upgrade changes. To remove it, from a terminal: claude plugin uninstall ${KEY} --scope user; delivery@other 0.1.0 is installed for /a/b (local scope), which no upgrade changes. To remove it, from a terminal: cd /a/b && claude plugin uninstall delivery@other --scope local`]);
  const v = require('../versions.js').main([], { who: { root: w.h.acme.root, roleId: 'chief-of-staff' }, config: w.h.config, live: [], rootDeps: w.h.rootDeps, env: {} });
  assert.match(v.out, /not reached by any upgrade \(not counted against the teams\):\n {2}delivery@ai-augmentation-systems 0\.65\.1 is installed for every project/);
  assert.equal(v.code, 0, v.out);
  // another project's pass makes the later looks: still one warning, and ended once the install is gone
  const all = () => [w.h.acme.root, w.h.garden.root].map((r) => Wn.list(r).filter((x) => x.kind === 'install-uncovered' && !x.acked_by).length);
  w.look(T(12, 2), w.h.garden.root);
  assert.deepEqual(all(), [1, 0]);
  put(() => {});
  w.look(T(13, 2), w.h.garden.root);
  assert.deepEqual(all(), [0, 0]);
});

test('a warning of the job that used to install by the review record is ended by the next look', () => {
  const w = world();
  Wn.record(w.h.garden.root, { kind: 'install-refused', rule: 'x', detail: 'self-update 0.65.1 refused', raisedBy: 'watchdog', instance: Wn.JOB, now: T(9) });
  w.look(T(10));
  assert.deepEqual(Wn.list(w.h.garden.root).filter((x) => x.kind === 'install-refused' && !x.acked_by), []);
  assert.ok(WD.logRows(w.h.acme.root).some((x) => x.type === 'upgrade'));
});
