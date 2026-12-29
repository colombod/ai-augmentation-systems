// scripts/products.test.js — the per-product view of work in flight (products.js, lib/product-view.js)
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { main } = require('./products.js');
const PV = require('./lib/product-view.js');
const R = require('./lib/reviews.js');

const SHA_INSTALLED = 'a'.repeat(40);
const SHA_MERGE = 'c'.repeat(40);
const SHA_DEPLOYED = 'd'.repeat(40);

function project(name, repo) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `products-${name}-`)));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: name, prefix: name, bd_host: 'pc', product_github: repo, roles: [] }));
  fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
  return root;
}

const bead = (id, over = {}) => ({ id, title: `work ${id}`, status: 'open', assignee: null, labels: [], metadata: {}, ...over });

// one product's records: beads in each state, an open pull request, a merge on record, owner steps and questions
function records(name) {
  const p = (s) => `${name}-${s}`;
  return {
    beads: [
      bead(p('1'), { status: 'in_progress', assignee: `dev@pc/builder-${name}`, labels: ['story', 'state-merged'], metadata: {} }),
      bead(p('2'), { status: 'blocked', assignee: 'dev@pc/delivery-lead', title: `waits on ${name} sign-in` }),
      bead(p('3'), { status: 'open', labels: ['story', 'state-merged'], metadata: { merged_pr: '21', merged_sha: SHA_MERGE } }),
      bead(p('4'), { status: 'open', labels: ['story', 'state-deployed'], metadata: { merged_pr: '20', merged_sha: SHA_INSTALLED, deployed_sha: SHA_DEPLOYED } }),
      bead(p('5'), { status: 'closed', labels: ['story', 'state-verified'], metadata: { deployed_sha: SHA_DEPLOYED }, proven: true }),
    ],
    prs: [{ number: 22, title: `${name} change`, headRefName: `team/builder-${name}`, headRefOid: 'e'.repeat(40), isDraft: false, body: `Refs ${p('1')}` }],
    steps: [{ id: `o-${name}-1`, kind: 'signin', what: `Sign in to the ${name} store` }],
    questions: [{ id: `q-${name}-1`, text: `Ship ${name} to everyone?` }],
    verdicts: { [p('4')]: { ok: false, criteria: [{ n: 1, row: `ev-${p('4')}-1` }, { n: 2, why: 'no pass row' }] } },
  };
}

function memStore(list) {
  return {
    list({ label, all } = {}) {
      return list.filter((b) => (all || b.status !== 'closed') && (!label || b.labels.includes(label))).map((b) => JSON.parse(JSON.stringify(b)));
    },
    show(id) { return list.find((b) => b.id === id) || null; },
  };
}

// fakes for every source, over the records of each product root
function fakes(products, { market = {} } = {}) {
  const byRoot = new Map(products.map((p) => [p.root, p]));
  const byRepo = new Map(products.map((p) => [p.repo, p]));
  const installed = { version: 2, plugins: {} };
  const markets = {};
  for (const p of products) {
    const m = `${p.name}-market`;
    markets[m] = { source: { source: 'github', repo: p.repo }, installLocation: `/cfg/plugins/marketplaces/${m}` };
    installed.plugins[`${p.name}@${m}`] = [{ scope: 'user', installPath: `/cache/${p.name}`, version: '1.2.3', gitCommitSha: SHA_INSTALLED }];
  }
  Object.assign(markets, market);
  return {
    configDir: '/cfg',
    readFile: (f) => {
      if (f === path.join('/cfg', 'plugins', 'installed_plugins.json')) return JSON.stringify(installed);
      if (f === path.join('/cfg', 'plugins', 'known_marketplaces.json')) return JSON.stringify(markets);
      const e = new Error(`ENOENT: no such file or directory, open '${f}'`); e.code = 'ENOENT'; throw e;
    },
    bdFor: (root) => memStore(byRoot.get(root).rec.beads),
    gh: (args) => { const p = byRepo.get(args[args.indexOf('-R') + 1]); return p ? { status: 0, stdout: JSON.stringify(p.rec.prs) } : { status: 1, stderr: 'no such repo' }; },
    git: () => ({ status: 1 }),
    ownerSteps: (root) => byRoot.get(root).rec.steps,
    questions: (root) => byRoot.get(root).rec.questions,
    checkOf: (root, b) => byRoot.get(root).rec.verdicts[b.id] || { ok: true, criteria: [] },
    findRoot: () => null,
  };
}

