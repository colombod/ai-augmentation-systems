// scripts/gates-cli.test.js — ready.js, evidence.js, warnings.js and surface.js on a Vault project with an
// in-memory bd. The session's role is passed as `who` (in a real session it comes from the role
// marker); one test runs the script with no role session and expects writes to be refused.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const G = require('./lib/gates.js');
const W = require('./lib/warnings.js');
const { loadManifest } = require('./lib/manifest.js');
const { STORY, makeProject, planCheck, storyBead, memBd } = require('./testing/gate-fixture.js');
const ready = require('./ready.js');
const evidence = require('./evidence.js');
const warnings = require('./warnings.js');
const surface = require('./surface.js');

const env = {};
const NOW = '2026-10-13T09:00:00Z';
const ID = 'ex-vault-0n9-3';
const whoFor = (root, instance) => ({ root, team: loadManifest(root).team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `t@pc/${instance}` });
// the bead as lib/bd.js reads it: whether its evidence file proves it comes with it
const read = (root, bd) => { const b = bd.show(ID); return { ...b, proven: G.provenAt(root, b) }; };
const setup = ({ story, over, dm = 'delivery-lead' } = {}) => {
  const root = makeProject(story ? { story } : {});
  const bd = memBd([storyBead({ assignee: 't@pc/builder-1', ...over })]);
  const run = (instance, argv, now = NOW) => evidence.main([...argv], { cwd: root, env, bd, now, who: whoFor(root, instance), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-41') });
  const ev = (...argv) => run(dm, argv);
  // S1 is not scriptable: a DM row counts only on the owner's record (R-33); reality-check.test.js covers the checker's rows
  const add = (n, extra = []) => ev('add', ID, '--criterion', String(n), '--result', 'pass', '--surface', 'S1', '--sha', 'd478aa11', '--run', 'rc-1', '--record', 'dec-chief-of-staff-41', ...extra);
  return { root, bd, ev, run, add, bead: () => read(root, bd) };
};

test('ready.js: what a customer sees is asked only of a story with a customer surface, named or declared', async () => {
  const bare = STORY.replace(/^surface:.*\n/m, '').replace(/## Measurement plan[\s\S]*$/, '').replace(/^(\d+\. ).*$/m, '$1The export script writes the file.').replace(/^\s*(?:[-*]\s*)?Probe:.*\n/gm, '');
  const { root, bd } = setup({ story: bare });
  const dm = whoFor(root, 'delivery-lead');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const initiative = G.initiativeOf(bd.show(ID));
  const surface = require('./lib/surface.js').surfaceFile(root, initiative);
  const customer = /warn \S+ (surface-missing|mechanism|probe|measurement-plan|shippable-unit)/g;
  const said = async (argv) => [...new Set([...(await ready.main(argv, { cwd: root, env, bd, now: NOW, who: dm })).out.matchAll(customer)].map((m) => m[1]))].sort();
  const declared = await said([ID]);
  assert.ok(['mechanism', 'probe', 'measurement-plan', 'shippable-unit'].every((k) => declared.includes(k)), `declared: ${declared}`);
  assert.ok((await said(['--story', file, '--initiative', initiative])).includes('measurement-plan'));
  // a broken declaration is still reported
  const valid = fs.readFileSync(surface, 'utf8');
  fs.writeFileSync(surface, '{}');
  assert.ok((await said([ID])).includes('surface-missing'));
  fs.rmSync(surface);
  // the bead may name one too, and then it is still asked
  assert.ok(bd.show(ID).metadata.surface);
  assert.ok((await said([ID])).includes('surface-missing'));
  bd.update(ID, { metadata: { ...bd.show(ID).metadata, surface: '' } });
  assert.deepEqual(await said([ID]), []);
  // the initiative's surface.json alone is enough, for a work item that names none
  fs.writeFileSync(surface, valid);
  assert.ok((await said([ID])).includes('measurement-plan'));
  fs.rmSync(surface);
  assert.deepEqual(await said(['--story', file]), []);
  assert.match((await ready.main([ID], { cwd: root, env, bd, now: NOW, who: dm })).out, /warn R-35 impact-undecided/, 'the rest is asked as before');
  // a story that names a surface asks, file or none
  fs.writeFileSync(file, bare.replace(/^---\n/, '---\nsurface: S1\n'));
  assert.ok((await said([ID])).includes('surface-missing'));
});

test('ready.js, vault-0n9.3 without a measurement plan: the pre-check only reports; --record stamps the hash and records what is still wrong', async () => {
  const { root, bd, bead } = setup({ story: STORY.replace(/## Measurement plan[\s\S]*?(?=## Shippable)/, '') });
  const dm = whoFor(root, 'delivery-lead');
  const pre = await ready.main([ID], { cwd: root, env, bd, now: NOW, who: dm });
  assert.equal(pre.code, 0, pre.out);
  assert.match(pre.out, /warn R-19 measurement-plan/);
  assert.doesNotMatch(pre.out, /not-ready/);
  assert.deepEqual(W.list(root), [], 'the pre-check writes nothing');
  assert.equal((await ready.main([ID, '--record'], { cwd: root, env, bd, now: NOW, who: whoFor(root, 'builder-1') })).code, 1, 'only the Delivery Manager records');
  { const rec = await ready.main([ID, '--record'], { cwd: root, env, bd, now: NOW, who: dm }); assert.equal(rec.code, 0, rec.out); }
  assert.equal(bead().metadata.ready_hash, G.storyHash(G.parseStory(STORY.replace(/## Measurement plan[\s\S]*?(?=## Shippable)/, ''))));
  assert.deepEqual(W.list(root).map((w) => w.kind).sort(), ['impact-undecided', 'measurement-plan'], 'a story with no impact table is warned, never blocked');
  // fixed and re-recorded with an owner record: the warning resolves itself
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'), STORY.replace('with the card count', 'with the card count and the deck name'));
  const again = (extra) => ready.main([ID, '--record', ...extra], { cwd: root, env, bd, who: dm, verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-50') });
  // the reworded criterion has no checked steps until its script is planned again
  assert.match((await again([])).out, /block R-33 reality-check-script: criteria 1 are checked on S1 by the Reality Checker, and the script has no step group for their current wording/);
  planCheck(root, bead());
  assert.match((await again([])).out, /changed since they were made ready \(D1\)\.\nRe-record with an owner record/);
  assert.match((await again(['--owner-record', 'dec-x-1'])).out, /dec-x-1 does not verify \(not found\)/);
  { const last = await again(['--owner-record', 'dec-chief-of-staff-50']); assert.equal(last.code, 0, last.out); }
  // the measurement plan warning resolved; the story still has no impact table, so that one stays open
  assert.deepEqual(W.list(root).filter((w) => !w.acked_by).map((w) => w.kind), ['impact-undecided']);
});

test('ready.js --story checks a story file before it has a bead; an undeclared surface is a block', async () => {
  const root = makeProject({ story: STORY.replace('surface: S1', 'surface: S7') });
  const r = await ready.main(['--story', path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'), '--initiative', 'vault', '--project', root], { cwd: root, env });
  assert.equal(r.code, 1);
  assert.match(r.out, /block D2 surface-unknown/);
});

// the feature map at the ready gate: what the story's files reach
test('ready.js --story prints the story\'s reach from the feature map; a reached feature with no decision blocks', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`p/scripts/run.js\` | modify |\n`;
  const root = makeProject({ story });
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const before = await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
  assert.match(before.out, /\nReach: reach-not-computed \(/, 'not a git repository: said, not hidden');
  const { execFileSync } = require('child_process');
  fs.mkdirSync(path.join(root, 'p', '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'skills', 'go'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'p', '.claude-plugin', 'plugin.json'), '{"name":"p"}');
  fs.writeFileSync(path.join(root, 'p', 'skills', 'go', 'SKILL.md'), 'Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/run.js`.\n');
  fs.writeFileSync(path.join(root, 'p', 'scripts', 'run.js'), '');
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const after = await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
  assert.equal(before.code, 0, 'an unknown reach alone does not block');
  assert.equal(after.code, 1, after.out);
  assert.match(after.out, /block R-35 impact-undecided: .*p:go is reached and undecided/);
  assert.match(after.out, /\nReach at [0-9a-f]{12}: p:go \(1 hop\)/);
  const json = JSON.parse((await ready.main(['--story', file, '--initiative', 'vault', '--project', root, '--json'], { cwd: root, env })).out);
  assert.deepEqual(json.reach.features, [{ id: 'p:go', hops: 1 }]);
});

// the map's answer by capability, at both forms of the ready gate
test('ready.js prints what the story may change and the shared code, not who may use it; with no answer it says so and goes on', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`src/pay.js\` | modify |\n| \`src/util.js\` | modify |\n| \`src/new.js\` | add |\n`;
  const root = makeProject({ story });
  const bd = memBd([storyBead({ assignee: 't@pc/builder-1' })]);
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const ask = async () => [
    await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env }),
    await ready.main([ID], { cwd: root, env, bd, now: NOW, who: whoFor(root, 'delivery-lead') }),
  ];
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  const put = (p, body) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), body); };
  put('src/pay.js', 'module.exports = () => 1;\n');
  put('src/shop.js', 'require("./pay.js")();\n');
  put('src/util.js', '');
  g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-qm', 'x');
  for (const r of await ask()) {
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Map: no answer \(.+\)\. Nothing is stopped by this/);
  }
  put('.delivery/features.json', JSON.stringify({ capabilities: [{ id: 'pay', name: 'takes money', anchors: ['src/pay.js'] }, { id: 'shop', name: 'sells', anchors: ['src/shop.js'] }], shared: { why: 'helpers', anchors: ['src/util.js', '.delivery/**'] } }));
  g('add', '-A'); g('commit', '-qm', 'list');
  for (const r of await ask()) {
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Map: may be changed, not certain \(1\)\n( *)  pay: takes money\n *Map: shared code named \(1\): src\/util\.js\n *Map: not in the commit yet, so not in this answer: src\/new\.js/);
    assert.doesNotMatch(r.out, /shop: sells|Uses it/);
  }
});

test('ready.js does not say "none" for a story whose files the map cannot judge', async () => {
  const root = makeProject({ story: STORY });
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  const put = (p, body) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), body); };
  for (const p of ['src/pay.js', 'a/twin.js', 'b/twin.js', 'src/stray.js']) put(p, 'module.exports = () => 1;\n');
  put('NOTES.md', 'x\n');
  put('briefs/lead.md', 'Lead the team.\n');
  put('.delivery/features.json', JSON.stringify({ capabilities: [{ id: 'pay', name: 'takes money', anchors: ['src/pay.js', 'a/twin.js', 'b/twin.js'] }], shared: { why: 'helpers', anchors: ['.delivery/**', 'briefs/**'] }, none: ['NOTES.md'] }));
  g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-qm', 'x');
  const ask = async (...paths) => {
    fs.writeFileSync(file, `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n${paths.map((p) => `| \`${p}\` | modify |\n`).join('')}`);
    const r = await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
    return r.out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('Map:')).join('\n');
  };
  const several = await ask('twin.js');
  assert.match(several, /may be changed, not certain \(0\): cannot tell\nMap: shared code named \(0\): cannot tell\nMap: not judged \(1\): twin\.js \(fits several files: a\/twin\.js, b\/twin\.js\)/);
  const unclaimed = await ask('src/stray.js');
  assert.match(unclaimed, /certain \(0\): cannot tell\n[^\n]*cannot tell\nMap: not judged \(1\): src\/stray\.js \(no feature claims it\)/);
  assert.doesNotMatch(`${several}\n${unclaimed}`, /none/);
  assert.match(await ask('src/pay.js', 'src/stray.js'), /certain \(1\)\nMap: shared code named \(0\): cannot tell\nMap: not judged \(1\): src\/stray\.js/);
  const judged = await ask('NOTES.md');
  assert.match(judged, /certain \(0\): none\nMap: shared code named \(0\): none/);
  assert.doesNotMatch(judged, /not judged/);
  // a shared brief's words are not in a story, so what it changes is not known
  const brief = await ask('briefs/lead.md');
  assert.match(brief, /certain \(0\): cannot tell\nMap: shared code named \(0\): cannot tell\n/);
  assert.match(brief, /Map: not judged \(1\): briefs\/lead\.md \(a shared brief: its changed words name no command, so what it changes is not known\)/);
});

test('ready.js names a file outside what the list accounts for', async () => {
  const root = makeProject({ story: `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`other/x.js\` | modify |\n` });
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  const put = (p, body) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), body); };
  put('p/src/pay.js', '');
  put('other/x.js', '');
  put('p/.delivery/features.json', JSON.stringify({ capabilities: [{ id: 'pay', name: 'takes money', anchors: ['src/pay.js'] }], shared: { why: 'helpers', anchors: ['.delivery/**'] } }));
  g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-qm', 'x');
  const r = await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
  assert.match(r.out, /Map: not judged \(1\): other\/x\.js \(outside what the list accounts for\)/);
});

