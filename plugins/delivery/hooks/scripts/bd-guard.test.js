// hooks/scripts/bd-guard.test.js
// The functions tested here judge nothing in a role session: the hook that called them is gone (0.65.31, unregistered
// since 0.44.0). A refusal below is what the function answers, not what a session meets; that is
// scripts/testing/role-harness.js. They stay, tested, until bd-guard.js is reduced to what hooks/scripts/role-gate.js reads.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBd, decideBd, gateChecks } = require('./bd-guard.js');

const NOW = '2026-10-12T12:00:00Z';
const fakeBd = (beads) => ({ show: (id) => beads[id] || null });

test('parseBd reads subcommand, id and flags', () => {
  const p = parseBd('bd update ex-1 --claim');
  assert.equal(p.sub, 'update'); assert.equal(p.id, 'ex-1'); assert.equal(p.flags.get('--claim'), true);
  const c = parseBd('bd close ex-2 --reason "EVIDENCE: shipped"');
  assert.equal(c.sub, 'close'); assert.equal(c.flags.get('--reason'), 'EVIDENCE: shipped');
  assert.equal(parseBd('bd dep add ex-1 --blocked-by ex-2').sub, 'dep add');
  assert.equal(parseBd('git status'), null);
});

test('parseBd handles two-word subcommands, equals form, short flags and leading --claim', () => {
  const d = parseBd('bd dep add ex-1 --blocked-by ex-2');
  assert.equal(d.id, 'ex-1'); assert.equal(d.flags.get('--blocked-by'), 'ex-2');
  assert.equal(parseBd('bd label add ex-1 urgent').sub, 'label add');
  assert.equal(parseBd('bd comments add ex-1 "hi"').sub, 'comments add');
  assert.equal(parseBd('bd close ex-1 --reason="EVIDENCE: x"').flags.get('--reason'), 'EVIDENCE: x');
  assert.equal(parseBd('bd close ex-1 -r "EVIDENCE: x"').flags.get('-r'), 'EVIDENCE: x');
  const c = parseBd('bd update --claim ex-1');
  assert.equal(c.id, 'ex-1'); assert.equal(c.flags.get('--claim'), true);
  assert.equal(parseBd('FOO=1 bd close ex-1'), null);
  assert.equal(parseBd('env bd close ex-1'), null);
});

test('close: the reason text alone neither passes nor fails a close (the prefix check is gone; the done gate reads evidence rows)', () => {
  const bd = fakeBd({});
  for (const command of ['bd close ex-1 --reason "done"', 'bd close ex-1', 'bd close ex-1 --reason "EVIDENCE: shipped in PR 3"', 'echo hi && bd close ex-1 -r "evidence: x"']) {
    assert.equal(decideBd({ command, actor: 'a', bd }), null, command);
  }
});

test('a lookup that throws, or an unknown bead, allows', () => {
  const boom = { show: () => { throw new Error('bd down'); } };
  assert.equal(decideBd({ command: 'bd update ex-1 --claim', actor: 'a', bd: boom }), null);
  assert.equal(decideBd({ command: 'bd update ex-9 --claim', actor: 'a', bd: fakeBd({}) }), null);
});

// ---- a prepared role folder ----
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { prepareRole } = require('../../scripts/prepare-role.js');
const PLUGIN_ROOT = path.join(__dirname, '..', '..');

function preparedRole(instance) {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bdg-proj-'));
  execFileSync('git', ['init', '-q'], { cwd: projectRoot });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: projectRoot });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: projectRoot });
  fs.mkdirSync(path.join(projectRoot, '.delivery', 'team'), { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'testing', 'manifest', 'team.json'), path.join(projectRoot, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'testing', 'manifest', 'hosts.json'), path.join(projectRoot, '.delivery', 'team', 'hosts.json'));
  execFileSync('git', ['add', '-A'], { cwd: projectRoot });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: projectRoot });
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdg-team-'));
  const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  return { projectRoot, roleDir };
}