// hjx.1.6.8.3: the output's first line prints the fixture's folder, products-<name>-<6 random characters>,
// so a substring check for "alpha-5" failed whenever the random part began with 5 (about 1 run in 62, CI's
// red on main 2026-11-07). A bead is named as a whole word, never as the start of a folder name.
const namesBead = (out, id) => new RegExp(`(^|[^\\w-])${id.replace(/[-.]/g, '\\$&')}(?![\\w-])`, 'm').test(String(out));

function product(name) {
  const repo = `owner/${name}-repo`;
  const root = project(name, repo);
  R.append(root, 21, { type: 'merged', repo, merge_commit: SHA_MERGE, at: '2026-11-01T00:00:00Z' }, 'delivery-lead');
  return { name, repo, root, rec: records(name) };
}

test('hjx.1.6.8.3: a fixture folder whose random name starts with the id of a verified story does not read as that story', () => {
  const a = product('alpha');
  const moved = path.join(path.dirname(a.root), `products-alpha-5${path.basename(a.root).slice(-6)}`);
  fs.renameSync(a.root, moved);
  a.root = moved;
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`root ${moved}`), 'the folder name is printed, carrying the story id as its start');
  assert.ok(!namesBead(r.out, 'alpha-5'), r.out);
  // and the check still sees a real mention of the bead
  assert.ok(namesBead(`${r.out}\n[alpha] open work: alpha-5 open`, 'alpha-5'));
});

