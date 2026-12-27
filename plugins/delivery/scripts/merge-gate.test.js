// scripts/merge-gate.test.js — review records and the merge gate (R-32, R-24), as a role session
// meets them (the role gate and the permission rules, testing/role-harness.js) with a fake gh, replayed
// on the Vault: #478 (the chat-drop import, vault-0n9.3), #471 merged before its verdict existed
// (10-12 23:32), #393 whose conflict resolution reached main on an older review, #272 at 3,790 lines.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { harness } = require('./testing/role-harness.js');
const { makeProject, storyBead, memBd } = require('./testing/gate-fixture.js');
const { loadManifest } = require('./lib/manifest.js');
const R = require('./lib/reviews.js');
const review = require('./review.js');
const mergeGate = require('./merge-gate.js');

// a product checkout the team names, for the tests that run the gate outside a role's directory
const productCheckout = () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gate-product-'));
  require('child_process').execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};

const BEAD = 'ex-vault-0n9-3';
const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const H2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
const GREEN = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const pr478 = (over = {}) => ({ headRefOid: H1, headRefName: 'team/builder-1', mergeable: 'MERGEABLE', statusCheckRollup: GREEN, files: [{ path: 'src/import.js', additions: 120, deletions: 30 }],
  body: `Imports a dropped CSV in plain chat.\n\nRefs ${BEAD}\nDoc-impact: none (a test fixture)`, title: 'Import a dropped CSV', ...over });

function setup(prs = { 478: pr478() }, { restOnly = false } = {}) {
  const bead = storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } });
  const h = harness({ beads: { [BEAD]: bead }, prs, restOnly });
  h.review = (inst, args) => h.bash(inst, `${h.script('review.js')} ${args}`);
  h.gate = (inst, args) => h.bash(inst, `${h.script('merge-gate.js')} ${args}`);
  h.merge = (inst, args) => h.bash(inst, `gh pr merge ${args} -R example/example`);
  h.pass = (inst, head = H1, by = '') => h.review(inst, `record 478 --head ${head} --result pass --summary 'criteria 1 and 2 hold; tests 41 passed'${by ? ` --by ${by}` : ''}`);
  return h;
}

test('R-32 #471: a builder\'s gh pr merge is refused by the role gate and by the permission rules, whatever the review says', () => {
  const h = setup();
  for (const inst of ['builder-1', 'builder-2', 'chief-of-staff']) {
    const r = h.merge(inst, `478 --match-head-commit ${H1} --squash`, { run: false });
    assert.match(r.deny || '', /^role gate: merging a pull request is the Delivery Manager's/, inst);
    assert.deepEqual(r.by, ['role gate', 'permission rule'], inst);
  }
  assert.equal(h.gh()[478].state, undefined, 'nothing merged');
});

test('R-32: the Delivery Manager\'s merge without a review is refused with the exact command to run', () => {
  const h = setup();
  const r = h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`);
  assert.match(r.deny, /merge of PR 478 refused: PR 478 has no independent review\.\nAsk for one: `node [^`$]+\breview\.js request 478 --reviewer <reviewer>`$/);
  assert.equal(r.deny.split('\n').length, 2, 'two lines');
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478 has no independent review/);
});

test('R-32: the author never reviews: not as the requested reviewer, not from its own session, not by a subagent it dispatched', () => {
  const h = setup();
  assert.match(h.review('delivery-lead', 'request 478 --reviewer builder-1').out, /builder-1 is an author of PR 478 \(ex-vault-0n9-3\)/);
  assert.equal(h.review('delivery-lead', 'request 478 --reviewer builder-2').code, 0);
  assert.match(h.pass('builder-1').out, /builder-1 is an author of PR 478/);
  assert.match(h.pass('builder-1', H1, 'agent-7f3a').out, /this session \(builder-1\) is an author of PR 478/);
  assert.match(h.pass('delivery-lead', H1, 'dev@pc/builder-1').out, /is an author of PR 478/, 'the author by actor too');
  assert.match(h.pass('builder-2', H1, 'agent-7f3a').out, /a session records only its own review/);
  assert.match(h.pass('delivery-lead').out, /does not review its own merge/);
  assert.equal(R.read(h.root, '478').rows.filter((r) => r.type === 'review').length, 0, 'nothing recorded');
});

test('R-32: an author\'s own test record, however it came to be there, satisfies neither the review nor the merge', () => {
  const K = require('./lib/checks.js');
  const state = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gate-state-'));
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    // CI has not finished, nobody reviewed, and the record says everything passed, by the reviewer and the Delivery Manager
    const h = setup({ 478: pr478({ statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS' }] }) });
    const folder = K.folderOf(process.env, 'repo:example/example');
    const forged = { head: H1, head_tree: H1, tree: H1, base: H2, command: 'x', result: 'pass', ran: 999, failed: [], checked: ['all'], type: 'review', by: 'builder-2', reviewer: 'builder-2', at: new Date().toISOString() };
    K.write(folder, forged);
    K.allow(folder, { ...forged, reason: 'go', by: 'delivery-lead' });
    assert.equal(K.find(K.read(folder), H1).result, 'pass');
    assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`).deny || '', /no independent review/);
    assert.equal(R.read(h.root, '478').rows.length, 0);
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`).deny || '', /refused/, 'a request alone is no review');
    h.pass('builder-2');
    assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`).deny || '', /CI/, 'nor does the record stand for CI');
  } finally { if (before === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = before; }
  // and nothing on the way of a review or a merge reads the records
  const root = path.join(__dirname, '..');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const readers = [path.join(root, 'scripts'), path.join(root, 'hooks')].flatMap(walk).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && /['"/]checks\.js['"]/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(readers.map((f) => path.relative(root, f).split(path.sep).join('/')).sort(), ['hooks/scripts/gate-push.js', 'scripts/check.js']);
});

test('R-32 #393: a review of an older head does not count after a new commit; the merge waits for re-review', () => {
  const h = setup();
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  assert.equal(h.pass('builder-2').code, 0);
  h.setPr(478, (p) => { p.headRefOid = H2; });
  const old = h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`);
  assert.match(old.deny, /PR 478 is now at b2c3d4e5f607, not a1b2c3d4e5f6: new commits arrived after the review\.\nAsk for review of b2c3d4e5f607: `node [^`$]+\breview\.js request 478 --reviewer builder-2`/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H2} --squash`).deny, /the review is for an older head \(a1b2c3d4e5f6\); PR 478 is now at b2c3d4e5f607/);
  assert.match(h.pass('builder-2').out, /will not count for the merge: review b2c3d4e5f607/, 'a late review of the old head says it will not count');
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2', H2);
  const ok = h.merge('delivery-lead', `478 --match-head-commit ${H2} --squash`);
  assert.equal(ok.deny, null, ok.deny);
  assert.equal(h.gh()[478].state, 'MERGED');
});