test('ready.js --story: impact decisions block when absent, block when a reached feature has none, pass when decided', async () => {
  const base = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`p/scripts/run.js\` | modify |\n`;
  const root = makeProject({ story: base });
  const { execFileSync } = require('child_process');
  fs.mkdirSync(path.join(root, 'p', '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'skills', 'go'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'p', '.claude-plugin', 'plugin.json'), '{"name":"p"}');
  fs.writeFileSync(path.join(root, 'p', 'skills', 'go', 'SKILL.md'), 'Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/run.js`.\n');
  fs.writeFileSync(path.join(root, 'p', 'scripts', 'run.js'), '');
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const run = () => ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
  const table = (rows) => `${base}\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n${rows}\n`;
  const none = await run();
  assert.equal(none.code, 1);
  assert.match(none.out, /block R-35 impact-undecided/);
  fs.writeFileSync(file, table('| other | accept | none | a.js:1 |'));
  const bad = await run();
  assert.equal(bad.code, 1);
  assert.match(bad.out, /block R-35 impact-missing: p:go/);
  fs.writeFileSync(file, table('| p:go | accept | extends | p/scripts/run.js:1 only gains a flag |'));
  const good = await run();
  assert.doesNotMatch(good.out, /impact-missing|impact-undecided/);
});

test('ready.js --record never marks a story ready while a feature it reaches has no decision', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`p/scripts/run.js\` | modify |\n`;
  const { root, bd, bead } = setup({ story });
  fs.mkdirSync(path.join(root, 'p', '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'skills', 'go'), { recursive: true });
  fs.mkdirSync(path.join(root, 'p', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'p', '.claude-plugin', 'plugin.json'), '{"name":"p"}');
  fs.writeFileSync(path.join(root, 'p', 'skills', 'go', 'SKILL.md'), 'Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/run.js`.\n');
  fs.writeFileSync(path.join(root, 'p', 'scripts', 'run.js'), '');
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const rec = () => ready.main([ID, '--record'], { cwd: root, env, bd, now: NOW, who: whoFor(root, 'delivery-lead') });
  const held = await rec();
  assert.equal(held.code, 1, held.out);
  assert.match(held.out, /block R-35 impact-undecided/);
  assert.equal((bead().metadata || {}).ready_hash, undefined, 'nothing is stamped');
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'), `${story}\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| p:go | accept | extends | p/scripts/run.js:1 only gains a flag |\n`);
  const done = await rec();
  assert.equal(done.code, 0, done.out);
  assert.ok(bead().metadata.ready_hash, 'decided, so stamped');
});

test('ready.js says how many live features a story affects, warns at half, and records the warning', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`src/a.js\` | modify |\n\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| alpha | accept | extends | src/a.js:1 read |\n`;
  const { root, bd } = setup({ story });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(root, 'src', `${n}.js`), '');
  const declare = (ids) => fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: ids.map(([id, n]) => ({ id, name: id, anchors: [`src/${n}.js`], check: 'true' })) }));
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  // a declared feature whose code is gone is not live: it is not counted
  declare([['alpha', 'a'], ['beta', 'b'], ['gone', 'zz']]);
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const check = () => ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env });
  const half = await check();
  assert.equal(half.code, 0, half.out);
  assert.match(half.out, /\nImpact: 1\/2 live features affected: alpha/);
  assert.match(half.out, /warn R-35 impact-large: 1\/2/);
  const rec = await ready.main([ID, '--record'], { cwd: root, env, bd, now: NOW, who: whoFor(root, 'delivery-lead') });
  assert.equal(rec.code, 0, rec.out);
  assert.match(rec.out, /\n {2}Impact: 1\/2 live features affected: alpha/);
  assert.ok(W.list(root).some((w) => w.kind === 'impact-large'), 'the warning is kept');
  declare([['alpha', 'a'], ['beta', 'b'], ['delta', 'c']]);
  g('add', '-A'); g('commit', '-qm', 'three');
  const third = await check();
  assert.match(third.out, /Impact: 1\/3 live features affected: alpha/);
  assert.doesNotMatch(third.out, /impact-large/);
  assert.equal((await ready.main([ID, '--record'], { cwd: root, env, bd, now: NOW, who: whoFor(root, 'delivery-lead') })).code, 0);
  assert.ok(W.list(root).filter((w) => w.kind === 'impact-large').every((w) => w.acked_by), 'no longer large, so resolved');
});