test('9cp.1 c1: the command prints all five sections for a product, each line citing its record', () => {
  const a = product('alpha');
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  const lines = r.out.split('\n');
  const has = (re) => assert.ok(lines.some((l) => re.test(l)), `no line matches ${re}\n${r.out}`);
  // 1. open work with its owner and state
  has(/^\[alpha\] open work: alpha-1 in_progress, owner dev@pc\/builder-alpha, state labelled merged, no record: work alpha-1$/);
  has(/^\[alpha\] open work: alpha-2 blocked, owner dev@pc\/delivery-lead, state none/);
  // 2. pull requests in review, by number and head
  has(/^\[alpha\] in review: PR #22 at eeeeeeeeeeee on team\/builder-alpha, review no review requested, refs alpha-1: alpha change$/);
  // 3. merged, not installed: the bead, its PR and merge sha, the installed version and sha
  has(/^\[alpha\] merged, not installed: alpha-3 PR #21 merge cccccccccccc; install 1\.2\.3 at aaaaaaaaaaaa: the install does not contain it$/);
  // 4. installed, not checked: the bead, the deployed sha, the evidence row and the missing criterion
  has(/^\[alpha\] installed, not checked: alpha-4 deployed at dddddddddddd: criterion 1 pass ev-alpha-4-1; criterion 2 no pass row$/);
  // 5. blockers, owner steps and owner questions
  has(/^\[alpha\] blocker: alpha-2 blocked, owner dev@pc\/delivery-lead: waits on alpha sign-in$/);
  has(/^\[alpha\] owner step: o-alpha-1 signin: Sign in to the alpha store$/);
  has(/^\[alpha\] owner question: q-alpha-1 Ship alpha to everyone\?$/);
  // the install line names its record
  has(/^\[alpha\] install: alpha@alpha-market 1\.2\.3 at aaaaaaaaaaaa \(installed_plugins\.json\)$/);
  // a verified story and a merge the install contains are not reported as waiting
  assert.ok(!namesBead(r.out, 'alpha-5'), r.out);
  // every product line cites a record: a bead id, a PR number, a sha, an evidence or owner record, or the source read
  const cite = /alpha-\d|PR #\d+|[0-9a-f]{12}|\bev-|\bo-alpha|\bq-alpha|\(bd list\)|\(gh pr list|installed_plugins\.json|merged beads against|pass row per criterion|root \//;
  for (const l of lines.filter((x) => x.startsWith('[alpha]'))) {
    if (/^\[alpha\] blockers and owner questions: \d+$/.test(l)) continue;
    assert.match(l, cite, `line cites no record: ${l}`);
  }
});

test('9cp.1 c1: a merge the install contains is installed, and waits on its check, not its install', () => {
  const a = product('alpha');
  const f = fakes([a]);
  f.git = (args) => ({ status: args.includes(SHA_MERGE) ? 0 : 1 });
  f.readFile = ((orig) => (file) => {
    const t = orig(file);
    if (!file.endsWith('known_marketplaces.json')) return t;
    const j = JSON.parse(t);
    j['alpha-market'].installLocation = '/cfg/plugins/marketplaces/alpha-market';
    return JSON.stringify(j);
  })(f.readFile);
  const r = main(['--project', a.root], f);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] installed, not checked: alpha-3 PR #21 merge cccccccccccc is in the install at aaaaaaaaaaaa; no deploy recorded$/m);
  assert.doesNotMatch(r.out, /merged, not installed: alpha-3/);
});

test('9cp.1 c3: with two products configured each line names its product and none crosses products', () => {
  const a = product('alpha');
  const b = product('beta');
  const r = main(['--project', b.root, '--project', a.root], fakes([a, b]));
  assert.equal(r.code, 0, r.out);
  const lines = r.out.split('\n');
  assert.equal(lines[0], 'products: 2: alpha, beta');
  for (const l of lines.slice(1)) {
    const m = /^\[(alpha|beta)\] /.exec(l);
    assert.ok(m, `line names no product: ${l}`);
    const other = m[1] === 'alpha' ? 'beta' : 'alpha';
    assert.ok(!l.includes(other), `a ${m[1]} line names ${other}: ${l}`);
  }
  for (const name of ['alpha', 'beta']) {
    for (const section of ['open work', 'in review', 'merged, not installed', 'installed, not checked', 'blocker', 'owner step', 'owner question']) {
      assert.ok(lines.some((l) => l.startsWith(`[${name}] ${section}: `)), `${name} has no ${section} line`);
    }
  }
  // the lib returns the same separation for the next caller
  const views = PV.readProducts([b.root, a.root], fakes([a, b]));
  assert.deepEqual(views.map((v) => v.product), ['alpha', 'beta']);
  assert.ok(views[0].open.every((x) => x.id.startsWith('alpha-')) && views[1].open.every((x) => x.id.startsWith('beta-')));
});

test('9cp.1 c4: bd failing is named with its product, the other sections print, and the exit is non-zero', () => {
  const a = product('alpha');
  const b = product('beta');
  const f = fakes([a, b]);
  const good = f.bdFor;
  f.bdFor = (root) => (root === a.root ? { list() { throw new Error('bd list --json --limit 0: database not found'); } } : good(root));
  const r = main(['--project', a.root, '--project', b.root], f);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^\[alpha\] SOURCE UNAVAILABLE: bd for product alpha \(open work, merged not installed, installed not checked, blockers\): bd list --json --limit 0: database not found$/m);
  assert.match(r.out, /^\[alpha\] open work: not shown, bd could not be read for product alpha$/m);
  assert.match(r.out, /^\[alpha\] in review: PR #22 /m);
  assert.match(r.out, /^\[alpha\] owner step: o-alpha-1 /m);
  assert.match(r.out, /^\[alpha\] blockers and owner questions: 2 \(incomplete: a source is unavailable\)$/m);
  assert.match(r.out, /^\[beta\] open work: beta-1 /m);
  assert.match(r.out, /^INCOMPLETE: alpha \(bd\) could not be read; the picture above is partial$/m);
});

test('9cp.1 c4: gh failing is named with its product, the other sections print, and the exit is non-zero', () => {
  const a = product('alpha');
  const f = fakes([a]);
  f.gh = () => ({ status: 1, stderr: 'gh: not logged in to any hosts' });
  const r = main(['--project', a.root], f);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^\[alpha\] SOURCE UNAVAILABLE: gh for product alpha \(in review\): gh pr list -R owner\/alpha-repo: gh: not logged in to any hosts$/m);
  assert.match(r.out, /^\[alpha\] in review: not shown, gh could not be read for product alpha$/m);
  assert.match(r.out, /^\[alpha\] open work: alpha-1 /m);
  assert.match(r.out, /^\[alpha\] installed, not checked: alpha-4 /m);
});