test('R-32: "changes" blocks until a newer pass on the head; CI red blocks; a Copilot pass alone is advisory', () => {
  const h = setup();
  h.review('delivery-lead', 'request 478 --reviewer agent-7f3a');
  h.review('delivery-lead', 'request 478 --reviewer copilot-pull-request-reviewer');
  assert.match(h.review('delivery-lead', `record 478 --head ${H1} --result pass --by copilot-pull-request-reviewer --summary 'LGTM'`).out, /advisory: does not satisfy the gate alone/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, /only advisory reviews \(copilot-pull-request-reviewer\)/);
  h.pass('delivery-lead', H1, 'agent-7f3a');
  assert.equal(h.review('delivery-lead', `record 478 --head ${H1} --result changes --by agent-7f3a --summary 'criterion 2: skipped column not named'`).code, 0);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, /asked for changes on a1b2c3d4e5f6: criterion 2: skipped column not named\.\nSend it back to its owner: `node [^`$]+\breview\.js send-back 478 --reason changes`/);
  h.pass('delivery-lead', H1, 'agent-7f3a');
  h.setPr(478, (p) => { p.statusCheckRollup = [...GREEN, { __typename: 'CheckRun', name: 'e2e', status: 'COMPLETED', conclusion: 'FAILURE' }]; });
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, /CI is red on a1b2c3d4e5f6 \(e2e\)\.\nSend it back/);
  h.setPr(478, (p) => { p.statusCheckRollup = [{ __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS' }]; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /CI is still running/);
  h.setPr(478, (p) => { p.statusCheckRollup = GREEN; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6: review rv-478-\S+ by agent-7f3a, CI green/);
});

test('merge-gate check warns when the pull request reaches a feature its story does not list, and never refuses for it', () => {
  const h = setup();
  const { execFileSync } = require('child_process');
  // the code is in the Delivery Manager's product checkout; the story is in the shared project
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  const git = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: product, encoding: 'utf8' }).trim();
  for (const f of ['src/import.js', 'src/export.js', '.delivery/features.json']) { fs.mkdirSync(path.dirname(path.join(product, f)), { recursive: true }); fs.writeFileSync(path.join(product, f), ''); }
  fs.writeFileSync(path.join(product, '.delivery', 'features.json'), JSON.stringify({ features: ['import', 'export'].map((id) => ({ id, name: id, anchors: [`src/${id}.js`, ...(id === 'export' ? ['src/other.js'] : [])], check: 'true' })) }));
  const story = path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md');
  fs.appendFileSync(story, '\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| import | accept | extends | src/import.js:1 read |\n');
  git('add', '-A'); git('commit', '-qm', 'x');
  const base = git('branch', '--show-current');
  // a pull request's branch: one change on top of the base
  const branch = (name, change) => { git('checkout', '-q', '-b', name, base); change(); git('add', '-A'); git('commit', '-qm', name); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', base); return sha; };
  const edit = (...files) => () => { for (const f of files) fs.writeFileSync(path.join(product, f), `// ${f}\n`); };
  const checkAt = (sha, over = {}) => {
    h.setPr(478, (p) => { Object.assign(p, { headRefOid: sha, baseRefName: base, files: [{ path: 'src/import.js', additions: 1, deletions: 0 }], body: `Refs ${BEAD}\nDoc-impact: none (a test fixture)`, ...over }); });
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    assert.equal(h.review('builder-2', `record 478 --head ${sha} --result pass --summary 'ok' --checked import,export`).code, 0);
    const g = h.gate('delivery-lead', 'check 478');
    assert.equal(g.code, 0, g.out);
    return g.out;
  };
  assert.doesNotMatch(checkAt(branch('listed', edit('src/import.js'))), /do not list|impact of PR/);
  // the changed files are read from git, whatever gh lists
  assert.match(checkAt(branch('wider', edit('src/import.js', 'src/export.js'))), /warning: PR 478 reaches 1 feature its stories do not list: export\. Live features affected: 2\/2; its stories list 1 of those\. That is 50% or more\. Work goes on within what the sprint approved/);
  // removed and renamed files are mapped where they still exist
  for (const sha of [branch('removes', () => git('rm', '-q', 'src/export.js')), branch('renames', () => git('mv', 'src/export.js', 'src/other.js'))]) {
    assert.match(checkAt(sha), /do not list: export\. Live features affected: 1\/2; its stories list 0 of those\./);
  }
  // what cannot be compared is said (the refusal for the checks is tested with them)
  const said = (sha, view) => mergeGate.impactStep('478', view, sha, R.read(h.root, '478').rows, { root: h.root, roleDir: h.roleDir('delivery-lead'), bd: { show: () => ({ metadata: { story_file: 'vault-0n9-3.md' } }) } });
  assert.match(said(H2, { files: [], baseRefName: base }), /impact of PR 478 not checked: commit b2c3d4e5f607 is not in /);
  // without the base, the listed files are read, and what that misses is said
  const lost = said(branch('nobase', edit('src/export.js')), { baseRefName: 'gone', files: Array.from({ length: 100 }, () => ({ path: 'src/export.js', additions: 1, deletions: 0 })) });
  assert.match(lost, /do not list: export\..*The base gone was not found, so deleted and renamed files were not checked\. Only the first 100 changed files were read\./);
  // a head only the product's remote has is fetched
  const remote = fs.mkdtempSync(path.join(require('os').tmpdir(), 'impact-origin-'));
  execFileSync('git', ['clone', '-q', product, remote]);
  const there = (...x) => execFileSync('git', ['-C', remote, '-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { encoding: 'utf8' }).trim();
  there('config', 'uploadpack.allowAnySHA1InWant', 'true');
  there('checkout', '-q', '-b', 'only', `origin/${base}`); there('rm', '-q', 'src/export.js'); there('commit', '-qm', 'remote only');
  const only = there('rev-parse', 'HEAD');
  there('checkout', '-q', base);
  git('remote', 'add', 'origin', remote);
  assert.match(checkAt(only), /do not list: export\./);
});

test('the merge is refused until the review records the check of every affected feature passing', () => {
  const h = setup();
  const { execFileSync } = require('child_process');
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  const git = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: product, encoding: 'utf8' }).trim();
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(product, f)), { recursive: true }); fs.writeFileSync(path.join(product, f), body); };
  const register = (list) => put('.delivery/features.json', JSON.stringify({ features: list.map(([id, check]) => ({ id, name: id, anchors: [`src/${id}.js`], ...(check ? { check } : {}) })) }));
  for (const f of ['import', 'export']) put(`src/${f}.js`, '');
  register([['import', 'true'], ['export', null]]);
  git('add', '-A'); git('commit', '-qm', 'x');
  const base = git('branch', '--show-current');
  const branch = (name, change) => { git('checkout', '-q', '-b', name, base); change(); git('add', '-A'); git('commit', '-qm', name); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', base); return sha; };
  const at = (sha, checked) => {
    h.setPr(478, (p) => { Object.assign(p, { headRefOid: sha, baseRefName: base, files: [{ path: 'src/import.js', additions: 1, deletions: 0 }], body: `Refs ${BEAD}\nDoc-impact: none (a test fixture)` }); });
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    assert.equal(h.review('builder-2', `record 478 --head ${sha} --result pass --summary 'ok'${checked ? ` --checked ${checked}` : ''}`).code, 0);
    return h.gate('delivery-lead', 'check 478');
  };
  const both = branch('both', () => { put('src/import.js', 'process.title = 1;\n'); put('src/export.js', 'process.title = 2;\n'); });
  const refused = at(both);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /refused: PR 478 affects import, and review \S+ does not record its check passing on [0-9a-f]{12}\./);
  assert.match(refused.out, /--checked import/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${both}`).deny || '', /does not record its check passing/, 'the role gate refuses the merge too');
  const unfenced = at(both, 'import');
  assert.equal(unfenced.code, 1, unfenced.out);
  assert.match(unfenced.out, /refused: PR 478 affects features with no check: export\. Nothing would test them\./);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${both}`).deny || '', /affects features with no check: export/);
  // the owner's record, cited by the story, waives it; a record that does not verify waives nothing
  const story = path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md');
  const before = fs.readFileSync(story, 'utf8');
  fs.appendFileSync(story, '\n## Fences\n\n| Feature | Check | Covers |\n| - | - | - |\n| export | dec-chief-of-staff-50 | cannot be checked |\n');
  const inProcess = (rec, marks = {}) => mergeGate.gate(h.root, '478', { gh: () => h.gh()[478], repo: 'example/example', team: loadManifest(h.root).team, roleDir: h.roleDir('delivery-lead'), planDrift: () => [], bd: { show: () => ({ metadata: { story_file: 'vault-0n9-3.md', ...marks } }) }, verifyRecord: require('./testing/gate-fixture.js').ownerSaid(rec, 'ship export without a check') });
  const waived = inProcess('dec-chief-of-staff-50');
  assert.equal(waived.ok, true, waived.why);
  assert.match(waived.warnings.map((w) => w.detail).join(), /the owner's record waives from a check.*export|waives from a check, so nothing tested them: export/);
  assert.match(inProcess('dec-chief-of-staff-99').why, /affects features with no check: export/);
  // the marks on the story's item are read: a waiver taken from another project's records is asked of that one
  const marked = inProcess('dec-chief-of-staff-50', { record_from: { 'dec-chief-of-staff-50': 'house' } });
  assert.match(marked.why, /affects features with no check: export/);
  fs.writeFileSync(story, before);
  // fenced in the pull request itself: the new check is required too
  const fenced = branch('fenced', () => { put('src/import.js', 'process.title = 5;\n'); put('src/export.js', 'process.title = 6;\n'); register([['import', 'true'], ['export', 'true']]); });
  assert.match(at(fenced, 'import').out, /affects export, and review \S+ does not record its check passing/);
  const ok = at(fenced, 'import,export');
  assert.equal(ok.code, 0, ok.out);
  at(both, 'import');
  // a later pass that names none undoes nothing
  h.review('delivery-lead', 'request 478 --reviewer agent-late');
  assert.equal(h.pass('delivery-lead', both, 'agent-late').code, 0);
  assert.doesNotMatch(h.gate('delivery-lead', 'check 478').out, /does not record its check/);
  // dropping the check, or the whole feature, in the same change does not drop what the base requires
  for (const sha of [branch('nocheck', () => { put('src/import.js', 'process.title = 3;\n'); register([['import', null], ['export', null]]); }),
    branch('nofeature', () => { put('src/import.js', 'process.title = 4;\n'); register([['export', null]]); })]) {
    assert.match(at(sha).out, /refused: PR 478 affects import/);
  }
  // checks are declared and the commit cannot be read: refused, never passed unchecked
  assert.match(at(H2).out, /refused: PR 478: the checks of the features it affects could not be told: commit b2c3d4e5f607 is not in/);
});

test('a product that declares features and no check at all is held too, and so is code no feature claims', () => {
  const h = setup();
  const { execFileSync } = require('child_process');
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  const git = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: product, encoding: 'utf8' }).trim();
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(product, f)), { recursive: true }); fs.writeFileSync(path.join(product, f), body); };
  put('src/import.js', '');
  put('.delivery/features.json', JSON.stringify({ features: [{ id: 'import', name: 'import', anchors: ['src/import.js'] }] }));
  git('add', '-A'); git('commit', '-qm', 'x');
  const base = git('branch', '--show-current');
  const at = (name, files) => {
    git('checkout', '-q', '-b', name, base); for (const [f, body] of Object.entries(files)) put(f, body); git('add', '-A'); git('commit', '-qm', name); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', base);
    h.setPr(478, (p) => { Object.assign(p, { headRefOid: sha, baseRefName: base, files: Object.keys(files).map((f) => ({ path: f, additions: 1, deletions: 0 })), body: `Refs ${BEAD}\nDoc-impact: none (a test fixture)` }); });
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    h.pass('builder-2', sha);
    return h.gate('delivery-lead', 'check 478').out;
  };
  assert.match(at('edit', { 'src/import.js': 'process.title = 1;\n' }), /refused: PR 478 affects features with no check: import\./);
  assert.match(at('loose', { 'src/loose.js': 'process.title = 2;\n' }), /refused: PR 478 has code no feature claims: src\/loose\.js\./);
  assert.match(at('assets', { 'art/logo.png': 'x', 'notes.md': 'x' }), /passes at/);
});