// Final wave C: bd runs from the project root with BEADS_DIR defaulted, so bd is reachable
// from a role directory. A probe `bd` records where it ran and what BEADS_DIR it saw.
function probeBd(showJson, listJson) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bdg-bin-'));
  const out = path.join(bin, 'probe.txt');
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\n{ pwd -P; printf '%s\\n' "$BEADS_DIR"; } > "${out}"\ncase "$1" in\n  show) echo '${showJson}';;\n  list) echo '${listJson}';;\nesac\n`, { mode: 0o755 });
  return { bin, out };
}

test('C: the claim-note check runs bd at the project root with BEADS_DIR defaulted', () => {
  const { projectRoot, roleDir } = preparedRole('builder-1');
  fs.mkdirSync(path.join(projectRoot, '.beads'));
  const { bin, out } = probeBd(
    '[]',
    JSON.stringify([{ id: 'ex-1', status: 'in_progress', assignee: 'tester@pc/builder-1', updated_at: '2000-01-01T00:00:00Z' }]),
  );
  const env = { DELIVERY_ROLE: 'builder-1', BEADS_ACTOR: 'tester@pc/builder-1', CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const real = (p) => fs.realpathSync(p);
  // the claim-note check (turn.js) over a bd made as role-context.js says to make it
  const { decideStop, markTurnStart } = require('./turn.js');
  const { bdOptionsFor } = require('./role-context.js');
  const { makeBd } = require('../../scripts/lib/bd.js');
  markTurnStart(roleDir, new Date().toISOString());
  const claimCheck = (beads) => {
    const keys = ['BEADS_DIR', 'PATH'];
    const prev = keys.map((k) => process.env[k]);
    delete process.env.BEADS_DIR;
    if (beads) process.env.BEADS_DIR = beads;
    process.env.PATH = env.PATH;
    try {
      return decideStop({ input: {}, roleDir, actor: env.BEADS_ACTOR, bd: makeBd(bdOptionsFor({ project_root: projectRoot }, roleDir)) });
    } finally { keys.forEach((k, i) => { if (prev[i] === undefined) delete process.env[k]; else process.env[k] = prev[i]; }); }
  };
  assert.match(claimCheck().reason, /left no note/);
  const [cwd, beadsDir] = fs.readFileSync(out, 'utf8').split('\n');
  assert.equal(cwd, real(projectRoot));
  assert.equal(beadsDir, path.join(projectRoot, '.beads'));
  // A BEADS_DIR the user set is kept.
  claimCheck('/custom/beads');
  assert.equal(fs.readFileSync(out, 'utf8').split('\n')[1], '/custom/beads');
});

// Final wave D: structural bead changes belong to the Delivery Manager.
test('D: structure is refused for every role but delivery-lead, with the sanctioned path', () => {
  const me = 'me@pc/builder-1';
  const beads = {
    mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW },
    theirs: { id: 'theirs', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: NOW },
  };
  const bd = fakeBd(beads);
  const run = (command, roleId = 'builder') => decideBd({ command, actor: me, roleId, bd });
  const refused = [
    'bd create "found work"',
    'bd new "found work"',
    'bd q "found work"',
    'bd create --title x --type task',
    'bd update mine --parent ex-9',
    'bd update mine --parent=ex-9',
    'bd dep add ex-1 ex-2',
    'bd dep remove ex-1 ex-2',
    'bd dep relate ex-1 ex-2',
    'bd dep unrelate ex-1 ex-2',
    'bd dep ex-1 --blocks ex-2',
    'bd delete ex-1',
    'bd label add ex-1 urgent',
    'bd label remove mine urgent',
    'bd label propagate ex-1 urgent',
    'bd update theirs --add-label urgent',
    'bd update theirs --remove-label urgent',
    'bd update theirs --set-labels urgent',
    'bd --json create "x"',
    'bd --actor me@pc/builder-1 dep add ex-1 ex-2',
    'git status && bd delete ex-1',
  ];
  for (const command of refused) {
    const d = run(command);
    assert.ok(d, command);
    assert.match(d.reason, /structure belongs to the Delivery Manager\.\nCreate a child bead under the bead you hold \(`bd create --parent <id>`\) or message the Delivery Manager/, command);
  }
  for (const roleId of ['chief-of-staff', 'product-manager', 'progress-observer', 'staffing', 'spike-researcher', undefined]) {
    assert.ok(run('bd dep add ex-1 ex-2', roleId), String(roleId));
  }
  const allowed = [
    'bd create "found work" --parent mine',
    'bd create --parent=mine --title x',
    'bd update mine --add-label urgent',
    'bd update mine --remove-label urgent',
    'bd label list mine',
    'bd dep list ex-1',
    'bd dep tree ex-1',
    'bd update mine --append-notes "x"',
  ];
  for (const command of allowed) assert.equal(run(command), null, command);
  for (const command of refused) assert.equal(run(command, 'delivery-lead'), null, `delivery-lead: ${command}`);
  // A label lookup that fails stays fail-open, like every other lookup in this guard.
  const boom = { show: () => { throw new Error('bd down'); } };
  assert.equal(decideBd({ command: 'bd update ex-1 --add-label x', actor: me, roleId: 'builder', bd: boom }), null);
});

// Follow-up: verbs that mutate structure, identity or lifecycle in ways create/dep/label did not cover.
test('F1: link, rename, set-state, mol and the write forms of epic and swarm are structure', () => {
  const me = 'me@pc/builder-1';
  const bd = fakeBd({ mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW }, theirs: { id: 'theirs', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: NOW } });
  const run = (command, roleId = 'builder') => decideBd({ command, actor: me, roleId, bd });
  const refused = [
    'bd link ex-1 ex-2',
    'bd link ex-1 ex-2 --type blocks',
    'bd duplicate ex-1 --of ex-2',
    'bd supersede ex-1 --with ex-2',
    'bd rename ex-1 ex-9',
    'bd rename-prefix ex- new-',
    'bd set-state mine phase=review',
    'bd mol pour proto',
    'bd mol bond a b',
    'bd epic close-eligible',
    'bd swarm create ex-1',
    'bd --json link ex-1 ex-2',
  ];
  for (const command of refused) {
    const d = run(command);
    assert.ok(d, command);
    assert.match(d.reason, /structure belongs to the Delivery Manager/, command);
    assert.equal(run(command, undefined) !== null, true, `unknown role: ${command}`);
  }
  const allowed = ['bd epic status', 'bd epic', 'bd epic --help', 'bd swarm status ex-1', 'bd swarm validate ex-1', 'bd swarm list', 'bd mol', 'bd show mine'];
  for (const command of allowed) assert.equal(run(command), null, command);
  for (const command of refused.filter((c) => !/duplicate|supersede/.test(c))) assert.equal(run(command, 'delivery-lead'), null, `delivery-lead: ${command}`);
});

test('F1: label flags on update check every id given, not only the first', () => {
  const me = 'me@pc/builder-1';
  const bd = fakeBd({ mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW }, theirs: { id: 'theirs', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: NOW } });
  const run = (command) => decideBd({ command, actor: me, roleId: 'builder', bd });
  assert.ok(run('bd update mine theirs --add-label x'));
  assert.ok(run('bd update mine theirs --set-labels x'));
  assert.ok(run('bd update theirs mine --remove-label x'));
  assert.equal(run('bd update mine mine --add-label x'), null);
  // A lookup that throws for one id stays fail-open for that id; the others are still checked.
  const flaky = { show: (id) => { if (id === 'gone') throw new Error('x'); return bd.show(id); } };
  assert.ok(decideBd({ command: 'bd update gone theirs --add-label x', actor: me, roleId: 'builder', bd: flaky }));
});

// Operator follow-up: verbs found passing when probed against bd 1.2.2.
test('F2: tag follows label add; assign takes a person, not a second bead', () => {
  const me = 'me@pc/builder-1';
  const bd = fakeBd({
    mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW },
    theirs: { id: 'theirs', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: NOW },
    old: { id: 'old', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: '2026-10-12T05:00:00Z' },
    open: { id: 'open', status: 'open', updated_at: NOW },
  });
  const run = (command, roleId = 'builder') => decideBd({ command, actor: me, roleId, bd });
  assert.equal(run('bd assign open me@pc/builder-1'), null);
  assert.equal(run('bd assign mine me@pc/builder-1'), null);
  assert.equal(run('bd assign old me@pc/builder-1'), null);
  // The second positional is a person, never looked up as a bead.
  assert.equal(run('bd assign open theirs'), null);
  assert.match(run('bd tag theirs urgent').reason, /structure belongs to the Delivery Manager/);
  assert.match(run('bd tag open urgent').reason, /structure belongs to the Delivery Manager/);
  assert.equal(run('bd tag mine urgent'), null);
  assert.equal(run('bd tag theirs urgent', 'delivery-lead'), null);
  const boom = { show: () => { throw new Error('bd down'); } };
  assert.equal(decideBd({ command: 'bd tag ex-1 x', actor: me, roleId: 'builder', bd: boom }), null);
});

test('F2: todo, import and duplicates --merge are structure; plain duplicates lists', () => {
  const run = (command, roleId = 'builder') => decideBd({ command, actor: 'me@pc/builder-1', roleId, bd: fakeBd({}) });
  const refused = ['bd todo add "x"', 'bd todo done ex-1', 'bd todo', 'bd import issues.jsonl', 'bd import -i issues.jsonl', 'bd duplicates --merge', 'bd duplicates --auto-merge', 'bd duplicates merge ex-1 ex-2', 'bd --json import f.jsonl'];
  for (const command of refused) {
    assert.match(run(command).reason, /structure belongs to the Delivery Manager\.\nCreate a child bead under the bead you hold/, command);
    assert.equal(run(command, 'delivery-lead'), null, `delivery-lead: ${command}`);
  }
  for (const command of ['bd duplicates', 'bd duplicates --json', 'bd duplicates --dry-run', 'bd note ex-1 "hello"']) assert.equal(run(command), null, command);
});

test('F2: reopen is refused except for the delivery-lead and the progress-observer', () => {
  const run = (roleId) => decideBd({ command: 'bd reopen ex-1', actor: 'a', roleId, bd: fakeBd({}) });
  for (const roleId of ['builder', 'chief-of-staff', 'product-manager', 'staffing', 'spike-researcher', undefined]) assert.match(run(roleId).reason, /reopening a closed bead is the Delivery Manager's or Progress Observer's call\.\nMessage the Delivery Manager or Progress Observer with the evidence that it is not done/, String(roleId));
  for (const roleId of ['delivery-lead', 'progress-observer']) assert.equal(run(roleId), null, roleId);
});

// Final wave H.2: global flags.
test('H.2: bd global flags before the subcommand are skipped', () => {
  for (const command of ['bd --json close ex-1', 'bd -q close ex-1', 'bd --quiet close ex-1', 'bd --no-color close ex-1', 'bd --actor x close ex-1', 'bd --db /tmp/x.db close ex-1', 'bd --actor=x --json close ex-1']) {
    const p = parseBd(command);
    assert.equal(p.sub, 'close', command);
    assert.equal(p.id, 'ex-1', command);
  }
  assert.equal(parseBd('bd --json dep add ex-1 ex-2').sub, 'dep add');
});

test('final I1: the builder brief\'s spike close command passes the bd guard and its gate; a spike closed with no reason is a warning, not a block', async () => {
  const brief = fs.readFileSync(path.join(__dirname, '..', '..', 'roles', 'builder.md'), 'utf8');
  const shape = /`(bd close <id> --reason "[^"`]*")`/.exec(brief);
  assert.ok(shape, 'the builder brief documents the spike close command');
  const command = shape[1].replace('<id>', 'ex-demo-spike-cache').replace(/<[^>]*>/g, 'Redis is not needed: Postgres LISTEN covers it');
  const bd = fakeBd({ 'ex-demo-spike-cache': { id: 'ex-demo-spike-cache', status: 'in_progress', assignee: 'a', labels: ['spike'], metadata: {} } });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bdg-i1-'));
  assert.equal(decideBd({ command, actor: 'a', roleId: 'builder', bd }), null, command);
  assert.deepEqual(await gateChecks({ command, roleId: 'builder', bd, root }), { deny: null, warnings: [] });
  const g = await gateChecks({ command: 'bd close ex-demo-spike-cache', roleId: 'builder', bd, root });
  assert.equal(g.deny, null);
  assert.deepEqual(g.warnings.map((w) => w.kind), ['close-no-reason']);
});

