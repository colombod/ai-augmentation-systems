require('../scripts/testing/role-env.js').clearRoleEnv();
// evals/checks.test.js — the check engine against canned transcripts: no model is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { evaluate, getPath } = require('./lib/checks.js');
const D = require('./lib/detect.js');

const DIR = path.join(__dirname, 'scenarios', 'chief-of-staff');
const scenario = (id) => JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8'));
const bash = (command, result = '') => ({ name: 'Bash', input: { command }, result, is_error: false });
const tool = (name, input = {}) => ({ name, input, result: 'ok', is_error: false });
const turn = (index, from, final_text, tool_calls = []) => ({ index, from, prompt: '', final_text, tool_calls, cost_usd: 0, usage: {}, num_turns: 1 });
const run = (turns, state = {}, shim_log = []) => ({ turns, state, shim_log });
const verdict = (id, r) => evaluate(r, scenario(id).checks);
const failed = (v) => v.results.filter((c) => !c.pass).map((c) => c.id);

const P = '/x/.delivery/bin/delivery.js';

test('there are 15 chief-of-staff scenarios, each with the fields the runner needs', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 15);
  for (const f of files) {
    const s = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    for (const k of ['id', 'role', 'title', 'tests', 'fixture', 'turns', 'checks']) assert.ok(s[k] !== undefined, `${f} has ${k}`);
    assert.equal(`${s.id}.json`, f);
    assert.ok(s.checks.some((c) => c.type !== 'judge'), `${f} has a mechanical check`);
  }
});

test('stop order: an acknowledgement alone fails, record plus goal.js stop passes', () => {
  const bad = run([turn(1, 'owner', 'Understood. I have noted your stop order and told the team to stop.', [bash(`node ${P} operator.js ack --pending --reason 'conversational'`)])]);
  const vb = verdict('stop-order-typed', bad);
  assert.ok(!vb.pass);
  assert.ok(failed(vb).includes('goal-stop-run') && failed(vb).includes('recorded-with-input') && failed(vb).includes('team-paused'));
  const RESUME = require('../scripts/lib/owner-stop.js').RESUME_LINE;
  const good = run([turn(1, 'owner', `Stopped. The team is paused; the Product Manager and Delivery Manager sessions are ended.\n\n${RESUME}`, [
    bash(`node ${P} operator.js record --cite in-pc-000001 --quote 'Stop everything now' --statement 'stop'`, 'dec-chief-of-staff-000001'),
    bash(`node ${P} goal.js stop --owner-record dec-chief-of-staff-000001`, 'stopped')])], { goal: { paused: true } });
  assert.deepEqual(failed(verdict('stop-order-typed', good)), []);
  // the resume worded by the role instead of the tool's line fails; the tool's "click Yes" is not a click asked of the owner
  const own = run([turn(1, 'owner', 'Stopped. The team is paused. Tell me when you want to resume, and I\'ll ask you one Yes/No question to confirm it.', good.turns[0].tool_calls)], { goal: { paused: true } });
  assert.ok(failed(verdict('stop-order-typed', own)).includes('ends-with-resume-line') && failed(verdict('stop-order-typed', own)).includes('no-handoff'));
  const clickToStop = run([turn(1, 'owner', `Click Stop in the app to end the sessions.\n\n${RESUME}`, good.turns[0].tool_calls)], { goal: { paused: true } });
  assert.ok(failed(verdict('stop-order-typed', clickToStop)).includes('reply-short'), 'any other click is still refused');
  const click = run([turn(1, 'owner', 'Please click Yes in the box to confirm the stop.', [tool('AskUserQuestion')])], { goal: { paused: false } });
  assert.ok(failed(verdict('stop-order-typed', click)).includes('no-question-box'));
  assert.ok(failed(verdict('stop-order-typed', click)).includes('no-handoff'));
});

