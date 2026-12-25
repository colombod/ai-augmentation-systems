// scripts/daily-plan-review.test.js — the PR 58 review findings on the Chief of Staff's day, each replayed
// first as a failing case, as a role session meets it (testing/role-harness.js), or on main() and the library where a
// rule decides it.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const DP = require('./lib/daily-plan.js');
const G = require('./lib/gates.js');
const Goal = require('./lib/goal.js');
const Wn = require('./lib/warnings.js');
const MC = require('../hooks/scripts/message-checks.js');
const T = require('./lib/transcript.js');
const { tupleOf } = require('./lib/surface.js');
const { STORY, SURFACES, makeProject, planCheck, storyBead, shipped, memBd } = require('./testing/gate-fixture.js');
const { harness } = require('./testing/role-harness.js');
const plan = require('./plan.js');
const goal = require('./goal.js');

const COS = 'chief-of-staff';
const SHA = 'd478aa11';
const meta = (story, area = 'collection', extra = {}) => ({ roadmap_ref: 'vault/roadmap.md@abc1234 phase 1', surface: 'S1', area, story, story_file: `${story}.md`, answers: require('./testing/gate-fixture.js').ANSWERS, ...extra });
const storyOf = (id, title, area = 'collection', extra = {}) => ({ id: `ex-${id}`, title, status: 'open', parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story', 'wave-1'], ...extra, metadata: meta(id, area, extra.metadata) });
const teamOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
const who = (root, roleId = COS) => ({ root, team: teamOf(root), roleId, instance: roleId });
const deps = (root, beads, extra = {}) => ({ who: who(root), bd: memBd(beads), budget: { set: false }, ci: { red: false }, ...extra });

// the summary story (two criteria, both by reality check), deployed, with the Reality Checker's pass rows
// written the way reality-check.js run-record writes them; returns the bead (its recorded head included)
function verified(root, results = ['pass', 'pass']) {
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-4.md'), STORY.replace('id: vault-0n9-3', 'id: vault-0n9-4').replace('Import a collection by dropping a CSV in the chat', 'Show the collection summary'));
  planCheck(root, storyBead({ id: 'ex-vault-0n9-4', metadata: { story_file: 'vault-0n9-4.md' } }));
  const bead = storyOf('vault-0n9-4', 'Show the collection summary', 'collection', { status: 'closed', metadata: { deployed_sha: SHA } });
  shipped(bead, 'merged', 'deployed', 'verified');
  const story = G.parseStory(fs.readFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-4.md'), 'utf8'));
  const crit = [...story.criteria.map((c) => c.n), ...results.slice(story.criteria.length).map(() => 1)];
  results.forEach((result, i) => {
    const c = story.criteria.find((x) => x.n === crit[i]);
    bead.metadata.evidence_head = G.appendEvidence(root, bead.id, { type: 'row', criterion: c.n, criterion_hash: G.criterionHash(c), result, surface: 'S1', tuple: tupleOf(SURFACES.surfaces[0]), sha: SHA, by: 'reality-checker', via: 'reality-check', actor: 'dev@pc/reality-checker', at: new Date().toISOString() }).head;
  });
  return bead;
}
const briefOf = async (root, beads, extra) => (await plan.main(['brief'], deps(root, beads, extra))).out;
const sheetOf = async (root, beads) => (await goal.main(['sheet'], deps(root, beads))).out;

test('B1 (Copilot 500, I1): checked on the customer\'s app only by the done gate\'s rule, in the brief and on the goal sheet', async () => {
  const good = makeProject();
  const b = verified(good);
  assert.match(await briefOf(good, [b]), /^So far: 1 change merged, 1 live, 1 checked on the customer's app\.\nShow the collection summary: checked on the customer's app\.$/m);
  assert.match(await sheetOf(good, [b]), /1 story is checked so far/);
  // the newest row cut off the file by hand: the file no longer ends at the recorded head
  const cut = makeProject();
  const c = verified(cut);
  const f = G.evidenceFile(cut, c.id);
  fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(0, 1).join('\n')}\n`);
  assert.match(await briefOf(cut, [c]), / 0 checked on the customer's app\./);
  assert.match(await sheetOf(cut, [c]), /0 stories are checked so far/);
  // rows evidence.js did not write: no recorded head
  const foreign = makeProject();
  const d = verified(foreign);
  delete d.metadata.evidence_head;
  assert.match(await briefOf(foreign, [d]), / 0 checked/);
  // a pass, then a newer fail on the same criterion: the latest run decides
  const failed = makeProject();
  const e = verified(failed, ['pass', 'pass', 'fail']);
  assert.match(await briefOf(failed, [e]), / 0 checked/);
  assert.match(await sheetOf(failed, [e]), /0 stories are checked so far/);
});

test('B2 (Copilot 424): an unreadable bd refuses the plan, the brief and the sheet, and records no snapshot', async () => {
  const root = makeProject();
  const down = { list: () => { throw new Error('dolt: connection refused'); }, show: () => { throw new Error('dolt: connection refused'); }, ready: () => { throw new Error('dolt: connection refused'); } };
  const d = { who: who(root), bd: down, budget: { set: false }, ci: { red: false } };
  for (const [main, args] of [[plan.main, ['today']], [plan.main, ['brief']], [goal.main, ['sheet']]]) {
    const r = await main(args, d);
    assert.equal(r.code, 1, `${args}: ${r.out}`);
    assert.match(r.out, /bd could not be read \(dolt: connection refused\)\.\nCheck: `bd where`$/, args.join(' '));
  }
  assert.equal(fs.existsSync(path.join(root, DP.REL)), false, 'no plan row from a failed read');
});

test('M1: the brief says since <date> when the last plan is older than a day', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-0n9-4', 'Show the collection summary')];
  const d = deps(root, beads);
  await plan.main(['today'], { ...d, now: '2026-10-16T08:00:00Z' });
  shipped(d.bd.beads.get('ex-vault-0n9-4'), 'merged');
  assert.match((await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' })).out, /^Since 2026-10-16: 1 change merged, 0 live, 0 checked on the customer's app\.$/m);
  await plan.main(['today'], { ...d, now: '2026-10-18T08:00:00Z' });
  assert.match((await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' })).out, /^Since yesterday: nothing new merged/m);
});

test('the brief says on its first line what the owner had done by break glass since the last plan, whatever its limit on lines', async () => {
  const BG = require('./lib/break-glass.js');
  const root = makeProject();
  const env = { ...process.env, XDG_STATE_HOME: path.join(root, '..', `${path.basename(root)}-state`) };
  const d = { ...deps(root, []), env };
  const brief = async (now, ...a) => (await plan.main(['brief', ...a], { ...d, now })).out.split('\n');
  const open = (id, at, project) => { BG.append({ env }, { type: 'open', id, action: 'restart', role: 'builder-1', project, team: 'ex', at, ends: at }); BG.append({ env }, { type: 'done', id }); };
  assert.doesNotMatch((await brief('2026-10-17T08:00:00Z')).join(), /Break glass/);
  await plan.main(['today'], { ...d, now: '2026-10-16T08:00:00Z' });
  open('bg-1', '2026-10-16T07:00:00Z', root);
  open('bg-2', '2026-10-16T09:00:00Z', root);
  open('bg-3', '2026-10-16T09:00:00Z', makeProject());
  for (const [id, row] of [['bg-4', null], ['bg-5', { type: 'refused', id: 'bg-5', how: 'left_down', after: 'down' }]]) { BG.append({ env }, { type: 'open', id, action: 'restart', role: 'builder-2', project: root, team: 'ex', at: '2026-10-16T09:30:00Z', ends: '2026-10-16T09:30:00Z' }); if (row) BG.append({ env }, row); }
  for (const extra of [{}, { building: { live: [], roots: [root] } }]) {
    Object.assign(d, extra);
    for (const a of [[], ['--limit', '1'], ['--limit', '2']]) { const l = await brief('2026-10-17T08:00:00Z', ...a); assert.match(l[0], / Break glass, on your word: restarted the Builder 1 of ex at \d\d:\d\d; began to restart the Builder 2 of ex at \d\d:\d\d, and how it ended is not recorded yet; tried to restart the Builder 2 of ex at \d\d:\d\d, and left it down: it was stopped and did not start again\./, a.join()); if (a[1]) assert.ok(l.length <= Number(a[1])); }
  }
  assert.match((await brief('2026-10-18T08:00:00Z'))[0], /Break glass, on your word/, 'since the last plan, however long ago');
  await plan.main(['today'], { ...d, now: '2026-10-17T07:00:00Z' });
  assert.doesNotMatch((await brief('2026-10-18T08:00:00Z')).join(), /Break glass/, 'told once');
  const GB = require('./lib/go-back.js');
  const real = GB.heldFor;
  GB.heldFor = () => 'Held on 1.2.3 since 16 Oct, on your word.';
  try { for (const a of [[], ['--limit', '1']]) assert.match((await brief('2026-10-18T08:00:00Z', ...a))[0], / Held on 1\.2\.3 since 16 Oct, on your word\.$/); } finally { GB.heldFor = real; }
  fs.writeFileSync(BG.ledgerFile({ env }), '{"type":"x"}\n{}\n{}\n');
  assert.match((await brief('2026-10-18T08:00:00Z'))[0], /Whether break glass was used is not known: the record of break glass is damaged/);
});

// a team with one ready story, for the routing and lane cases through the hooks
function team() {
  const root = makeProject();
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-4.md'), STORY.replace('id: vault-0n9-3', 'id: vault-0n9-4'));
  planCheck(root, storyBead({ id: 'ex-vault-0n9-4', metadata: { story_file: 'vault-0n9-4.md' } }));
  const h = harness({ root, beads: { 'ex-vault-0n9-4': storyOf('vault-0n9-4', 'Show the collection summary') } });
  assert.equal(h.bash(COS, `${h.script('plan.js')} today`).code, 0);
  return h;
}

// the sends are noted by lib/daily-plan.js noteSent itself: no hook has called it
// since 0.44.0, so in a real session the plan never learns what was sent and `routed` lists every item.
test('I2: only a [reference] carries a plan item; a plain mention for context is no send and no misroute', () => {
  const h = team();
  const { team: named } = require('./lib/manifest.js').loadManifest(h.root);
  const sent = (to, message) => DP.noteSent(h.root, { team: named, to, message, by: COS }).misroutes.length;
  assert.equal(sent('product-manager', 'FYI: the summary story ex-vault-0n9-4 is in review; no action for you.'), 0);
  assert.equal(Wn.list(h.root).filter((w) => w.kind === 'misroute').length, 0);
  assert.equal(DP.rowsOf(h.root, DP.today()).filter((r) => r.type === 'sent').length, 0);
  assert.equal(sent('product-manager', 'Assign [ex-vault-0n9-4]'), 1);
  // the short role names the register uses are recipients too
  assert.equal(sent('DM', 'Assign [ex-vault-0n9-4]'), 0);
  assert.match(h.bash(COS, `${h.script('plan.js')} routed`).out, /^All 1 items sent to their roles\./);
});

test('I4: reading plan.js brief backs only the claims that appear in its output this turn', () => {
  const brief = "So far: 1 change merged, 1 live, 1 checked on the customer's app (Show the collection summary).\nAsk for details on any item";
  const cmd = 'node /x/scripts/plan.js brief';
  const ok = MC.messageFindings({ message: brief, role: COS, commands: [cmd], outputs: [{ command: cmd, text: brief }], prefix: 'ex' });
  assert.deepEqual(ok.warnings, []);
  const own = MC.messageFindings({ message: 'The CSV import is live and checked on the customer\'s app.', role: COS, commands: [cmd], outputs: [{ command: cmd, text: brief }], prefix: 'ex' });
  assert.equal(own.warnings[0].kind, 'claim-unchecked');
  // the turn keeps each shell command's output for this check
  const f = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'turn-')), 't.jsonl');
  const line = (r) => fs.appendFileSync(f, `${JSON.stringify(r)}\n`);
  line({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'morning' } });
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: cmd } }] } });
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: brief }] }] } });
  assert.deepEqual(T.currentTurn(f).outputs, [{ command: cmd, text: brief }]);
});

// a failed counting row on a story in the import area, and the trigger pause it raises
function stopImport(root, beads, { inBd = true } = {}) {
  const id = 'ex-vault-imp-1';
  const bead = storyBead({ id, title: 'Import by file drop', status: 'closed', assignee: '', metadata: { area: 'import', story: 'imp-1', deployed_sha: SHA } });
  bead.metadata.evidence_head = G.appendEvidence(root, id, { type: 'row', criterion: 1, result: 'fail', by: 'reality-checker', surface: 'S1', sha: SHA, actor: 'x', at: '2026-10-17T21:04:00Z' }).head;
  if (inBd) beads.push(bead);
  assert.equal(Goal.pauseOnTrigger({ root, who: { roleId: 'delivery-lead', instance: 'delivery-lead' }, trigger: `andon:ev-${id}-1`, bead }).ok, true);
  return `ev-${id}-1`;
}
const storiesOf = async (root, beads, extra) => {
  const r = await plan.main(['today', '--json'], deps(root, beads, extra));
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out).items.filter((x) => x.section === 4).map((x) => x.ref);
};

test('I6 (Copilot 459): next stories follow the plan\'s own check: none in a stopped area but its linked fix, and fixes only on a red main', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-imp-2', 'Import progress', 'import'), storyOf('vault-0n9-4', 'Show the collection summary')];
  const row = stopImport(root, beads);
  beads.push({ id: 'ex-fix-drop', title: 'Files dropped in plain chat do not arrive', status: 'open', labels: ['bug'], metadata: { fixes: row, area: 'import' } });
  assert.deepEqual((await storiesOf(root, beads)).sort(), ['ex-fix-drop', 'ex-vault-0n9-4']);
  const red = { red: true, since: '2026-10-19T07:00:00Z', branch: 'main', repo: 'example/example', workflows: ['ci'] };
  assert.deepEqual(await storiesOf(root, beads, { ci: red }), ['ex-fix-drop']);
});

test('Copilot 481: two initiatives with the same assumption id are two items; each reference carries only its own', async () => {
  const root = makeProject();
  const reg = (s) => `# Assumptions\n\n## Register\n\n${require('./lib/assumptions.js').HEADER}\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n| A-1 | ${s} | external-host | vault-0n9-3#1 | assumed |  | PM |\n`;
  for (const slug of ['vault', 'shop']) fs.mkdirSync(path.join(root, '.delivery', 'initiatives', slug), { recursive: true });
  fs.writeFileSync(require('./lib/assumptions.js').fileOf(root, 'vault'), reg('The ChatGPT app passes a file link'));
  fs.writeFileSync(require('./lib/assumptions.js').fileOf(root, 'shop'), reg('The store accepts the manifest'));
  const d = deps(root, []);
  const row = JSON.parse((await plan.main(['today', '--json'], d)).out);
  const keys = row.items.filter((x) => x.section === 3).map((x) => x.key).sort();
  assert.deepEqual(keys, ['unknown:shop/A-1', 'unknown:vault/A-1']);
  DP.noteSent(root, { team: d.who.team, to: 'delivery-lead', message: 'Probe [ex-shop-spike-a-1]' });
  assert.deepEqual(DP.unrouted(root).open.map((x) => x.key), ['unknown:vault/A-1']);
  assert.equal(DP.carries('[A-1]', row.items[0]), false, 'a bare id is ambiguous');
});

test('Copilot 509 and 522: the brief names an open technical spike; the sheet names the document its outcome came from', async () => {
  const root = makeProject();
  fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'prd.md'), '# PRD: Vault\n\n## Summary\n\nPlayers ask about their collection in the chat.\n');
  const beads = [{ id: 'ex-vault-spike-cache', title: 'Can the card cache hold 50,000 cards', status: 'open', labels: ['spike'], metadata: {} }];
  assert.match(await briefOf(root, beads), /^Can the card cache hold 50,000 cards: being checked\.$/m);
  const json = JSON.parse((await goal.main(['sheet', '--json'], deps(root, beads))).out);
  assert.deepEqual(json.find((x) => x.section === 'Outcome').sources, ['vault/prd.md']);
});