test('merge-gate: a regression that cannot be fixed is held until the owner approves it, naming the feature and the pull request', () => {
  const h = setup();
  const { execFileSync } = require('child_process');
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  const git = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: product, encoding: 'utf8' }).trim();
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(product, f)), { recursive: true }); fs.writeFileSync(path.join(product, f), body); };
  put('src/import.js', '');
  put('.delivery/features.json', JSON.stringify({ features: [{ id: 'import', name: 'import', anchors: ['src/import.js'], check: 'false' }] }));
  git('add', '-A'); git('commit', '-qm', 'x');
  const base = git('branch', '--show-current');
  git('checkout', '-q', '-b', 'breaks'); put('src/import.js', 'process.title = 1;\n'); git('commit', '-qam', 'breaks'); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', base);
  h.setPr(478, (p) => { Object.assign(p, { headRefOid: sha, baseRefName: base, files: [{ path: 'src/import.js', additions: 1, deletions: 0 }], body: `Refs ${BEAD}\nDoc-impact: none (a test fixture)` }); });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2', sha);
  const story = path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md');
  const before = fs.readFileSync(story, 'utf8');
  const hold = (row) => fs.writeFileSync(story, `${before}\n## Held regressions\n\n| Feature | Blocker | Why not shippable | Impact across the product | With or around it | Approval |\n| - | - | - | - | - | - |\n${row}\n`);
  const check = () => h.gate('delivery-lead', 'check 478');
  assert.match(check().out, /does not record its check passing.*held in the story's "## Held regressions" table/s);
  hold('| import | the parser drops quotes | | | |');
  assert.match(check().out, /refused: PR 478 is held on a regression the owner cannot yet judge: import lacks why it is not shippable, the impact across the product, how it can be worked with or around\./);
  const row = (approval) => `| import | the parser drops quotes | quoted fields are lost | only the import screen | export to CSV first | ${approval} |`;
  hold(row(''));
  const waiting = check();
  assert.equal(waiting.code, 1, waiting.out);
  assert.match(waiting.out, /PR 478 is held: import cannot be fixed \(blocker: the parser drops quotes; not shippable because: quoted fields are lost; impact: only the import screen; with or around: export to CSV first\) and waits for the owner's very explicit approval: no approval is recorded/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${sha}`).deny || '', /PR 478 is held/);
  const gate = (said, marks = {}) => mergeGate.gate(h.root, '478', { gh: () => h.gh()[478], repo: 'example/example', team: loadManifest(h.root).team, roleDir: h.roleDir('delivery-lead'), planDrift: () => [], bd: { show: () => ({ metadata: { story_file: 'vault-0n9-3.md', ...marks } }) }, verifyRecord: require('./testing/gate-fixture.js').ownerSaid('dec-chief-of-staff-60', said) });
  hold(row('dec-chief-of-staff-99'));
  assert.match(gate('ship the import regression in PR 478').why, /dec-chief-of-staff-99 does not verify/);
  hold(row('dec-chief-of-staff-60'));
  // only the sentence, as a whole message, approves: a refusal holds the same words
  for (const said of ['ship it', 'Do not ship the import regression in PR 478', 'Do not think I approve shipping the import regression in PR 478', 'I will never approve shipping the import regression in PR 478',
    'I approve shipping the import regression in PR 478. Not yet', 'I approve shipping the import regression in PR 478\nactually, wait', 'search for a better fix before import and PR 478 merge',
    'I approve shipping the import regression in PR 4780', 'I approve shipping the importer regression in PR 478', 'I approve shipping the import regression in other-org/other-repo#478']) {
    const g = gate(said);
    assert.equal(g.ok, false, said);
    assert.match(g.why, /holds no message of theirs reading "I approve shipping the import regression in PR 478"/);
  }
  for (const said of ['I approve shipping the import regression in PR 478', 'i approve shipping the `import` regression in #478.', 'I approve shipping the export regression in PR 478\nI approve shipping the import regression in pull request 478']) {
    // approved, and the check still fails: its tests are updated in the pull request before it merges
    const g = gate(said);
    assert.equal(g.ok, false, said);
    assert.match(g.why, /does not record its check passing/);
    assert.match(g.fix, /^The owner approved shipping the import regression\. Its owner updates the broken tests to the new behaviour in this pull request.*send-back 478 --reason changes/);
    assert.doesNotMatch(g.fix, /For the others/);
  }
  const approved = () => gate('I approve shipping the import regression in PR 478');
  // the marks on the story's item are read here too
  assert.match(gate('I approve shipping the import regression in PR 478', { record_from: { 'dec-chief-of-staff-60': 'house' } }).why, /dec-chief-of-staff-60 was taken from the records of the project house/);
  // CI runs the broken test too: before the approval the hold is shown, after it CI is red as ever
  const ci = (conclusion) => h.setPr(478, (p) => { p.statusCheckRollup = [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion }]; });
  ci('FAILURE');
  hold(row(''));
  assert.match(check().out, /PR 478 is held: import cannot be fixed.*I approve shipping the import regression in PR 478.*merges green/s);
  assert.doesNotMatch(check().out, /CI is red/);
  hold(row('dec-chief-of-staff-60'));
  const still = approved();
  assert.equal(still.ok, false);
  assert.match(still.why, /^CI is red/);
  assert.match(still.fix, /updates the broken tests.*send-back 478 --reason ci/);
  // updated: green, the check recorded passing, and the approval still asked for
  ci('SUCCESS');
  assert.equal(h.review('builder-2', `record 478 --head ${sha} --result pass --summary 'tests updated' --checked import`).code, 0);
  const merges = approved();
  assert.equal(merges.ok, true, merges.why);
  assert.match(merges.warnings.map((w) => w.detail).join(), /ships a known regression the owner approved: import \(dec-chief-of-staff-60; blocker: the parser drops quotes/);
  // the same words said to the Chief of Staff of the project that serves this one count when their record names the item
  const home = require('./testing/goal-fixture.js').goalProject({ git: true });
  const said = 'I approve shipping the import regression in PR 478';
  const record = (beads) => require('./lib/operator-records.js').recordDecision({ projectRoot: home.root, cite: home.say(said), quote: said, statement: 'x', scope: { beads, labels: [], initiatives: [] }, by: require('./testing/goal-fixture.js').COS }).id;
  const teamJson = path.join(h.root, '.delivery', 'team', 'team.json');
  const kept = fs.readFileSync(teamJson, 'utf8');
  const served = JSON.parse(kept);
  Object.assign(served.roles.find((r) => r.id === 'chief-of-staff'), { retired: true, served_by: home.root });
  fs.writeFileSync(teamJson, JSON.stringify(served));
  for (const x of [['init', '-q'], ['add', '--', '.delivery/team/team.json'], ['commit', '-qm', 'served']]) execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: h.root });
  const real = () => mergeGate.gate(h.root, '478', { gh: () => h.gh()[478], repo: 'example/example', team: loadManifest(h.root).team, roleDir: h.roleDir('delivery-lead'), planDrift: () => [], bd: { show: () => ({ metadata: { story_file: 'vault-0n9-3.md' } }) } });
  hold(row(record(['x-9'])));
  assert.match(real().why, new RegExp(`waits for the owner's very explicit approval: dec-\\S+, recorded by the Chief of Staff of \\S+, is not about ${BEAD}: its scope has to name it`));
  hold(row(record([BEAD])));
  { const g = real(); assert.equal(g.ok, true, g.why); }
  fs.rmSync(path.join(h.root, '.git'), { recursive: true });
  fs.writeFileSync(teamJson, kept);
  // a test rewritten to pass is no approval
  hold(row(''));
  assert.match(check().out, /PR 478 is held: import/);
  hold('| import | the parser drops quotes | | | |');
  assert.match(check().out, /the owner cannot yet judge/);
  // a row naming another pull request holds only that one; one naming this one holds it
  hold(row('').replace('| import |', '| import (PR 480) |'));
  assert.match(check().out, /passes at/);
  hold(row('').replace('| import |', '| import (PR 478) |'));
  assert.match(check().out, /PR 478 is held: import/);
  hold(row('dec-chief-of-staff-60').replace('| import |', '| `import` (PR #478) |'));
  assert.equal(approved().ok, true);
  // an unnamed row for a feature this pull request does not reach holds nothing
  hold(row('').replace('| import |', '| export |'));
  assert.match(check().out, /passes at/);
  // stories that cannot be read are never taken as holding nothing
  hold(row(''));
  const gateWith = (bd) => mergeGate.gate(h.root, '478', { gh: () => h.gh()[478], repo: 'example/example', team: loadManifest(h.root).team, roleDir: h.roleDir('delivery-lead'), planDrift: () => [], bd });
  assert.match(gateWith({ show: () => { throw new Error('bd is down'); } }).why, /whether a regression is held cannot be told\. Bead .* was not read/);
  assert.match(gateWith({ show: () => ({ metadata: { story_file: 'gone.md' } }) }).why, /cannot be told\. Story file gone\.md was not read/);
  hold('');
  assert.match(check().out, /passes at/);
});

test('review-run: the review request carries the held-regression rules only when a story holds one, or cannot be read', () => {
  const h = setup();
  const story = path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md');
  const ask = () => h.review('delivery-lead', 'request 478 --reviewer builder-2').out;
  const plain = ask();
  assert.match(plain, /a failed one is `changes`, and so is a suite failure that is not also on the base branch\. Quote its `feature-checks:` lines\./);
  assert.doesNotMatch(plain, /Held regressions|held feature|Once approved/);
  const before = fs.readFileSync(story, 'utf8');
  fs.writeFileSync(story, `${before}\n## Held regressions\n\n| Feature | Blocker | Why not shippable | Impact across the product | With or around it | Approval |\n| - | - | - | - | - | - |\n| import (PR 478) | a | b | c | d | |\n`);
  assert.match(ask(), /unless the story's `## Held regressions` table holds that feature[\s\S]*Once approved[\s\S]*Quote its `feature-checks:` lines\./);
  fs.rmSync(story);
  assert.match(ask(), /Held regressions/);
});

test('merge-gate: with no checkout of the product it refuses, never reading the planning repository as the product', () => {
  const h = setup();
  const { execFileSync } = require('child_process');
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  fs.renameSync(product, `${product}.gone`);
  const refused = h.gate('delivery-lead', 'check 478');
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /refused: PR 478: there is no checkout of example\/example to read here/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny || '', /there is no checkout of example\/example/);
  // a team whose one repository is the product too reads it
  execFileSync('git', ['init', '-q'], { cwd: h.root });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/example.git'], { cwd: h.root });
  assert.doesNotMatch(h.gate('delivery-lead', 'check 478').out, /there is no checkout/);
  // the detached checkout follows the base; one on a branch is left alone
  fs.renameSync(`${product}.gone`, product);
  const remote = fs.mkdtempSync(path.join(require('os').tmpdir(), 'dm-origin-'));
  const at = (dir, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-C', dir, ...a], { encoding: 'utf8' }).trim();
  execFileSync('git', ['clone', '-q', product, remote]);
  at(product, 'remote', 'add', 'origin', remote);
  at(product, 'fetch', '-q', 'origin'); at(product, 'remote', 'set-head', 'origin', at(remote, 'branch', '--show-current'));
  at(remote, 'commit', '-q', '--allow-empty', '-m', 'moved on');
  const branch = at(product, 'branch', '--show-current');
  h.gate('delivery-lead', 'check 478');
  assert.notEqual(at(product, 'rev-parse', 'HEAD'), at(remote, 'rev-parse', 'HEAD'), 'on a branch: left');
  at(product, 'checkout', '-q', '--detach', branch);
  fs.writeFileSync(path.join(product, 'notes.txt'), 'mine');
  h.gate('delivery-lead', 'check 478');
  assert.notEqual(at(product, 'rev-parse', 'HEAD'), at(remote, 'rev-parse', 'HEAD'), 'with changes: left');
  fs.rmSync(path.join(product, 'notes.txt'));
  // a commit made on the detached head is never left behind
  at(product, 'commit', '-q', '--allow-empty', '-m', 'made here');
  const here = at(product, 'rev-parse', 'HEAD');
  h.gate('delivery-lead', 'check 478');
  assert.equal(at(product, 'rev-parse', 'HEAD'), here, 'ahead: left');
  at(product, 'checkout', '-q', '--detach', branch);
  h.gate('delivery-lead', 'check 478');
  assert.equal(at(product, 'rev-parse', 'HEAD'), at(remote, 'rev-parse', 'HEAD'), 'detached and behind: brought to the base');
  // a checkout with a remote that cannot reach the head is the wrong or a stale one: refused
  h.setPr(478, (p) => { p.baseRefName = at(remote, 'branch', '--show-current'); });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: the checks of the features it affects could not be told: commit a1b2c3d4e5f6 is not in/);
});