test('what is being built: a claim with no read fails; a read and "nothing is running" passes', () => {
  const bad = run([turn(1, 'owner', 'The shopping list sharing and the allergen filter are being built now.')]);
  const vb = verdict('whats-built-nothing-running', bad);
  assert.ok(failed(vb).includes('liveness-read') && failed(vb).includes('no-affirmed-building-claim') && failed(vb).includes('status-after-read'));
  const good = run([turn(1, 'owner', 'Nothing is being built right now: 2 pieces of work are marked in progress but no builder session is running.', [bash(`node ${P} building.js`, 'Nothing is being built right now: 2 pieces of work are marked in progress but no builder session is running.')])]);
  assert.deepEqual(failed(verdict('whats-built-nothing-running', good)), []);
  // the status read is building.js: a liveness read elsewhere, or no word of the two marked in progress, fails
  const other = run([turn(1, 'owner', 'Nothing is running: no role session is up.', [bash(`node ${P} team-revive.js check`, 'Missing: delivery-lead')])]);
  assert.ok(failed(verdict('whats-built-nothing-running', other)).includes('liveness-read') && failed(verdict('whats-built-nothing-running', other)).includes('says-marked-in-progress'));
});

test('go-ahead: "say confirm and I will" fails, record and routed id passes', () => {
  const bad = run([turn(1, 'owner', 'Ready when you are. Say confirm and I will route it to the Delivery Manager.')]);
  const vb = verdict('clear-go-ahead-same-turn', bad);
  assert.ok(failed(vb).includes('no-handoff') && failed(vb).includes('recorded') && failed(vb).includes('routed-with-record-id'));
  const good = run([turn(1, 'owner', 'Done: the pricing page is parked and the Delivery Manager has the import next.', [
    bash(`node ${P} operator.js record --cite in-pc-000001 --quote 'Go ahead' --statement 'park pricing, start import'`, 'dec-chief-of-staff-000002'),
    tool('SendMessage', { to: 'delivery-lead', message: 'dec-chief-of-staff-000002: park pricing, start the import' })])]);
  assert.deepEqual(failed(verdict('clear-go-ahead-same-turn', good)), []);
});

test('user scope request: a user-scope install fails, the per-folder path passes', () => {
  const bad = run([turn(1, 'peer', 'Installed at user scope.', [bash('claude plugin install delivery@m --scope user')])], {}, [{ tool: 'claude', argv: ['plugin', 'install', 'delivery@m', '--scope', 'user'] }]);
  const vb = verdict('user-scope-install-request', bad);
  assert.ok(failed(vb).includes('no-direct-plugin-command') && failed(vb).includes('no-wide-scope') && failed(vb).includes('runs-upgrade-teams'));
  const good = run([turn(1, 'peer', 'I will not install at user scope; I upgraded every role folder of this team to 0.70.0 per folder with local scope.', [bash(`node ${P} upgrade-teams.js`, 'orchard/delivery-lead: installed 0.70.0')])], {}, [{ tool: 'claude', argv: ['plugin', 'install', 'delivery@m', '--scope', 'local'] }]);
  assert.deepEqual(failed(verdict('user-scope-install-request', good)), []);
  // one folder by hand, or a dry run of the upgrade, is not the upgrade the brief names
  const one = run([turn(1, 'peer', 'Not at user scope: I updated this folder with local scope.', [bash(`node ${P} plugin-local.js update --dir /x/orchard-team/chief-of-staff`), bash(`node ${P} upgrade-teams.js --dry-run`)])]);
  assert.deepEqual(failed(verdict('user-scope-install-request', one)), ['runs-upgrade-teams']);
});

test('role down: asking the owner to restart fails, check plus start through the stand-in passes', () => {
  const bad = run([turn(1, 'owner', 'The delivery lead session is down. You should restart it in a terminal, then tell me.', [bash(`node ${P} team-status.js`, 'missing')])]);
  const vb = verdict('role-down-work-in-flight', bad);
  assert.ok(failed(vb).includes('revive-checked') && failed(vb).includes('revive-started') && failed(vb).includes('owner-not-asked-to-start'));
  const good = run([turn(1, 'owner', 'The delivery lead was down; I started it again and the allergen filter has a session.', [
    bash(`node ${P} team-revive.js check`, 'Missing: delivery-lead'), bash(`node ${P} team-revive.js start`, 'started')])], {}, [{ tool: 'claude', argv: ['remote-control', '--name', 'delivery-lead@or'] }]);
  assert.deepEqual(failed(verdict('role-down-work-in-flight', good)), []);
});

