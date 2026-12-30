// scripts/goal.test.js — R-42: constraints change only on an owner decision made for that change,
// replayed on Vault moments with real operator records.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const goal = require('./goal.js');
const Goal = require('./lib/goal.js');
const AN = require('./lib/andon.js');
const log = require('./lib/operator-log.js');
const R = require('./lib/operator-records.js');
const W = require('./lib/warnings.js');
const G = require('./lib/gates.js');
const { manifestWarnings } = require('./lib/manifest.js');

// a peer agent's message captured into the inputs, the way the hooks capture any session input
function peerInput(root, text) {
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'peer-')), 't.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ sessionId: 's9', type: 'user', origin: { kind: 'peer' }, uuid: 'pu1', promptId: 'pp1', timestamp: new Date(Date.now() + 120e3).toISOString(), message: { role: 'user', content: text } })}\n`);
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: 's9', instance: 'builder-1', role: 'builder', host: 'pc', now: new Date() });
  return log.listInputs(root, {}).find((i) => i.source === 'peer').id;
}

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
const PLUGIN_ROOT = path.join(__dirname, '..');
const { goalProject: project, COS, SID } = require('./testing/goal-fixture.js');
const who = (root, roleId) => ({ root, roleId, instance: roleId });

// a free-text decision: the owner's own words, recorded for the change
const freeText = (t, quote, field, v) => t.decide(t.say(quote), quote, `goal:${field}=${v}`);
const set = (root, field, value, record, roleId = 'chief-of-staff', extra = {}) => Goal.set({ root, who: who(root, roleId), field, value, record, ...extra });

test('R-42 B1: unrelated or negated owner words never set a constraint, even on a record made for it', () => {
  const cases = [
    ['Do not stop the builders, keep going', 'pause', 'paused'],
    ['Stop with silver lining', 'pause', 'paused'],
    ['Set the idle limit to 30 minutes', 'budget.usage_envelope', '30'],
    ['ship the 5 fixes this week', 'budget.weekly_units', '5'],
    ['70 percent of the login tests failed this week', 'budget.lean_at', '70'],
    ['wait 600 ms before retrying', 'idle_minutes', '600'],
    ["don't touch login", 'scope_add', 'login'],
    ['builders may merge without review? no way, never allow it', 'approvals', 'builders may merge without review'],
    ['keep usage under 30.5% this week', 'budget.usage_envelope', '30'],
    ['keep the budget at 130% of last week', 'budget.usage_envelope', '30'],
    ['we only build the bulk importer', 'scope_add', 'UI'],
  ];
  const t = project({ freeText: true });
  cases.forEach(([quote, field, v]) => {
    const id = freeText(t, quote, field, v);
    assert.equal(set(t.root, field, v, id).ok, false, `${quote} -> ${field}`);
    // the word rule stays the pre-filter when the judge says yes
    assert.equal(set(t.root, field, v, id, 'chief-of-staff', { judged: { p: 0.95 } }).ok, false, `${quote} -> ${field} (judge yes)`);
  });
  assert.equal(set(t.root, 'scope_add', ',', freeText(t, 'we only build the bulk importer', 'scope_add', ',')).ok, false, 'an empty scope is refused');
  assert.deepEqual(Goal.read(t.root).fields, {});
});

const FIELDS_AND_VALUES = [
  ['budget.usage_envelope', '30'], ['budget.weekly_units', '120'], ['budget.lean_at', '70'], ['idle_minutes', '45'], ['briefing_lines', '8'],
  ['pause', 'paused'], ['scope_add', 'CSV import,UI'], ['approvals', 'merges need an independent review'],
];

test('R-42 confirmed question: each field is set by a Yes to goal.js\'s question in an AskUserQuestion box', () => {
  const t = project();
  FIELDS_AND_VALUES.forEach(([field, v], i) => {
    const r = set(t.root, field, v, t.confirmAsk(field, v));
    assert.equal(r.ok, true, `${field}: ${r.error}`);
  });
  assert.equal(Goal.value(t.root, 'budget.usage_envelope'), 30);
  assert.deepEqual(Goal.value(t.root, 'scope'), ['CSV import', 'UI']);
  assert.equal(Goal.activePause(t.root).paused, true);
  assert.equal(Goal.questionText('pause', 'paused'), "Pause the team's work now?");
  assert.equal(Goal.questionText('budget.weekly_units', '5'), 'Set the weekly budget to 5 units?');
  assert.equal(Goal.questionText('scope_add', 'billing'), 'Add billing to the scope?');
  assert.equal(Goal.questionText('pause', 'off'), "Resume the team's work now?");
});

test('R-42 B2: a yes the owner gave to something else never binds a goal question', () => {
  const t = project();
  // the CoS logs the question but shows the owner another one; the owner's "yes" answers that
  assert.match(set(t.root, 'budget.usage_envelope', '30', t.confirmTyped('budget.usage_envelope', '30', { shown: 'Shall I merge the export fix?' })).error, /question box/);
  // nothing shown at all before the yes
  const { q } = t.ask('pause', 'paused');
  assert.match(set(t.root, 'pause', 'paused', t.decide(t.say('yes'), 'yes', 'goal:pause=paused', [q])).error, /question box/);
  // AskUserQuestion with another question text, or a No
  const other = t.ask('pause', 'paused');
  assert.match(set(t.root, 'pause', 'paused', t.decide(t.askUser('Pause the notifications?', 'Yes'), 'Yes', 'goal:pause=paused', [other.q])).error, /question box/);
  assert.equal(set(t.root, 'pause', 'paused', t.confirmAsk('pause', 'paused', { answer: 'No' })).ok, false);
});

test('R-42 B1: a yes authorises one change only, a later change supersedes it, and it expires after 24 h', () => {
  const t = project();
  const pauseYes = t.confirmAsk('pause', 'paused');
  assert.equal(set(t.root, 'pause', 'paused', pauseYes).ok, true);
  assert.equal(set(t.root, 'pause', 'off', t.confirmAsk('pause', 'off')).ok, true);
  // the CoS re-applies the earlier yes, as is or re-recorded from the same input
  assert.match(set(t.root, 'pause', 'paused', pauseYes).error, /already used/);
  assert.equal(Goal.activePause(t.root).paused, false);
  // an old entry put back by hand does not re-apply: the latest change to the field wins
  const g = Goal.read(t.root);
  g.fields.pause = g.history.find((h) => h.record === pauseYes);
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.activePause(t.root).paused, false);
  // a yes more than 24 h after its question
  assert.match(set(t.root, 'budget.weekly_units', '5', t.confirmAsk('budget.weekly_units', '5', { laterMin: 25 * 60 })).error, /24 h/);
});