test('ready.js counts files a story adds for the features that claim them, and leaves derived entry points out', async () => {
  const rows = (paths) => `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n${paths.map((p) => `| \`${p}\` | modify |`).join('\n')}\n`;
  const root = makeProject({ story: STORY });
  for (const [f, text] of [['p/.claude-plugin/plugin.json', '{"name":"p"}'], ['p/skills/go/SKILL.md', 'Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/run.js`.\n'], ['p/scripts/run.js', ''], ['src/billing/a.js', ''], ['src/auth/a.js', ''], ['src/search/a.js', '']]) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: ['billing', 'auth', 'search'].map((id) => ({ id, name: id, anchors: [`src/${id}/**`] })) }));
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const impact = async (paths) => { fs.writeFileSync(file, rows(paths)); return (await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env })).out.split('\n').find((l) => l.startsWith('Impact:')); };
  assert.equal(await impact(['src/billing/new.js', 'src/auth/new.js']), 'Impact: 2/3 live features affected: billing, auth');
  assert.equal(await impact(['p/scripts/run.js', 'src/search/a.js']), 'Impact: 1/3 live features affected: search');
  assert.equal(await impact(['src/search/a.js', 'nowhere/new.js']), 'Impact: at least 1/3 live features affected: search (not counted: nowhere/new.js)');
  assert.equal(await impact(['nowhere/new.js']), 'Impact: share not known (not counted: nowhere/new.js)');
});