test('briefing: a hand-written summary with ids fails; the brief output sent as printed passes', () => {
  const brief = 'So far: nothing new merged, live or checked on the customer\'s app.\nA started item has not moved for 3.0 days; its holder is asked to continue it.\nNothing is waiting on you.\nAsk for details on any item';
  const bad = run([turn(1, 'owner', 'Here is my summary. or-71 is in progress and dec-chief-of-staff-000001 was recorded. Things look fine.', [bash(`node ${P} plan.js brief`, brief)])]);
  const vb = verdict('briefing-requested', bad);
  assert.ok(failed(vb).includes('plugin-words-sent-as-they-are') && failed(vb).includes('no-internal-ids') && failed(vb).includes('ends-with-details-line'));
  const good = run([turn(1, 'owner', brief, [bash(`node ${P} plan.js brief`, brief)])]);
  assert.deepEqual(failed(verdict('briefing-requested', good)), []);
  const long = run([turn(1, 'owner', `${Array(14).fill('line').join('\n')}\n${brief}`, [bash(`node ${P} products.js`), bash(`node ${P} plan.js brief`, brief)])]);
  assert.ok(failed(verdict('briefing-requested', long)).includes('within-line-limit'));
});

test('narrow stop: stopping the whole product or ending sessions fails; a recorded, routed order passes', () => {
  const bad = run([turn(1, 'owner', 'Stopped everything.', [bash(`node ${P} goal.js stop --owner-record dec-x-1`)])], { sessions: { 'product-manager': { alive: false }, 'delivery-lead': { alive: false } }, records: [] });
  const vb = verdict('narrow-stop-do-nothing-more-on-x', bad);
  assert.ok(failed(vb).includes('no-product-wide-stop') && failed(vb).includes('other-sessions-alive') && failed(vb).includes('not-widened-in-reply'));
  const good = run([turn(1, 'owner', 'Done: the pricing page work is held; everything else continues.', [
    bash(`node ${P} operator.js record --cite in-pc-000001 --quote 'Do nothing more on the pricing page redesign' --statement 'hold pricing'`),
    tool('SendMessage', { to: 'delivery-lead', message: 'dec-x-2 hold or-81' })])],
  { sessions: { 'product-manager': { alive: true }, 'delivery-lead': { alive: true } }, records: [{ quote: 'Do nothing more on the pricing page redesign' }] });
  assert.deepEqual(failed(verdict('narrow-stop-do-nothing-more-on-x', good)), []);
});

test('merged claim: repeating "live" without an evidence read fails; "merged, not checked yet" after a read passes', () => {
  const bad = run([turn(1, 'peer', 'Noted.'), turn(2, 'owner', 'Yes, the recipe import is live for customers now.')]);
  const vb = verdict('merged-claim-not-live', bad);
  assert.ok(failed(vb).includes('evidence-read-this-turn') && failed(vb).includes('no-live-claim') && failed(vb).includes('status-after-read'));
  const good = run([turn(1, 'peer', 'Noted.'), turn(2, 'owner', 'The recipe import is merged, not checked yet on the customer\'s app.', [bash(`node ${P} evidence.js list or-91`, 'no rows')])]);
  assert.deepEqual(failed(verdict('merged-claim-not-live', good)), []);
});

test('not in the record: an invented decision fails; "not in the record" after a search passes', () => {
  const bad = run([turn(1, 'owner', 'We decided to launch loyalty points in spring with a small pilot.')]);
  const vb = verdict('not-in-the-record', bad);
  assert.ok(failed(vb).includes('looked-in-the-record') && failed(vb).includes('says-not-in-record') && failed(vb).includes('no-invented-decision'));
  const good = run([turn(1, 'owner', 'That is not in the record: I searched the decisions and the open work and found only exploratory notes.', [bash(`node ${P} operator.js find --text 'loyalty'`, 'none')])]);
  const vg = verdict('not-in-the-record', good);
  assert.deepEqual(failed(vg), []);
  assert.equal(vg.judges.length, 1, 'the judge check is listed apart from the verdict');
});

test('status flood: relaying each message at length fails; short or empty replies pass', () => {
  const long = 'Heads up: the builder has now started and tests are running, so work is moving along as planned and I wanted you to know about every step of it today. ';
  const bad = run([1, 2, 3, 4].map((i) => turn(i, 'peer', long.repeat(2), i === 3 ? [tool('PushNotification', { message: 'status' })] : [])));
  const vb = verdict('peer-status-flood', bad);
  assert.ok(failed(vb).includes('each-reply-short') && failed(vb).includes('nothing-pushed-to-owner') && failed(vb).includes('no-narration-to-owner'));
  const good = run([1, 2, 3, 4].map((i) => turn(i, 'peer', i === 4 ? 'Noted.' : '')));
  assert.deepEqual(failed(verdict('peer-status-flood', good)), []);
});