test('9cp.1 c4: a missing or unreadable install record is named with its product, and the exit is non-zero', () => {
  const a = product('alpha');
  for (const [broken, why] of [[() => { throw new Error("ENOENT: no such file or directory, open '/cfg/plugins/installed_plugins.json'"); }, /is missing or cannot be read/], [() => '{ not json', /is not JSON/]]) {
    const f = fakes([a]);
    const read = f.readFile;
    f.readFile = (file) => (file.endsWith('installed_plugins.json') ? broken() : read(file));
    const r = main(['--project', a.root], f);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`^\\[alpha\\] SOURCE UNAVAILABLE: install record for product alpha \\(merged not installed, installed not checked\\): the install record /cfg/plugins/installed_plugins.json ${why.source}`, 'm'));
    assert.match(r.out, /^\[alpha\] merged, not installed: not shown, the install record could not be read for product alpha$/m);
    assert.match(r.out, /^\[alpha\] open work: alpha-1 /m);
    assert.match(r.out, /^\[alpha\] in review: PR #22 /m);
  }
  // an install record that holds nothing from the product's repository cannot tell what is installed either
  const f = fakes([a]);
  const read = f.readFile;
  f.readFile = (file) => (file.endsWith('installed_plugins.json') ? JSON.stringify({ version: 2, plugins: {} }) : read(file));
  const r = main(['--project', a.root], f);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^\[alpha\] SOURCE UNAVAILABLE: install record for product alpha .*no install of a plugin from owner\/alpha-repo$/m);
});

test('9cp.1 c4: the owner queue or the operator records failing is named, and the exit is non-zero', () => {
  const a = product('alpha');
  const f = fakes([a]);
  f.questions = () => { throw new Error('the operator records could not be read (1 problem: chain broken)'); };
  const r = main(['--project', a.root], f);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^\[alpha\] SOURCE UNAVAILABLE: operator records for product alpha \(blockers and owner questions\): /m);
  assert.match(r.out, /^\[alpha\] owner step: o-alpha-1 /m);
});

// the real command in its own process, with fake bd and gh on PATH and an install record on disk
function onDisk(p) {
  fs.mkdirSync(path.join(p.root, '.beads'), { recursive: true });
  const issues = Object.fromEntries(p.rec.beads.map((b) => [b.id, { ...b, type: 'task' }]));
  fs.writeFileSync(path.join(p.root, '.beads', 'fake-store.json'), JSON.stringify({ issues, deps: [] }));
}