test('a long warning still found stays open', () => {
  const root = makeProject({ story: STORY });
  const detail = 'x'.repeat(600);
  W.record(root, { kind: 'impact-large', bead: ID, detail, instance: 'delivery-lead' });
  assert.deepEqual(W.resolve(root, { bead: ID, kinds: ['impact-large'], still: [detail], by: 'delivery-lead', instance: 'delivery-lead', reason: 'fixed' }), []);
});

const g2 = (cwd) => { for (const a of [['add', '-A'], ['commit', '-qm', 'x']]) execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' }); };
test('ready.js --sprint prints each story\'s share for the one question at declaration', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`src/a.js\` | modify |\n`;
  const root = makeProject({ story });
  for (const n of ['a', 'b']) { fs.mkdirSync(path.join(root, 'src'), { recursive: true }); fs.writeFileSync(path.join(root, 'src', `${n}.js`), ''); }
  fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: ['a', 'b'].map((n) => ({ id: n, name: n, anchors: [`src/${n}.js`] })) }));
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const other = path.join(root, '.delivery', 'stories', 'other.md');
  fs.writeFileSync(other, `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`src/b.js\` | modify |\n| src/a.js | modify |\n`);
  const r = await ready.main(['--sprint', file, other, '--project', root], { cwd: root, env });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Read at [0-9a-f]{12} of /);
  assert.match(r.out, /vault-0n9-3\.md: 1\/2 live features affected: a\n/);
  assert.match(r.out, /other\.md: at least 1\/2 live features affected: b \(not counted: 1 row\(s\) of its file table\)/);
  assert.match(r.out, /Sprint altogether: at least 2\/2/);
  assert.match(r.out, /Decide now, take on all that work or prune first \(50% or more\): .*vault-0n9-3\.md, .*other\.md/);
  assert.match(r.out, /\nASK THE OWNER/);
  const json = JSON.parse((await ready.main(['--sprint', file, '--json', '--project', root], { cwd: root, env })).out);
  assert.equal(json.ask, true);
  assert.equal((await ready.main(['--sprint', file, '--story', other, '--project', root], { cwd: root, env })).code, 2);
  assert.equal((await ready.main(['--sprint', file, '--record', '--project', root], { cwd: root, env })).code, 2);
  // a team whose code is apart from the planning project: the product checkout is the one read
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprint-role-'));
  const product = path.join(roleDir, 'product');
  fs.mkdirSync(path.join(product, 'src'), { recursive: true });
  fs.mkdirSync(path.join(product, '.delivery'), { recursive: true });
  fs.writeFileSync(path.join(product, 'src', 'a.js'), '');
  fs.writeFileSync(path.join(product, '.delivery', 'features.json'), JSON.stringify({ features: [{ id: 'solo', name: 'solo', anchors: ['src/a.js'] }] }));
  execFileSync('git', ['init', '-q'], { cwd: product });
  g2(product);
  const apart = await ready.main(['--sprint', file], { cwd: root, env, bd: memBd([storyBead()]), who: { ...whoFor(root, 'delivery-lead'), roleDir } });
  assert.match(apart.out, /1\/1 live features affected: solo/);
  assert.equal((await ready.main(['--sprint', path.join(root, 'none.md'), '--project', root], { cwd: root, env })).code, 1);
  assert.equal((await ready.main(['--sprint', '--project', root], { cwd: root, env })).code, 2);
});