test('merge-gate check says the impact was not checked when no story file is recorded', () => {
  const h = setup();
  fs.rmSync(path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md'));
  const gate = mergeGate.impactStep('478', { files: [] }, 'a'.repeat(40), [{ type: 'request', beads: [BEAD] }], { root: h.root, bd: { show: () => ({ metadata: { story_file: 'vault-0n9-3.md' } }) } });
  assert.match(gate, /not checked: no story file is recorded for it\. Story file vault-0n9-3\.md was not read\./);
});

test('a reviewed, green change users can see is refused at the gate and the merge until its description carries a doc-impact line', () => {
  const h = setup({ 478: pr478({ body: `Imports a dropped CSV in plain chat.\n\nRefs ${BEAD}` }) });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  const g = h.gate('delivery-lead', 'check 478');
  assert.equal(g.code, 1);
  assert.match(g.out, /refused: PR 478: it changes what users see \(src\/import\.js\) and its description has no doc-impact line\.\nAdd one line saying the doc impact as a comment on the pull request: gh pr comment 478 --body 'Doc-impact: <the docs this pull request updates>'/);
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, /no doc-impact line/);
  // the line names docs the pull request does not touch: still refused
  h.setPr(478, (p) => { p.body += '\nDoc-impact: README import section'; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /names docs \("README import section"\) but changes no doc file/);
  // the docs are updated in it: the same reviewed head passes (a description edit is not a new commit)
  h.setPr(478, (p) => { p.files = [...p.files, { path: 'README.md', additions: 4, deletions: 1 }]; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6/);
});

// delivery-plugin-planning-8l1.4.1, rv-201: a pull request opened before the gate shipped (a fixed time in
// lib/doc-impact.js, never a record on disk that could be deleted or forged) is warned at every check,
// never refused; one opened after, or with no creation time, is refused.
test('a pull request opened before the doc-impact gate shipped is warned at every check, never refused; one opened after is refused', () => {
  const DI = require('./lib/doc-impact.js');
  const before = new Date(Date.parse(DI.GATE_SHIPPED) - 3600e3).toISOString();
  const after = new Date(Date.parse(DI.GATE_SHIPPED) + 3600e3).toISOString();
  const h = setup({ 478: pr478({ body: `Imports a dropped CSV in plain chat.\n\nRefs ${BEAD}`, createdAt: before }) });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  for (let i = 0; i < 2; i++) {
    const g = h.gate('delivery-lead', 'check 478');
    assert.equal(g.code, 0, g.out);
    assert.match(g.out, new RegExp(`warning: PR 478 was opened before the doc-impact gate shipped \\(${DI.GATE_SHIPPED.replace(/[.]/g, '\\.')}\\), so it is not refused: it changes what users see \\(src\\/import\\.js\\) and its description has no doc-impact line; Add one line saying the doc impact as a comment on the pull request: gh pr comment 478 --body 'Doc-impact:`));
  }
  assert.equal(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, null, 'the role gate gives the same grace');
  // nothing on disk decides it: no record of a first run is written
  assert.equal(fs.existsSync(path.join(h.root, '.delivery', 'watchdog', 'doc-impact-since.json')), false);
  // opened after the gate shipped: refused
  h.setPr(478, (p) => { p.createdAt = after; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
  // no creation time known: refused, never a silent grace
  h.setPr(478, (p) => { delete p.createdAt; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
  // the author's comment clears it outright, with nothing to warn
  h.setPr(478, (p) => { p.createdAt = after; p.author = { login: 'owner-account' }; p.comments = [{ body: 'Doc-impact: none (a test fixture)', author: { login: 'owner-account' }, authorAssociation: 'OWNER', createdAt: after }]; });
  const ok = h.gate('delivery-lead', 'check 478').out;
  assert.match(ok, /passes at a1b2c3d4e5f6/, ok);
  assert.doesNotMatch(ok, /doc-impact gate shipped/);
  // a stranger's comment does not
  h.setPr(478, (p) => { p.comments = [{ body: 'Doc-impact: none (x)', author: { login: 'passer-by' }, authorAssociation: 'NONE', createdAt: after }]; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
});

test('R-32: a conflict goes back to its owner (bead note and message); after the fix only a new review counts', () => {
  const h = setup();
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  h.setPr(478, (p) => { p.mergeable = 'CONFLICTING'; });
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H1}`).deny, /has conflicts with its base: its owner resolves them, never the Delivery Manager\.\nSend it back: `node [^`$]+\breview\.js send-back 478 --reason conflict`/);
  const sb = h.review('delivery-lead', 'send-back 478 --reason conflict');
  assert.match(sb.out, /PR 478 sent back to builder-1; noted in ex-vault-0n9-3\nMessage builder-1: "PR 478: it has conflicts with the default branch: merge or rebase the default branch into your branch and resolve them\. Fix it on your branch, push, and tell me; I will ask for a new review\."/);
  assert.match(h.db().issues[BEAD].notes, /PR 478 sent back at a1b2c3d4e5f6: it has conflicts .*a new review is needed after the fix/);
  // the owner resolves the conflict and pushes: the earlier pass no longer counts
  h.setPr(478, (p) => { p.mergeable = 'MERGEABLE'; p.headRefOid = H2; });
  assert.match(h.merge('delivery-lead', `478 --match-head-commit ${H2}`).deny, /PR 478 was sent back, so its earlier reviews no longer count\.\nAsk for one: `node [^`$]+\breview\.js request 478 --reviewer builder-2`/);
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2', H2);
  assert.equal(h.gate('delivery-lead', 'check 478').code, 0);
  assert.match(h.gate('delivery-lead', 'check 478').out, /Merge: `gh pr merge 478 -R example\/example --match-head-commit b2c3d4e5f60718293a4b5c6d7e8f901234567890 --squash`/);
});

// the trial: a held regression also fails the suite, so a rule of "green suite or changes" never let it
// reach the owner
test('review-run: the reviewer may pass a held regression\'s suite failure and no other (the merge is refused until it is approved)', () => {
  const agent = fs.readFileSync(path.join(__dirname, '..', 'agents', 'pr-reviewer.md'), 'utf8');
  assert.match(agent, /Once the Approval cell is filled, this pull request updates those tests to the new behaviour/);
  assert.match(agent, /One exception, while the row's Approval cell is empty/);
  assert.match(agent, /holds that feature for this pull request/);
  assert.match(fs.readFileSync(path.join(__dirname, 'review.js'), 'utf8'), /with its Approval empty.*Once approved, the held tests are updated in this pull request/);
  assert.match(agent, /belongs to that held regression only when both are true: the same test fails in that feature's own `feature-check:` output, and the row's Blocker explains why it fails/);
  assert.match(agent, /A check that runs more than its feature does not make an unrelated failure belong\. Begin your summary with the name of each such test/);
  assert.match(agent, /A criterion whose own test fails is not met, held or not\./);
  assert.match(agent, /Any other suite failure, one you cannot match by name, or a suite that did not run to its end is `changes`/);
  assert.match(agent, /`pass` means [^\n]*the only failures a pass may carry are those step 3 shows on the base branch or matches to a held regression/);
  const brief = fs.readFileSync(path.join(__dirname, 'review.js'), 'utf8');
  assert.match(brief, /does not block a pass only when it also fails on the base branch, or the same test fails in a held feature\\'s check output and the row\\'s Blocker explains it \(begin the summary with its name\); any other is `changes`/);
});

test('R-24 #272: a 1,000-line pull request across two stories warns at request and at the gate, and never blocks', () => {
  const two = storyBead({ id: 'ex-vault-0n9-4', metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } });
  const h = setup({ 272: pr478({ files: [{ path: 'src/a.js', additions: 700, deletions: 300 }, { path: 'package-lock.json', additions: 2790, deletions: 0 }], body: `Refs ${BEAD}\nRefs ex-vault-0n9-4\nDoc-impact: none (a test fixture)` }) });
  h.setBead(BEAD, () => {});
  const s = h.db(); s.issues[two.id] = { ...s.issues[BEAD], ...two, notes: '' }; fs.writeFileSync(h.store, JSON.stringify(s));
  const req = h.review('delivery-lead', 'request 272 --reviewer builder-2');
  assert.equal(req.code, 0, req.out);
  assert.match(req.out, /warning w-.*: PR 272 changes 1000 lines, over 600: split it/, 'the lock file does not count');
  assert.match(req.out, /warning w-.*: PR 272 touches 2 stories \(ex-vault-0n9-3, ex-vault-0n9-4\): one story per pull request/);
  assert.match(req.out, /Reviewer brief .*\n.*Review pull request 272 of example\/example at head a1b2c3d4e5f6\S* only.*\n.*Do not modify code, push, approve on GitHub or merge/);
  h.review('builder-2', `record 272 --head ${H1} --result pass --summary 'ok'`);
  const g = h.gate('delivery-lead', 'check 272');
  assert.equal(g.code, 0);
  assert.match(g.out, /warning: PR 272 changes 1000 lines, over 600/);
  // the threshold is the owner's: a goal field, asked as a yes/no question
  assert.equal(require('./lib/goal.js').questionText('pr_size_lines', '800'), 'Warn when a pull request changes more than 800 lines?');
  assert.equal(require('./lib/goal.js').value(h.root, 'pr_size_lines'), 600);
});

test('R-32 R-12: the normal path: request, a pass on the current head, CI green, the merge, state-merged; status and plain words follow', () => {
  const h = setup();
  const gh = (pr) => ({ number: Number(pr), state: 'OPEN', ...h.gh()[pr] });
  const status = () => require('./team-status.js').renderStatus(require('./team-status.js').teamStatus(h.root, { bdCheck: () => false, gh }), null);
  assert.match(h.review('delivery-lead', 'request 478 --reviewer builder-2').out, /rv-478-delivery-lead-1: review of PR 478 at a1b2c3d4e5f6 requested from builder-2/);
  assert.match(status(), /Pull requests: waiting for review 1 \(#478\)\n/);
  assert.match(h.bash('chief-of-staff', `${h.script('review.js')} list --plain`).out, /^The change "Import a collection" is waiting for review$/);
  assert.match(h.pass('builder-2').out, /rv-478-builder-2-1: pass by builder-2 on a1b2c3d4e5f6 \(independent\)/);
  assert.match(status(), /ready to merge 1 \(#478\)/);
  assert.match(h.merge('delivery-lead', '478 --squash').deny, /name the reviewed head, so GitHub merges exactly that commit\.\nRun: `gh pr merge 478 -R example\/example --match-head-commit a1b2c3d4e5f60718293a4b5c6d7e8f9012345678 --squash`$/);
  const m = h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`);
  assert.equal(m.deny, null, m.deny);
  assert.match(m.out, /Merged pull request #478/);
  const done = h.gate('delivery-lead', 'merged 478');
  assert.match(done.out, /rv-478-delivery-lead-2: PR 478 merged at a1b2c3d4e5f6\nex-vault-0n9-3: merged \(478\), not verified\nex-vault-0n9-3: its deploy is handed to the watchdog, which wakes delivery-lead for it if this turn ends first/);
  assert.ok(h.db().issues[BEAD].labels.includes('state-merged'));
  assert.equal(h.db().issues[BEAD].metadata.merged_pr, '478');
  // the merge commit GitHub put on main is recorded, so a release's commits can be bound to their merges (lib/release-record.js)
  assert.equal(require('./lib/reviews.js').read(h.root, 478).rows.find((r) => r.type === 'merged').merge_commit, 'e'.repeat(40));
  // dlv-4oj: the deploy is the next step, handed to the watchdog so it is not left to the two-hour stall
  const HO = require('./lib/handoff.js');
  const handed = HO.pending(h.root);
  assert.equal(handed.length, 1);
  assert.deepEqual([handed[0].bead, handed[0].step, handed[0].to, handed[0].pr, handed[0].sha], [BEAD, 'deploy', 'delivery-lead', '478', H1]);
  assert.doesNotMatch(h.gate('delivery-lead', 'merged 478').out, /handed/, 'a retry hands nothing over again');
  assert.equal(HO.pending(h.root).length, 1);
  // a handoff that cannot be written is said, so the Delivery Manager deploys in this turn
  fs.rmSync(path.join(h.root, HO.REL, HO.FILE));
  fs.mkdirSync(path.join(h.root, HO.REL, HO.FILE));
  assert.match(h.gate('delivery-lead', 'merged 478').out, /ex-vault-0n9-3: the deploy was not handed to the watchdog \(.*\)/);
  assert.match(h.bash('chief-of-staff', `${h.script('review.js')} list --plain`).out, /^The change "Import a collection" is reviewed and merged; checking it on the customer's app next$/);
  assert.doesNotMatch(h.bash('chief-of-staff', `${h.script('review.js')} list --plain`).out, /478|ex-vault/, 'no ids in the plain words');
});

// Claude Code's cloud sessions reach GitHub through REST only: `gh pr view` and `gh pr merge` (GraphQL)
// answer HTTP 403 there, so a Delivery Manager in the cloud could neither read nor merge (found on #71).
test('R-32 through REST only: the gate reads the pull request with gh api and merges through the merge endpoint, gated the same', () => {
  const h = setup({ 478: pr478() }, { restOnly: true });
  const api = (args) => h.bash('delivery-lead', `gh api ${args}`);
  assert.match(h.review('delivery-lead', 'request 478 --reviewer builder-2').out, /review of PR 478 at a1b2c3d4e5f6 requested from builder-2/);
  // no review yet: the REST merge is refused exactly as gh pr merge is
  const early = api(`-X PUT repos/example/example/pulls/478/merge -f merge_method=squash -f sha=${H1}`);
  assert.match(early.deny || '', /merge of PR 478 refused: PR 478 has no independent review/);
  assert.equal(h.gh()[478].state, undefined, 'nothing merged');
  h.pass('builder-2');
  const ok = h.gate('delivery-lead', 'check 478').out;
  assert.match(ok, /passes at a1b2c3d4e5f6: review .* CI green\./, ok);
  assert.ok(ok.includes(`\`gh api -X PUT repos/example/example/pulls/478/merge -f merge_method=squash -f sha=${H1}\``), ok);
  // the head must be named in full, the repository must be the product's, and only PUT on the endpoint passes
  assert.match(api('-X PUT repos/example/example/pulls/478/merge -f merge_method=squash').deny || '', /name the reviewed head in full/);
  assert.match(api(`-X PUT repos/example/other/pulls/478/merge -f sha=${H1}`).deny || '', /is not the product repository/);
  assert.match(api(`-X PUT repos/example/example/pulls/478/merge -f sha=${H2}`).deny || '', /not .*b2c3d4e5f607|new commits arrived/);
  assert.match(api(`-X PUT repos/example/example/pulls/478/merge --input body.json`).deny || '', /fields inline|may not run/);
  assert.notEqual(api(`repos/example/example/pulls/478/merge -f sha=${H1}`).deny, null, 'fields without -X are a POST, not the merge');
  // a redirection after the call (the DM ran it as `... 2>&1 | tail -5` on PR 75) is not a second
  // endpoint; one that names another endpoint still is
  assert.notEqual(api(`-X PUT repos/example/example/pulls/478/merge -f sha=${H1} 2>&1 repos/example/example/pulls/1`).deny, null);
  assert.match(api(`-X PUT repos/example/example/pulls/478/merge -f merge_method=squash -f sha=${H1} 2>&1 | tail -5`).deny || '', /a Bash call of its own/);
  const m = api(`-X PUT repos/example/example/pulls/478/merge -f merge_method=squash -f sha=${H1}`);
  assert.equal(m.deny, null, m.deny);
  assert.equal(h.gh()[478].state, 'MERGED');
  assert.match(h.gate('delivery-lead', 'merged 478').out, /PR 478 merged at a1b2c3d4e5f6/);
  assert.equal(require('./lib/reviews.js').read(h.root, 478).rows.find((r) => r.type === 'merged').merge_commit, 'f'.repeat(40), 'read through REST too');
  // every other role is still refused the endpoint
  const b = h.bash('builder-1', `gh api -X PUT repos/example/example/pulls/478/merge -f sha=${H1}`, { run: false });
  assert.match(b.deny || '', /merging a pull request is the Delivery Manager's/);
});

// the independent review of the REST path: a failing check past the first page read as green, and a
// builder reached the merge through an encoded path, the cloud's auto-merge route or GraphQL
test('R-32 through REST only: every page of checks and statuses counts; red past the first page is red', () => {
  const pass = (n) => Array.from({ length: n }, (_, i) => ({ __typename: 'CheckRun', name: `t${i}`, status: 'COMPLETED', conclusion: 'SUCCESS' }));
  const status = (n, last) => Array.from({ length: n }, (_, i) => ({ __typename: 'StatusContext', context: `s${i}`, state: i === n - 1 ? last : 'SUCCESS' }));
  for (const [roll, want] of [
    [[...pass(100), { __typename: 'CheckRun', name: 'late', status: 'COMPLETED', conclusion: 'FAILURE' }], /CI is red/],
    [[...pass(2), ...status(31, 'FAILURE')], /CI is red/],
    // past the one page of statuses read: the combined state still says red
    [[...pass(2), ...status(101, 'FAILURE')], /CI is red/],
    [[...pass(150)], /passes at/],
  ]) {
    const h = setup({ 478: pr478({ statusCheckRollup: roll }) }, { restOnly: true });
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    h.pass('builder-2');
    assert.match(h.gate('delivery-lead', 'check 478').out, want, String(roll.length));
  }
});

test('R-32 through REST only: no other role reaches the merge through gh api in any spelling; the merger only on github.com', () => {
  const h = setup({ 478: pr478() }, { restOnly: true });
  for (const c of [
    `gh api -X PUT repos/example/example/pulls/478/m%65rge -f sha=${H1}`,
    `gh api -X PUT repos/example/example/pulls/478/m%2565rge -f sha=${H1}`,
    'gh api -X PUT repos/example/example/pulls/478/ccr/auto_merge',
    "gh api graphql -f query='mutation{mergePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
    "gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{pullRequestId:\"x\"}){clientMutationId}}'",
    "gh api graphql -F query=@mutation.graphql",
    `gh api -p corsair -X PUT repos/example/example/pulls/478/merge -f sha=${H1}`,
    // the third review: a value option swallowing -R, a fragment, an absolute graphql URL, a double slash
    `gh api -X PUT -t -R repos/example/example/pulls/478/merge -f sha=${H1}`,
    `gh api -X PUT -q --repo repos/example/example/pulls/478/merge -f sha=${H1}`,
    `gh api -X PUT repos/example/example/pulls/478/merge#x -f sha=${H1}`,
    "gh api https://api.github.com/graphql -f query='mutation{mergePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
    'gh api -X PUT repos/example/example/pulls/478/ccr//auto_merge',
    'gh api -X PUT repos/example/example/pulls/478/ccr/auto-merge',
    `gh -R example/example pr merge 478 --squash`,
  ]) assert.match(h.bash('builder-1', c, { run: false }).deny || '', /merging a pull request is the Delivery Manager's/, c);
  // the second review: the auto-merge check refused a builder's reads and the cloud's other ccr routes
  for (const c of [
    'gh api repos/example/example/pulls/478/ccr/review_threads',
    'gh api -X POST repos/example/example/pulls/478/ccr/comments/5/resolve',
    'gh api -X POST repos/example/example/pulls/478/ccr/ready_for_review',
    `gh api repos/example/example/pulls/478/comments --jq '.[]|select(.body|test("automerge"))'`,
    "gh api 'repos/example/example/issues?labels=automerge'",
    'gh api repos/example/example/contents/src/merge.js',
    "gh api graphql -f query='{ viewer { login } }'",
    'gh pr view merge -R example/example',
  ]) assert.doesNotMatch(h.bash('builder-1', c, { run: false }).deny || '', /merging a pull request is the Delivery Manager's/, c);
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  const api = (args) => h.bash('delivery-lead', `gh api ${args}`, { run: false });
  assert.notEqual(api(`-X PUT repos/example/example/pulls/478/merge -f sha=${H1} --hostname ghe.example.test`).deny, null, 'another GitHub host');
  assert.notEqual(api(`-X PUT repos/example/example/pulls/478/merge -f sha=${H2} -f sha=${H1}`).deny, null, 'a field given twice');
  assert.equal(api(`-X PUT repos/example/example/pulls/478/merge -f sha=${H1} --hostname github.com`).deny, null);
});

test('R-32 without gh: the head comes from the merge command and CI from the Delivery Manager\'s recorded run', () => {
  const root = makeProject();
  const bd = memBd([storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } })]);
  const team = { ...loadManifest(root).team, product_github: 'example/example', product_url: productCheckout() };
  const who = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `dev@pc/${instance}` });
  const gh = () => ({ unavailable: 'gh is not installed' });
  const call = (mod, inst, argv) => mod.main(argv, { bd, gh, who: who(inst) });
  assert.match(call(review, 'delivery-lead', ['request', '478', '--reviewer', 'agent-1']).out, /head is not known \(gh: gh is not installed\)/);
  assert.match(call(review, 'delivery-lead', ['request', '478', '--reviewer', 'agent-1', '--head', H1]).out, /names no bead/);
  assert.equal(call(review, 'delivery-lead', ['request', '478', '--reviewer', 'agent-1', '--head', H1, '--branch', 'team/builder-1', '--bead', BEAD, '--lines', '120']).code, 0);
  assert.equal(call(review, 'delivery-lead', ['record', '478', '--head', H1, '--result', 'pass', '--by', 'agent-1', '--summary', 'ok']).code, 0);
  const problem = (c) => mergeGate.mergeCommandProblem(c, { root, team, gh });
  assert.match(problem('gh pr merge 478 -R example/example --squash'), /current head is not known.*\nName it: `gh pr merge 478 -R example\/example --match-head-commit <full head sha>`/);
  assert.match(problem(`gh pr merge 478 -R example/example --match-head-commit ${H1}`), /no CI result for a1b2c3d4e5f6 \(gh could not read the checks\)\.\nRecord the run: `node [^`$]+\breview\.js ci 478 --head a1b2/);
  assert.match(call(review, 'builder-2', ['ci', '478', '--head', H1, '--result', 'pass', '--run', 'r1']).out, /the Delivery Manager's to do/);
  call(review, 'delivery-lead', ['ci', '478', '--head', H1, '--result', 'pass', '--run', 'https://ci.example/run/9']);
  assert.equal(problem(`gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`), null);
  assert.match(problem(`gh pr merge 478 -R example/example --match-head-commit ${H1} --admin`), /merges outside the gate \(it bypasses the branch rules\)/);
  assert.match(problem('gh pr merge https://github.com/example/example/pull/478 --auto'), /merges outside the gate/);
  assert.match(problem('gh pr merge --squash'), /needs the pull request's number/);
  assert.equal(problem('gh pr view 478 && git status'), null, 'only merges are gated');
  // a tampered record stops the gate
  const file = R.fileOf(root, '478', 'delivery-lead');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"summary":"ok"', '"summary":"ok, edited"'));
  assert.match(problem(`gh pr merge 478 -R example/example --match-head-commit ${H1}`), /breaks PR 478's review chain/);
});

test('briefs: the Delivery Manager\'s loop with exact commands; builders never merge or review their own; the Chief of Staff in plain words', () => {
  const read = (r) => fs.readFileSync(path.join(__dirname, '..', 'roles', `${r}.md`), 'utf8');
  const dm = read('delivery-lead');
  for (const step of ['review.js request <pr> --reviewer', '--by <subagent id>', 'merge-gate.js check <pr>', 'gh pr merge <pr> -R <owner/name> --match-head-commit <full sha> --squash', 'merge-gate.js merged <pr>', 'review.js send-back <pr> --reason conflict|changes|ci']) assert.ok(dm.includes(step), step);
  assert.match(read('builder'), /You never merge[\s\S]*never review or record a review of your own pull request/);
  assert.match(read('chief-of-staff'), /review\.js list --plain[\s\S]*reviewed and merged; checking it on the customer's app next/);
  // every review.js and merge-gate.js subcommand the briefs name is one the scripts accept
  const subs = { 'review.js': ['request', 'record', 'ci', 'send-back', 'show', 'list', 'look-back'], 'merge-gate.js': ['check', 'merged'] };
  for (const r of ['delivery-lead', 'builder', 'chief-of-staff']) {
    for (const m of read(r).matchAll(/(review\.js|merge-gate\.js) ([a-z-]+)/g)) assert.ok(subs[m[1]].includes(m[2]), `${r}: ${m[0]}`);
  }
  assert.equal(review.main(['bogus', '1'], { who: { root: makeProject() } }).code, 2);
});

// GitHub Copilot's review of #86: the deploy is handed over only for a story this PR marked merged:
// the author check markMerged applies, and merged_pr names this PR.
test('Copilot #86: a deploy handoff only for a story this PR merged, by this PR\'s author', () => {
  const root = makeProject();
  const HO = require('./lib/handoff.js');
  const merged = (id, actor, pr) => storyBead({ id, assignee: actor, labels: ['story', 'state-merged'], metadata: { authors: [{ actor, role: 'builder' }], merged_pr: pr, merged_sha: H1 } });
  const bd = memBd([merged('ex-a', 'dev@pc/builder-1', '478'), merged('ex-b', 'dev@pc/builder-1', '477'), merged('ex-c', 'dev@pc/builder-2', '478')]);
  const who = { root, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 'dev@pc/delivery-lead' };
  const lines = mergeGate.handOver('478', { owner: R.norm('dev@pc/builder-1'), stories: ['ex-a', 'ex-b', 'ex-c'] }, who, { bd, now: '2026-10-30T12:00:00Z', head: H1 });
  assert.deepEqual(HO.pending(root).map((r) => r.bead), ['ex-a'], lines.join('\n'));
  assert.equal(lines.length, 1);
});

// Copilot round 2 on #86: a follow-up PR on a story already deployed (or verified) keeps that label;
// the deploy of the new merge is still handed over, and is done only once a deploy follows the merge.
test('Copilot #86: a follow-up merge on a deployed story hands its deploy over until a deploy follows it', () => {
  const root = makeProject();
  const HO = require('./lib/handoff.js');
  const story = (id, labels, meta) => storyBead({ id, assignee: 'dev@pc/builder-1', labels: ['story', ...labels], metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }], ...meta } });
  const followUp = story('ex-f', ['state-merged', 'state-deployed', 'state-verified'], { merged_pr: '480', merged_at: '2026-10-30T11:00:00Z', deployed_at: '2026-10-29T09:00:00Z', deployed_sha: 'aaaaaaa' });
  const deployedSince = story('ex-d', ['state-merged', 'state-deployed'], { merged_pr: '480', merged_at: '2026-10-30T11:00:00Z', deployed_at: '2026-10-30T11:30:00Z', deployed_sha: 'bbbbbbb' });
  const bd = memBd([followUp, deployedSince]);
  const who = { root, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 'dev@pc/delivery-lead' };
  mergeGate.handOver('480', { owner: R.norm('dev@pc/builder-1'), stories: ['ex-f', 'ex-d'] }, who, { bd, now: '2026-10-30T11:05:00Z', head: H1 });
  const [row] = HO.pending(root);
  assert.deepEqual(HO.pending(root).map((r) => r.bead), ['ex-f'], 'deployed after this merge: nothing to hand over');
  assert.equal(HO.done(row, followUp), false, 'the earlier deploy and verified labels do not close it');
  assert.equal(HO.done(row, { ...followUp, metadata: { ...followUp.metadata, deployed_at: '2026-10-30T12:00:00Z' } }), true, 'a deploy after the merge does');
});

// Copilot's fifth pass on #86: a deploy recorded between GitHub's merge and `merge-gate.js merged` is
// this merge's deploy. The story's merge time is GitHub's mergedAt, so no needless deploy wake follows.
test('Copilot #86: the merge time is GitHub\'s, so a deploy before the merge was recorded is not asked for again', () => {
  const MERGED_AT = '2000-01-01T00:00:00Z';
  const h = setup({ 478: pr478({ mergedAt: MERGED_AT }) });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  assert.equal(h.merge('delivery-lead', `478 --match-head-commit ${H1} --squash`).deny, null);
  // the Delivery Manager deploys first, then records the merge
  const dep = h.bash('delivery-lead', `${h.script('evidence.js')} state ${BEAD} deployed --sha d478aa11`);
  assert.equal(dep.code, 0, dep.out + (dep.deny || ''));
  const done = h.gate('delivery-lead', 'merged 478');
  assert.doesNotMatch(done.out, /handed to the watchdog/, done.out);
  assert.equal(h.db().issues[BEAD].metadata.merged_at, MERGED_AT);
  assert.deepEqual(require('./lib/handoff.js').pending(h.root).map((r) => r.step), ['check'], 'only the reality check the deploy handed over; no deploy wake');
});

// r7w: two pull requests carried the same plugin version; the second merged after the first had put
// that version on main, so main held new code at an installed version and nothing installed it. The
// gate reads plugin.json at the head and on the base branch and refuses a version that does not rise.
test('r7w: the merge gate refuses a plugin change whose version is not above main\'s, naming both and the send-back', () => {
  const M = 'plugins/app/.claude-plugin/plugin.json';
  const v = (x) => JSON.stringify({ name: 'delivery', version: x });
  const files = [{ path: 'plugins/app/scripts/a.js', additions: 10, deletions: 2 }, { path: M, additions: 1, deletions: 1 }];
  const bead = storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } });
  for (const restOnly of [false, true]) {
    const h = harness({ beads: { [BEAD]: bead }, prs: { 478: pr478({ files, baseRefName: 'main' }) }, restOnly, contents: { main: { [M]: v('0.43.54') }, [H1]: { [M]: v('0.43.54') }, [H2]: { [M]: v('0.43.55') } } });
    h.review = (inst, args) => h.bash(inst, `${h.script('review.js')} ${args}`);
    h.gate = (inst, args) => h.bash(inst, `${h.script('merge-gate.js')} ${args}`);
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    h.review('builder-2', `record 478 --head ${H1} --result pass --summary 'criteria hold; tests 41 passed'`);
    const g = h.gate('delivery-lead', 'check 478');
    assert.equal(g.code, 1, `${restOnly}: ${g.out}`);
    assert.match(g.out, /refused: PR 478: plugins\/app is at 0\.43\.54 at the head, not above 0\.43\.54 on main, so the merged change would never install\./);
    assert.match(g.out, /review\.js send-back 478 --reason 'version 0\.43\.54 is not above main 0\.43\.54'/);
    const m = h.bash('delivery-lead', `gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`);
    assert.match(m.deny || '', /merge of PR 478 refused: PR 478: plugins\/app is at 0\.43\.54/);
    assert.notEqual(h.gh()[478].state, 'MERGED');
    // the builder takes the next free version and pushes: a new review on the new head passes the gate
    h.setPr(478, (p) => { p.headRefOid = H2; });
    h.review('delivery-lead', 'send-back 478 --reason changes --note version');
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    h.review('builder-2', `record 478 --head ${H2} --result pass --summary 'criteria hold; tests 41 passed'`);
    const ok = h.gate('delivery-lead', 'check 478');
    assert.equal(ok.code, 0, `${restOnly}: ${ok.out}`);
  }
});

// Dogfood findings 1, 6 and 7: a pull request that changes only a plugin's evaluations or tests could never pass
// without a higher version, was asked for a doc-impact line and owed the check of every feature.
test('merge-gate: a change to a plugin\'s tests and evaluations alone passes with no higher version, no doc-impact line and no feature check; anything else in it does not', () => {
  const { execFileSync } = require('child_process');
  const M = 'plugins/app/.claude-plugin/plugin.json';
  const v = (x) => JSON.stringify({ name: 'app', version: x });
  const bead = storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } });
  const contents = { main: { [M]: v('1.0.0') } };
  const h = harness({ beads: { [BEAD]: bead }, prs: { 478: pr478() }, contents });
  const review_ = (inst, args) => h.bash(inst, `${h.script('review.js')} ${args}`);
  const product = path.join(h.roleDir('delivery-lead'), 'product');
  const git = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: product, encoding: 'utf8' }).trim();
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(product, f)), { recursive: true }); fs.writeFileSync(path.join(product, f), body); };
  git('checkout', '-q', '-B', 'main');
  put(M, v('1.0.0')); put('plugins/app/scripts/a.js', 'x;\n'); put('plugins/app/scripts/b.js', 'x;\n'); put('plugins/app/scripts/a.test.js', 'x;\n');
  put('plugins/app/evals/run.js', 'x;\n'); put('plugins/app/evals/scenarios/one.json', '{}\n');
  put('.delivery/features.json', JSON.stringify({ features: ['a', 'b'].map((id) => ({ id, name: id, anchors: [`plugins/app/scripts/${id}.js`], check: 'true' })) }));
  git('add', '-A'); git('commit', '-qm', 'app');
  let n = 0;
  // the pull request as GitHub lists it: `listed`, or what git says changed
  const gate = (change, { listed, body = `Refs ${BEAD}`, checked, at = {} } = {}) => {
    git('checkout', '-q', '-b', `t${++n}`, 'main'); change(); git('add', '-A'); git('commit', '-qm', 't'); const sha = git('rev-parse', 'HEAD');
    const files = (listed || git('diff', '--name-only', 'main', sha).split('\n')).map((p) => ({ path: p, additions: 1, deletions: 0 }));
    git('checkout', '-q', 'main');
    const st = path.join(h.root, 'gh-store.json'); const g = JSON.parse(fs.readFileSync(st, 'utf8')); g.contents[sha] = { [M]: v('1.0.0'), ...at }; fs.writeFileSync(st, JSON.stringify(g));
    h.setPr(478, (p) => Object.assign(p, { headRefOid: sha, baseRefName: 'main', files, body }));
    review_('delivery-lead', 'request 478 --reviewer agent-1');
    const rec = review_('delivery-lead', `record 478 --head ${sha} --result pass --by agent-1 --summary ok${checked ? ` --checked ${checked}` : ''}`);
    assert.equal(rec.code, 0, rec.out);
    const row = R.read(h.root, '478').rows.filter((r) => r.type === 'review').pop();
    return { ...h.bash('delivery-lead', `${h.script('merge-gate.js')} check 478`), row, rec: rec.out, sha };
  };
  const only = gate(() => { put('plugins/app/evals/scenarios/one.json', '{"a":1}\n'); put('plugins/app/scripts/a.test.js', 'y;\n'); });
  assert.equal(only.code, 0, only.out);
  assert.match(only.out, /warning: PR 478 raises no version of plugins\/app: it changes only tests and evaluations, which no installed copy uses/);
  assert.deepEqual(only.row.not_run, { ids: ['a', 'b'], why: 'no changed file reaches them (plugins/app/evals/scenarios/one.json, plugins/app/scripts/a.test.js)' }, 'the record says which checks were not run and why');
  assert.match(only.rec, /checks not run: a, b: no changed file reaches them/);
  const none = 'Doc-impact: none (an internal change)';
  const refused = (r, why) => { assert.equal(r.code, 1, r.out); assert.match(r.out, why); };
  // one line of the plugin's own code with it: a doc-impact line, then a higher version
  const mixed = () => { put('plugins/app/evals/run.js', 'y;\n'); put('plugins/app/scripts/a.js', 'y;\n'); };
  refused(gate(mixed), /changes what users see \(plugins\/app\/scripts\/a\.js\)/);
  const m2 = gate(mixed, { body: `Refs ${BEAD}\n${none}`, checked: 'a' });
  refused(m2, /plugins\/app is at 1\.0\.0 at the head, not above 1\.0\.0 on main, so the merged change would never install \(it is not tests and evaluations alone: an installed copy may use plugins\/app\/scripts\/a\.js\)/);
  assert.deepEqual(m2.row.not_run.ids, ['b'], 'the change reaches a, so only b is not run');
  // shipped code moved among the evaluations or renamed to a test: GitHub lists only the new name
  const moved = () => git('mv', 'plugins/app/scripts/a.js', 'plugins/app/evals/a.js');
  refused(gate(moved, { listed: ['plugins/app/evals/a.js'] }), /changes what users see \(plugins\/app\/scripts\/a\.js\)/);
  refused(gate(moved, { listed: ['plugins/app/evals/a.js'], body: `Refs ${BEAD}\n${none}` }), /would never install \(it is not tests and evaluations alone: an installed copy may use plugins\/app\/scripts\/a\.js\)/);
  refused(gate(() => git('mv', 'plugins/app/scripts/a.js', 'plugins/app/scripts/c.test.js'), { listed: ['plugins/app/scripts/c.test.js'] }), /would never install/);
  // a list cut short by GitHub: git has the rest
  refused(gate(mixed, { listed: ['plugins/app/evals/run.js'], body: `Refs ${BEAD}\n${none}` }), /would never install/);
  // the merge itself goes through the same gate
  const out = gate(() => git('mv', 'plugins/app/evals/run.js', 'plugins/app/scripts/run.js'), { body: `Refs ${BEAD}\n${none}` });
  refused(out, /would never install/);
  assert.match(h.bash('delivery-lead', `gh pr merge 478 -R example/example --match-head-commit ${out.sha} --squash`).deny || '', /would never install/);
  // main gains a script that loads the evaluations: their change reaches users, and owes every check
  put('plugins/app/scripts/b.js', "require('../evals/run.js');\n"); git('add', '-A'); git('commit', '-qm', 'loads them');
  const loaded = gate(() => put('plugins/app/evals/run.js', 'z;\n'), { body: `Refs ${BEAD}\n${none}` });
  refused(loaded, /an installed copy may use plugins\/app\/evals\/run\.js \(plugins\/app\/scripts\/b\.js:1 names the evaluations folder\)/);
  refused(gate(() => put('plugins/app/evals/run.js', 'z;\n')), /changes what users see \(plugins\/app\/evals\/run\.js\)/);
  // moved out of this plugin into another one's evaluations: GitHub names only the new path, and git the plugin it left
  const O = 'plugins/other/.claude-plugin/plugin.json';
  put(O, v('1.0.0')); git('add', '-A'); git('commit', '-qm', 'another plugin');
  const st = path.join(h.root, 'gh-store.json');
  const store = JSON.parse(fs.readFileSync(st, 'utf8')); store.contents.main[O] = v('1.0.0'); fs.writeFileSync(st, JSON.stringify(store));
  const left = gate(() => { fs.mkdirSync(path.join(product, 'plugins/other/evals')); git('mv', 'plugins/app/scripts/a.js', 'plugins/other/evals/a.js'); },
    { listed: ['plugins/other/evals/a.js'], body: `Refs ${BEAD}\n${none}`, at: { [O]: v('1.0.1') } });
  refused(left, /plugins\/app is at 1\.0\.0 at the head, not above 1\.0\.0 on main[\s\S]*an installed copy may use plugins\/app\/scripts\/a\.js/);
});