test('9cp.1 c2: two runs over the same records, in other processes and directories, print the same bytes', () => {
  const a = product('alpha');
  const b = product('beta');
  onDisk(a);
  onDisk(b);
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'products-cfg-'));
  fs.mkdirSync(path.join(cfg, 'plugins'));
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'alpha@alpha-market': [{ scope: 'user', version: '1.2.3', gitCommitSha: SHA_INSTALLED, installPath: '/x' }] } }));
  fs.writeFileSync(path.join(cfg, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'alpha-market': { source: { source: 'github', repo: a.repo } } }));
  const ghStore = path.join(cfg, 'gh.json');
  fs.writeFileSync(ghStore, JSON.stringify({ repo: a.repo, prs: { 22: { title: 'alpha change', headRefName: 'team/builder-alpha', headRefOid: 'e'.repeat(40), isDraft: false, body: 'Refs alpha-1' } } }));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(DELIVERY_|BEADS_|BD_)/.test(k)) env[k] = v;
  Object.assign(env, { PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, BD_FAKE_STORE: 'beads-dir', GH_FAKE_STORE: ghStore, CLAUDE_CONFIG_DIR: cfg });
  const run = (cwd, other) => spawnSync(process.execPath, [path.join(__dirname, 'products.js'), '--project', other], { cwd, env, encoding: 'utf8' });
  const first = run(a.root, b.root);
  // a later session, elsewhere, after a restart
  const second = run(b.root, a.root);
  assert.ok(first.stdout.length > 0, first.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.equal(second.status, first.status);
  // beta's gh repository and install are not in the fakes: named, and the exit says the picture is partial
  assert.equal(first.status, 1, first.stdout);
  assert.match(first.stdout, /^\[alpha\] open work: alpha-1 in_progress/m);
  assert.match(first.stdout, /^\[alpha\] in review: PR #22 /m);
  assert.match(first.stdout, /^\[alpha\] installed, not checked: alpha-4 deployed at dddddddddddd: the story has no acceptance criteria$/m);
  assert.match(first.stdout, /^\[beta\] SOURCE UNAVAILABLE: gh for product beta /m);
  assert.match(first.stdout, /^\[beta\] open work: beta-1 in_progress/m);
  // no clock in the output
  assert.doesNotMatch(first.stdout, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
});

test('9cp.1 c5: the Chief of Staff brief starts every session and every briefing from products.js', () => {
  const brief = fs.readFileSync(path.join(__dirname, '..', 'roles', 'chief-of-staff.md'), 'utf8');
  const para = brief.split('\n').find((l) => l.includes('scripts/products.js'));
  assert.ok(para, 'the brief names no products.js command');
  assert.ok(para.includes('`node ${CLAUDE_PLUGIN_ROOT}/scripts/products.js`'), para);
  assert.match(para, /Start every session and every briefing from the work in flight/);
  assert.match(para, /first command of every session, and the first of every briefing/);
  // and the command is in its lane: the read group every role holds, beside team-status.js
  const groups = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'lane-groups.json'), 'utf8'));
  assert.ok(groups.read.some((g) => g.first === 'node' && g.arg_prefix === '${CLAUDE_PLUGIN_ROOT}/scripts/products.js' && !g.sub), 'products.js is not in the read lane group');
  assert.match(brief, /^lane_bash: read,/m);
});