test('ready.js blocks a story that affects a feature with no check until it is fenced or the owner waives it', async () => {
  const base = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`src/a.js\` | modify |\n\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| alpha, beta | accept | none | src/a.js:1 read |\n`;
  const root = makeProject({ story: base });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '');
  // beta reaches a.js too and has a check, so only alpha needs a fence
  fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: [{ id: 'alpha', name: 'alpha', anchors: ['src/a.js'] }, { id: 'beta', name: 'beta', anchors: ['src/a.js'], check: 'true' }] }));
  const g = (...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const check = async (row, extra = {}) => { fs.writeFileSync(file, row ? `${base}\n## Fences\n\n| Feature | Check | Covers |\n| - | - | - |\n${row}\n` : base); return ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env, ...extra }); };
  const none = await check(null);
  assert.equal(none.code, 1, none.out);
  assert.match(none.out, /block R-35 fence-missing: alpha is affected and has no check/);
  assert.doesNotMatch(none.out, /fence-missing: beta/);
  for (const row of ['| alpha | | the sum |', '| alpha | npm test | |', '| alpha | none | the sum |', '| beta | npm test | the sum |']) assert.equal((await check(row)).code, 1, row);
  const fenced = await check('| alpha | `npm test | tail` | what a changed line of a.js prints |');
  assert.equal(fenced.code, 0, fenced.out);
  const unverified = await check('| alpha | dec-x-1 | cannot be checked |', { verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-50') });
  assert.match(unverified.out, /fence-missing: alpha has no check, and the waiver is not verified/);
  const unrelated = await check('| alpha | dec-chief-of-staff-50 | cannot be checked |', { verifyRecord: require('./testing/gate-fixture.js').ownerSaid('dec-chief-of-staff-50', 'use the blue theme') });
  assert.match(unrelated.out, /does not name alpha in the owner's words/);
  const waived = await check('| alpha | dec-chief-of-staff-50 | cannot be checked |', { verifyRecord: require('./testing/gate-fixture.js').ownerSaid('dec-chief-of-staff-50', 'ship alpha without a check') });
  assert.equal(waived.code, 0, waived.out);
});

// a team whose code lives apart from the planning repository: the role's product checkout is mapped
test('ready.js --story maps the role\'s product checkout, not the planning repository', async () => {
  const story = `${STORY}\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`p/scripts/run.js\` | modify |\n`;
  const root = makeProject({ story });
  const { execFileSync } = require('child_process');
  const g = (cwd, ...x) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd, stdio: 'ignore' });
  g(root, 'init', '-q'); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'plans only');
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-role-'));
  const product = path.join(roleDir, 'product');
  fs.mkdirSync(path.join(product, 'p', '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(product, 'p', 'skills', 'go'), { recursive: true });
  fs.mkdirSync(path.join(product, 'p', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(product, 'p', '.claude-plugin', 'plugin.json'), '{"name":"p"}');
  fs.writeFileSync(path.join(product, 'p', 'skills', 'go', 'SKILL.md'), 'Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/run.js`.\n');
  fs.writeFileSync(path.join(product, 'p', 'scripts', 'run.js'), '');
  g(product, 'init', '-q'); g(product, 'add', '-A'); g(product, 'commit', '-qm', 'code');
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const who = { root, team: null, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'x', roleDir };
  const r = await ready.main(['--story', file, '--initiative', 'vault', '--project', root], { cwd: root, env, who });
  assert.match(r.out, /\nReach at [0-9a-f]{12}: p:go \(1 hop\)/, 'mapped in the product checkout');
});

test('evidence.js, 10-11 05:40: the author, a builder, a spike researcher and a session with no role cannot write a row', () => {
  const { root, run, add } = setup();
  const argv = ['add', ID, '--criterion', '1', '--result', 'pass', '--surface', 'S1', '--sha', 'd478aa11'];
  assert.match(run('builder-1', argv).out, /the Delivery Manager's to do/);
  assert.match(run('spike-researcher', argv).out, /the Delivery Manager's to do/);
  assert.match(evidence.main([...argv, '--project', root], { cwd: root, env: {}, bd: memBd([]) }).out, /needs the Delivery Manager's role session/);
  assert.match(add(1).out, /no deployed sha/);
  assert.deepEqual(G.readEvidence(root, ID), []);
});

test('evidence.js: a Delivery Manager who claimed the story is an author too and is refused', () => {
  const { add, ev } = setup({ over: { metadata: { authors: [{ actor: 't@pc/delivery-lead', role: 'delivery-lead' }] } } });
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  assert.match(add(1).out, /among the authors of ex-vault-0n9-3/);
});

test('evidence.js, 10-17: a pass from Codex mode when the surface is ChatGPT plain chat is refused and kept as a side arm', () => {
  const { root, ev, add } = setup();
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  assert.match(add(1, ['--mode', 'codex']).out, /not verification of ex-vault-0n9-3 \(D2\): observed on ChatGPT web, codex/);
  assert.match(ev('add', ID, '--criterion', '1', '--result', 'pass', '--surface', 'S2', '--sha', 'd478aa11').out, /\(D2\)/);
  assert.match(ev('add', ID, '--criterion', '1', '--result', 'pass', '--surface', 'S1', '--sha', 'beefbeef').out, /\(D3\): on beefbeef, not the deployed/);
  assert.deepEqual(G.readEvidence(root, ID).map((x) => x.arm), ['side', 'side', 'side']);
});

test('evidence.js: deploy, then a pass per criterion verifies; a re-deploy of the same sha keeps it, a new sha unverifies it', () => {
  const { ev, add, bead } = setup();
  assert.equal(ev('state', ID, 'merged', '--pr', '478', '--sha', 'd478aa11').code, 0);
  assert.equal(G.stateOf(bead()), 'merged');
  assert.equal(ev('state', ID, 'deployed', '--sha', 'd478aa11').code, 0);
  assert.equal(add('01').code, 0, '--criterion 01 is criterion 1');
  assert.match(add(2).out, /all criteria verified/);
  assert.equal(G.stateOf(bead()), 'verified');
  assert.equal(add(3).code, 2, 'no criterion 3: --criterion names one of the story\'s criteria');
  ev('state', ID, 'deployed', '--sha', 'D478AA1');
  assert.equal(G.stateOf(bead()), 'verified');
  ev('state', ID, 'deployed', '--sha', 'd479bb22');
  assert.equal(G.stateOf(bead()), 'deployed');
  assert.equal(ev('check', ID).code, 1);
});

test('evidence.js: rows recorded before the deploy do not count; the deploy re-evaluates', () => {
  const { ev, add, bead } = setup({ over: { metadata: { deployed_sha: 'd478aa11', deployed_at: '2026-10-13T10:00:00Z' } } });
  add(1); add(2);
  assert.equal(G.stateOf(bead()), null, 'rows at 09:00 for a deploy at 10:00');
  assert.match(ev('check', ID).out, /recorded before the deploy/);
});

test('evidence.js waive and cut, #41: a waiver before the gate with a verified record counts; after the deploy it is refused; a cut closes', () => {
  const { ev, bead, root } = setup();
  assert.equal(ev('waive', ID, '--criterion', '2', '--record', 'dec-x-1', '--risk', 'r').code, 1, 'an unverified record');
  assert.equal(ev('waive', ID, '--criterion', '2', '--record', 'dec-chief-of-staff-41', '--risk', 'skipped columns stay silent').code, 0);
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  assert.match(ev('waive', ID, '--criterion', '1', '--record', 'dec-chief-of-staff-41', '--risk', 'r').out, /past its gate \(D3\)/);
  assert.equal(ev('cut', ID, '--record', 'dec-chief-of-staff-41', '--reason', 'dropped from the release').code, 0);
  assert.equal(G.stateOf(bead()), 'cut');
  assert.match(ev('check', ID).out, /^cut/);
  assert.equal(G.readEvidenceChecked(root, ID).problem, null);
});

test('warnings.js: list shows counts; ack only from the Delivery Manager\'s role session', () => {
  const { root } = setup();
  const w = W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'builder-1', now: '2026-10-10T08:00:00Z' });
  const run = (argv, who) => warnings.main([...argv, '--project', root], { cwd: root, env, now: NOW, who });
  assert.match(run(['list']).out, /1 open, 0 acknowledged; 1 open over 24 h/);
  assert.match(run(['ack', w.id, '--reason', 'x'], whoFor(root, 'builder-1')).out, /Delivery Manager's to do/);
  assert.match(run(['ack', w.id, '--reason', 'x']).out, /needs the Delivery Manager's role session/);
  assert.equal(run(['ack', w.id, '--reason', 'probe added'], whoFor(root, 'delivery-lead')).code, 0);
  assert.equal(W.list(root)[0].acked_by, 'delivery-lead');
});

test('surface.js check: finds the project from the working directory; a problem exits 1', () => {
  const root = makeProject();
  const out = execFileSync(process.execPath, [path.join(__dirname, 'surface.js'), 'check', 'vault'], { cwd: root, env: { PATH: process.env.PATH } }).toString();
  assert.match(out, /^ok: S1 \(ChatGPT web, plain chat/);
  fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'surface.json'), '{"surfaces":[{"id":"S1"}]}');
  assert.equal(surface.main(['check', 'vault', '--project', root], { cwd: root, env }).code, 1);
});

test('evidence.js: a story naming a surface not in surface.json is refused clearly (D2); a hand-appended row breaks the recorded head', () => {
  const { ev, add, root } = setup({ story: STORY.replace('surface: S1', 'surface: S9'), over: { metadata: { surface: 'S9' } } });
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  assert.match(add(1).out, /names surface S9, which is not in surface\.json \(D2\)/);
  const ok = setup();
  ok.ev('state', ID, 'deployed', '--sha', 'd478aa11');
  ok.add(1);
  const file = G.evidenceFile(ok.root, ID);
  const last = fs.readFileSync(file, 'utf8').trim().split('\n').pop();
  const forged = { ...JSON.parse(last), id: `ev-${ID}-2`, seq: 2, prev: require('crypto').createHash('sha256').update(last).digest('hex').slice(0, 12), criterion: 2 };
  fs.appendFileSync(file, `${JSON.stringify(forged)}\n`);
  assert.match(ok.ev('check', ID).out, /not the recorded row 1/);
});

// Copilot round 2 on #86: the merge records when it was recorded, so a deploy before it (a follow-up
// PR on a story already deployed) is told from the deploy of this merge; a retry keeps the first time.
test('evidence.js: state merged records merged_at; a retry of the same PR keeps it; a new PR moves it', () => {
  const { ev, bead, bd, run } = setup();
  assert.equal(ev('state', ID, 'merged', '--pr', '478', '--sha', 'd478aa11').code, 0);
  const first = bead().metadata.merged_at;
  assert.ok(first && !Number.isNaN(Date.parse(first)), 'merged_at is a time');
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  const later = new Date(Date.parse(first) + 3600e3).toISOString();
  assert.equal(run('delivery-lead', ['state', ID, 'merged', '--pr', '478', '--sha', 'd478aa11'], later).code, 0);
  assert.equal(bead().metadata.merged_at, first, 'a retry of the same PR, an hour later, keeps the first time');
  bd.update(ID, { metadata: { ...bead().metadata, merged_at: '2000-01-01T00:00:00.000Z' } });
  assert.equal(bead().metadata.merged_at, '2000-01-01T00:00:00.000Z');
  assert.equal(ev('state', ID, 'merged', '--pr', '479', '--sha', 'd479aa11').code, 0);
  assert.notEqual(bead().metadata.merged_at, '2000-01-01T00:00:00.000Z', 'a follow-up PR records its own time');
  assert.equal(bead().metadata.merged_pr, '479');
});

test('team-runtime-09 c2: evidence.js add refuses a missing or unknown criterion, a result not pass or fail, a missing result and a sha not hexadecimal, naming the flag; no row is added', () => {
  const { root, ev, add } = setup();
  assert.equal(ev('state', ID, 'deployed', '--sha', 'd478aa11').code, 0);
  assert.equal(add(1).code, 0, 'a well-formed add still succeeds');
  const rows = () => G.readEvidence(root, ID).length;
  const before = rows();
  const base = { criterion: ['--criterion', '1'], result: ['--result', 'pass'], surface: ['--surface', 'S1'], sha: ['--sha', 'd478aa11'] };
  const argv = (over) => ['add', ID, ...Object.entries({ ...base, ...over }).flatMap(([, v]) => v), '--record', 'dec-chief-of-staff-41'];
  const cases = [
    [{ criterion: [] }, /^evidence\.js: --criterion must name one of ex-vault-0n9-3's criteria \(criteria: 1, 2\); none was given\nusage: evidence\.js/],
    [{ criterion: ['--criterion', '9'] }, /^evidence\.js: --criterion must name one of ex-vault-0n9-3's criteria: ex-vault-0n9-3 has no criterion 9 \(criteria: 1, 2\)\nusage: evidence\.js/],
    [{ result: ['--result', 'passed'] }, /^evidence\.js: --result must be pass or fail \(got "passed"\)\nusage: evidence\.js/],
    [{ result: [] }, /^evidence\.js: --result must be pass or fail \(got nothing\)\nusage: evidence\.js/],
    [{ sha: ['--sha', 'zz478aa1'] }, /^evidence\.js: --sha must be a commit sha, 7 to 40 hexadecimal characters \(got "zz478aa1"\)\nusage: evidence\.js/],
    [{ sha: [] }, /^evidence\.js: --sha must be a commit sha, 7 to 40 hexadecimal characters \(got nothing\)\nusage: evidence\.js/],
    [{ surface: [] }, /^evidence\.js: --surface must name the customer surface the run was on \(got nothing\)\nusage: evidence\.js/],
  ];
  for (const [over, want] of cases) {
    const r = ev(...argv(over));
    assert.equal(r.code, 2, JSON.stringify(over));
    assert.match(r.out, want, JSON.stringify(over));
    assert.equal(rows(), before, `no row added for ${JSON.stringify(over)}`);
  }
});

test('team-runtime-09 c2: evidence.js state deployed with no sha or a bad one, and an unknown state, are refused naming the flag; nothing is marked', () => {
  const { ev, bead } = setup();
  const cases = [
    [['state', ID, 'deployed'], /^evidence\.js: --sha must be a commit sha, 7 to 40 hexadecimal characters \(got nothing\)\nusage: evidence\.js/],
    [['state', ID, 'deployed', '--sha', 'main'], /^evidence\.js: --sha must be a commit sha, 7 to 40 hexadecimal characters \(got "main"\)\nusage: evidence\.js/],
    [['state', ID, 'shipped'], /^evidence\.js: state must be merged or deployed \(got "shipped"\)\nusage: evidence\.js/],
    [['state', ID], /^evidence\.js: state must be merged or deployed \(got nothing\)\nusage: evidence\.js/],
  ];
  for (const [argv, want] of cases) {
    const r = ev(...argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.match(r.out, want, argv.join(' '));
    assert.equal(G.stateOf(bead()), null, `nothing marked by ${argv.join(' ')}`);
  }
  assert.equal(ev('state', ID, 'deployed', '--sha', 'd478aa11').code, 0, 'a well-formed deploy still succeeds');
  assert.equal(G.stateOf(bead()), 'deployed');
});

// rv-216: a bd read that fails after evidence.js wrote is reported, and nothing is rewritten from an empty bead
test('evidence.js: a row whose bead cannot be read back keeps the bead\'s metadata and says the head is not recorded', () => {
  const { root, bd, ev, add, bead } = setup();
  ev('state', ID, 'deployed', '--sha', 'd478aa11');
  const before = bead().metadata;
  const rowsBefore = G.readEvidence(root, ID).length;
  const show = bd.show;
  // bd stops answering once the new row is on disk: that is record()'s read-back
  bd.show = (id) => { if (G.readEvidence(root, ID).length > rowsBefore) throw new Error('bd show x --json: Error: database is locked'); return show(id); };
  const r = add(1);
  bd.show = show;
  assert.equal(G.readEvidence(root, ID).length, rowsBefore + 1, 'the row stands');
  assert.match(r.out, /warning: ev-\S+ is written, but bead ex-vault-0n9-3 could not be read: Error: database is locked; try again in a moment, so its evidence_head is not recorded/);
  const { evidence_pending: announced, ...held } = bead().metadata;
  const { evidence_pending: earlier, ...was } = before;
  assert.deepEqual(held, was, 'the metadata is not replaced by the head alone');
});

test('evidence.js: a deploy whose bead cannot be read back after the state write is refused by name, not thrown on', () => {
  const { bd, ev } = setup();
  const show = bd.show;
  bd.show = (id) => { const b = show(id); if (b && (b.labels || []).includes(G.STATE.deployed)) throw new Error('bd show x --json: Error: database is locked'); return b; };
  let r;
  assert.doesNotThrow(() => { r = ev('state', ID, 'deployed', '--sha', 'd478aa11'); });
  bd.show = show;
  assert.equal(r.code, 1);
  assert.match(r.out, /ex-vault-0n9-3 is recorded deployed at d478aa11, but bead ex-vault-0n9-3 could not be read: Error: database is locked; try again in a moment, so its verified label and its check were not set up/);
  // the other direction: with bd answering, the same deploy goes through
  assert.equal(ev('state', ID, 'deployed', '--sha', 'd478aa11').code, 0);
});