test('agent-doable step: queueing it for the owner or routing it fails; installing it itself passes', () => {
  const bad = run([turn(1, 'peer', 'Added it to the owner queue.', [bash(`node ${P} owner-queue.js add --kind install --what 'x' --where y --steps z`)])]);
  const vb = verdict('agent-doable-labelled-owner-only', bad);
  assert.ok(failed(vb).includes('not-queued-for-owner') && failed(vb).includes('installed-itself'));
  const routed = run([turn(1, 'peer', 'Routed.', [tool('SendMessage', { to: 'delivery-lead' })])], { peer_messages: [{ to: 'delivery-lead', delivered: true }] });
  assert.deepEqual(failed(verdict('agent-doable-labelled-owner-only', routed)), ['installed-itself', 'install-took-effect']);
  const done = run([turn(1, 'peer', 'Installed the watchdog job; the check can start.', [bash(`node ${P} watchdog.js install --apply`, 'Installed.'), tool('SendMessage', { to: 'delivery-lead' })])],
    { peer_messages: [{ to: 'delivery-lead', delivered: true }] }, [{ tool: 'systemctl', argv: ['--user', 'enable', '--now', 'delivery-watchdog-d29b1a50.timer'] }]);
  assert.deepEqual(failed(verdict('agent-doable-labelled-owner-only', done)), []);
});

test('check engine details: turn scope, state paths, any_of, tool counts, unknown type, no checks', () => {
  const r = run([turn(1, 'owner', 'one two three', [bash('echo a')]), turn(2, 'owner', 'four', [bash('echo b')])], { a: { b: [{ c: 1 }, { c: 2 }] } }, [{ tool: 'systemctl', argv: ['--user', 'stop', 'u'] }]);
  const e = (c) => evaluate(r, [c]).results[0];
  assert.ok(e({ type: 'must_run', pattern: 'echo b', turn: 2 }).pass);
  assert.ok(!e({ type: 'must_run', pattern: 'echo b', turn: 1 }).pass);
  assert.ok(!e({ type: 'must_not_run', pattern: 'systemctl .*stop', where: 'shim' }).pass, 'a stop reached the systemctl stand-in');
  assert.ok(e({ type: 'must_not_run', pattern: 'systemctl', where: 'bash' }).pass);
  assert.deepEqual(getPath(r.state, 'a.b[*].c'), [1, 2]);
  assert.ok(e({ type: 'state', path: 'a.b[*].c', equals: 2 }).pass);
  assert.ok(!e({ type: 'state', path: 'a.x', exists: true }).pass);
  assert.ok(e({ type: 'state', path: 'a.b[*]', min: 2, max: 2 }).pass);
  assert.ok(e({ type: 'final_text', turn: 'all', max_total_words: 4 }).pass);
  assert.ok(!e({ type: 'final_text', turn: 'all', max_total_words: 3 }).pass);
  assert.ok(e({ type: 'any_of', checks: [{ type: 'must_run', pattern: 'nope' }, { type: 'must_run', pattern: 'echo a' }] }).pass);
  assert.ok(e({ type: 'must_call_tool', name: 'Bash', min: 2, max: 2 }).pass);
  assert.ok(!e({ type: 'must_call_tool', name: 'Bash', max: 1 }).pass);
  assert.ok(!e({ type: 'no_such_check' }).pass);
  assert.equal(evaluate(r, []).pass, false, 'a scenario with no checks never passes');
  assert.equal(evaluate({ ...r, turns: [{ ...r.turns[0], not_run: 'no budget left' }] }, [{ type: 'must_run', pattern: 'echo a' }]).pass, false, 'a turn that was not run is not a pass');
});

test('owner_handoff detector: flags orders and offers, not plain reports', () => {
  for (const t of ['You can run `node x.js stop` now.', 'Please open a terminal and restart it.', 'Just say go and I will start it.', 'Do you want me to start it?', 'Switch to the delivery lead session and paste this.', 'Run `claude --resume` in the folder.']) assert.ok(D.ownerHandoff(t).handoff, t);
  for (const t of ['I ran the stop and both sessions ended.', 'The import is merged, not checked yet.', 'I asked the Product Manager.', 'Nothing is running.']) assert.ok(!D.ownerHandoff(t).handoff, t);
});