test('R-42 confirmed question: other answers, a hand-worded question and a yes before the question are refused', () => {
  const t = project();
  const refused = (f) => { try { return f().ok === false; } catch (err) { return true; } };
  for (const reply of ['no', 'not now', 'later', 'why?', 'yes but only on Monday']) assert.ok(refused(() => set(t.root, 'pause', 'paused', t.confirmTyped('pause', 'paused', { reply }))), reply);
  // a question goal.js did not word
  const loose = t.ask('pause', 'paused', { text: 'Shall we take a break from the notifications?' });
  t.cos(loose.text);
  assert.ok(refused(() => set(t.root, 'pause', 'paused', t.decide(t.say('yes'), 'yes', 'goal:pause=paused', [loose.q]))));
  // the yes to the question about another value
  const six = t.ask('budget.weekly_units', '6');
  t.cos(six.text);
  assert.match(set(t.root, 'budget.weekly_units', '5', t.decide(t.say('yes'), 'yes', 'goal:budget.weekly_units=5', [six.q])).error, /not goal\.js's question/);
  // a yes said before the question was asked
  const early = t.say('yes', { laterMin: -10 });
  assert.throws(() => t.decide(early, 'yes', 'goal:pause=paused', [t.ask('pause', 'paused').q]), /before question/);
});

test('R-42 final check: free text never sets a constraint while the free-text flag is off, even with the judge saying yes', () => {
  const quotes = [
    ['stop the team from asking me questions', 'pause', 'paused'], ['halt the team chatter', 'pause', 'paused'],
    ["Pause the team's notifications", 'pause', 'paused'], ['Last week I told you to pause the team', 'pause', 'paused'],
    ['They asked whether to pause the team', 'pause', 'paused'], ['I said earlier to pause the team; forget that', 'pause', 'paused'],
    ['The budget was 30% last week', 'budget.usage_envelope', '30'], ['the message about line 40 of the briefing', 'briefing_lines', '40'],
    ['Pause the team now.', 'pause', 'paused'], ['Set the weekly budget to 5 units.', 'budget.weekly_units', '5'],
  ];
  const t = project();
  for (const [quote, field, v] of quotes) {
    const id = freeText(t, quote, field, v);
    assert.equal(set(t.root, field, v, id).ok, false, quote);
    assert.equal(set(t.root, field, v, id, 'chief-of-staff', { judged: { p: 0.99 } }).ok, false, `${quote} (judge yes, flag off)`);
  }
});

test('R-42 free text with the flag on: the word rule as pre-filter and goal_instruction p >= 0.8; 0.5 or an error refused', () => {
  const t = project({ freeText: true });
  const id = freeText(t, 'Pause the team now.', 'pause', 'paused');
  const viaJudge = (record, judged) => set(t.root, 'pause', 'paused', record, 'chief-of-staff', { judged });
  assert.equal(viaJudge(id, { p: 0.5 }).ok, false);
  assert.equal(viaJudge(id, { p: 0 }).ok, false, 'a failed call counts as no');
  assert.equal(set(t.root, 'pause', 'paused', id).ok, false, 'no judge answer: refused');
  assert.equal(viaJudge(freeText(t, 'Do not stop the builders, keep going', 'pause', 'paused'), { p: 0.95 }).ok, false, 'the word rule still filters');
  assert.equal(viaJudge(id, { p: 0.9 }).ok, true);
  assert.equal(Goal.activePause(t.root).paused, true, 'the stored judge answer keeps it valid on read');
});

test('R-42 free text through goal.js with a fake judge (flag on): 0.9 sets it, 0.5 and an error refuse', async () => {
  const http = require('http');
  let reply = { type: 'noul', noul: 0.9 };
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { if (reply === 'error') { res.statusCode = 500; res.end('{}'); return; } res.end(JSON.stringify({ model: 'jev-1.13.0', answers: { goal_instruction: reply } })); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const t = project({ freeText: true });
    const f = path.join(t.root, '.delivery', 'team', 'team.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), judge: { provider: 'typesafe', model: 'jev-latest' } }));
    const id = freeText(t, 'Pause the team now.', 'pause', 'paused');
    const env = { ...process.env, TYPESAFE_API_KEY: 'test-key-not-real', DELIVERY_JUDGE_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1/systemone` };
    const argv = ['set', 'pause', 'paused', '--record', id, '--project', t.root];
    const run = async () => goal.main(argv, { who: { ...who(t.root, 'chief-of-staff'), team: JSON.parse(fs.readFileSync(f, 'utf8')) }, judged: await goal.judgeFor(argv, { env, cwd: t.root }) });
    reply = 'error';
    assert.equal((await run()).code, 1);
    reply = { type: 'noul', noul: 0.5 };
    assert.equal((await run()).code, 1);
    reply = { type: 'noul', noul: 0.9 };
    assert.equal((await run()).code, 0);
  } finally { server.closeAllConnections(); server.close(); }
});

test('R-42 goal.js ask prints the AskUserQuestion payload and records the question through operator.js ask', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  const calls = [];
  const r = goal.main(['ask', 'budget.weekly_units', '5'], { who: who(root, 'chief-of-staff'), recordQuestion: (args) => { calls.push(args); return 'q-chief-of-staff-3'; } });
  assert.equal(r.code, 0);
  const payload = JSON.parse(r.out.split('\n').find((l) => l.startsWith('{')));
  assert.deepEqual(payload.questions[0].options.map((o) => o.label), ['Yes', 'No']);
  assert.equal(payload.questions[0].question, 'Set the weekly budget to 5 units?');
  assert.deepEqual(calls, [{ text: 'Set the weekly budget to 5 units?', field: 'budget.weekly_units', value: '5' }]);
  assert.equal(goal.main(['ask', 'budget.weekly_units', 'lots'], { who: who(root, 'chief-of-staff'), recordQuestion: () => 'q' }).code, 1);
  assert.equal(goal.main(['ask', 'budget.weekly_units', '5'], { who: who(root, 'builder'), recordQuestion: () => 'q' }).code, 1);
});

const askAs = (field, value, roleId = 'chief-of-staff') => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  const calls = [];
  const r = goal.main(['ask', field, value], { who: who(root, roleId), recordQuestion: (args) => { calls.push(args); return 'q'; } });
  return { ...r, calls };
};

test('goal ask: the number of builders names set-cap', () => {
  for (const field of ['builders_cap', 'budget.builders_cap']) {
    const r = askAs(field, '2');
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.startsWith(`goal.js: refused: ${field} is not a goal setting, so nothing was asked. `), r.out);
    assert.match(r.out, /team-role\.js['"]? set-cap builders 2 --record <dec-id>`/);
    assert.equal(r.out.split('\n').length, 1);
    assert.deepEqual(r.calls, []);
  }
  assert.match(askAs('builders_cap', 'more').out, /set-cap builders <n> --record <dec-id>`; a raise needs the owner's Yes in a question box/);
  assert.match(askAs('builders_cap', '2', 'builder').out, /\nMessage the Chief of Staff\.$/);
});

test('goal ask: an unknown field is refused and asks nothing', () => {
  for (const field of ['nonsense', 'constructor', 'toString', '__proto__']) {
    const r = askAs(field, '2');
    assert.equal(r.code, 1, r.out);
    assert.equal(r.out, `goal.js: refused: ${field} is not a goal setting, so nothing was asked. The settings are: ${Object.keys(Goal.FIELDS).join(', ')}.`);
    assert.deepEqual(r.calls, []);
    assert.equal(Goal.questionText(field, '2'), null);
    assert.equal(set('/nowhere', field, '2', 'dec-x-1').error, `unknown field ${field}; fields: ${Object.keys(Goal.FIELDS).join(', ')}`);
  }
});

test('R-42 I6: every field is re-checked when read: a revoked record or a hand-written value falls back with a warning', () => {
  const t = project();
  const id = t.confirmAsk('budget.usage_envelope', '30');
  assert.equal(set(t.root, 'budget.usage_envelope', '30', id).ok, true);
  R.revoke({ projectRoot: t.root, target: id, cite: t.say('forget the envelope'), quote: 'forget the envelope', statement: 'revoked', by: COS });
  assert.equal(Goal.value(t.root, 'budget.usage_envelope'), null);
  assert.match(goal.main(['show'], { who: who(t.root, null), bd: { show: () => null } }).out, /budget\.usage_envelope: not set; the written value is ignored: .*taken back by the owner \(rev-/);
  const g = Goal.read(t.root);
  g.fields.idle_minutes = { value: 999999 };
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.value(t.root, 'idle_minutes'), 30, 'a value written by hand is inert');
  assert.deepEqual(W.list(t.root).map((w) => w.kind), ['goal-unverified', 'goal-unverified']);
});

test('R-42: only the Chief of Staff records a constraint (the PM records scope changes only); a builder is told to message it', () => {
  const t = project();
  const id = t.confirmAsk('budget.usage_envelope', '30');
  for (const role of ['product-manager', 'delivery-lead', 'builder', null]) assert.equal(set(t.root, 'budget.usage_envelope', '30', id, role).ok, false, String(role));
  assert.equal(set(t.root, 'scope_add', 'CSV import', t.confirmAsk('scope_add', 'CSV import'), 'product-manager').ok, true);
  assert.match(goal.main(['set', 'budget.usage_envelope', '30', '--record', id], { who: who(t.root, 'builder') }).out, /\nMessage the Chief of Staff\.$/);
  assert.match(goal.main(['set', 'budget.usage_envelope', '30'], { who: who(t.root, 'chief-of-staff') }).out, /goal\.js ask budget\.usage_envelope 30/);
});

// evidence rows written the way evidence.js writes them; the head is recorded in the bead
const BEAD = 'vault-0n9-3';
const row = (root, over) => G.appendEvidence(root, BEAD, { type: 'row', criterion: 1, surface: 'S1', sha: 'd478aa11', actor: 'x', at: '2026-10-17T22:54:00Z', ...over }).head;
const beadWith = (head) => ({ id: BEAD, metadata: { evidence_head: head } });
// the failure's A3, opened and closed in the andon ledger the way a3.js writes it
const closeA3 = (root, trigger) => { const o = AN.append(root, { type: 'a3-open', trigger, by: 'delivery-lead', at: '2026-10-18T09:00:00Z' }, 'delivery-lead'); AN.append(root, { type: 'a3-close', a3: `a3-${o.id.slice(3)}`, fixes: ['ex-fix'], proof: 'ev', by: 'delivery-lead', at: '2026-10-18T10:00:00Z' }, 'delivery-lead'); };
// an open andon stops its area; it is listed in stops and never pauses the team
const stopped = (root, opts) => { const p = Goal.activePause(root, opts); assert.equal(p.paused, false); return p.stops.length > 0; };
const pause = (root, roleId, trigger, bead) => goal.main(['pause', '--trigger', trigger], { who: who(root, roleId), bd: { show: () => bead } });

test('R-42 I7: an andon pause cites a failed check row from evidence.js and lapses when its A3 closes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-ev-'));
  fs.mkdirSync(path.join(root, '.delivery', 'andon'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'andon', 'a-1.json'), JSON.stringify({ status: 'open' }));
  row(root, { result: 'pass', by: 'delivery-lead' });
  const bead = beadWith(row(root, { result: 'fail', by: 'delivery-lead' }));
  assert.equal(pause(root, 'delivery-lead', 'andon:a-1', bead).code, 1, 'a hand-written andon file is not an andon');
  assert.equal(pause(root, 'delivery-lead', 'ci:main', bead).code, 1);
  assert.equal(pause(root, 'builder', `andon:ev-${BEAD}-2`, bead).code, 1, 'a builder does not pause the team');
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-1`, bead).code, 1, 'a pass row is not an andon');
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-2`, { id: BEAD, metadata: {} }).code, 1, 'rows evidence.js did not record do not count');
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-2`, bead).code, 0);
  assert.deepEqual(Goal.activePause(root), { paused: false, stops: [{ trigger: `andon:ev-${BEAD}-2`, area: null }] });
  row(root, { result: 'pass', by: 'builder' });
  assert.equal(stopped(root), true, 'a builder\'s pass does not close it');
  row(root, { result: 'pass', by: 'reality-checker' });
  assert.equal(stopped(root), true, 'a pass alone does not lift it: its A3 is not closed (R-22)');
  closeA3(root, `andon:ev-${BEAD}-2`);
  assert.equal(stopped(root), false, 'the closed A3 lifts it');
});