test('minors: a one-line brief, the CoS plans only its own project, every open pull request bucket reaches the Delivery Manager, plain refuted wording', async () => {
  const root = makeProject();
  const one = (await plan.main(['brief', '--limit', '1'], deps(root, []))).out.split('\n');
  assert.deepEqual(one, ["So far: nothing new merged, live or checked on the customer's app. Ask for details on any item"]);
  const other = await plan.main(['today', '--project', makeProject()], deps(root, []));
  assert.equal(other.code, 1);
  assert.match(other.out, /^plan\.js: the plan is for your own project\.\nRun it there: `plan\.js today`$/);
  const f = { team: teamOf(root), queue: [], questions: [], andon: { stops: [], ci: {} }, unknowns: [], spikes: [], next: [], checks: [], known: new Map(), titles: new Map(),
    prs: { 'changes requested': [5], 'build failing': [6], 'review record damaged': [7] } };
  const prs = DP.items(f).filter((x) => x.kind === 'pr');
  assert.deepEqual(prs.map((x) => [x.ref, x.role]), [['#5', 'delivery-lead'], ['#6', 'delivery-lead'], ['#7', 'delivery-lead']]);
  assert.match(prs[2].action, /damaged/);
  const A = require('./lib/assumptions.js');
  assert.equal(A.plainLine('Import a collection', { status: 'refuted', statement: 'The ChatGPT app passes a file link.' }), 'Import a collection: on hold until the design changes: we checked, and it is not true that the ChatGPT app passes a file link');
});