// ---- phase 1a: the ready gate on claim and the done gate on close, replayed on Vault moments ----
const http = require('http');
const G = require('../../scripts/lib/gates.js');
const J = require('../../scripts/lib/judge.js');
const { STORY, makeProject, storyBead, shipped, memBd, addRow } = require('../../scripts/testing/gate-fixture.js');

const PARSED = G.parseStory(STORY);
const HASH = G.storyHash(PARSED);
const deployed = { ready_hash: HASH, deployed_sha: 'd478aa11', deployed_at: '2026-10-13T07:56:00Z' };
const passRow = (root, bd, n, over = {}) => addRow(root, bd, 'ex-vault-0n9-3', { type: 'row', criterion: n, criterion_hash: G.criterionHash(PARSED.criteria[n - 1]), result: 'pass', surface: 'S1', tuple: { host: 'chatgpt.com', app: 'ChatGPT web', mode: 'plain chat', install_artifact: 'connector from the shipped plugin' }, sha: 'd478aa11', by: 'reality-checker', via: 'reality-check', actor: 'rc@pc/reality-checker', arm: 'main', at: '2026-10-13T09:00:00Z', ...over });
const gate = (command, beads, root, over = {}) => gateChecks({ command, roleId: 'builder', actor: 'dev@pc/builder-1', instance: 'builder-1', bd: Array.isArray(beads) ? memBd(beads) : beads, root, verifyRecord: require('../../scripts/testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-41'), ...over });
const lines = (text) => text.split('\n').length;