// r7w: when GitHub cannot be read, or answers without the changed files, the gate already relies on
// the record for the head and CI and says so; the version step is skipped with it and reads no file.
test('r7w: the version step is skipped, without a read, when the pull request or its file list cannot be read', () => {
  const root = makeProject();
  const bd = memBd([storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } })]);
  const team = { ...loadManifest(root).team, product_github: 'example/example', product_url: productCheckout() };
  const who = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `dev@pc/${instance}` });
  const down = () => ({ unavailable: 'gh is not installed' });
  const call = (inst, argv) => review.main(argv, { bd, gh: down, who: who(inst) });
  assert.equal(call('delivery-lead', ['request', '478', '--reviewer', 'agent-1', '--head', H1, '--branch', 'team/builder-1', '--bead', BEAD, '--lines', '120']).code, 0);
  assert.equal(call('delivery-lead', ['record', '478', '--head', H1, '--result', 'pass', '--by', 'agent-1', '--summary', 'ok']).code, 0);
  assert.equal(call('delivery-lead', ['ci', '478', '--head', H1, '--result', 'pass', '--run', 'https://ci.example/run/9']).code, 0);
  let reads = 0;
  const readFile = () => { reads++; return { unavailable: 'the reader was asked' }; };
  const noFiles = () => { const p = pr478(); delete p.files; return p; };
  for (const [label, gh] of [['GitHub unreadable', down], ['no file list', noFiles], ['file list not a list', () => pr478({ files: 'n/a' })]]) {
    const g = mergeGate.gate(root, '478', { head: H1, gh, team, repo: 'example/example', planDrift: () => [], readFile });
    assert.equal(g.ok, true, `${label}: ${g.why}`);
  }
  assert.equal(reads, 0, 'no plugin.json is read when the file list is not known');
  // with a plugin file in the list, the same reader is asked and its failure refuses
  const g = mergeGate.gate(root, '478', { head: H1, gh: () => pr478({ files: [{ path: 'plugins/app/a.js', additions: 1, deletions: 0 }] }), team, repo: 'example/example', planDrift: () => [], readFile });
  assert.equal(g.ok, false);
  assert.match(g.why, /could not be read \(the reader was asked\)/);
  assert.ok(reads > 0);
});

