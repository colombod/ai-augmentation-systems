// scripts/lib/release-record.test.js — what the team that builds the plugin hears from the host's hourly upgrade about a
// release: each change in it with no gated merge on record, once, and that it is installed, once. The upgrade is the real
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
  const w = { h, work, clone, commit, ip, asked: [], pulls: {}, beads: {}, fail: false, gone: false, installs: 0 };
  w.publish = (v, changes) => { const shas = changes.map(([s, f]) => commit(s, f)); version(v); git(work, 'add', '-A'); git(work, 'commit', '-q', '--amend', '--no-edit'); shas[shas.length - 1] = git(work, 'rev-parse', 'HEAD'); git(work, 'push', '-q', 'origin', 'HEAD:main'); return shas; };
  const run = (bin, argv, o) => {
    if (argv[1] === 'marketplace') return { status: w.fail === 'marketplace' ? 1 : 0, stderr: 'no' };
    if (w.fail) return { status: 1, stderr: 'no' };
    w.installs += 1;
    writeInstalls(h.config, [o.cwd], JSON.parse(fs.readFileSync(path.join(clone, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins[0].version);
    return { status: 0 };
  };
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) });
  w.look = (at) => watchdog.autoUpgrade(h.acme.root, { env, home: h.base, now: at, dryRun: false, deps: { live: [], paused: false, refresh, projects: () => ({ lines: [], projects: [] }),
    gh: (args) => { w.asked.push(args.join(' ')); const sha = /commits\/([0-9a-f]+)\/pulls/.exec(args[1])[1]; if (!w.pulls[sha]) throw new Error('gh: not logged in'); return JSON.stringify(w.pulls[sha]); },
    beadOf: (root, id) => { assert.equal(root, h.garden.root); if (!(id in w.beads)) throw new Error('bd: not reached'); return w.beads[id]; },
    upgradeDeps: { run, bin: 'fakeclaude', prepare, live: [], rootDeps: h.rootDeps, runDeps: { ps: () => '' } } } }).join('\n');
  w.mail = (root = h.garden.root) => IB.pending(root).flatMap((m) => m.entries.map((e) => ({ to: m.to, ...e })));
  w.merged = (pr, sha, over = {}) => R.append(h.garden.root, pr, { type: 'merged', repo: REPO, head: 'abc', merged_at: T(9), merge_commit: sha, beads: [], gated: true, by: 'delivery-lead', at: T(9), ...over }, 'delivery-lead');
  return w;
}

test('a release with changes no gated merge is on record for is installed all the same, and the Delivery Manager is told of each, once', () => {
  const w = world();
  const [good, ungated, , forged, , named, unnamed] = w.publish('0.65.19', [['reviewed (#10)'], ['merged past the gate (#11)'], ['not on record (#12)'], ['pushed by hand (#10)'], ['notes (#13)', 'docs/n.md'], ['squashed without its number'], ['nobody knows']]);
  w.merged(10, good);
  w.merged(11, ungated, { gated: false });
  w.pulls[named] = [{ number: 14, merged_at: T(9), merge_commit_sha: named }];
  w.pulls[unnamed] = [{ number: 15, merged_at: T(9), merge_commit_sha: good }];
  w.merged(14, named);
  const out = w.look(T(10));
  assert.ok(w.installs >= w.h.all.length, 'installed');
  const [m, ...more] = w.mail();
  assert.deepEqual([more.length, m.to, m.quiet], [0, 'delivery-lead', true], 'one message, which waits for the next wake');
  assert.deepEqual(m.message.split('\n').filter((l) => l.startsWith('- ')), [
    '- Pull request 11: it was merged without passing the review gate.',
    '- Pull request 12: the review record holds no merge of it by the Delivery Manager.',
    `- Pull request 10: commit ${forged.slice(0, 12)} names it and is not its merge.`,
    `- Commit ${unnamed.slice(0, 12)}: it names no pull request, and GitHub gave none for it.`,
  ]);
  assert.match(out, /^Release 0\.65\.19: Pull request 11: /m);
  assert.equal(w.mail(w.h.acme.root).length, 0, 'the other team hears nothing of it');
  w.look(T(11, 1));
  assert.equal(w.mail().length, 1, 'the next look says nothing again');
  // the release after it: only its own changes are compared, with one that main took meanwhile under the old version
  w.publish('0.65.19', [['no version of its own (#17)']]);
  w.look(T(11, 30));
  w.look(T(12, 2));
  assert.equal(w.mail().length, 1);
  w.publish('0.65.20', [['later (#16)']]);
  w.look(T(13, 3));
  assert.deepEqual(w.mail()[1].message.split('\n').filter((l) => l.startsWith('- ')), [17, 16].map((n) => `- Pull request ${n}: the review record holds no merge of it by the Delivery Manager.`));
});