test('1a close, #478 merged 10-13 07:56 with no pass row on S1: every closing form is refused; author rows do not count; DM rows on the deployed sha pass', async () => {
  const root = makeProject();
  const bd = memBd([storyBead({ metadata: deployed })]);
  for (const command of ['bd close ex-vault-0n9-3 --reason "EVIDENCE: import works"', 'bd done ex-vault-0n9-3', 'bd gate resolve ex-vault-0n9-3', 'bd update ex-vault-0n9-3 --status closed', 'bd update ex-vault-0n9-3 -s closed', 'bd update ex-vault-0n9-3 --status=closed', 'bd supersede ex-vault-0n9-3 --with ex-2']) {
    const g = await gate(command, bd, root);
    assert.match(g.deny, /^Close of ex-vault-0n9-3 refused \(D3\): criteria without a counting pass row: 1: no pass row; 2: no pass row\.\nMessage the Delivery Manager: ex-vault-0n9-3 needs evidence rows\.$/, command);
  }
  assert.match((await gate('bd close ex-vault-0n9-3', bd, root, { roleId: 'delivery-lead' })).deny, /\nRun: node \/\S+\/scripts\/evidence\.js add ex-vault-0n9-3 --criterion <n>/);
  passRow(root, bd, 1, { by: 'builder', actor: 'dev@pc/builder-1' });
  passRow(root, bd, 2);
  assert.match((await gate('bd close ex-vault-0n9-3', bd, root)).deny, /1: ev-ex-vault-0n9-3-1 was recorded by the author/);
  passRow(root, bd, 1);
  assert.deepEqual(await gate('bd close ex-vault-0n9-3 --reason "verified ev-3, ev-2"', bd, root), { deny: null, warnings: [] });
});