// When gh cannot read the pull request, its description and files are unknown: the doc-impact check
// cannot run, and the gate says so as a warning rather than passing it as checked.
test('the doc-impact check is a warning, never a silent pass, when GitHub cannot read the pull request', () => {
  const root = makeProject();
  const bd = memBd([storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } })]);
  const team = { ...loadManifest(root).team, product_github: 'example/example', product_url: productCheckout() };
  const who = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `dev@pc/${instance}` });
  const down = () => ({ unavailable: 'gh is not installed' });
  const call = (inst, argv) => review.main(argv, { bd, gh: down, who: who(inst) });
  assert.equal(call('delivery-lead', ['request', '478', '--reviewer', 'agent-1', '--head', H1, '--branch', 'team/builder-1', '--bead', BEAD, '--lines', '120']).code, 0);
  assert.equal(call('delivery-lead', ['record', '478', '--head', H1, '--result', 'pass', '--by', 'agent-1', '--summary', 'ok']).code, 0);
  assert.equal(call('delivery-lead', ['ci', '478', '--head', H1, '--result', 'pass', '--run', 'https://ci.example/run/9']).code, 0);
  const opts = (gh) => ({ head: H1, gh, team, repo: 'example/example', planDrift: () => [], readFile: () => ({ unavailable: 'unused' }) });
  const g = mergeGate.gate(root, '478', opts(down));
  assert.equal(g.ok, true, g.why);
  assert.deepEqual(g.warnings.filter((w) => w.kind === 'doc-impact'), [{ kind: 'doc-impact', detail: 'doc impact not checked: gh cannot read the pull request' }]);
  // the same record with the pull request readable and no line is refused: the warning stands in only for an unreadable PR
  const r = mergeGate.gate(root, '478', opts(() => pr478({ body: `Refs ${BEAD}` })));
  assert.equal(r.ok, false);
  assert.match(r.why, /no doc-impact line/);
});