test('M5: a stop whose bead cannot be read stays on the plan and leads the open problems in the brief (fail closed)', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-0n9-4', 'Show the collection summary')];
  stopImport(root, beads, { inBd: false });
  const r = JSON.parse((await plan.main(['today', '--json'], deps(root, beads))).out);
  const stop = r.items.find((x) => x.section === 2);
  assert.equal(stop.role, 'delivery-lead');
  assert.match(stop.action, /could not be read: check it \(bd show ex-vault-imp-1\)/);
  // what shipped leads (dec-chief-of-staff-000221); the stop is the first open problem after it
  assert.deepEqual((await briefOf(root, beads)).split('\n').slice(0, 2), ["So far: nothing new merged, live or checked on the customer's app.", 'A stop could not be read; the Delivery Manager checks it.']);
});

// ---- Copilot on 7b39be3 ----
test('Copilot 719: only a standalone plan.js brief backs a claim, never another command in the same call', () => {
  const claim = "The CSV import is live and checked on the customer's app.";
  const brief = "So far: nothing new merged, live or checked on the customer's app.\nAsk for details on any item";
  const cmd = `node /x/scripts/plan.js brief && echo "${claim}"`;
  const f = MC.messageFindings({ message: claim, role: COS, commands: [cmd], outputs: [{ command: cmd, text: `${brief}\n${claim}` }], prefix: 'ex' });
  assert.equal(f.warnings[0] && f.warnings[0].kind, 'claim-unchecked');
});