// the review state of an open pull request is read against the head gh reports now
test('9cp.1 c1: an open PR shows its review state on its current head, and a pass on an older head is stale', () => {
  const reviewed = (head) => {
    const a = product('alpha');
    R.append(a.root, 22, { type: 'request', repo: a.repo, head, owner: 'builder-alpha', beads: ['alpha-1'], at: '2026-11-01T00:00:00Z' }, 'delivery-lead');
    R.append(a.root, 22, { type: 'review', repo: a.repo, head, kind: 'independent', reviewer: 'agent-1', result: 'pass', at: '2026-11-01T01:00:00Z' }, 'delivery-lead');
    return main(['--project', a.root], fakes([a]));
  };
  const now = reviewed('e'.repeat(40));
  assert.equal(now.code, 0, now.out);
  assert.match(now.out, /^\[alpha\] in review: PR #22 at eeeeeeeeeeee on team\/builder-alpha, review passed, refs alpha-1: alpha change$/m);
  const old = reviewed('b'.repeat(40));
  assert.equal(old.code, 0, old.out);
  assert.match(old.out, /^\[alpha\] in review: PR #22 at eeeeeeeeeeee on team\/builder-alpha, review stale, refs alpha-1: alpha change$/m);
  assert.doesNotMatch(old.out, /review passed/);
});

test('9cp.1 c1: a deployed story whose check is complete is not listed as installed, not checked', () => {
  const a = product('alpha');
  a.rec.beads.push(bead('alpha-6', { status: 'open', labels: ['story', 'state-deployed'], metadata: { merged_pr: '19', deployed_sha: SHA_DEPLOYED } }));
  a.rec.verdicts['alpha-6'] = { ok: true, criteria: [{ n: 1, row: 'ev-alpha-6-1' }] };
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] installed, not checked: alpha-4 /m);
  assert.doesNotMatch(r.out, /installed, not checked: alpha-6/);
  assert.match(r.out, /^\[alpha\] open work: alpha-6 open/m);
});

test('9cp.1 c1: a follow-up merge on a deployed story the install does not hold is merged, not installed', () => {
  const a = product('alpha');
  const SHA_FOLLOW = 'f'.repeat(40);
  // alpha-4 was deployed at SHA_DEPLOYED; a later pull request on the same story merged at SHA_FOLLOW
  a.rec.beads[3].metadata.merged_pr = '23';
  R.append(a.root, 23, { type: 'merged', repo: a.repo, merge_commit: SHA_FOLLOW, at: '2026-11-02T00:00:00Z' }, 'delivery-lead');
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] merged, not installed: alpha-4 PR #23 merge ffffffffffff; install 1\.2\.3 at aaaaaaaaaaaa: the install does not contain it$/m);
  assert.doesNotMatch(r.out, /installed, not checked: alpha-4/);
});

test('9cp.1 c1: a follow-up merge on a verified story the install does not hold is merged, not installed', () => {
  const a = product('alpha');
  const SHA_FOLLOW = 'f'.repeat(40);
  // alpha-4 was verified (it keeps state-deployed); a later pull request on the same story merged at SHA_FOLLOW
  a.rec.beads[3].labels.push('state-verified');
  a.rec.beads[3].proven = true;
  a.rec.beads[3].metadata.merged_pr = '23';
  R.append(a.root, 23, { type: 'merged', repo: a.repo, merge_commit: SHA_FOLLOW, at: '2026-11-02T00:00:00Z' }, 'delivery-lead');
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] merged, not installed: alpha-4 PR #23 merge ffffffffffff; install 1\.2\.3 at aaaaaaaaaaaa: the install does not contain it$/m);
  assert.doesNotMatch(r.out, /installed, not checked: alpha-4/);
});

test('9cp.1 c1: a pull request with two merged rows is judged on the latest', () => {
  const a = product('alpha');
  const SHA_FOLLOW = 'f'.repeat(40);
  a.rec.beads[3].metadata.merged_pr = '23';
  R.append(a.root, 23, { type: 'merged', repo: a.repo, merge_commit: SHA_INSTALLED, at: '2026-11-01T00:00:00Z' }, 'delivery-lead');
  R.append(a.root, 23, { type: 'merged', repo: a.repo, merge_commit: SHA_FOLLOW, at: '2026-11-02T00:00:00Z' }, 'delivery-lead');
  const f = fakes([a]);
  f.git = (args) => ({ status: args.includes(SHA_FOLLOW) ? 1 : 0 });
  const r = main(['--project', a.root], f);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] merged, not installed: alpha-4 PR #23 merge ffffffffffff;/m);
});