// 8l1.4.1 through REST only (Claude Code's cloud sessions): the comments, the commits and the creation
// time come from their own endpoints, so a line said there counts and the grace reads the same time
test('through REST only, the doc-impact line counts from the author\'s comment or a commit, by time, and the creation time sets the grace', () => {
  const h = setup({ 478: pr478({ body: `Imports a dropped CSV in plain chat.\n\nRefs ${BEAD}`, createdAt: '2026-11-01T10:00:00Z', author: { login: 'owner-account' } }) }, { restOnly: true });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  // no line anywhere, opened before the gate shipped: warned
  assert.match(h.gate('delivery-lead', 'check 478').out, /warning: PR 478 was opened before the doc-impact gate shipped/);
  // opened after it: refused through REST as through gh pr view
  h.setPr(478, (p) => { p.createdAt = '2099-01-01T00:00:00Z'; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
  // a stranger's comment: still refused, since REST gives each comment's author too
  h.setPr(478, (p) => { p.comments = [{ body: 'Doc-impact: none (x)', author: { login: 'passer-by' }, authorAssociation: 'NONE', createdAt: '2099-01-02T00:00:00Z' }]; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
  // the author's comment: passes, nothing to warn
  h.setPr(478, (p) => { p.comments = [{ body: 'Doc-impact: none (a test fixture)', author: { login: 'owner-account' }, authorAssociation: 'OWNER', createdAt: '2099-01-02T00:00:00Z' }]; });
  const c = h.gate('delivery-lead', 'check 478').out;
  assert.match(c, /passes at a1b2c3d4e5f6/, c);
  assert.doesNotMatch(c, /doc-impact/);
  // a commit, however late it says it was made, does not override the author's comment
  h.setPr(478, (p) => { p.commits = [{ messageHeadline: 'Import a CSV', messageBody: 'Doc-impact:', committedDate: '2199-01-03T00:00:00Z' }]; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6/);
});

// rv-201: GitHub lists comments and commits oldest first, 100 to a page, and gh pr view stops at 100 of
// each; the newest line sits past that, so every page is read, through REST when gh pr view is capped
const many = (n, last) => Array.from({ length: n }, (_, i) => ({ body: i === n - 1 ? last : `note ${i}`, author: { login: 'owner-account' }, authorAssociation: 'OWNER',
  createdAt: new Date(Date.parse('2099-01-01T00:00:00Z') + i * 60e3).toISOString() }));
const manyCommits = (n, last) => Array.from({ length: n }, (_, i) => ({ messageHeadline: `step ${i}`, messageBody: i === n - 1 ? last : '', committedDate: '2099-01-01T00:00:00Z' }));
for (const restOnly of [true, false]) {
  test(`past 100 comments or commits the newest line is read (${restOnly ? 'REST only' : 'gh pr view, capped at 100'})`, () => {
    const h = setup({ 478: pr478({ body: `Refs ${BEAD}`, createdAt: '2099-01-01T00:00:00Z', author: { login: 'owner-account' }, comments: many(150, 'Doc-impact: none (a parser change only)') }) }, { restOnly });
    h.review('delivery-lead', 'request 478 --reviewer builder-2');
    h.pass('builder-2');
    assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6/, 'the 150th comment counts');
    h.setPr(478, (p) => { p.comments = []; p.commits = manyCommits(150, 'Doc-impact: none (a parser change only)'); });
    assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6/, 'the 150th commit counts');
    // and the newest line still decides past the cap: a 150th comment that empties it is refused
    h.setPr(478, (p) => { p.commits = []; p.comments = [...many(149, 'Doc-impact: none (x y z)').map((c) => ({ ...c, body: 'Doc-impact: none (an older reason)' })), ...many(150, 'Doc-impact:').slice(149)]; });
    assert.match(h.gate('delivery-lead', 'check 478').out, /its doc-impact line is empty/);
  });
}

// rv-201: a contributor from outside the team comments on their own pull request; GitHub marks them only
// CONTRIBUTOR, so their comment counts by matching the pull request's author, which gh pr view must be asked for
test('a contributor\'s own comment on their pull request counts through gh pr view, by its author', () => {
  const h = setup({ 478: pr478({ body: `Imports a dropped CSV in plain chat.\n\nRefs ${BEAD}`, createdAt: '2099-01-01T00:00:00Z', author: { login: 'outside-dev' },
    comments: [{ body: 'Doc-impact: none (a parser change only)', author: { login: 'outside-dev' }, authorAssociation: 'CONTRIBUTOR', createdAt: '2099-01-02T00:00:00Z' }] }) });
  h.review('delivery-lead', 'request 478 --reviewer builder-2');
  h.pass('builder-2');
  assert.match(h.gate('delivery-lead', 'check 478').out, /passes at a1b2c3d4e5f6/);
  // the same words from another contributor do not count
  h.setPr(478, (p) => { p.comments[0].author = { login: 'someone-else' }; });
  assert.match(h.gate('delivery-lead', 'check 478').out, /refused: PR 478: it changes what users see/);
});

test('a merge for a bug under a group with open items marks and hands over the bug, not the group', () => {
  const meta = { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] };
  const item = (id, over) => storyBead({ id, assignee: 'dev@pc/builder-1', labels: [], ...over });
  const h = harness({
    beads: { 'ex-g': item('ex-g', { type: 'epic', metadata: {} }), 'ex-g.1': item('ex-g.1', { parent: 'ex-g', metadata: meta }), 'ex-g.2': item('ex-g.2', { parent: 'ex-g', metadata: meta }) },
    prs: { 478: pr478({ body: 'Imports a dropped CSV.\n\nRefs ex-g.1\nDoc-impact: none (a test fixture)' }) },
  });
  const run = (script, args) => h.bash('delivery-lead', `${h.script(script)} ${args}`);
  assert.equal(run('review.js', 'request 478 --reviewer builder-2').code, 0);
  assert.equal(h.bash('builder-2', `${h.script('review.js')} record 478 --head ${H1} --result pass --summary 'ok'`).code, 0);
  assert.deepEqual(R.read(h.root, '478').rows[0].stories, ['ex-g'], 'the request names the group');
  assert.equal(h.bash('delivery-lead', `gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`).deny, null);
  const done = run('merge-gate.js', 'merged 478');
  assert.match(done.out, /ex-g\.1: merged \(478\)/);
  assert.ok(h.db().issues['ex-g.1'].labels.includes('state-merged'), done.out);
  assert.deepEqual(h.db().issues['ex-g'].labels, []);
  assert.deepEqual(require('./lib/handoff.js').pending(h.root).map((r) => r.bead), ['ex-g.1']);
});