test('nothing is said where every change passed the gate, or where no team of the host builds the plugin', () => {
  const w = world();
  const [sha] = w.publish('0.65.19', [['reviewed (#10)']]);
  w.merged(10, sha);
  assert.doesNotMatch(w.look(T(10)), /^Release /m);
  assert.deepEqual(w.mail(), []);
  const o = world({ builds: false });
  o.publish('0.65.19', [['nobody reviewed (#10)']]);
  assert.doesNotMatch(o.look(T(10)), /^Release /m);
  assert.ok(o.installs >= o.h.all.length);
  assert.deepEqual([o.mail(), o.mail(o.h.acme.root), o.asked], [[], [], []]);
});

test('changes that cannot be compared are said in one line, and stop no install', () => {
  // the installed commit is not in the marketplace's history (a rewritten main)
  const w = world();
  const j = JSON.parse(fs.readFileSync(w.ip, 'utf8'));
  for (const e of j.plugins[KEY]) e.gitCommitSha = 'a'.repeat(40);
  fs.writeFileSync(w.ip, JSON.stringify(j));
  w.publish('0.65.19', [['x (#10)']]);
  assert.match(w.look(T(10)), /^Release 0\.65\.19: Which changes it holds since 0\.65\.18 could not be read/m);
  assert.equal(w.mail().length, 1);
  assert.ok(w.installs >= w.h.all.length);
  // the Delivery Manager cannot be told: said, and the same changes are compared at the next look, although installed
  const b = world();
  b.publish('0.65.19', [['x (#10)']]);
  b.merged(10, 'b'.repeat(40));
  fs.writeFileSync(path.join(b.h.garden.root, '.delivery', 'watchdog'), 'in the way of the inbox');
  assert.match(b.look(T(10)), /^Release 0\.65\.19 was not compared with the review record \(.*\); the next look tries again\.$/m);
  assert.ok(b.installs >= b.h.all.length);
  fs.unlinkSync(path.join(b.h.garden.root, '.delivery', 'watchdog'));
  assert.match(b.look(T(11, 1)), /^Release 0\.65\.19: Pull request 10: /m);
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
  // nothing waits for a deploy: nothing to tell
  const n = world();
  n.merged(10, n.publish('0.65.19', [['reviewed (#10)']])[0]);
  n.look(T(10));
  assert.deepEqual(n.mail(), []);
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
  put(() => {});
  w.look(T(12, 2));
  assert.deepEqual(open(), []);
});

test('a warning of the job that used to install by the review record is ended by the next look', () => {
  const w = world();
  Wn.record(w.h.garden.root, { kind: 'install-refused', rule: 'x', detail: 'self-update 0.65.1 refused', raisedBy: 'watchdog', instance: Wn.JOB, now: T(9) });
  w.look(T(10));
  assert.deepEqual(Wn.list(w.h.garden.root).filter((x) => x.kind === 'install-refused' && !x.acked_by), []);
  assert.ok(WD.logRows(w.h.acme.root).some((x) => x.type === 'upgrade'));
});