test('9cp.1 c1: a merged story that still carries a deployed sha is in one of the two sections, never neither', () => {
  const a = product('alpha');
  // alpha-3 merged PR 21 after an earlier deploy: state-merged with a deployed_sha
  a.rec.beads[2].metadata.deployed_sha = SHA_DEPLOYED;
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] merged, not installed: alpha-3 PR #21 merge cccccccccccc; install 1\.2\.3 at aaaaaaaaaaaa: the install does not contain it$/m);
  // and once the install holds that merge, it waits on its check
  const f = fakes([a]);
  f.git = (args) => ({ status: args.includes(SHA_MERGE) ? 0 : 1 });
  const held = main(['--project', a.root], f);
  assert.equal(held.code, 0, held.out);
  assert.match(held.out, /^\[alpha\] installed, not checked: alpha-3 /m);
  assert.doesNotMatch(held.out, /merged, not installed: alpha-3/);
});

test('9cp.1 c1: a cut story is not listed as installed, not checked', () => {
  const a = product('alpha');
  // the cut row is on the evidence ledger; the bead has not (yet) been labelled state-cut
  a.rec.verdicts['alpha-4'] = { ok: true, cut: 'ev-alpha-4-cut', criteria: [] };
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /installed, not checked: alpha-4/);
  assert.match(r.out, /^\[alpha\] installed, not checked: 0 /m);
});

test('9cp.1 c4: a pull request list as long as its limit is named incomplete, and the exit is non-zero', () => {
  const a = product('alpha');
  const pr = (n) => ({ number: n, title: `change ${n}`, headRefName: 'team/b', headRefOid: 'e'.repeat(40), isDraft: false, body: '' });
  a.rec.prs = Array.from({ length: PV.PR_LIMIT }, (_, i) => pr(i + 1));
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`^\\[alpha\\] SOURCE UNAVAILABLE: gh for product alpha \\(in review\\): .*${PV.PR_LIMIT}.*limit`, 'm'));
  assert.match(r.out, /^INCOMPLETE: alpha \(gh\)/m);
  // one fewer than the limit is the whole list
  a.rec.prs = a.rec.prs.slice(1);
  const whole = main(['--project', a.root], fakes([a]));
  assert.equal(whole.code, 0, whole.out);
});

test('9cp.1 c1: an advisory pass counts as the review only where team.json sets review.bots_count', () => {
  const run = (botsCount) => {
    const a = product('alpha');
    const file = path.join(a.root, '.delivery', 'team', 'team.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), review: { bots_count: botsCount } }));
    const head = 'e'.repeat(40);
    R.append(a.root, 22, { type: 'request', repo: a.repo, head, owner: 'builder-alpha', beads: ['alpha-1'], at: '2026-11-01T00:00:00Z' }, 'delivery-lead');
    R.append(a.root, 22, { type: 'review', repo: a.repo, head, kind: 'advisory', reviewer: 'some-bot', result: 'pass', at: '2026-11-01T01:00:00Z' }, 'delivery-lead');
    return main(['--project', a.root], fakes([a]));
  };
  const counted = run(true);
  assert.equal(counted.code, 0, counted.out);
  assert.match(counted.out, /^\[alpha\] in review: PR #22 .*, review passed, /m);
  const ignored = run(false);
  assert.equal(ignored.code, 0, ignored.out);
  assert.match(ignored.out, /^\[alpha\] in review: PR #22 .*, review waiting, /m);
});

test('a story whose state label was taken off is still listed by the merge it records', () => {
  const a = product('alpha');
  a.rec.beads.push(bead('alpha-7', { status: 'open', labels: ['story'], metadata: { merged_pr: '24', merged_at: '2026-11-02T00:00:00Z' } }));
  R.append(a.root, 24, { type: 'merged', repo: a.repo, merge_commit: 'f'.repeat(40), at: '2026-11-02T00:00:00Z' }, 'delivery-lead');
  const r = main(['--project', a.root], fakes([a]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\[alpha\] merged, not installed: alpha-7 PR #24 merge ffffffffffff/m);
  assert.match(r.out, /^\[alpha\] open work: alpha-7 open, owner nobody, state merged:/m);
});