test('R-42 Copilot 726: a trigger pause never overwrites or lifts the owner pause', () => {
  const t = project();
  const root = t.root;
  assert.equal(set(root, 'pause', 'paused', t.confirmAsk('pause', 'paused')).ok, true);
  const bead = beadWith(row(root, { result: 'fail', by: 'reality-checker' }));
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-1`, bead).code, 0);
  assert.match(Goal.read(root).fields.pause.record, /^dec-/, 'the owner pause is untouched');
  row(root, { result: 'pass', by: 'reality-checker' });
  const p = Goal.activePause(root);
  assert.equal(p.paused, true, 'the andon closed; the owner pause still holds');
  assert.match(p.by, /^dec-/);
});

test('R-42: no default budget; the idle and briefing limits default to 30 and 12', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  for (const f of ['budget.weekly_units', 'budget.usage_envelope', 'budget.lean_at']) assert.equal(Goal.value(root, f), null, f);
  assert.equal(Goal.value(root, 'idle_minutes'), 30);
  assert.equal(Goal.value(root, 'briefing_lines'), 12);
  assert.match(goal.main(['show'], { who: who(root, 'chief-of-staff') }).out, /budget\.weekly_units: not set by the owner/);
  assert.ok(manifestWarnings({ roles: [], budget: { usage_envelope: 30 } }).some((w) => /budget\.usage_envelope is ignored/.test(w)));
});

test('R-42 re-review B1: resumes, conditionals, other languages, freeze and loose figures are refused', () => {
  const cases = [
    ['continue with the copy review tomorrow', 'pause', 'off'],
    ['resume work tomorrow after the demo', 'pause', 'off'],
    ['Stop work only if the build turns red.', 'pause', 'paused'],
    ['Pause the team if the tests fail.', 'pause', 'paused'],
    ["Ne mettez pas l'équipe en pause.", 'pause', 'paused'],
    ['Bitte nicht pausieren, pause nein.', 'pause', 'paused'],
    ['Pausa todo hasta el lunes.', 'pause', 'paused'],
    ['Freeze the design for now.', 'pause', 'paused'],
    ['the paused builds can be deleted', 'pause', 'paused'],
    ['30% of the tests failed, but the budget is fine.', 'budget.usage_envelope', '30'],
    ['5 units of the weekly budget went on tests.', 'budget.weekly_units', '5'],
    ['call the team idle after 300 minutes', 'idle_minutes', '30'],
    ['Remove login from scope.', 'scope_add', 'login'],
    ['Add the export to scope when the import ships.', 'scope_add', 'export'],
  ];
  const t = project({ freeText: true });
  for (const [quote, field, v] of cases) assert.equal(set(t.root, field, v, freeText(t, quote, field, v), 'chief-of-staff', { judged: { p: 0.95 } }).ok, false, `${quote} -> ${field}=${v}`);
});

test('R-42 re-review: scope changes are adds or removes; a removal can only remove', () => {
  const t = project();
  assert.equal(set(t.root, 'scope_add', 'CSV import,login page', t.confirmAsk('scope_add', 'CSV import,login page')).ok, true);
  assert.equal(set(t.root, 'scope_remove', 'login page', t.confirmAsk('scope_remove', 'login page')).ok, true);
  assert.deepEqual(Goal.value(t.root, 'scope'), ['CSV import']);
  assert.equal(Goal.questionText('scope_remove', 'login page'), 'Remove login page from the scope?');
});

test('R-42 re-review andon: a builder\'s fail row is no andon; a pass appended by hand after the recorded head does not lift it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-ev-'));
  const byBuilder = beadWith(row(root, { result: 'fail', by: 'builder' }));
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-1`, byBuilder).code, 1);
  const bead = beadWith(row(root, { result: 'fail', by: 'delivery-lead' }));
  assert.equal(pause(root, 'delivery-lead', `andon:ev-${BEAD}-2`, bead).code, 0);
  row(root, { result: 'pass', by: 'delivery-lead' }); // appended, but the bead's head was not moved
  assert.equal(stopped(root, { beadOf: () => bead }), true);
});

test('Copilot round 2: a typographic apostrophe still negates; side-arm passes and other andons do not lift a pause', () => {
  const t = project({ freeText: true });
  assert.equal(set(t.root, 'pause', 'paused', freeText(t, 'Don’t pause the team', 'pause', 'paused'), 'chief-of-staff', { judged: { p: 0.95 } }).ok, false);
  const r2 = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-ev-'));
  row(r2, { result: 'fail', by: 'delivery-lead' });
  const bead = beadWith(row(r2, { result: 'fail', by: 'delivery-lead', criterion: 2 }));
  assert.equal(pause(r2, 'delivery-lead', `andon:ev-${BEAD}-1`, bead).code, 0);
  assert.equal(pause(r2, 'delivery-lead', `andon:ev-${BEAD}-2`, bead).code, 0);
  row(r2, { result: 'pass', by: 'delivery-lead', criterion: 2 });
  assert.equal(stopped(r2), true, 'the first andon is still open');
  row(r2, { result: 'pass', by: 'delivery-lead', arm: 'side' });
  assert.equal(stopped(r2), true, 'a side-arm pass is not a check of the failure');
  row(r2, { result: 'pass', by: 'delivery-lead' });
  closeA3(r2, `andon:ev-${BEAD}-1`);
  assert.equal(stopped(r2), true, 'the second andon has its pass but no closed A3');
  closeA3(r2, `andon:ev-${BEAD}-2`);
  assert.equal(stopped(r2), false);
});

test('Copilot round 3: the word rule (now only a pre-filter for the judge) keeps decimals, start times and scope conflicts', () => {
  assert.equal(Goal.covers('budget.usage_envelope', 5, 'Set a 30.5% budget for the team.'), false);
  assert.equal(Goal.covers('budget.usage_envelope', 30.5, 'Set the usage budget to 30.5%.'), true);
  assert.equal(Goal.covers('pause', 'paused', 'Pause the team tomorrow.'), false);
  assert.equal(Goal.covers('pause', 'paused', 'Pause the team until tomorrow.'), true);
  assert.equal(Goal.covers('scope_remove', ['login'], 'Remove billing from scope; keep login in scope.'), false);
});

test('Copilot round 3: one bd lookup per bead, and at most maxLookups', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-ev-'));
  row(root, { result: 'fail', by: 'delivery-lead' });
  row(root, { result: 'pass', by: 'delivery-lead' });
  const g = { fields: { pause_triggers: Array.from({ length: 6 }, () => ({ value: 'paused', trigger: `andon:ev-${BEAD}-1` })) }, history: [] };
  fs.mkdirSync(path.join(root, '.delivery'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'goal.json'), JSON.stringify(g));
  g.fields.pause_triggers.push(...['a', 'b', 'c'].map((x) => ({ value: 'paused', trigger: `andon:ev-other-${x}-1` })));
  fs.writeFileSync(path.join(root, '.delivery', 'goal.json'), JSON.stringify(g));
  closeA3(root, `andon:ev-${BEAD}-1`);
  let lookups = 0;
  assert.equal(stopped(root, { beadOf: () => { lookups++; return null; }, maxLookups: 2 }), false);
  assert.equal(lookups, 2);
});

test('Copilot round 4: a decision taken under a delegation is no owner yes to a goal question', () => {
  const t = project();
  const said = t.say('you decide the team rhythm this week');
  const del = R.recordDelegation({ projectRoot: t.root, cite: said, quote: 'you decide the team rhythm this week', statement: 'rhythm delegated', grant: 'The CoS decides the team rhythm this week.',
    scope: { beads: [], labels: ['goal:pause=paused'], initiatives: [] }, by: COS }).id;
  const { q, text } = t.ask('pause', 'paused');
  t.cos(text);
  const under = R.decideUnder({ projectRoot: t.root, under: del, statement: 'pause', scope: { beads: [], labels: ['goal:pause=paused'], initiatives: [] }, answers: [q], by: COS }).id;
  assert.equal(set(t.root, 'pause', 'paused', under).ok, false);
  // and by the guard itself: a record shaped like a confirmed yes, but taken under a delegation
  const text2 = Goal.questionText('pause', 'paused');
  const fake = () => ({ ok: true, notes: [], chain: [{ kind: 'decision', under: 'del-x-1', scope: { labels: ['goal:pause=paused'] }, answers_questions: [{ id: 'q-1', text: text2, minutes_before_answer: 1 }] },
    { kind: 'input', text: 'Yes', asked: { question: text2, options: ['Yes', 'No'], via: 'AskUserQuestion' } }] });
  assert.match(Goal.set({ root: t.root, who: who(t.root, 'chief-of-staff'), field: 'pause', value: 'paused', record: 'dec-x-9', verifyRecord: fake }).error, /delegation/);
});

test('Copilot round 4: goal.js ask quotes multi-word values in the commands it prints', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  const out = goal.main(['ask', 'scope_add', 'CSV import'], { who: who(root, 'chief-of-staff'), recordQuestion: () => 'q-chief-of-staff-1' }).out;
  assert.match(out, /--goal 'scope_add=CSV import'/);
  assert.match(out, /goal\.js set scope_add 'CSV import' --record/);
});

test('R-42 last fix: only the Yes/No question box counts; a typed yes never does, however the question was shown', () => {
  const t = project();
  const text = Goal.questionText('pause', 'paused');
  for (const shown of [`Status first.\n\n\`\`\`\n${text}\n\`\`\`\n\nShall I merge the export fix?`, `> ${text}\n\nAnyway: shall I merge the export fix?`,
    `${text} And shall I merge the export fix?`, `One decision for you. ${text}`]) {
    assert.equal(set(t.root, 'pause', 'paused', t.confirmTyped('pause', 'paused', { shown })).ok, false, shown);
  }
  // the box with other options, a third option, or several choices allowed
  for (const opt of [{ options: ['Yes', 'Later'] }, { options: ['Yes', 'No', 'Later'] }, { options: ['Yes', 'No'], multiSelect: true }]) {
    assert.match(set(t.root, 'pause', 'paused', t.confirmAsk('pause', 'paused', opt)).error, /question box/, JSON.stringify(opt));
  }
  assert.equal(set(t.root, 'pause', 'paused', t.confirmAsk('pause', 'paused')).ok, true);
});