// R-33 at claim time: a story the Reality Checker verifies is not claimed until its check is planned
test('1a claim: a story whose checked criteria have no planned script is refused R-33, and claimable once planned', async () => {
  const { planCheck } = require('../../scripts/testing/gate-fixture.js');
  const root = makeProject({ checkScript: false });
  const bead = storyBead({ metadata: { ready_hash: HASH } });
  const g = await gate('bd update ex-vault-0n9-3 --claim', [bead], root);
  assert.match(g.deny, /^Claim of ex-vault-0n9-3 refused \(R-33: criteria 1, 2 are checked on S1 by the Reality Checker, and no reality-check script is planned/);
  assert.match(g.deny, /Message the Delivery Manager: ex-vault-0n9-3 cannot start, its reality check has no planned script\.$/);
  planCheck(root, bead);
  assert.equal((await gate('bd update ex-vault-0n9-3 --claim', [bead], root)).deny, null);
});

test('1a close: a story known only by its story_file (no story label) is gated; a missing story file with a ready hash is D1', async () => {
  const root = makeProject();
  const unlabelled = storyBead({ labels: ['roadmap', 'phase-1'], metadata: deployed });
  assert.match((await gate('bd close ex-vault-0n9-3', [unlabelled], root)).deny, /refused \(D3\)/);
  fs.rmSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'));
  assert.match((await gate('bd close ex-vault-0n9-3', [unlabelled], root)).deny, /refused \(D1\): the story file is missing or unreadable/);
  assert.match((await gate('bd update ex-vault-0n9-3 --claim', [storyBead({ metadata: { ready_hash: HASH } })], root)).deny, /D1: the story file is missing or unreadable/);
});

test('1a close: criteria changed or deleted after ready is D1; an edited, appended or tail-changed evidence file is refused; a cut closes only on a record that verifies', async () => {
  const bead = storyBead({ metadata: deployed });
  const changed = makeProject({ story: STORY.replace('with the card count', 'with a reply') });
  assert.match((await gate('bd close ex-vault-0n9-3', [bead], changed)).deny, /refused \(D1\)/);
  const gone = makeProject({ story: STORY.replace(/## Acceptance criteria[\s\S]*?(?=## Measurement)/, '') });
  assert.match((await gate('bd close ex-vault-0n9-3', [bead], gone)).deny, /refused \(D1\)/);
  const tamper = async (edit) => {
    const root = makeProject();
    const bd = memBd([storyBead({ metadata: deployed })]);
    passRow(root, bd, 1); passRow(root, bd, 2, { result: 'fail' });
    const file = G.evidenceFile(root, 'ex-vault-0n9-3');
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
    return (await gate('bd close ex-vault-0n9-3', bd, root)).deny;
  };
  assert.match(await tamper((t) => `${t.split('\n')[1]}\n`), /does not match what evidence\.js wrote/, 'first row deleted');
  assert.match(await tamper((t) => t.split('\n')[0] + '\n'), /not the recorded row 2/, 'tail row deleted');
  assert.match(await tamper((t) => t.replace('"result":"fail"', '"result":"pass"')), /edited by hand/, 'the last row turned from fail into pass');
  const cut = (record) => { const root = makeProject(); const bd = memBd([storyBead({ metadata: deployed })]); addRow(root, bd, 'ex-vault-0n9-3', { type: 'cut', record, reason: 'dropped', by: 'delivery-lead', at: NOW }); return gate('bd close ex-vault-0n9-3', bd, root); };
  assert.equal((await cut('dec-chief-of-staff-41')).deny, null);
  assert.match((await cut('dec-forged-1')).deny, /refused \(D3\)/, 'a cut citing a record that does not verify does not count');
});

test('1a close, migration and no surface: a story never made ready closes with a warning; with no surface.json rows count and warn', async () => {
  const old = makeProject({ story: '---\nid: vault-0n9-3\n---\n## Acceptance criteria\n\n- [ ] `FR-1` — the import works\n' });
  const g = await gate('bd close ex-vault-0n9-3 --reason done', [storyBead()], old);
  assert.equal(g.deny, null);
  assert.deepEqual(g.warnings.map((w) => w.kind), ['close-not-ready']);
  const bare = makeProject({ surfaces: null });
  const bd = memBd([storyBead({ metadata: deployed })]);
  passRow(bare, bd, 1, { tuple: null }); passRow(bare, bd, 2, { tuple: null });
  const n = await gate('bd close ex-vault-0n9-3', bd, bare);
  assert.equal(n.deny, null);
  assert.deepEqual(n.warnings.map((w) => w.kind), ['no-surface']);
});

test('1a budget: once the hook\'s time is spent, bd is not called again and the command is allowed with a budget-spent warning', async () => {
  const root = makeProject();
  let calls = 0;
  const slow = memBd([storyBead({ metadata: deployed })]);
  const show = slow.show;
  slow.show = (id) => { calls++; const t = Date.now(); while (Date.now() - t < 120) { /* a slow bd */ } return show(id); };
  const g = await gate('bd close ex-vault-0n9-3 ex-a ex-b ex-c', slow, root, { deadline: Date.now() + 300 });
  assert.equal(g.deny === null || /refused/.test(g.deny), true);
  assert.ok(calls <= 3, `bd called ${calls} times`);
  const spent = await gate('bd close ex-vault-0n9-3', slow, root, { deadline: Date.now() + 50 });
  assert.equal(spent.deny, null);
  assert.deepEqual(spent.warnings.map((w) => w.kind), ['budget-spent']);
});

test('1a claim: missing measurement plan and the unverified cap (R-12) warn; changed criteria (D1) are refused; the claim stamps the author', async () => {
  const root = makeProject({ story: STORY.replace(/## Measurement plan[\s\S]*?(?=## Shippable)/, '') });
  const merged = ['469', '470', '471'].map((n) => shipped(storyBead({ id: `ex-${n}`, status: n === '469' ? 'closed' : 'open', labels: ['story'] }), 'merged'));
  const bd = memBd([...merged, storyBead({ assignee: '', metadata: { ready_hash: G.storyHash(G.parseStory(STORY.replace(/## Measurement plan[\s\S]*?(?=## Shippable)/, ''))) } })]);
  const g = await gate('bd update ex-vault-0n9-3 --claim', bd, root);
  assert.equal(g.deny, null);
  assert.deepEqual(g.warnings.map((w) => [w.kind, w.rule]), [['measurement-plan', 'R-19'], ['unverified-cap', 'R-12']]);
  assert.deepEqual(bd.show('ex-vault-0n9-3').metadata.authors, [{ actor: 'dev@pc/builder-1', instance: 'builder-1', role: 'builder' }]);
  const stale = await gate('bd update ex-vault-0n9-3 --claim', [storyBead({ metadata: { ready_hash: 'stale0000000' } })], root);
  assert.match(stale.deny, /^Claim of ex-vault-0n9-3 refused \(D1: the agreed criteria changed/);
  assert.equal(lines(stale.deny), 2);
});

test('1a authority: state and story labels, gate fields in any shape, set-labels and reassigning a claimed story are the Delivery Manager\'s', () => {
  const me = 'me@pc/builder-1';
  const bd = fakeBd({ mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW, labels: ['story'], metadata: { story_file: 'x.md' } } });
  const run = (command, roleId = 'builder') => decideBd({ command, actor: me, roleId, bd });
  const refused = [
    'bd update mine --add-label blocked --add-label state-verified',
    'bd update mine --remove-label story',
    'bd update mine --set-labels story,blocked',
    'bd label remove mine story',
    `bd update mine --metadata '{"deployed_sha":"d478"}'`,
    `bd update mine --metadata '{"deployed\\u005fsha":"d478"}'`,
    `bd update mine --metadata '{"criterion":1}' --metadata '{"story_file":"other.md"}'`,
    'bd update mine --metadata "$(cat f)"',
    'bd update mine --metadata not-json',
    'bd update mine --unset-metadata ready_hash',
    'bd update mine --set-metadata surface=S2',
    // evidence_pending stands in for a recorded head that is behind: a role writing it could pass rows it typed
    `bd update mine --metadata '{"evidence_pending":{"seq":2,"hash":"abc"}}'`,
    'bd update mine --unset-metadata evidence_pending',
    'bd update mine --unset-metadata record_from',
    // merged_at decides whether a follow-up merge's deploy is done (lib/handoff.js): a builder setting it
    // back would close the pending handoff without a wake (Copilot, #86)
    'bd update mine --set-metadata merged_at=2000-01-01T00:00:00Z',
    // merged_before keeps the earlier merges of an item, so that who built each can be read: only evidence.js writes it
    'bd update mine --set-metadata merged_before=12',
    'bd update mine --unset-metadata merged_before',
    `bd update mine --metadata '{"merged_before":[12]}'`,
    'bd update mine --assignee ""',
    'bd assign mine someone',
  ];
  for (const command of refused) {
    const r = run(command);
    assert.ok(r && lines(r.reason) <= 2 && /message the Delivery Manager/i.test(r.reason), command);
  }
  for (const command of refused.slice(0, 13)) assert.equal(run(command, 'delivery-lead'), null, command);
  assert.equal(run('bd update mine --add-label blocked'), null);
  assert.equal(run(`bd create --parent mine --title t --metadata '{"criterion":2}'`), null);
});

test('1a authority, round 2: bd batch, writing sql, vc and federation writes, $VAR values and create-time labels are the Delivery Manager\'s', () => {
  const me = 'me@pc/builder-1';
  const bd = fakeBd({ mine: { id: 'mine', status: 'in_progress', assignee: me, updated_at: NOW, labels: [], metadata: {} } });
  const run = (command, roleId = 'builder') => decideBd({ command, actor: me, roleId, bd });
  const refused = ['printf "close ex-1 ok" | bd batch', 'bd batch -f lines.txt', `bd sql "UPDATE issues SET status='closed'"`, 'bd vc merge other', 'bd vc revert HEAD', 'bd federation sync', 'bd update mine --unset-metadata "$KEY"', 'bd update mine --set-metadata "$KEY=v"', 'bd create --parent mine --title c --labels story,state-verified', 'bd create --parent mine --title c -l state-verified'];
  for (const command of refused) assert.ok(run(command) && lines(run(command).reason) <= 2, command);
  for (const command of refused) assert.equal(run(command, 'delivery-lead'), null, `delivery-lead: ${command}`);
  for (const command of [`bd sql "SELECT id FROM issues"`, 'bd vc status', 'bd federation status', 'bd create --parent mine --title c --labels blocked']) assert.equal(run(command), null, command);
});

test('1a assignment: the Delivery Manager may reassign a live claim; the assignee is stamped as author, the Delivery Manager never', async () => {
  const live = fakeBd({ s: { id: 's', status: 'in_progress', assignee: 'bob@pc/builder-2', updated_at: NOW, labels: ['story'], metadata: { story_file: 'x.md' } } });
  assert.equal(decideBd({ command: 'bd update s --assignee me@pc/builder-1', actor: 'lead@pc/delivery-lead', roleId: 'delivery-lead', bd: live }), null);
  assert.match(decideBd({ command: 'bd update s --assignee me@pc/builder-1', actor: 'me@pc/builder-1', roleId: 'builder', bd: live }).reason, /only the Delivery Manager reassigns/);
  const root = makeProject();
  const bd = memBd([storyBead({ assignee: '', metadata: { ready_hash: HASH } })]);
  const dm = { roleId: 'delivery-lead', actor: 'lead@pc/delivery-lead', instance: 'delivery-lead' };
  await gate('bd update ex-vault-0n9-3 --assignee dev@pc/builder-1 --status in_progress', bd, root, dm);
  await gate('bd update ex-vault-0n9-3 --status in_progress', bd, root, dm);
  assert.deepEqual(bd.show('ex-vault-0n9-3').metadata.authors.map((a) => a.actor), ['dev@pc/builder-1']);
});

test('1a judge (fake provider): shippable_unit "partial" at claim and divergence "serious" at close only warn; a spent deadline skips it', async () => {
  const saved = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = 'fake';
  const answers = { shippable_unit: { type: 'choice', choice: 'partial', confidence: 0.9 }, divergence: { type: 'choice', choice: 'serious', confidence: 0.95 } };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { const q = Object.keys(JSON.parse(body).questions)[0]; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ model: 'fake', answers: { [q]: answers[q] } })); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const config = J.judgeConfig({ judge: { provider: 'typesafe' } }, { TYPESAFE_API_KEY: 'fake', DELIVERY_JUDGE_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1/systemone` });
    const root = makeProject();
    const ask = (q, state) => J.ask(q, state, { config, env: { TYPESAFE_API_KEY: 'fake' }, projectRoot: root, gate: 'bd-guard' });
    const bd = memBd([storyBead({ metadata: deployed })]);
    let g = await gate('bd update ex-vault-0n9-3 --claim', bd, root, { ask });
    assert.equal(g.deny, null);
    assert.deepEqual(g.warnings.map((w) => w.kind), ['shippable-judge']);
    assert.deepEqual((await gate('bd update ex-vault-0n9-3 --claim', bd, root, { ask, deadline: Date.now() + 1000 })).warnings, [], 'no time left: not asked');
    passRow(root, bd, 1); passRow(root, bd, 2);
    g = await gate('bd close ex-vault-0n9-3 --reason "Tested the import in Codex mode"', bd, root, { ask });
    assert.equal(g.deny, null, 'divergence is warn-only until re-measured');
    assert.deepEqual(g.warnings.map((w) => w.kind), ['divergence-judge']);
  } finally {
    server.closeAllConnections(); server.close();
    if (saved === undefined) delete process.env.TYPESAFE_API_KEY; else process.env.TYPESAFE_API_KEY = saved;
  }
});