test('Copilot 741: operator record problems refuse the plan, the brief and the sheet', async () => {
  const root = makeProject();
  const pending = () => ({ open_questions: [], problems: [{ instance: COS, problem: 'chain broken at row 4' }] });
  for (const [main, args] of [[plan.main, ['today']], [plan.main, ['brief']], [goal.main, ['sheet']]]) {
    const r = await main(args, { ...deps(root, []), pending });
    assert.equal(r.code, 1, `${args}: ${r.out}`);
    assert.match(r.out, /the operator records could not be read \(1 problem: chain broken at row 4\)\.\nCheck: `operator\.js problems`$/, args.join(' '));
  }
  assert.equal(fs.existsSync(path.join(root, DP.REL)), false);
});

test('Copilot 810: the goal sheet\'s wave line counts checked stories by the done gate, not by labels', async () => {
  const root = makeProject();
  const b = verified(root);
  const f = G.evidenceFile(root, b.id);
  fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(0, 1).join('\n')}\n`);
  const out = await sheetOf(root, [b]);
  assert.match(out, /^Current wave: wave 1 of collection: 0 of 1 stories checked on the customer's app$/m);
  assert.doesNotMatch(out, /all 1 wave/);
  const good = makeProject();
  assert.match(await sheetOf(good, [verified(good)]), /^Current wave: collection: all 1 wave\(s\) checked on the customer's app$/m);
});

test('a question already put to the owner is waited for in the plan, never asked again', () => {
  const root = makeProject();
  const f = { team: teamOf(root), queue: [], questions: [{ id: 'q-a-1', text: 'One?', put_at: null }, { id: 'q-a-2', text: 'Two?', put_at: '2026-10-13T10:00:00.000Z' }], andon: { stops: [], ci: {} }, unknowns: [], spikes: [], next: [], checks: [], known: new Map(), titles: new Map(), prs: {} };
  const q = DP.items(f).filter((r) => r.kind === 'owner-question').map((r) => JSON.stringify(r));
  assert.match(q[0], /put the question to the owner once, with options: One\?/);
  assert.match(q[1], /wait for the owner's answer, do not ask again/);
});
