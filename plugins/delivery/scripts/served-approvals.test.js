// scripts/served-approvals.test.js — a gate in a project whose Chief of Staff works in another one takes that Chief of
// Staff's record of the owner's words, when the record names the item it is used for. Two projects with real git, real
// operator records (testing/goal-fixture.js) and the real scripts; only the tracker is in memory.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const R = require('./lib/operator-records.js');
const C = require('./lib/gate-context.js');
const G = require('./lib/gates.js');
const { loadManifest } = require('./lib/manifest.js');
const { goalProject, COS } = require('./testing/goal-fixture.js');
const { STORY, makeProject, planCheck, storyBead, memBd } = require('./testing/gate-fixture.js');

const ID = 'ex-vault-0n9-3';
const YES = 'Yes, change what this story promises';
const git = (root, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const teamFile = (root) => path.join(root, '.delivery', 'team', 'team.json');
const team = (root) => JSON.parse(fs.readFileSync(teamFile(root), 'utf8'));
const commit = (root, change) => { const t = team(root); fs.writeFileSync(teamFile(root), JSON.stringify(change(t) || t)); git(root, 'add', '--', '.delivery/team'); git(root, 'commit', '-q', '-m', 'team'); };
const words = (p, scope = {}, o = {}) => R.recordDecision({ projectRoot: p.root, cite: p.say(YES), quote: YES, statement: 'the promise changes', scope: { beads: [], labels: [], initiatives: [], ...scope }, by: COS, ...o }).id;

// home serves the product 'example' (prefix ex). ownRecords: records the product's own Chief of Staff made before
function two({ ownRecords = 0, ownScope = { beads: [ID] }, served = true } = {}) {
  const home = goalProject({ git: true });
  const product = goalProject({ git: true });
  const own = [];
  for (let i = 0; i < ownRecords; i++) own.push(words(product, ownScope));
  fs.cpSync(path.join(makeProject(), '.delivery'), path.join(product.root, '.delivery'), { recursive: true });
  commit(home.root, (t) => ({ ...t, project: 'house', prefix: 'house' }));
  const roles = (t) => t.roles.map((r) => (r.id === 'chief-of-staff' && served ? { ...r, retired: true, served_by: home.root } : r));
  commit(product.root, (t) => ({ ...t, roles: roles(t) }));
  const bd = memBd([storyBead({ assignee: 't@pc/builder-1' })]);
  const who = (instance) => ({ root: product.root, team: loadManifest(product.root).team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `t@pc/${instance}` });
  const at = (root, id, about = { items: [ID] }, verify) => C.ownerRecord(root, id, verify, { about });
  return { home, product, own, bd, who, says: (id, about, verify) => at(product.root, id, about, verify), record: (scope, o) => words(home, scope, o) };
}

test('ready.js records changed criteria on the serving Chief of Staff\'s record that names the item, and on no other yes of theirs', async () => {
  const t = two();
  const { root } = t.product;
  const run = (...extra) => require('./ready.js').main([ID, '--record', ...extra], { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') });
  assert.equal((await run()).code, 0);
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'), STORY.replace('with the card count', 'with the card count and the deck name'));
  planCheck(root, t.bd.show(ID));
  const other = await run('--owner-record', t.record({ beads: ['house-2d6'] }));
  assert.equal(other.code, 1);
  assert.match(other.out, new RegExp(`is not about ${ID}: its scope has to name it \\(record the owner's words again with --scope bead:${ID}\\)`));
  const both = t.record({ beads: ['house-2d6', ID], labels: ['anything:else'] });
  const done = await run('--owner-record', both);
  assert.equal(done.code, 0, done.out);
  assert.equal(t.bd.show(ID).metadata.ready_record, both);
  // the gates that read the stored record later agree, and only for that item
  assert.equal(C.recordChecker(root, undefined, { id: ID })(both), true);
  assert.equal(C.recordChecker(root, undefined, { id: 'ex-other' })(both), false);
  assert.equal(C.recordChecker(root)(both), false, 'no item known');
});

test('a story is cut on the serving record that names it', async () => {
  const t = two();
  const { root } = t.product;
  const ev = (...argv) => require('./evidence.js').main(argv, { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') });
  const [good, bad] = [t.record({ beads: [ID] }), t.record({ beads: ['house-2d6'] })];
  const cut = (id) => ev('cut', ID, '--record', id, '--reason', 'not worth it now');
  assert.match(cut(bad).out, /is not about ex-vault-0n9-3/);
  assert.equal(cut(good).code, 0, cut(good).out);
  assert.match(ev('check', ID).out, /^cut \(/);
  // and the item then closes: the gate a role's own command meets reads the same record
  const { gateChecks } = require('../hooks/scripts/bd-guard.js');
  const shut = (command) => gateChecks({ command, roleId: 'delivery-lead', actor: 't@pc/delivery-lead', instance: 'delivery-lead', bd: t.bd, root, team: team(root) });
  const closed = await shut(`bd close ${ID} --reason 'cut'`);
  assert.deepEqual([closed.deny, closed.warnings], [null, []]);
});

test('only the serving project the committed team.json names is read, and nothing when the product has its own Chief of Staff', () => {
  const t = two({ served: false });
  const id = t.record({ beads: [ID] });
  const plain = new RegExp(`^${id} does not verify \\(record ${id} was not found[^)]*\\)\\)$`);
  assert.match(t.says(id).why, plain, 'its own Chief of Staff');
  const { root } = t.product;
  const by = (served_by, retired = true) => (x) => ({ ...x, roles: x.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired, served_by } : r)) });
  const before = fs.readFileSync(teamFile(root), 'utf8');
  fs.writeFileSync(teamFile(root), JSON.stringify(by(t.home.root)(team(root))));
  assert.match(t.says(id).why, plain, 'named in the working file only');
  // no variable of the command's names another repository
  const other = two();
  process.env.GIT_DIR = path.join(other.product.root, '.git');
  try { assert.match(t.says(id).why, plain); } finally { delete process.env.GIT_DIR; }
  fs.writeFileSync(teamFile(root), before);
  commit(root, by(t.home.root, false));
  assert.match(t.says(id).why, plain, 'beside a Chief of Staff of its own');
  other.record({ beads: ['ex-b'] });
  words(t.home, { beads: [ID] });
  const last = words(t.home, { beads: [ID] });
  commit(root, by(other.home.root));
  assert.match(t.says(last).why, /is not in the operator records of \S+ either, whose Chief of Staff serves this project$/, 'a third project');
  commit(root, by(t.home.root));
  assert.equal(t.says(id).ok, true);
  assert.equal(t.says(id).home, t.home.root);
  assert.equal(C.servingRecord(root, id).ok, true, 'a look back asks only whether it was decided');
  // a caller that does not say what the record is for keeps to its own store
  assert.match(C.ownerRecord(root, id).why, plain);
});

test('an id both stores hold: this project\'s own record stands unless the other one names the item too', () => {
  const t = two({ ownRecords: 2 });
  const [first, second] = [t.record({ beads: ['house-2d6'] }), t.record({ beads: [ID] })];
  assert.deepEqual([first, second], t.own, 'the same ids');
  const own = t.says(first);
  assert.deepEqual([own.ok, own.home], [true, undefined]);
  const both = t.says(second);
  assert.equal(both.ok, false);
  assert.match(both.why, /is a record of this project and another one in \S+, and either could be meant/);
  const now = C.ownerRecord(t.product.root, second, undefined, { about: { items: [ID] }, citing: { id: ID, metadata: {} } });
  assert.deepEqual([now.ok, now.why], [false, both.why], 'cited now: both name it, so neither is taken');
  // a record here that was taken back is not answered by the other store
  const bad = t.record({ beads: [ID] });
  const third = words(t.product, { beads: [ID] });
  assert.equal(third, bad);
  assert.equal(t.says(third, undefined, (r, i) => (r === t.product.root ? { ok: false, error: 'revoked' } : R.verifyRecord(r, i))).ok, false);
});

// this project's own records 1 and 2 name another item; the serving project has number 1 too, and not 2
test('a number both stores hold: a record cited now has to name the item, and a stored citation keeps its answer', async () => {
  const t = two({ ownRecords: 2, ownScope: { beads: ['ex-old'] } });
  const { root } = t.product;
  const [both, alone] = t.own;
  assert.equal(t.record({ beads: ['house-2d6'] }), both);
  const cite = (id, items = [ID]) => C.ownerRecord(root, id, undefined, { about: { items }, citing: { id: items[0], metadata: {} } });
  const why = new RegExp(`^${both} of this project is not about ${ID}, and \\S+, whose Chief of Staff serves this project, has a record with that number too, .*Ask that Chief of Staff to record the owner's words about it with --scope bead:${ID}, and cite the id that gives`);
  assert.match(cite(both).why, why);
  assert.equal(cite(both, ['ex-old']).ok, true, 'it names the item');
  assert.equal(cite(alone).ok, true, 'a number only this project has');
  assert.equal(t.says(both).ok, true, 'stored');
  assert.equal(C.recordChecker(root, undefined, { id: ID })(both), true, 'stored');
  const fix = require('./lib/waves.js').contextFor(root, { bd: t.bd, team: team(root), beads: [], budget: { set: false } }).fixOf;
  assert.equal(fix({ id: ID, title: 'change the promises of this story', labels: ['bug'], metadata: { fixes: both } }).ok, true, 'a stored fix link');

  // the commands that cite one
  const dm = { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') };
  const says = new RegExp(why.source.slice(1));
  assert.match(require('./evidence.js').main(['cut', ID, '--record', both, '--reason', 'x'], dm).out, says);
  const ready = (...extra) => require('./ready.js').main([ID, '--record', ...extra], dm);
  assert.match((await ready('--owner-record', both)).out, says, 'with nothing changed too');
  assert.equal((await ready('--owner-record', alone)).code, 0);
  t.bd.update(ID, { metadata: { ready_record: both } });
  assert.equal((await ready('--owner-record', both)).code, 0, 'the record it already has');
  t.bd.update(ID, { metadata: { ready_record: alone } });
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'), STORY.replace('with the card count', 'with the card count and the deck name'));
  planCheck(root, t.bd.show(ID));
  assert.match((await ready('--owner-record', both)).out, says);
  assert.equal(t.bd.show(ID).metadata.ready_record, alone);
  t.bd.update(ID, { metadata: { ...t.bd.show(ID).metadata, ready_record: both } });
  t.bd.create({ id: 'ex-un-1', title: 'x', labels: ['bug'], metadata: { surface: 'S1', initiative: 'vault', criteria: ['A player drops a CSV and sees the import summary.'] } });
  const plan = require('./reality-check.js').main(['plan', 'ex-un-1', '--owner-record', both], dm).out;
  assert.match(plan, new RegExp(says.source.replaceAll(ID, 'ex-un-1')));
  const spike = 'ex-spike-1';
  t.bd.create({ id: spike, title: 'x', labels: ['spike'], metadata: { decision_owner: 'owner', decision_rule: 'x' } });
  const row = require('./testing/gate-fixture.js').addRow(root, t.bd, spike, { type: 'probe', result: 'observed', observed: 'x', by: 'reality-checker', actor: 't@pc/reality-checker', at: '2026-10-13T09:00:00Z' });
  const ack = require('./assumptions.js').main(['ack', spike, '--result', row.id, '--decision', 'x', '--record', both], { ...dm, who: t.who('product-manager') }).out;
  assert.match(ack, new RegExp(says.source.replaceAll(ID, spike)));

  // where the serving store cannot be read nobody can tell; what is stored keeps its answer there too
  fs.renameSync(t.home.root, `${t.home.root}-away`);
  assert.match(cite(alone).why, /is not about ex-vault-0n9-3, and whether \S+ has a record with that number too is not known: .* could not be read/);
  assert.equal(cite(alone, ['ex-old']).ok, true);
  assert.equal(t.says(alone).ok, true);
});

test('only the serving record names the item: cited now it is taken, said to be theirs, and kept so on the item', async () => {
  const t = two({ ownRecords: 3, ownScope: { beads: ['ex-old'] } });
  const { root } = t.product;
  const [cut, waived, ready] = t.own;
  for (const id of t.own) assert.equal(t.record({ beads: [ID] }), id);
  const dm = { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') };
  const ev = (...argv) => require('./evidence.js').main(argv, dm);
  const theirs = (id) => new RegExp(`${id} \\(in the operator records of \\S+${path.basename(t.home.root)}, whose Chief of Staff serves this project\\)`);
  assert.equal(t.says(cut).ok, false, 'a stored citation without a mark: refused, as before');
  const w = ev('waive', ID, '--criterion', '1', '--record', waived, '--risk', 'x');
  assert.equal(w.code, 0, w.out);
  assert.match(w.out, theirs(waived));
  assert.match(ev('check', ID).out, theirs(waived), 'the later read');
  const r = await require('./ready.js').main([ID, '--record', '--owner-record', ready], dm);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, theirs(ready));
  assert.deepEqual(t.bd.show(ID).metadata.record_from, { [waived]: 'house', [ready]: 'house' });
  assert.equal(C.recordChecker(root, undefined, t.bd.show(ID))(ready), true);
  assert.match(ev('cut', ID, '--record', cut, '--reason', 'x').out, theirs(cut));
  assert.match(ev('check', ID).out, theirs(cut));
  assert.equal(G.readEvidence(root, ID).some((x) => 'record_from' in x), false, 'the evidence keeps its shape');
  // a criterion of its own, and a spike's answer
  t.bd.create({ id: 'ex-un-1', title: 'x', labels: ['bug'], metadata: { surface: 'S1', initiative: 'vault', criteria: ['A player drops a CSV and sees the import summary.'] } });
  t.bd.create({ id: 'ex-spike-1', title: 'x', labels: ['spike'], metadata: { decision_owner: 'owner', decision_rule: 'x' } });
  const t2 = [words(t.home, { beads: ['ex-un-1', 'ex-spike-1'] }), words(t.product, { beads: ['ex-old'] })];
  assert.equal(t2[0], t2[1]);
  const plan = require('./reality-check.js').main(['plan', 'ex-un-1', '--owner-record', t2[0]], dm);
  assert.match(plan.out, theirs(t2[0]));
  const un = t.bd.show('ex-un-1');
  assert.deepEqual([un.metadata.record_from, C.recordChecker(root, undefined, un)(t2[0])], [{ [t2[0]]: 'house' }, true]);
  const { addRow } = require('./testing/gate-fixture.js');
  const row = addRow(root, t.bd, 'ex-spike-1', { type: 'probe', observed: 'x', by: 'reality-checker', actor: 't@pc/reality-checker', at: '2026-10-13T09:00:00Z' });
  const ack = require('./assumptions.js').main(['ack', 'ex-spike-1', '--result', row.id, '--decision', 'x', '--record', t2[0]], { ...dm, who: t.who('product-manager') });
  assert.match(ack.out, theirs(t2[0]));
  const A = require('./lib/assumptions.js');
  assert.equal(A.spikeState(root, t.bd.show('ex-spike-1'), { ownerOk: A.registers(root, { bd: t.bd }).ownerOk }).acked, true);
});

test('a mark is held to its project: the record made later in the other store changes nothing, and one that stops holding is refused', () => {
  const t = two({ ownRecords: 3, ownScope: { beads: ['ex-old'] } });
  const { root } = t.product;
  const read = (id, from) => C.ownerRecord(root, id, undefined, { about: { items: [ID] }, from });
  const cite = (id, bead) => C.ownerRecord(root, id, undefined, { about: { items: [ID] }, citing: bead || { id: ID, metadata: {} } });
  const [, first, second] = t.own;
  t.record({ beads: ['house-1'] });
  // cited while only this project has the number; the other store gets it later, naming the item
  const mine = cite(first);
  assert.deepEqual([mine.ok, mine.from, mine.home], [true, '.', undefined]);
  t.record({ beads: [ID] });
  assert.equal(read(first, mine.from).ok, true);
  assert.equal(read(first, mine.from).home, undefined);
  assert.equal(t.says(first).ok, false, 'without a mark: as before');
  // an item that already cites the number means its own project's; the other meaning is not added
  for (const metadata of [{ fixes: first }, { ready_record: first, record_from: { [first]: '.' } }]) assert.match(cite(first, { id: ID, metadata }).why, /already cites \S+ as this project's own record/);
  assert.equal(cite(first, { id: ID, metadata: { ready_record: first, record_from: { [first]: 'house' } } }).ok, true);
  // theirs, later taken back
  const theirs = t.record({ beads: [ID] });
  assert.equal(theirs, second);
  assert.deepEqual([cite(second).from, read(second, 'house').ok], ['house', true]);
  assert.match(read(second, 'barn').why, /was taken from the records of the project barn, and \S+ serves this one now/);
  t.record({ beads: [ID] }, { supersedes: second });
  assert.match(read(second, 'house').why, /was replaced by a later decision of the owner's \(dec-chief-of-staff-\d+\).*, in the operator records of /);
  assert.match(cite(second).why, /is not about ex-vault-0n9-3, and \S+, whose Chief of Staff/, 'a record of theirs that does not hold rescues nothing');
  commit(root, (x) => ({ ...x, roles: x.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: false, served_by: undefined } : r)) }));
  assert.match(read(second, 'house').why, /no other project serves this one now/);
});

test('this project\'s own record or store that does not hold is said, and never answered from the other one', () => {
  const t = two({ ownRecords: 2, ownScope: { beads: ['ex-old'] } });
  for (let i = 0; i < 3; i++) t.record({ beads: [ID] });
  const chain = path.join(require('./lib/operator-log.js').opDir(t.product.root), 'records', 'chief-of-staff.ndjson');
  const cite = (id) => C.ownerRecord(t.product.root, id, undefined, { about: { items: [ID] }, citing: { id: ID, metadata: {} } });
  assert.equal(cite('dec-chief-of-staff-000003').home, t.home.root, 'a number only the serving project has');
  fs.writeFileSync(chain, fs.readFileSync(chain, 'utf8').replace('the promise changes', 'the promise stays'));
  for (const id of t.own) { assert.equal(cite(id).ok, false); assert.match(cite(id).why, /^\S+ does not verify \(records\/chief-of-staff: /); }
  assert.match(cite('dec-chief-of-staff-000003').why, /this project's own operator records could not be read whole \(.*\), so those of \S+ are not asked/);
});

test('a team with its own Chief of Staff cites as before: any record of the owner\'s, no mark, nothing said', async () => {
  const t = two({ ownRecords: 1, ownScope: { beads: ['ex-old'] }, served: false });
  t.record({ beads: [ID] });
  const dm = { cwd: t.product.root, env: {}, bd: t.bd, who: t.who('delivery-lead') };
  const r = require('./evidence.js').main(['cut', ID, '--record', t.own[0], '--reason', 'x'], dm);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`cut under ${t.own[0]}; it may close`));
  assert.equal(t.bd.show(ID).metadata.record_from, undefined);
  assert.match(require('./evidence.js').main(['check', ID], dm).out, /^cut \(ev-[\w-]+\): closes/);
});

test('an id refused because both stores name the item: the same words recorded again, until the number is in one store', () => {
  const t = two({ ownRecords: 3 });
  const input = t.home.say(YES);
  const again = () => R.recordDecision({ projectRoot: t.home.root, cite: input, quote: YES, statement: 'x', scope: { beads: [ID], labels: [], initiatives: [] }, by: COS }).id;
  for (const id of t.own) { assert.equal(again(), id); assert.match(t.says(id).why, /the same input may be recorded more than once; where the next id is in both too, once more/); }
  assert.equal(t.says(again()).ok, true);
});

test('items that cannot be told apart, a superseded record, another role\'s, a peer\'s message: refused', () => {
  const t = two();
  const id = t.record({ beads: [ID, 'house-9', '0n9-3'], labels: ['project:example'] });
  assert.equal(t.says(id).ok, true);
  assert.match(t.says(id, { items: ['house-9'] }).why, /house-9 does not carry this project's prefix \(ex-\)/);
  assert.match(t.says(id, { items: ['0n9-3'] }).why, /does not carry this project's prefix/);
  assert.match(t.says(id, { items: [ID, 'ex-b'] }).why, /is not about ex-b: /, 'every item it is used for');
  assert.match(t.says(id, { items: [] }).why, /counts only for an item it names, and no item is known here/);
  const peer = (r, i) => { const v = R.verifyRecord(r, i); return v.ok ? { ...v, chain: v.chain.map((h) => (h.kind === 'input' ? { ...h, source: 'agent' } : h)) } : v; };
  assert.match(t.says(id, undefined, peer).why, /rests on a agent message, not the owner's words, in the operator records of/);
  const newer = t.record({ beads: [ID] }, { supersedes: id });
  assert.match(t.says(id).why, /was replaced by a later decision of the owner's \(dec-chief-of-staff-\d+\).*, in the operator records of /);
  assert.equal(t.says(newer).ok, true);
  // the owner's words to another role of that project
  const log = require('./lib/operator-log.js');
  const tr = path.join(t.home.root, 'pm.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ sessionId: 's2', type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'q1', uuid: 'v1', timestamp: new Date(Date.now() + 3600e3).toISOString(), message: { role: 'user', content: YES } })}\n`);
  log.syncTranscript({ projectRoot: t.home.root, transcriptPath: tr, sessionId: 's2', instance: 'product-manager', role: 'product-manager', host: 'pc', now: new Date() });
  const heard = log.listInputs(t.home.root, { source: 'human' }).filter((i) => i.session_id === 's2').pop().id;
  const pm = R.recordDecision({ projectRoot: t.home.root, cite: heard, quote: YES, statement: 'x', scope: { beads: [ID], labels: [], initiatives: [] }, by: { ...COS, session_id: 's2', instance: 'product-manager', role: 'product-manager' } }).id;
  assert.equal(R.verifyRecord(t.home.root, pm).ok, true);
  assert.match(t.says(pm).why, /is not a record of the Chief of Staff of/);
  // both projects with one prefix, or one name
  assert.equal(t.says(newer, { items: [ID] }).ok, true);
  commit(t.home.root, (x) => ({ ...x, prefix: 'ex', project: 'example' }));
  assert.match(t.says(newer).why, /both projects give their items the prefix ex/);
  assert.match(t.says(newer, { project: true }).why, /both projects are named example/);
});

test('a serving store that cannot be read says so, and is never "not found"', () => {
  const t = two();
  const id = t.record({ beads: [ID] });
  const chain = path.join(require('./lib/operator-log.js').opDir(t.home.root), 'records', 'chief-of-staff.ndjson');
  const whole = fs.readFileSync(chain, 'utf8');
  const unread = () => { const r = t.says(id); assert.equal(r.ok, false); assert.match(r.why, /^the operator records of \S+, whose Chief of Staff serves this project, could not be read \(/); assert.doesNotMatch(r.why, /not found|not in/); };
  fs.writeFileSync(chain, whole.replace('the promise changes', 'the promise stays'));
  unread();
  fs.writeFileSync(chain, whole);
  assert.equal(t.says(id).ok, true);
  const tf = fs.readFileSync(teamFile(t.home.root), 'utf8');
  fs.writeFileSync(teamFile(t.home.root), '{');
  unread();
  fs.writeFileSync(teamFile(t.home.root), tf);
  fs.renameSync(path.dirname(chain), `${path.dirname(chain)}-away`);
  unread();
  fs.renameSync(t.home.root, `${t.home.root}-away`);
  unread();
});

test('a setting of the whole project takes the serving record that names the project; an outage drill takes none', () => {
  const t = two();
  const { root } = t.product;
  const say = (text, labels) => R.recordDecision({ projectRoot: t.home.root, cite: t.home.say(text), quote: text, statement: 'x', scope: { beads: [], labels, initiatives: [] }, by: COS }).id;
  // a role's extra command
  const rule = (record) => require('./prepare-role.js').ownerApproved(root, { id: 'builder', permissions: [{ allow: 'Bash(gh pr close:*)', record }] });
  const CLOSE = 'Yes, let builders run gh pr close';
  assert.match(rule(say(CLOSE, ['permission:builder=gh pr close'])).refused[0].why, /is not about this project: its scope has to name project:example \(record the owner's words again with --scope label:project:example/);
  assert.deepEqual(rule(say(CLOSE, ['permission:builder=gh pr close', 'project:example'])).rules, ['Bash(gh pr close:*)']);
  assert.match(rule(say(CLOSE, ['project:example'])).refused[0].why, /is not scoped to this rule/);
  // the cap on builders
  const cap = (record) => require('./team-role.js').setCap(root, 'builders', '4', { record, dryRun: true });
  assert.match(cap(say('Yes, run four builders.', [])).out, /builders_cap stays as it is: .*its scope has to name project:example/);
  assert.match(require('./team-role.js').setCap(root, 'builders', '1', { record: say('Yes, tidy the plans.', ['project:example']), dryRun: true }).out, /is not about the builders/);
  // a raise takes the owner's Yes to the logged question, put by the serving Chief of Staff; typed words never raise
  assert.match(cap(say('Yes, run four builders.', ['project:example'])).out, /does not raise the cap to 4/);
  const text = 'Do you want the team to run up to 4 builders?';
  const q = R.recordQuestion({ projectRoot: t.home.root, text, asker: { instance: 'chief-of-staff' }, options: ['Yes', 'No'], by: COS }).id;
  const four = R.recordDecision({ projectRoot: t.home.root, cite: t.home.askUser(text, 'Yes'), quote: 'Yes', statement: 'x', scope: { beads: [], labels: ['project:example'], initiatives: [] }, answers: [q], by: COS }).id;
  assert.match(cap(four).out, new RegExp(`would set builders_cap to 4 under ${four}`));
  assert.match(cap('dec-chief-of-staff-999999').out, /999999 is not in the operator records of|does not verify/);
  // a new area, on a roadmap's row
  const W = require('./lib/waves.js');
  const area = (record) => { fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'roadmap.md'), `## Areas\n\n| Area | Reason | Record |\n| - | - | - |\n| pantry | asked for | ${record} |\n`); return W.contextFor(root, { bd: t.bd, team: team(root), beads: [], budget: { set: false } }).reasonOf('pantry'); };
  assert.equal(area(say('Yes, open the pantry area.', [])), null);
  assert.ok(area(say('Yes, open the pantry area.', ['project:example'])));
  // the drill
  const drill = require('./outage-drill.js').consent(root, say('Yes, cut the network and restart the machine', ['outage-drill:pc', 'project:example']), undefined, 'pc');
  assert.match(drill.why, /does not count here: a drill rests on a record of this project's own/);
});

test('a fix, a spike\'s answer and a story\'s waived check take the serving record that names the item', () => {
  const t = two();
  const { root } = t.product;
  const bug = { id: 'ex-bug-1', title: 'The recipe export drops a line', status: 'open', labels: ['bug'], metadata: {} };
  const said = 'the recipe export drops a line again today';
  const dec = (beads) => R.recordDecision({ projectRoot: t.home.root, cite: t.home.say(said), quote: said, statement: 'x', scope: { beads, labels: [], initiatives: [] }, by: COS }).id;
  const fix = (record) => require('./lib/waves.js').contextFor(root, { bd: t.bd, team: team(root), beads: [], budget: { set: false } }).fixOf({ ...bug, metadata: { fixes: record } });
  assert.match(fix(dec([])).why, /is not about ex-bug-1/);
  assert.equal(fix(dec(['ex-bug-1'])).ok, true);
  const { ownerOk } = require('./lib/assumptions.js').registers(root, { bd: t.bd });
  assert.equal(ownerOk(t.record({ labels: ['A-8'] }), 'ex-vault-spike-a-8', 'A-8'), false, 'an assumption\'s number is not one project\'s');
  assert.equal(ownerOk(t.record({ beads: ['ex-vault-spike-a-8'] }), 'ex-vault-spike-a-8', 'A-8'), true);
});

const NO = 'No, take that back';
const revoke = (p, target) => R.revoke({ projectRoot: p.root, target, cite: p.say(NO), quote: NO, by: COS }).id;

test('a decision the owner took back or replaced no longer counts, here as in the serving project', () => {
  for (const served of [false, true]) {
    const t = two({ served, ownRecords: 3 });
    const { root } = t.product;
    const ev = (...argv) => require('./evidence.js').main(argv, { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') });
    const [cut, other] = t.own;
    assert.equal(ev('cut', ID, '--record', cut, '--reason', 'x').code, 0);
    assert.match(ev('check', ID).out, /^cut \(/);
    const rev = revoke(t.product, cut);
    const why = new RegExp(`${cut} was taken back by the owner \\(${rev}\\)`);
    assert.doesNotMatch(ev('check', ID).out, /^cut \(/, 'the stored one');
    const again = ev('cut', ID, '--record', cut, '--reason', 'x');
    assert.equal(again.code, 1);
    assert.match(again.out, why, 'cited now');
    assert.match(C.ownerRecord(root, cut).why, why, 'no use given');
    assert.match(t.says(cut, { not: 'x' }).why, why, 'a use of its own records only');
    const next = words(t.product, { beads: [ID] }, { supersedes: other });
    assert.match(t.says(other).why, new RegExp(`^${other} was replaced by a later decision of the owner's \\(${next}\\): cite that one if it says this too$`));
    assert.equal(t.says(next).ok, true);
    // an order to stop holds until the owner says to go on
    assert.equal(C.ownerRecord(root, cut, undefined, { stop: true }).ok, true);
    // a goal and a look back ask the same check
    assert.match(require('./lib/goal.js').set({ root, who: { root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, field: 'look_back', value: 'skip', record: cut }).error, why);
  }
  const t = two();
  const theirs = t.record({ beads: [ID] });
  const rev = revoke(t.home, theirs);
  assert.match(t.says(theirs).why, new RegExp(`^${theirs} was taken back by the owner \\(${rev}\\), in the operator records of `));
});

test('work closed before the owner took the decision back stays as it is; closed after it, the decision does not count', () => {
  const t = two({ ownRecords: 1 });
  const { root } = t.product;
  const [id] = t.own;
  const theirs = [t.record({ beads: ['house-1'] }), t.record({ beads: [ID] })][1];
  revoke(t.product, id);
  revoke(t.home, theirs);
  const at = (min) => new Date(Date.now() + min * 60e3).toISOString();
  const A = require('./lib/assumptions.js').registers(root, { bd: t.bd });
  for (const [rec, metadata] of [[id, {}], [theirs, { record_from: { [theirs]: 'house' } }]]) {
    const read = (bead) => { const b = { id: ID, metadata, ...bead }; assert.equal(A.ownerOk(rec, ID, null, b), false, 'a spike: its stories may still start'); return C.recordChecker(root, undefined, b)(rec); };
    assert.equal(read({ status: 'closed', closed_at: '2020-01-01T00:00:00Z' }), true);
    assert.equal(read({ status: 'closed', closed_at: at(1e6) }), false);
    assert.equal(read({ status: 'in_progress', closed_at: '2020-01-01T00:00:00Z' }), false, 'opened again');
    assert.equal(read({ status: 'closed' }), false, 'no time known');
  }
});

test('a waiver whose decision was replaced after the deploy is renewed under the later record, and under no other', async () => {
  const wait = () => new Promise((r) => { setTimeout(r, 5); });
  for (const served of [false, true]) {
    const t = two({ served });
    const { root } = t.product;
    const home = served ? t.home : t.product; // where this item's decisions are recorded
    const say = (scope, o) => words(home, scope, o);
    const ev = (...argv) => require('./evidence.js').main(argv, { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') });
    const waive = (n, record) => ev('waive', ID, '--criterion', String(n), '--record', record, '--risk', 'x');
    const first = say({ beads: [ID] });
    const second = say({ beads: [ID] });
    assert.equal(waive(1, first).code, 0);
    assert.equal(waive(2, second).code, 0);
    await wait();
    t.bd.update(ID, { addLabels: ['state-deployed'], metadata: { ...t.bd.show(ID).metadata, deployed_sha: 'd478aa11', deployed_at: new Date().toISOString() } });
    await wait();
    assert.equal(ev('check', ID).code, 0);
    const free = say({ beads: [ID] });
    assert.match(waive(1, free).out, /past its gate \(D3\)/, 'the decision it was given on stands');
    // replaced by one about something else: not this item's
    const off = say({ beads: ['ex-other'] }, { supersedes: first });
    assert.match(waive(1, off).out, /past its gate \(D3\); a waiver comes before the deploy, and after it only under the record that replaced the one it was given on, where that names the item\. To stop/);
    const mid = say({ beads: [ID] }, { supersedes: second });
    const last = say({ beads: [ID] }, { supersedes: mid });
    const check = ev('check', ID);
    assert.match(check.out, new RegExp(`criterion 2: no pass row; the waiver ev-\\S+ does not count: .*${second} was replaced by a later decision of the owner's \\(${mid}\\)`));
    for (const id of [free, mid, second]) assert.equal(waive(2, id).code, 1, id);
    assert.equal(waive(1, last).code, 1, 'the record that replaced the waiver of another criterion');
    const item = t.bd.beads.get(ID);
    const { status } = item;
    item.status = 'closed';
    assert.match(waive(2, last).out, /past its gate/, 'closed: nothing is added');
    item.status = status;
    const row = waive(2, last);
    assert.equal(row.code, 0, row.out);
    assert.match(ev('check', ID).out, /criterion 2: waived ev-/);
    assert.equal(G.readEvidence(root, ID).some((r) => 'replaces' in r), false);
    // the item is verified once nothing else is open
    const own = { ...t.bd.show(ID) };
    assert.equal((own.labels || []).includes('state-verified'), false, 'criterion 1 is open');
    const again = say({ beads: [ID] }, { supersedes: off });
    if (!served) {
      assert.equal(waive(1, again).code, 0);
      assert.equal(t.bd.show(ID).labels.includes('state-verified'), true);
    }
    // taken back: nothing renews it, and an item closed before that keeps its waiver
    const closed = new Date().toISOString();
    await wait();
    revoke(home, last);
    const shut = { ...item, status: 'closed', closed_at: closed };
    const c2 = G.parseStory(STORY).criteria.find((x) => x.n === 2);
    assert.equal(G.waiversOf(G.readEvidence(root, ID), c2, item.metadata, C.recordChecker(root, undefined, shut)).renews(last), true);
    const later = say({ beads: [ID] });
    assert.match(ev('check', ID).out, /criterion 2: no pass row/);
    assert.equal(waive(2, later).code, 1);
  }
});

test('a waiver is not renewed where its decision was taken back as well, or where what it rests on was replaced', () => {
  const v = (...notes) => ({ ok: true, chain: [{ kind: 'decision', scope: { beads: [ID] } }, { kind: 'input', source: 'human', text: 'x' }], notes });
  const to = (...notes) => C.recordChecker('/x', (root, id) => (id === 'dec-a-1' ? v(...notes) : v()), { id: ID }).replacement('dec-a-1');
  assert.equal(to('dec-a-1 was superseded by dec-a-2 at 2026-01-02T00:00:00Z'), 'dec-a-2');
  assert.equal(to('dec-a-1 was superseded by dec-a-2 at 2026-01-02T00:00:00Z', 'dec-a-1 was revoked by rev-a-3 at 2026-01-03T00:00:00Z'), null);
  assert.equal(to('del-a-1 was superseded by dec-a-2 at 2026-01-02T00:00:00Z'), null);
  assert.equal(to(), null);
});

test('a number both stores hold, this project\'s own taken back: only a record of theirs that names the item is taken, and only when cited now', () => {
  const t = two({ ownRecords: 2, ownScope: { beads: ['ex-old'] } });
  t.record({ beads: [ID] });
  t.record({ beads: ['house-1'] });
  for (const id of t.own) revoke(t.product, id);
  const cite = (id, item) => C.ownerRecord(t.product.root, id, undefined, { about: { items: [item] }, citing: { id: item, metadata: {} } });
  assert.equal(cite(t.own[0], ID).home, t.home.root);
  assert.match(t.says(t.own[0]).why, /was taken back by the owner/, 'stored, without a mark');
  assert.match(cite(t.own[0], 'ex-old').why, /was taken back by the owner/);
  assert.match(cite(t.own[1], ID).why, /was taken back by the owner/);
});

test('a decision made under a permission the owner took back since does not count, and the reason names both', () => {
  const v = { ok: true, chain: [{ id: 'dec-a-2', kind: 'decision' }, { kind: 'input', source: 'human', text: 'x' }], notes: ['in-1 is linked as the answer to 2 questions', 'del-a-1 was revoked by rev-a-3 at 2026-01-02T00:00:00Z (after it was used; it was valid when made)'] };
  assert.equal(C.ownerRecord('/x', 'dec-a-2', () => v).why, 'dec-a-2 rests on del-a-1, which was taken back by the owner (rev-a-3)');
  assert.equal(C.ownerRecord('/x', 'dec-a-2', () => ({ ...v, notes: v.notes.slice(0, 1) })).ok, true);
});

test('this project\'s own records file gone while records were in it: said to be damaged, not "not here"', () => {
  const t = two({ ownRecords: 1 });
  for (let i = 0; i < 2; i++) t.record({ beads: [ID] });
  const theirs = 'dec-chief-of-staff-000002';
  assert.equal(t.says(theirs).ok, true);
  assert.equal(R.verifyRecord(t.product.root, t.own[0]).ok, true); // a reader records the head
  fs.rmSync(path.join(require('./lib/operator-log.js').opDir(t.product.root), 'records', 'chief-of-staff.ndjson'));
  assert.match(t.says(theirs).why, /this project's own operator records could not be read whole \(records\/chief-of-staff: the file is missing, and records were in it\), so those of \S+ are not asked/);
});

test('a held regression approved on the serving record says whose record it is', () => {
  const HELD = require('./lib/held.js');
  const row = { id: 'F-1', blocker: 'x', why: 'x', impact: 'x', around: 'x', approval: 'dec-chief-of-staff-000001' };
  const at = (v) => HELD.standing('F-1', [row], { pr: 7, ownerRecord: () => ({ ok: true, inputs: [HELD.sentence('F-1', 7)], ...v }) });
  assert.equal(at({}).record, 'dec-chief-of-staff-000001');
  assert.equal(at({ home: '/x/house' }).record, 'dec-chief-of-staff-000001 (in the operator records of /x/house, whose Chief of Staff serves this project)');
});

test('whether a record was taken back is judged in one place', () => {
  const found = [];
  for (const dir of ['scripts', 'scripts/lib', 'hooks/scripts']) for (const f of fs.readdirSync(path.join(__dirname, '..', dir)).filter((x) => x.endsWith('.js') && !x.endsWith('.test.js'))) if (/revoked\|superseded/.test(fs.readFileSync(path.join(__dirname, '..', dir, f), 'utf8'))) found.push(f);
  assert.deepEqual(found, ['gate-context.js']);
});

test('every gate that asks for the owner\'s record says what it is about', () => {
  const top = path.join(__dirname, '..');
  const own = ['scripts/lib/owner-words.js', 'scripts/testing/run-tests.js', 'scripts/lib/gate-context.js']; // read one store, on purpose
  const bare = [];
  for (const dir of ['scripts', 'scripts/lib', 'scripts/testing', 'hooks/scripts']) {
    for (const f of fs.readdirSync(path.join(top, dir)).filter((x) => x.endsWith('.js') && !x.endsWith('.test.js') && !own.includes(`${dir}/${x}`))) {
      fs.readFileSync(path.join(top, dir, f), 'utf8').split('\n').forEach((l, n) => {
        for (const m of l.matchAll(/\brecordChecker\(([^)]*)\)/g)) if (m[1].split(',').length < 3 || /^\s*\{/.test(m[1].split(',')[2])) bare.push(`${dir}/${f}:${n + 1}`); // the item itself: it holds the marks
        if (/(?:gate-context\.js'\)|\bC)\.ownerRecord\(|\bownerRecord\((?:root|projectRoot|who\.root), /.test(l) && !/\babout\b/.test(l)) bare.push(`${dir}/${f}:${n + 1}`);
      });
    }
  }
  assert.deepEqual(bare, []);
});

// number 1 is in both stores: this project's own is about another item, and both use words that name the feature
test('a number both stores hold, cited newly in a story\'s table: it has to name the item; a row ready already saw keeps its answer', async () => {
  const t = two({ ownRecords: 2, ownScope: { beads: ['ex-old'] } });
  const { root } = t.product;
  const [id, alone] = t.own;
  assert.equal(t.record({ beads: ['house-2d6'] }), id);
  const at = (metadata) => C.tableRecord(root, id, undefined, [{ id: ID, metadata }]);
  const says = new RegExp(`^${id} of this project is not about ${ID}, and .*has a record with that number too`);
  assert.match(at({}).why, says, 'never made ready');
  assert.match(at({ ready_hash: 'x', ready_cited: [] }).why, says, 'a row added since');
  assert.equal(at({ ready_hash: 'x', ready_cited: [id] }).ok, true, 'seen at ready');
  assert.equal(at({ ready_hash: 'x' }).ok, true, 'made ready before the list was kept');
  assert.equal(at({ record_from: { [id]: '.' } }).ok, true, 'marked');

  // ready.js asks the rows the same way, and keeps what they cite on the item
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  const dm = { cwd: root, env: {}, bd: t.bd, who: t.who('delivery-lead') };
  const ready = () => require('./ready.js').main([ID, '--record'], dm);
  const rows = (rid) => {
    fs.writeFileSync(file, `${STORY}\n## Files and modules\n\n| File | Change |\n| - | - |\n| \`src/a.js\` | add |\n\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| change | decommission | supersedes | ${rid} |\n`);
    planCheck(root, t.bd.show(ID));
  };
  rows(id);
  const refused = await ready();
  assert.equal(refused.code, 1);
  assert.match(refused.out, /change \(decommission\): \S+ of this project is not about ex-vault-0n9-3/);
  rows(alone);
  const done = await ready();
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(t.bd.show(ID).metadata.ready_cited, [alone]);
});