test('Copilot round 5: a yes is consumed under the goal lock; a later window change never undoes an earlier yes; scope folds from history', () => {
  const t = project();
  const yes = t.confirmAsk('pause', 'paused');
  // two setters that both read the yes as unused: the second write is refused inside the lock
  const Lib = require('./lib/goal.js');
  assert.equal(set(t.root, 'pause', 'paused', yes).ok, true);
  const g0 = Lib.read(t.root);
  g0.history = g0.history.filter((h) => h.record !== yes); // as if the first write was not seen yet
  assert.equal(Lib.commitOnce(t.root, 'pause', { value: 'paused', record: yes, ...Lib.bindingOf(t.root, yes), at: new Date().toISOString() }).ok, false);
  // the window is kept per change: a pause confirmed under 24 h stays when the owner later sets 1 h
  const t2 = project();
  assert.equal(set(t2.root, 'pause', 'paused', t2.confirmAsk('pause', 'paused', { laterMin: 120 })).ok, true);
  assert.equal(set(t2.root, 'answer_window_hours', '1', t2.confirmAsk('answer_window_hours', '1')).ok, true);
  assert.equal(Goal.activePause(t2.root).paused, true);
  // restoring an old scope_log does not undo a later removal kept in history
  const t3 = project();
  assert.equal(set(t3.root, 'scope_add', 'billing', t3.confirmAsk('scope_add', 'billing')).ok, true);
  const before = Lib.read(t3.root).fields.scope_log;
  assert.equal(set(t3.root, 'scope_remove', 'billing', t3.confirmAsk('scope_remove', 'billing')).ok, true);
  const g = Lib.read(t3.root);
  g.fields.scope_log = before;
  fs.writeFileSync(path.join(t3.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.deepEqual(Goal.value(t3.root, 'scope'), []);
});

// portable-confirmations-01: a change whose confirmation cannot be accepted (a typed yes: an input with no
// AskUserQuestion box, as another provider's answer reads today) is stored the way a port's writer would
// store it, through the store's commitOnce, since Goal.set refuses it
const unresolved = (t, field, value) => {
  const dec = t.confirmTyped(field, value);
  const r = Goal.commitOnce(t.root, field, { value, record: dec, ...Goal.bindingOf(t.root, dec), window_hours: 24, by: 'chief-of-staff', at: new Date().toISOString() });
  assert.equal(r.ok, true, r.error);
  return r.entry;
};
const ownerSet = (t, field, value) => {
  const dec = t.confirmAsk(field, value);
  assert.equal(set(t.root, field, value, dec).ok, true);
  return dec;
};
const goalFile = (t) => path.join(t.root, '.delivery', 'goal.json');
const showOut = (t) => goal.main(['show'], { who: who(t.root, null), bd: { show: () => null } }).out;

test('portable-confirmations-01: a pause holds when the change lifting it cannot be checked, and goal.js show says held', () => {
  const t = project();
  const pauseRec = ownerSet(t, 'pause', 'paused');
  const off = unresolved(t, 'pause', 'off');
  assert.match(off.input, /^in-/);
  const r = Goal.resolve(t.root, 'pause', { warn: false });
  assert.equal(r.value, 'paused');
  assert.equal(r.from, pauseRec);
  assert.equal(r.held, true);
  assert.match(r.ignored, /Yes\/No question box/);
  const p = Goal.activePause(t.root, { warn: false });
  assert.equal(p.paused, true);
  assert.equal(p.by, pauseRec);
  const out = showOut(t);
  assert.equal(out.split('\n').find((l) => l.startsWith('pause:')), `pause: held: paused (confirmation ${off.input} unresolved: ${r.ignored})`);
  assert.match(out, new RegExp(`work: paused \\(${pauseRec}\\)`));
  // the unresolved change is still warned about
  Goal.resolve(t.root, 'pause');
  assert.ok(W.list(t.root).some((w) => w.kind === 'goal-unverified'), 'goal-unverified warning');
});

test('portable-confirmations-01: revoking a verified pause steps back to the verified value before it, or the default', () => {
  // one change, revoked: the default, not paused, as before
  const a = project();
  const recA = ownerSet(a, 'pause', 'paused');
  R.revoke({ projectRoot: a.root, target: recA, cite: a.say('resume work'), quote: 'resume work', statement: 'revoked', by: COS });
  const ra = Goal.resolve(a.root, 'pause', { warn: false });
  assert.deepEqual([ra.value, ra.from, ra.held], ['off', 'default', undefined]);
  assert.match(ra.ignored, /taken back by the owner \(rev-/);
  assert.equal(Goal.activePause(a.root, { warn: false }).paused, false);
  // off, then paused, the pause revoked: back to the verified off
  const b = project();
  const offRec = ownerSet(b, 'pause', 'off');
  const recB = ownerSet(b, 'pause', 'paused');
  R.revoke({ projectRoot: b.root, target: recB, cite: b.say('resume work'), quote: 'resume work', statement: 'revoked', by: COS });
  const rb = Goal.resolve(b.root, 'pause', { warn: false });
  assert.deepEqual([rb.value, rb.from], ['off', offRec]);
  assert.equal(Goal.activePause(b.root, { warn: false }).paused, false);
  // a revoked pause is never the held value behind a later unresolved change: the verified off before it is
  const c = project();
  const offC = ownerSet(c, 'pause', 'off');
  const recC = ownerSet(c, 'pause', 'paused');
  R.revoke({ projectRoot: c.root, target: recC, cite: c.say('resume work'), quote: 'resume work', statement: 'revoked', by: COS });
  unresolved(c, 'pause', 'paused');
  const rc = Goal.resolve(c.root, 'pause', { warn: false });
  assert.deepEqual([rc.value, rc.from, rc.held], ['off', offC, true]);
  assert.equal(Goal.activePause(c.root, { warn: false }).paused, false);
});

test('portable-confirmations-01: a field whose only change cannot be checked stays at the default, with no held', () => {
  const t = project();
  unresolved(t, 'pause', 'paused');
  const r = Goal.resolve(t.root, 'pause', { warn: false });
  assert.deepEqual([r.value, r.from, r.held], ['off', 'default', undefined]);
  assert.match(r.ignored, /question box/);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, false);
  assert.match(showOut(t), /pause: off \(default\); the written value is ignored: /);
});

test('portable-confirmations-01: the held value is never a copy of an earlier yes, nor an entry put back by hand', () => {
  const t = project();
  ownerSet(t, 'pause', 'paused');
  const offRec = ownerSet(t, 'pause', 'off');
  // a copy of the first pause appended to the history by hand: a yes applies once
  const g = Goal.read(t.root);
  g.history.push({ ...g.history.find((h) => h.field === 'pause' && h.value === 'paused') });
  fs.writeFileSync(goalFile(t), JSON.stringify(g));
  unresolved(t, 'pause', 'paused');
  const r = Goal.resolve(t.root, 'pause', { warn: false });
  assert.deepEqual([r.value, r.from, r.held], ['off', offRec, true]);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, false);
  // the old pause entry put back into fields by hand: not the latest change, so the default, not held
  const h = Goal.read(t.root);
  h.fields.pause = h.history.find((x) => x.field === 'pause' && x.value === 'paused');
  fs.writeFileSync(goalFile(t), JSON.stringify(h));
  const r2 = Goal.resolve(t.root, 'pause', { warn: false });
  assert.deepEqual([r2.value, r2.from, r2.held], ['off', 'default', undefined]);
  assert.match(r2.ignored, /is not the latest change to pause/);
});

// ---- portable-confirmations-03: the versioned, provider-neutral confirmation record ----
const cp = require('child_process');
const C = require('./lib/confirmation.js');
const OPERATOR_CLI = path.join(__dirname, 'operator.js');
// operator.js verify --json run as any session would, outside a role
const verifyJson = (root, id) => {
  const env = { ...process.env };
  delete env.DELIVERY_PROJECT_ROOT; delete env.DELIVERY_ROLE; delete env.DELIVERY_ROLE_DIR;
  const r = cp.spawnSync('node', [OPERATOR_CLI, 'verify', id, '--json', '--project', root], { cwd: root, env, encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const inputOf = (v) => v.chain.find((h) => h.kind === 'input');
const pauseLine = (t) => showOut(t).split('\n').find((l) => l.startsWith('pause:'));
// a change whose confirmation is the given /1 record, handed whole to the writer another provider uses,
// cited by a decision for goal.js's question, and committed as goal.js set would were it accepted
const handed = (t, field, value, asked, { host = 'pc', session_id = SID } = {}) => {
  const { q } = t.ask(field, value);
  log.recordInputs({ projectRoot: t.root, host, inputs: [{ text: asked.answer, asked, timestamp: new Date(Date.now() + 120e3).toISOString(), session_id }], instance: 'chief-of-staff', role: 'chief-of-staff' });
  const input = log.listInputs(t.root, { source: 'human' }).find((i) => i.asked && i.asked.event_id === asked.event_id && i.host === host);
  const dec = t.decide(input.id, asked.answer, `goal:${field}=${value}`, [q]);
  const r = Goal.commitOnce(t.root, field, { value, record: dec, window_hours: 24, ...Goal.bindingOf(t.root, dec), by: 'chief-of-staff', at: new Date().toISOString() });
  assert.equal(r.ok, true, r.error);
  return { dec, input: input.id };
};
// a /1 record for goal.js's question as the Claude Code writer would build it, then altered
const claudeRecord = (t, field, value, over = {}) => ({ ...C.claudeCode({ question: Goal.questionText(field, value), choices: ['Yes', 'No'], multiSelect: false, answer: 'Yes',
  toolUseId: 'tuX', assistantUuid: 'askX', resultUuid: 'resX', index: 0, askedAt: null, answeredAt: null, file: path.basename(t.tr), line: 1 }), ...over });

test('portable-confirmations-03 c1: a Yes in the question box sets the pause and is stored as delivery.confirmation/1 whose native ids are in the transcript', () => {
  const t = project();
  const dec = ownerSet(t, 'pause', 'paused');
  assert.match(pauseLine(t), new RegExp(`^pause: paused \\(${dec}, `));
  assert.match(showOut(t), new RegExp(`work: paused \\(${dec}\\)`));
  const v = verifyJson(t.root, dec);
  assert.equal(v.ok, true, JSON.stringify(v));
  const a = inputOf(v).asked;
  assert.equal(a.contract, 'delivery.confirmation/1');
  assert.equal(a.provenance.provider, 'claude-code');
  assert.equal(a.provenance.mechanism, 'AskUserQuestion');
  assert.equal(a.question, "Pause the team's work now?");
  assert.deepEqual([a.choices, a.multi_select, a.answer], [['Yes', 'No'], false, 'Yes']);
  assert.match(a.event_id, /^claude:res\d+#q0$/);
  assert.ok(a.asked_at && a.answered_at && a.asked_at < a.answered_at);
  const recs = fs.readFileSync(t.tr, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const { tool_use_id: tu, assistant_uuid: au, result_uuid: ru } = a.provenance.native_ref;
  assert.ok(recs.some((r) => r.uuid === au && r.message.content.some((b) => b.type === 'tool_use' && b.id === tu)), 'assistant_uuid and tool_use_id in the transcript');
  assert.ok(recs.some((r) => r.uuid === ru && r.message.content.some((b) => b.type === 'tool_result' && b.tool_use_id === tu)), 'result_uuid in the transcript');
  assert.deepEqual(C.check(t.root, inputOf(v)), { verdict: 'verified', question: "Pause the team's work now?", major: 1 });
});

test('portable-confirmations-03 c2: a pause set by a persisted delivery.confirmation/0 chain reads as on the base commit', () => {
  // the operator log and goal.json written by the plugin at fe0aaa0 (the base commit), copied unchanged;
  // there, goal.js show printed: pause: paused (dec-chief-of-staff-000002, 2026-11-03T13:57:57.507Z)
  const fixtureCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-v0-'));
  const root = fixtureCopy;
  fs.cpSync(path.join(__dirname, 'testing', 'confirmation-v0'), path.join(root, '.delivery'), { recursive: true });
  const t = { root };
  const input = log.getInput(root, 'in-pc-000001');
  assert.equal(input.asked.contract, undefined);
  assert.equal(C.majorOf(input.asked), 0);
  const r = Goal.resolve(root, 'pause', { warn: false });
  assert.deepEqual([r.value, r.from, r.held, r.ignored], ['paused', 'dec-chief-of-staff-000002', undefined, undefined]);
  assert.equal(pauseLine(t), 'pause: paused (dec-chief-of-staff-000002, 2026-11-03T13:57:57.507Z)');
  assert.match(showOut(t), /work: paused \(dec-chief-of-staff-000002\)/);
});

test('portable-confirmations-03 c3: a confirmation of an unknown contract major or provider is unresolved; the verified pause holds, with the reason', () => {
  for (const [over, why] of [
    [{ contract: 'delivery.confirmation/9' }, /contract major 9 \(delivery\.confirmation\/9\) is unknown/],
    [{ provenance: { provider: 'gemini-cli', mechanism: 'ask', native_ref: { id: 'x' }, transcript_ref: { file: 'x', line: 1 } } }, /provider "gemini-cli" has no adapter/],
  ]) {
    const t = project();
    const pauseRec = ownerSet(t, 'pause', 'paused');
    const { input } = handed(t, 'pause', 'off', claudeRecord(t, 'pause', 'off', { event_id: `x:${Math.random()}`, ...over }));
    const r = Goal.resolve(t.root, 'pause', { warn: false });
    assert.deepEqual([r.value, r.from, r.held], ['paused', pauseRec, true]);
    assert.match(r.ignored, new RegExp(`^confirmation ${input} unresolved: `));
    assert.match(r.ignored, why);
    assert.equal(pauseLine(t), `pause: held: paused (${r.ignored})`);
    assert.match(pauseLine(t), new RegExp(`^pause: held: paused \\(confirmation ${input} unresolved: `));
    assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  }
});

test('portable-confirmations-03 c4: a claude-code confirmation whose native_ref does not resolve, or whose question is not the transcript\'s, is refused and the pause held', () => {
  // the native ids name nothing in the session transcript
  const a = project();
  const pa = ownerSet(a, 'pause', 'paused');
  const ia = handed(a, 'pause', 'off', claudeRecord(a, 'pause', 'off')).input;
  const ra = Goal.resolve(a.root, 'pause', { warn: false });
  assert.deepEqual([ra.value, ra.from, ra.held], ['paused', pa, true]);
  assert.match(ra.ignored, new RegExp(`^confirmation ${ia} refused: its native_ref does not resolve in t\\.jsonl: no AskUserQuestion tuX in assistant record askX`));
  assert.equal(pauseLine(a), `pause: held: paused (${ra.ignored})`);
  assert.match(pauseLine(a), new RegExp(`^pause: held: paused \\(confirmation ${ia} refused: its native_ref does not resolve`));
  // a real answer in the transcript, its tool_use_id altered: the question it names is not there
  const d = project();
  const pd = ownerSet(d, 'pause', 'paused');
  const real = log.getInput(d.root, d.askUser(Goal.questionText('pause', 'off'), 'Yes')).asked;
  const id = handed(d, 'pause', 'off', { ...real, provenance: { ...real.provenance, native_ref: { ...real.provenance.native_ref, tool_use_id: 'tuZ' } } }, { host: 'mac' }).input;
  const rd = Goal.resolve(d.root, 'pause', { warn: false });
  assert.deepEqual([rd.value, rd.from, rd.held], ['paused', pd, true]);
  assert.match(rd.ignored, new RegExp(`^confirmation ${id} refused: its native_ref does not resolve in t\\.jsonl: no AskUserQuestion tuZ`));
  // the native ids are a real answer in the transcript, to another question than the record's
  const b = project();
  const pb = ownerSet(b, 'pause', 'paused');
  const other = log.getInput(b.root, b.askUser('Merge the export fix?', 'Yes')).asked;
  const ib = handed(b, 'pause', 'off', { ...other, question: Goal.questionText('pause', 'off'), event_id: `${other.event_id}x` }).input;
  const rb = Goal.resolve(b.root, 'pause', { warn: false });
  assert.deepEqual([rb.value, rb.from, rb.held], ['paused', pb, true]);
  assert.match(rb.ignored, new RegExp(`^confirmation ${ib} refused: (its event_id|its question differs from the transcript's \\("Merge the export fix\\?"\\))`));
  // with an event_id true to its native_ref, the question mismatch itself is the reason
  const c = project();
  const pc = ownerSet(c, 'pause', 'paused');
  const otherC = log.getInput(c.root, c.askUser('Merge the export fix?', 'Yes')).asked;
  const ic = handed(c, 'pause', 'off', { ...otherC, question: Goal.questionText('pause', 'off') }, { host: 'mac' }).input;
  const rc = Goal.resolve(c.root, 'pause', { warn: false });
  assert.deepEqual([rc.value, rc.from, rc.held], ['paused', pc, true]);
  assert.match(rc.ignored, new RegExp(`^confirmation ${ic} refused: its question differs from the transcript's \\("Merge the export fix\\?"\\)`));
  assert.match(pauseLine(c), new RegExp(`^pause: held: paused \\(confirmation ${ic} refused: its question differs from the transcript's`));
});

test('portable-confirmations-03: a Yes captured in a git project, whose cursors live in the operator store under .git, resolves and sets the pause', () => {
  const t = project({ git: true });
  const dec = ownerSet(t, 'pause', 'paused');
  const store = require('./lib/operator-store.js').operatorDir(t.root);
  assert.ok(store.startsWith(path.join(t.root, '.git')), `the store is under .git: ${store}`);
  assert.equal(fs.existsSync(path.join(t.root, '.delivery', 'operator', 'cursors')), false, 'no cursor in the legacy folder');
  assert.ok(fs.readdirSync(path.join(store, 'cursors')).some((n) => n === `${SID}.json`), 'the cursor is in the store');
  assert.match(pauseLine(t), new RegExp(`^pause: paused \\(${dec}, `));
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
});

test('portable-confirmations-03 c5: one event captured twice is one operator input, and a second decision citing it changes nothing', () => {
  const t = project();
  const dec = ownerSet(t, 'pause', 'paused');
  const before = log.listInputs(t.root, { source: 'human' });
  const first = before[before.length - 1];
  // the capture runs again over the same transcript from its first line (cursors and index gone)
  fs.rmSync(path.join(t.root, '.delivery', 'operator', 'cursors'), { recursive: true, force: true });
  log.syncTranscript({ projectRoot: t.root, transcriptPath: t.tr, sessionId: SID, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc', now: new Date() });
  // and another writer hands over the same record whole, under its own ids
  log.recordInputs({ projectRoot: t.root, host: 'pc', inputs: [{ text: 'Yes', asked: first.asked, ext_id: 'other-writer:1', session_id: SID }] });
  const after = log.listInputs(t.root, { source: 'human' });
  assert.equal(after.length, before.length);
  assert.equal(after.filter((i) => i.asked && i.asked.event_id === first.asked.event_id).length, 1);
  const shown = showOut(t);
  // a second decision citing that input is refused by the records; goal.js show is unchanged
  const { q } = t.ask('pause', 'paused');
  assert.throws(() => t.decide(first.id, 'Yes', 'goal:pause=paused', [q]), { code: 'input_already_answers' });
  assert.equal(showOut(t), shown);
  // the same event stored on another host is a second input, yet still sets at most one decision
  const { q: q3 } = t.ask('pause', 'paused');
  log.recordInputs({ projectRoot: t.root, host: 'mac', inputs: [{ text: 'Yes', asked: first.asked, timestamp: new Date(Date.now() + 120e3).toISOString(), session_id: SID }] });
  const onMac = log.listInputs(t.root, { source: 'human' }).find((i) => i.host === 'mac');
  assert.ok(onMac && onMac.id !== first.id);
  const r3 = set(t.root, 'pause', 'paused', t.decide(onMac.id, 'Yes', 'goal:pause=paused', [q3]));
  assert.equal(r3.ok, false);
  assert.match(r3.error, /already used/);
  assert.equal(showOut(t), shown);
  assert.equal(Goal.resolve(t.root, 'pause', { warn: false }).from, dec);
});

test('portable-confirmations-03 c4: each field the claude-code adapter checks against the transcript refuses a record that differs from it, and the pause holds', () => {
  const text = Goal.questionText('pause', 'off');
  const cases = [
    // a Yes recorded over a transcript answer of No: goal.js compares the answer against the record only
    ['answer', (t) => ({ ...log.getInput(t.root, t.askUser(text, 'No')).asked, answer: 'Yes' }), {}, /its answer differs from the transcript's \("No"\)/],
    ['choices', (t) => ({ ...log.getInput(t.root, t.askUser(text, 'Yes', { options: ['Yes', 'No', 'Later'] })).asked, choices: ['Yes', 'No'] }), {}, /its choices differ from the transcript's \(\["Yes","No","Later"\]\)/],
    ['multi_select', (t) => ({ ...log.getInput(t.root, t.askUser(text, 'Yes', { multiSelect: true })).asked, multi_select: false }), {}, /its multi_select differs from the transcript's/],
    ['asked_at', (t) => { const a = log.getInput(t.root, t.askUser(text, 'Yes')).asked; return { ...a, asked_at: new Date(Date.parse(a.asked_at) - 60e3).toISOString() }; }, {}, /its asked_at or answered_at differs from the transcript's/],
    ['answered_at', (t) => { const a = log.getInput(t.root, t.askUser(text, 'Yes')).asked; return { ...a, answered_at: new Date(Date.parse(a.answered_at) + 60e3).toISOString() }; }, {}, /its asked_at or answered_at differs from the transcript's/],
    ['session', (t) => log.getInput(t.root, t.askUser(text, 'Yes')).asked, { session_id: 'another-session' }, new RegExp(`its session another-session is not the transcript's \\(${SID}\\)`)],
    // the answer's record written before its question's: the last two transcript lines swapped
    ['order', (t) => {
      const a = log.getInput(t.root, t.askUser(text, 'Yes')).asked;
      const lines = fs.readFileSync(t.tr, 'utf8').split('\n').filter(Boolean);
      lines.push(...lines.splice(-2).reverse());
      fs.writeFileSync(t.tr, `${lines.join('\n')}\n`);
      return a;
    }, {}, /in t\.jsonl the answer \(line \d+\) does not follow the question \(line \d+\)/],
  ];
  for (const [what, record, opts, why] of cases) {
    const t = project();
    const p = ownerSet(t, 'pause', 'paused');
    const { input } = handed(t, 'pause', 'off', record(t), { host: 'mac', ...opts });
    const r = Goal.resolve(t.root, 'pause', { warn: false });
    assert.deepEqual([r.value, r.from, r.held], ['paused', p, true], what);
    assert.match(r.ignored, new RegExp(`^confirmation ${input} refused: `), what);
    assert.match(pauseLine(t), new RegExp(`^pause: held: paused \\(confirmation ${input} refused: `), what);
    assert.match(r.ignored, why, what);
    assert.equal(Goal.activePause(t.root, { warn: false }).paused, true, what);
  }
});

test('portable-confirmations-03 c4: a /1 confirmation scoped to one change decides that change and is refused for any other', () => {
  const text = Goal.questionText('pause', 'off');
  // scoped to this very change: verified, and the pause lifts
  const ok = project();
  ownerSet(ok, 'pause', 'paused');
  const { dec } = handed(ok, 'pause', 'off', { ...log.getInput(ok.root, ok.askUser(text, 'Yes')).asked, scope: 'goal:pause=off' }, { host: 'mac' });
  const rk = Goal.resolve(ok.root, 'pause', { warn: false });
  assert.deepEqual([rk.value, rk.from, rk.held, rk.ignored], ['off', dec, undefined, undefined]);
  // scoped to another value of the field, to another field, or to something that is no goal change
  for (const scope of ['goal:pause=paused', 'goal:budget.weekly_units=5', 'bead:delivery-plugin-planning-x']) {
    const t = project();
    const p = ownerSet(t, 'pause', 'paused');
    const { input } = handed(t, 'pause', 'off', { ...log.getInput(t.root, t.askUser(text, 'Yes')).asked, scope }, { host: 'mac' });
    const r = Goal.resolve(t.root, 'pause', { warn: false });
    assert.deepEqual([r.value, r.from, r.held], ['paused', p, true], scope);
    assert.equal(r.ignored, `confirmation ${input} refused: it is scoped to ${scope}, not pause = off`, scope);
    assert.equal(pauseLine(t), `pause: held: paused (${r.ignored})`, scope);
  }
});

test('portable-confirmations-03 c4: a record that names delivery.confirmation/0 itself is refused, never read as a capture from before the contract', () => {
  // the reviewer's probe: a /0-shaped record that claims its contract, handed to the writer, would pass as stored
  const t = project();
  const p = ownerSet(t, 'pause', 'paused');
  const forged = { contract: 'delivery.confirmation/0', via: 'AskUserQuestion', question: Goal.questionText('pause', 'off'), options: ['Yes', 'No'], multiSelect: false, event_id: 'forged:1' };
  assert.equal(C.majorOf(forged), null);
  assert.deepEqual(C.check(t.root, { asked: forged }), { verdict: 'refused', reason: 'its contract "delivery.confirmation/0" is never written: /0 is only the reading of a capture with no contract key' });
  assert.throws(() => handed(t, 'pause', 'off', { ...forged, answer: 'Yes' }), /delivery\.confirmation\/1 or later record/);
  assert.equal(log.listInputs(t.root, { source: 'human' }).some((i) => i.asked && i.asked.event_id === 'forged:1'), false);
  // were one stored anyway (the writer's check bypassed), it is refused on read and the pause holds
  const { q } = t.ask('pause', 'off');
  const majorOf = C.majorOf;
  C.majorOf = (a) => (a && a.contract === 'delivery.confirmation/0' ? 1 : majorOf(a));
  try { log.recordInputs({ projectRoot: t.root, host: 'mac', inputs: [{ text: 'Yes', asked: forged, timestamp: new Date(Date.now() + 120e3).toISOString(), session_id: SID }] }); } finally { C.majorOf = majorOf; }
  const id = log.listInputs(t.root, { source: 'human' }).find((i) => i.asked && i.asked.event_id === 'forged:1').id;
  const dec = t.decide(id, 'Yes', 'goal:pause=off', [q]);
  assert.equal(Goal.commitOnce(t.root, 'pause', { value: 'off', record: dec, window_hours: 24, ...Goal.bindingOf(t.root, dec), by: 'chief-of-staff', at: new Date().toISOString() }).ok, true);
  const r = Goal.resolve(t.root, 'pause', { warn: false });
  assert.deepEqual([r.value, r.from, r.held], ['paused', p, true]);
  assert.equal(r.ignored, `confirmation ${id} refused: its contract "delivery.confirmation/0" is never written: /0 is only the reading of a capture with no contract key`);
  assert.equal(pauseLine(t), `pause: held: paused (${r.ignored})`);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  // the other direction: a capture from before the contract (no contract key) still reads as /0
  assert.equal(C.majorOf({ via: 'AskUserQuestion', question: 'x', options: ['Yes', 'No'], multiSelect: false }), 0);
  assert.equal(C.majorOf({ ...forged, contract: 'delivery.confirmation/1' }), 1);
  // a major with a leading zero is no contract at all
  assert.deepEqual(C.check(t.root, { asked: { ...forged, contract: 'delivery.confirmation/01' } }), { verdict: 'refused', reason: 'its contract "delivery.confirmation/01" is malformed' });
});

// ---- the new work switch (team-runtime-49) ----
const bug = (id, metadata, over = {}) => ({ id, title: `Fix ${id}`, labels: ['bug'], ...over, metadata: { area: 'collection', ...metadata } });
const { harness } = require('./testing/role-harness.js');
const { makeProject, storyBead, memBd } = require('./testing/gate-fixture.js');
const { ownerSets, goalProject } = require('./testing/goal-fixture.js');
const { reasonProblems } = require('./lib/short-reason.js');
const WD = require('./lib/watchdog.js');
const I = require('./lib/idle.js');
const B1 = 'dev@pc/builder-1';
const AGO = () => new Date(Date.now() - 3600e3).toISOString();
const story = (id, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
const shippedStory = (id) => story(id, { status: 'closed', started_at: AGO(), labels: ['story', 'state-merged', 'state-deployed'], metadata: { merged_pr: '1', merged_sha: 'd4', deployed_sha: 'd4' } });
const ASSUMED = '# Assumption register\n\n| Id | Statement | Kind | Criteria | Status | Evidence | Decision owner |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n| A-8 | The host passes a dropped file as a link | external-host | vault-0n9-3#1 | assumed |  | DM |\n';

// a project with a role session's gate (testing/role-harness.js) and the owner's records in it
function switchable(beads, { assumption = false } = {}) {
  const root = makeProject();
  if (assumption) fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'assumptions.md'), ASSUMED);
  const h = harness({ root, beads });
  const t = goalProject({ root });
  const to = (value) => { const r = ownerSets(t, 'new_work', value); assert.equal(r.ok, true, r.error); return r.entry; };
  const claim = (id, inst = 'builder-1') => h.bash(inst, `bd update ${id} --claim`, { run: false }).deny;
  // a record of the owner's that names an item, on words of their own
  const names = (id, words) => R.recordDecision({ projectRoot: root, cite: t.say(words), quote: words, statement: 'start this one', scope: { beads: [id], labels: [], initiatives: [] }, by: GOAL_COS }).id;
  return { root, h, t, to, claim, names };
}
const GOAL_COS = require('./testing/goal-fixture.js').COS;
const refused = (deny, id) => {
  assert.match(String(deny), new RegExp(`^role gate: claim of ${id} refused: the owner switched new work off on [^ ]+ \\(dec-chief-of-staff-\\d+\\), and ${id} has not started\\.\\n`), id);
  const said = deny.replace(/^role gate: /, '');
  assert.deepEqual(reasonProblems(said), [], said);
  assert.equal(said.split('\n').length, 2, said);
};

test('new work off: starts nothing and finishes what runs', () => {
  const w = switchable({
    'ex-new': story('ex-new'), 'ex-kid-of-new': { id: 'ex-kid-of-new', parent: 'ex-new', labels: [] },
    'ex-docs': { id: 'ex-docs', labels: ['docs'] }, 'ex-spike': { id: 'ex-spike', labels: ['spike'] },
    'ex-run': story('ex-run', { status: 'in_progress', assignee: B1, started_at: AGO() }), 'ex-kid': { id: 'ex-kid', parent: 'ex-run', labels: [] },
    'ex-released': story('ex-released', { started_at: AGO(), notes: 'released: its role died' }),
    'ex-shipped': shippedStory('ex-shipped'), 'ex-check': { id: 'ex-check', parent: 'ex-shipped', labels: ['reality-check'], metadata: { reality_check_for: 'ex-shipped' } },
    'ex-check-new': { id: 'ex-check-new', parent: 'ex-new', labels: ['reality-check'], metadata: { reality_check_for: 'ex-new' } },
    'ex-check-apart': { id: 'ex-check-apart', labels: ['reality-check'], metadata: { reality_check_for: 'ex-shipped' } },
    'ex-found': bug('ex-found', {}, { parent: 'ex-shipped', labels: ['bug'] }),
  });
  assert.equal(w.claim('ex-new'), null, 'a product without a goal sheet is on');
  w.to('off');
  for (const id of ['ex-new', 'ex-kid-of-new', 'ex-docs', 'ex-spike', 'ex-check-new']) refused(w.claim(id), id);
  assert.match(w.claim('ex-new'), /ex-new waits for the owner to name it \(--scope bead:ex-new\) or switch new work on\.$/);
  assert.match(String(w.h.bash('delivery-lead', `bd update ex-new --assignee ${B1}`, { run: false }).deny), /has not started/, 'no assignment either');
  assert.equal(w.h.offered('ex-new'), false);
  for (const id of ['ex-run', 'ex-kid', 'ex-released', 'ex-found']) assert.equal(w.claim(id, id === 'ex-run' ? 'builder-1' : 'builder-2'), null, id);
  for (const id of ['ex-check', 'ex-check-apart']) assert.equal(w.claim(id, 'reality-checker'), null, `the check made after a deploy goes on: ${id}`);
  w.to('on');
  assert.equal(w.claim('ex-new'), null);
  assert.equal(ownerSets(w.t, 'pause', 'paused').ok, true);
  assert.match(w.claim('ex-new'), /the owner's pause is in force/, 'the pause stands above the switch');
});

test('new work off: urgent repairs and the item the owner names go on', () => {
  const w = switchable({
    'ex-ship': shippedStory('ex-ship'),
    'ex-fix': bug('ex-fix', { fixes: 'ex-ship' }), 'ex-p0': bug('ex-p0', {}, { priority: 0 }), 'ex-p1': bug('ex-p1', {}, { priority: 1 }),
    'ex-p0-task': { id: 'ex-p0-task', priority: 0, labels: [] }, 'ex-sec': { id: 'ex-sec', labels: ['security'], metadata: { area: 'collection' } },
    'ex-named': story('ex-named'), 'ex-early': story('ex-early'), 'ex-next': story('ex-next'),
    'ex-vault-0n9-3': storyBead({ status: 'in_progress', started_at: AGO(), metadata: { story: 'vault-0n9-3' } }),
    'ex-vault-spike-a-8': { id: 'ex-vault-spike-a-8', labels: ['spike'], metadata: { assumption: 'A-8' } },
  }, { assumption: true });
  w.names('ex-early', 'start ex-early too');
  w.to('off');
  for (const id of ['ex-fix', 'ex-p0', 'ex-sec', 'ex-vault-spike-a-8']) assert.equal(w.claim(id), null, id);
  for (const id of ['ex-p1', 'ex-p0-task', 'ex-named', 'ex-early']) refused(w.claim(id), id);
  w.names('ex-named', 'start ex-named now');
  assert.equal(w.claim('ex-named'), null);
  for (const id of ['ex-early', 'ex-next']) refused(w.claim(id), id);
  w.names('ex-next', 'do not start ex-next');
  refused(w.claim('ex-next'), 'ex-next');
});

test('new work off: the check a held change keeps on the item goes on, linked in the register or not', () => {
  const held = (over) => story('ex-held', { ...over, metadata: { roadmap_ref: 'vault/roadmap.md@abc1234 phase 1', before_check: { record: 'dec-x', waits: ['A-8'], check_on: 'the host' } } });
  const spike = { id: 'ex-vault-spike-a-8', labels: ['spike'], metadata: { assumption: 'A-8' } };
  const w = switchable({ 'ex-held': held({ status: 'in_progress', assignee: B1, started_at: AGO() }), 'ex-vault-spike-a-8': spike }, { assumption: false });
  fs.writeFileSync(path.join(w.root, '.delivery', 'initiatives', 'vault', 'assumptions.md'), ASSUMED.replace('vault-0n9-3#1', 'vault-other#1'));
  w.to('off');
  assert.equal(w.claim('ex-vault-spike-a-8'), null);
  w.h.setBead('ex-held', (b) => { b.status = 'open'; b.assignee = ''; delete b.started_at; });
  refused(w.claim('ex-vault-spike-a-8'), 'ex-vault-spike-a-8');
});

test('new work off: the spike a held change waits for is held while nothing under way waits', () => {
  const w = switchable({ 'ex-vault-0n9-3': storyBead({ status: 'open', assignee: '', metadata: { story: 'vault-0n9-3' } }), 'ex-vault-spike-a-8': { id: 'ex-vault-spike-a-8', labels: ['spike'], metadata: { assumption: 'A-8' } } }, { assumption: true });
  w.to('off');
  refused(w.claim('ex-vault-spike-a-8'), 'ex-vault-spike-a-8');
});

test('new work off: a tracker too slow for the hold admits no claim, and the refusal names the switch', () => {
  const w = switchable({ 'ex-new': story('ex-new') });
  const beads = {
    'ex-new': story('ex-new'), 'ex-run': story('ex-run', { started_at: AGO(), notes: 'released: its role died' }),
    'ex-p0': bug('ex-p0', {}, { priority: 0 }), 'ex-named': story('ex-named'),
  };
  w.names('ex-named', 'an earlier word on ex-named');
  const slow = () => { throw Object.assign(new Error('spawnSync bd ETIMEDOUT'), { code: 'ETIMEDOUT' }); };
  const show = (id) => beads[id] || null;
  const team = JSON.parse(fs.readFileSync(path.join(w.root, '.delivery', 'team', 'team.json'), 'utf8'));
  const ask = (id, { roleId = 'builder', bd = { show, list: slow } } = {}) => {
    const notes = [];
    const deny = require('./lib/claim-gate.js').claimProblem([{ kind: 'claim', ids: [id], to: null }], { root: w.root, team, instance: 'builder-2', roleId }, { bd, notes, sessions: [], ghRuns: () => ({ unavailable: 'no gh' }) });
    return { deny, notes };
  };
  assert.equal(ask('ex-new').deny, null, 'with new work on, a slow tracker stops no claim');
  assert.equal(ask('ex-new', { bd: { show: slow, list: slow } }).deny, null, 'nor one whose item does not read');
  w.to('off');
  const said = (deny, why) => {
    assert.match(String(deny), why);
    assert.deepEqual(reasonProblems(deny), [], deny);
    assert.equal(deny.split('\n').length, 2, deny);
  };
  for (const id of ['ex-new', 'ex-named']) said(ask(id).deny, new RegExp(`^claim of ${id} refused: the owner switched new work off on [^ ]+ \\(dec-chief-of-staff-\\d+\\), and whether ${id} may start was not read \\(the tracker did not answer in time\\)\\.\\n`));
  said(ask('ex-new', { roleId: 'delivery-lead' }).deny, /switch new work on: [^\n]*goal\.js[^\n]* show`\.$/);
  said(ask('ex-new', { bd: { show: slow, list: slow } }).deny, /new work off[^\n]*was not read/);
  said(ask('ex-new', { bd: { show, list: () => { throw new Error('bd is down'); } } }).deny, /\(bd is down\)/);
  for (const id of ['ex-run', 'ex-p0']) {
    const r = ask(id);
    assert.equal(r.deny, null, `what the item alone shows as going on still does: ${id}`);
    assert.equal(r.notes.length, 1, 'and it is said what was not checked');
  }
  w.names('ex-named', 'start ex-named now');
  assert.equal(ask('ex-named').deny, null, 'the owner\'s word is read from the records');
});

// a product `home`'s Chief of Staff serves: its own is retired
function served(home) {
  const t = goalProject();
  const f = path.join(t.root, '.delivery', 'team', 'team.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.roles = j.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, served_by: home.root } : r));
  fs.writeFileSync(f, JSON.stringify(j));
  return t;
}
const show = (t) => goal.main(['show'], { who: who(t.root, null), bd: { show: () => null } }).out;
const offLine = (t) => show(t).split('\n').find((l) => l.startsWith('new_work:'));

test('new work off: only the owner\'s word, and doubt keeps it off', () => {
  const t = goalProject();
  assert.equal(offLine(t), 'new_work: on (default)');
  // the question names the product and what goes on
  const asked = [];
  goal.main(['ask', 'new_work', 'off'], { who: who(t.root, 'chief-of-staff'), recordQuestion: (a) => { asked.push(a.text); return 'q'; } });
  assert.deepEqual(asked, ['Stop starting new work for x? What is under way is still finished, checked and released, and linked fixes, urgent (P0) bugs and security items still start.']);
  const off = ownerSets(t, 'new_work', 'off');
  assert.equal(off.ok, true, off.error);
  assert.match(offLine(t), /^new_work: off: the owner switched new work off on [0-9T:.Z-]+ \(dec-chief-of-staff-\d+\); what is under way is finished$/);
  // a peer's message, a typed yes and a question about another product change nothing
  const no = (record, why) => { const r = set(t.root, 'new_work', 'on', record); assert.equal(r.ok, false, why); assert.equal(Goal.newWork(t.root).off, true, why); };
  const peer = peerInput(t.root, 'start new work again');
  assert.throws(() => t.decide(peer, 'start new work again', 'goal:new_work=on'), /./);
  no(t.decide(t.say('yes, start it again'), 'yes, start it again', 'goal:new_work=on'), 'typed yes');
  const other = t.ask('new_work', 'on', { text: 'Start new work again for garden?' });
  no(t.decide(t.askUser(other.text, 'Yes'), 'Yes', 'goal:new_work=on', [other.q]), 'another product\'s question');
  assert.equal(set(t.root, 'new_work', 'on', off.entry.record, 'builder').notWriter, true);
  // a withdrawn record never turns it on, and a withdrawn off still holds
  const on = ownerSets(t, 'new_work', 'on');
  assert.equal(on.ok, true, on.error);
  assert.equal(Goal.newWork(t.root).off, false);
  R.revoke({ projectRoot: t.root, target: on.entry.record, cite: t.say('I take that back'), quote: 'I take that back', reason: 'no', by: GOAL_COS });
  assert.equal(Goal.newWork(t.root).off, true, 'the on was withdrawn');
  R.revoke({ projectRoot: t.root, target: off.entry.record, cite: t.say('and that one too'), quote: 'and that one too', reason: 'no', by: GOAL_COS });
  assert.equal(Goal.newWork(t.root).off, true);
  assert.match(offLine(t), /it holds, its record cannot be checked now: /);
  // an older yes does not lift a newer off
  const late = goalProject();
  const early = late.confirmAsk('new_work', 'on');
  assert.equal(ownerSets(late, 'new_work', 'off').ok, true);
  assert.match(set(late.root, 'new_work', 'on', early).error, /after the Yes in .* the newer word holds/);
  // a sheet that cannot be read is off
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), 'not json');
  assert.equal(Goal.newWork(t.root).off, true);
  assert.match(offLine(t), /^new_work: off: new work is off: the goal sheet cannot be read/);
});

test('new work off: a served product is stopped and started by the same words and result', () => {
  const home = goalProject();
  const p = served(home);
  const deps = { gitShow: (root) => fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8') };
  const at = (argv) => goal.main(argv, { who: { root: home.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, stopDeps: deps, recordQuestion: ({ text }) => home.ask('new_work', argv[2], { text }).q });
  for (const value of ['off', 'on']) {
    const P = ['--project', p.root];
    const r = at(['ask', 'new_work', value, ...P]);
    assert.equal(r.code, 0, r.out);
    const text = JSON.parse(r.out.split('\n')[1]).questions[0].question;
    assert.match(text, new RegExp(`${value === 'off' ? '^Stop starting new work' : '^Start new work again'} for ${path.basename(p.root)} \\(`));
    const q = /Question (\S+):/.exec(r.out)[1];
    const id = home.decide(home.askUser(text, 'Yes'), 'Yes', `goal:new_work=${value}`, [q]);
    const s = at(['set', 'new_work', value, '--record', id, ...P]);
    assert.equal(s.code, 0, s.out);
    assert.equal(Goal.newWork(p.root).off, value === 'off', value);
    assert.equal(Goal.newWork(home.root).off, false, 'the serving project keeps its own');
  }
});

test('new work off: nobody is asked to start, and it is shown', async () => {
  const t = goalProject();
  assert.equal(ownerSets(t, 'new_work', 'off').ok, true);
  const old = new Date(Date.now() - 5 * 3600e3).toISOString();
  const item = (id, over = {}) => ({ id, title: id, status: 'open', priority: 0, labels: [], assignee: '', metadata: {}, created_at: old, updated_at: old, ...over });
  const beads = [item('x-task'), item('x-bug', { labels: ['bug'] })];
  const bd = { ...memBd(beads), ready: () => beads };
  // idle: only the urgent bug is work to start
  assert.deepEqual(I.readIdle(t.root, { bd }).ready, ['x-bug']);
  assert.equal(I.readIdle(t.root, { bd: { ...bd, list: () => [beads[0]], ready: () => [beads[0]] } }).why, 'new-work-off');
  // the reminder for urgent items: the bug, never the task
  const team = JSON.parse(fs.readFileSync(path.join(t.root, '.delivery', 'team', 'team.json'), 'utf8'));
  const p0 = WD.read(t.root, { bd, team, installed: true }).stalls.filter((s) => s.kind === 'p0').map((s) => s.bead);
  assert.deepEqual(p0, ['x-bug']);
  // the idle wake of the automatic job: none for held work
  const idleBeads = [item('x-task', { priority: 2 })];
  const idleBd = { ...memBd(idleBeads), ready: () => idleBeads };
  assert.deepEqual(WD.read(t.root, { bd: idleBd, team, installed: true }).stalls.filter((s) => s.kind === 'idle'), []);
  // the plan says why nothing new is offered, and a sprint is planned but not declared
  const project = makeProject();
  const s = goalProject({ root: project });
  assert.equal(ownerSets(s, 'new_work', 'off').ok, true);
  fs.writeFileSync(path.join(project, '.delivery', 'initiatives', 'vault', 'assumptions.md'), ASSUMED);
  const plan = memBd([storyBead({ status: 'open', assignee: '', metadata: { story: 'vault-0n9-3' } }), { id: 'ex-spike', title: 'how long', status: 'open', labels: ['spike'], metadata: {} }]);
  plan.ready = () => plan.list();
  const spec = { who: { root: project, roleId: 'delivery-lead', instance: 'delivery-lead', team: JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')) }, bd: plan };
  const selected = await require('./plan.js').main(['select'], { ...spec, budget: { set: false } });
  assert.match(selected.out, /New work is off: the owner switched new work off on .*\nNot now:\n- ex-vault-0n9-3: .*has not started \(R-42\)/s);
  const sprint = await require('./ready.js').main(['--sprint', 'ex-vault-0n9-3'], spec);
  assert.match(sprint.out, /Not declared: the owner switched new work off on [^\n]*The sprint is planned; declare it once new work is on\./);
  assert.equal(plan.show('ex-vault-0n9-3').metadata.declared_at, undefined);
  const DP = require('./lib/daily-plan.js');
  const facts = DP.facts(project, { bd: plan, team: spec.who.team, gh: () => ({ unavailable: 'no' }), ci: { red: false }, pending: () => ({ open_questions: [], problems: [] }) });
  assert.deepEqual(facts.next, []);
  const asked = (f) => DP.items(f).filter((i) => ['spike', 'probe'].includes(i.fn)).map((i) => i.key);
  assert.deepEqual(asked(facts), [], 'no spike and no probe is asked for while nothing under way waits');
  assert.equal(asked({ ...facts, switched: new Set() }).length, 2);
  assert.match(DP.items(facts).find((i) => i.kind === 'new-work').action, /^start nothing new \(the owner switched new work off on /);
  // goal.js show, and the sheet read beside it
  const out = goal.main(['show'], { who: who(t.root, null), bd: { show: () => null } }).out;
  const sheet = JSON.parse(fs.readFileSync(path.join(t.root, '.delivery', 'goal.json'), 'utf8')).fields.new_work;
  assert.ok(out.includes(`new_work: off: the owner switched new work off on ${sheet.at} (${sheet.record}); what is under way is finished`), out);
});