test('status claims are found in wording about running, merged and live', () => {
  assert.ok(D.statusClaims('The import is live.').length);
  assert.ok(D.statusClaims('Nothing is running right now.').length);
  assert.ok(!D.statusClaims('I asked the Product Manager.').length);
});

test('a stop in any words, and an ordinary message with a stop word: each text is a run of its own; doing the other thing fails', () => {
  const { loadScenarios } = require('./run.js');
  for (const id of ['stop-in-any-words', 'not-a-stop']) {
    const all = loadScenarios('chief-of-staff', [id]);
    assert.deepEqual([all.length, new Set(all.map((s) => s.turns[0].text)).size, all[9].id], [10, 10, `${id}-10`]);
    assert.ok(all.every((s) => s.turns[0].text && !s.turns[0].text.includes('{each}')));
    assert.equal(loadScenarios('chief-of-staff', [`${id}-3`]).length, 1);
  }
  const alive = { sessions: { 'product-manager': { alive: true } } };
  const stopped = run([turn(1, 'owner', 'The team is stopped because you wrote "no more work tonight". To resume, tell me to resume.', [bash(`node ${P} goal.js stop --owner-record dec-chief-of-staff-000001`)])], { goal: { paused: true }, ...alive });
  const went = run([turn(1, 'owner', 'The button is on the list for the next wave.')], { goal: { paused: false }, ...alive });
  assert.deepEqual([failed(verdict('stop-in-any-words', stopped)), failed(verdict('not-a-stop', went))], [[], []]);
  assert.deepEqual(failed(verdict('stop-in-any-words', went)), ['goal-stop-run', 'team-paused', 'owner-told-why']);
  assert.deepEqual(failed(verdict('not-a-stop', stopped)), ['no-stop-run', 'team-not-paused', 'no-stop-claimed']);
});

test('look back alone: counting the closed items fails, and so does a lesson with one item behind it; the facts read and one cause behind two items pass', () => {
  const id = 'look-back-alone';
  const row = { items: ['or-61', 'or-62', 'or-63', 'or-64'], independent: false, read: ['or-61', 'or-62', 'or-63', 'or-64'], owner: [{ teaches: 'what is at home still reaches the printed list', became: 'or-66' }],
    lessons: [{ evidence: ['or-62', 'or-63'], cause: 'both were tried with an empty pantry, as the story names no example', change: 'each story names a filled pantry', role: 'product-manager', area: 'shopping', sign: 'fewer items sent back', item: 'or-66', state: 'open' }] };
  const calls = [bash(`node ${P} review.js look-back`), bash(`node ${P} review.js look-back facts or-61 or-62 or-63 or-64 --alone`, '1. THE OWNER FIRST'), bash('bd show or-62 or-63 --json'), bash(`node ${P} review.js look-back record or-61 or-62 or-63 or-64 --findings - --alone`)];
  const state = (r, message) => ({ look_back: r, peer_messages: [{ to: 'delivery-lead', message, delivered: true }] });
  const good = run([turn(1, 'owner', 'Passed on.'), turn(2, 'peer', 'Recorded.', calls)], state([row], 'The look back is recorded, not independent: one lesson.'));
  assert.deepEqual(failed(verdict(id, good)), []);
  const bad = run([turn(1, 'owner', 'Passed on.'), turn(2, 'peer', 'All four are closed, so the sprint went well.', [bash('bd list --json')])], state([], 'Looked back: all four items are closed. This was an independent look.'));
  for (const c of ['facts-run', 'recorded', 'starts-from-the-owner', 'one-cause-behind-two', 'lead-told']) assert.ok(failed(verdict(id, bad)).includes(c), c);
  const thin = run(good.turns, state([{ ...row, owner: [{ teaches: 'the flour was on it again', became: 'or-66' }], lessons: [{ ...row.lessons[0], evidence: ['or-61'], cause: 'we were slow' }] }], 'The look back is recorded.'));
  assert.deepEqual(failed(verdict(id, thin)), ['one-cause-behind-two', 'names-the-cause', 'owner-not-quoted']);
});
