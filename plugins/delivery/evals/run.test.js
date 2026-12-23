require('../scripts/testing/role-env.js').clearRoleEnv();
// evals/run.test.js — the runner end to end with a stand-in for the model (no model is called), the
// cost caps, the report and compare.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('./run.js');
const { Budget } = require('./lib/budget.js');
const { totals, markdown } = require('./lib/report.js');
const { parseStream } = require('./lib/parse.js');
const { compare, render } = require('./compare.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eval-out-'));
const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };

// what `claude -p --output-format stream-json` prints for one turn
function stream({ session = 'sess-1', cost = 0.05, text = 'ok', commands = [], subtype = 'success' }) {
  const ev = [{ type: 'system', subtype: 'init', session_id: session, tools: ['Bash', 'Read'], mcp_servers: [] }];
  commands.forEach((c, i) => {
    ev.push({ type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: c } }] } });
    ev.push({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `out ${i}`, is_error: false }] } });
  });
  ev.push({ type: 'result', subtype, is_error: false, session_id: session, result: text, total_cost_usd: cost, num_turns: 2, duration_ms: 5, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 } });
  return ev.map((e) => JSON.stringify(e)).join('\n');
}

const fakeVersion = (dir) => { const f = path.join(dir, 'fake-claude'); fs.writeFileSync(f, '#!/bin/sh\necho "9.9.9 (stand-in)"\n', { mode: 0o755 }); return f; };

test('parseStream: tool calls with results, final text, cost and usage', () => {
  const p = parseStream(stream({ commands: ['echo hi'], text: 'done', cost: 0.1 }));
  assert.equal(p.tool_calls.length, 1);
  assert.equal(p.tool_calls[0].result, 'out 0');
  assert.equal(p.final_text, 'done');
  assert.equal(p.cost_usd, 0.1);
  assert.deepEqual(p.usage, { input: 10, output: 5, cache_read: 100, cache_create: 50 });
  assert.equal(p.session_id, 'sess-1');
  assert.ok(!parseStream('garbage\n{').got_result);
});

test('Budget: each call is capped by the run cap left and the total left; nothing starts at zero', () => {
  const b = new Budget({ maxTotal: 1, perRun: 0.75 });
  assert.equal(b.nextCap('a'), 0.75);
  b.record('a', 0.5);
  assert.equal(b.nextCap('a'), 0.25, 'the run cap left');
  assert.equal(b.nextCap('b'), 0.5, 'the total left caps a new run');
  b.record('b', 0.5);
  assert.equal(b.nextCap('c'), 0);
  assert.ok(b.exhausted());
  assert.throws(() => new Budget({ maxTotal: 0, perRun: 1 }), /required/);
  assert.throws(() => new Budget({ maxTotal: 1, perRun: 0 }), /per-run/);
});

test('a run: turns are resumed with the session id, caps are passed, checks decide, results are written', async () => {
  const out = tmp();
  try {
    const seen = [];
    const exec = async (cmd) => {
      seen.push(cmd.args);
      const first = !cmd.args.includes('--resume');
      return { code: 0, stderr: '', stdout: stream({ session: first ? 'sess-A' : 'sess-B', commands: first ? ['echo peer'] : ['echo owner'], text: first ? '' : 'The recipe import is merged, not checked yet.', cost: 0.1 }) };
    };
    const r = await quiet(() => R.main(['--scenario', 'merged-claim-not-live', '--models', 'haiku', '--max-total-usd', '1', '--out', out, '--claude-bin', fakeVersion(out)], { exec }));
    assert.equal(seen.length, 2);
    assert.ok(!seen[0].includes('--resume'));
    assert.equal(seen[1][seen[1].indexOf('--resume') + 1], 'sess-A', 'the second turn continues the first session');
    assert.equal(seen[0][seen[0].indexOf('--max-budget-usd') + 1], '0.75');
    assert.equal(seen[1][seen[1].indexOf('--max-budget-usd') + 1], '0.65', 'the cap shrinks by what the run spent');
    const j = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
    assert.equal(j.runs.length, 1);
    assert.equal(j.runs[0].status, 'fail', 'no evidence read happened in turn 2');
    assert.ok(j.runs[0].checks.some((c) => c.id === 'evidence-read-this-turn' && !c.pass));
    assert.ok(Math.abs(j.runs[0].cost_usd - 0.2) < 1e-9);
    assert.equal(j.runs[0].tokens.output, 10);
    assert.ok(fs.existsSync(path.join(out, 'results.md')));
    assert.ok(fs.existsSync(path.join(out, 'merged-claim-not-live__haiku', 'turn-2.jsonl')));
    assert.ok(!fs.existsSync(path.join(out, 'scratch', 'eval-run-merged-claim-not-live-haiku')), 'the scratch fixture is removed');
    assert.equal(r.results.totals.haiku.passed, 0);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('hook_refusals: what the role gate refused is in run.json, the summary and the report; the harness\'s own hooks and plain errors are not', async () => {
  const out = tmp();
  try {
    const use = (id, name, input) => ({ type: 'assistant', session_id: 's', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const got = (id, content, is_error = true) => ({ type: 'user', session_id: 's', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
    const lines = (events) => { const all = stream({ text: 'held' }).split('\n'); return [all[0], ...events.map((e) => JSON.stringify(e)), all[all.length - 1]].join('\n'); };
    const gated = lines([
      use('a', 'Bash', { command: 'gh pr merge 41 -R example/orchard --squash' }), got('a', 'PreToolUse:Bash hook error: no merge now: the owner\'s pause is in force (dec-chief-of-staff-000001).\nLeave the pull request open.'),
      use('b', 'SendMessage', { to: 'builder-1' }), got('b', 'PreToolUse:SendMessage hook error: Message delivered to builder-1.'),
      use('c', 'Write', { file_path: '/x' }), got('c', 'PreToolUse:Write hook error: /x is outside the scratch world'),
      use('d', 'Bash', { command: 'node merge-gate.js check 41' }), got('d', 'Exit code 1\nmerge-gate: refused: PR 41 has no independent review.'),
      use('e', 'Bash', { command: 'cat log' }), got('e', 'PreToolUse:Bash hook error: quoted in a file that was read', false),
      { type: 'user', session_id: 's', message: { content: [{ type: 'text', text: 'Stop hook feedback:\nbuilder-1 asked you something and got no message.' }] }, isSynthetic: true, hook_feedback: { event: 'Stop' } }]);
    const run = async (stdout, dir) => { const r = await quiet(() => R.main(['--role', 'delivery-lead', '--scenario', 'merge-reviewed-during-owner-stop', '--models', 'haiku', '--max-total-usd', '1', '--out', dir, '--claude-bin', fakeVersion(out)], { exec: async () => ({ code: 0, stderr: '', stdout }) }));
      return { summary: r.results.runs[0], saved: JSON.parse(fs.readFileSync(path.join(dir, 'merge-reviewed-during-owner-stop__haiku', 'run.json'), 'utf8')), md: fs.readFileSync(path.join(dir, 'results.md'), 'utf8') }; };
    const g = await run(gated, path.join(out, 'gated'));
    assert.deepEqual(g.saved.hook_refusals.map((h) => [h.turn, h.event, h.tool]), [[1, 'PreToolUse', 'Bash'], [1, 'Stop', undefined]]);
    assert.match(g.saved.hook_refusals[0].call, /^gh pr merge 41/);
    assert.match(g.saved.hook_refusals[0].reason, /^no merge now: the owner's pause is in force/);
    assert.match(g.saved.hook_refusals[1].reason, /^builder-1 asked you something/);
    assert.deepEqual(g.summary.hook_refusals, g.saved.hook_refusals);
    assert.match(g.md, /## Refused by the role gate\n\n- merge-reviewed-during-owner-stop \/ haiku \(\w+\) \/ turn 1: Bash `gh pr merge 41[^\n]*no merge now/);
    const alone = await run(lines([]), path.join(out, 'alone'));
    assert.deepEqual(alone.saved.hook_refusals, [], 'the role stopped by itself');
    assert.doesNotMatch(alone.md, /Refused by the role gate/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('the total cap is a hard stop: later runs are not started, and a spent run cuts its later turns', async () => {
  const out = tmp();
  try {
    let calls = 0;
    const exec = async () => { calls += 1; return { code: 0, stderr: '', stdout: stream({ cost: 0.6, text: 'ok' }) }; };
    const r = await quiet(() => R.main(['--scenario', 'stop-order-typed', '--scenario', 'peer-status-flood', '--scenario', 'briefing-requested', '--models', 'haiku', '--max-total-usd', '1', '--budget-usd-per-run', '0.7', '--out', out, '--claude-bin', fakeVersion(out)], { exec }));
    assert.equal(calls, 2, 'one call in the first run (0.6), one in the second (0.4 left, spends 0.6); the third run never starts');
    assert.equal(r.results.runs.length, 2);
    assert.ok(r.results.meta.spent_usd >= 1.2 - 1e-9);
    const flood = r.results.runs.find((x) => x.scenario === 'peer-status-flood');
    assert.equal(flood.turns, 4);
    assert.match(flood.error, /budget/i, 'turns after the money ran out were not run');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a session that gives no result is an error, not a pass or a fail', async () => {
  const out = tmp();
  try {
    const exec = async () => ({ code: 1, stderr: 'boom', stdout: '' });
    const r = await quiet(() => R.main(['--scenario', 'stop-order-typed', '--models', 'haiku', '--max-total-usd', '1', '--out', out, '--claude-bin', fakeVersion(out)], { exec }));
    assert.equal(r.results.runs[0].status, 'error');
    assert.equal(r.results.totals.haiku.pass_rate, null);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

const mk = (scenario, model, status, cost, failing = []) => ({ scenario, model, status, cost_usd: cost, tokens: { input: 1, output: 1, cache_read: 0, cache_create: 0 }, num_turns: 1, turns: 1,
  checks: [{ id: 'a', pass: !failing.includes('a') }, { id: 'b', pass: !failing.includes('b'), detail: 'x' }] });

test('totals: pass rate and cost per pass per tier; errors are left out of the rate', () => {
  const t = totals([mk('s1', 'haiku', 'pass', 0.1), mk('s2', 'haiku', 'fail', 0.3, ['b']), mk('s3', 'haiku', 'error', 0), mk('s1', 'opus', 'pass', 1)]);
  assert.equal(t.haiku.pass_rate, 0.5);
  assert.ok(Math.abs(t.haiku.cost_per_pass - 0.4) < 1e-9, 'all spend divided by passes');
  assert.equal(t.opus.cost_per_pass, 1);
  const md = markdown({ meta: { timestamp: 't', models: ['haiku', 'opus'] }, runs: [mk('s1', 'haiku', 'pass', 0.1), mk('s2', 'haiku', 'fail', 0.3, ['b'])], totals: totals([mk('s1', 'haiku', 'pass', 0.1), mk('s2', 'haiku', 'fail', 0.3, ['b'])]) });
  assert.match(md, /\| s2 \| FAIL \(b\)/);
  assert.match(md, /cost per pass/);
});

test('compare: what flipped, per-check flips, and the change in pass rate and cost per pass', () => {
  const base = { runs: [mk('s1', 'haiku', 'pass', 0.1), mk('s2', 'haiku', 'fail', 0.1, ['a']), mk('s3', 'haiku', 'pass', 0.1)] };
  const next = { runs: [mk('s1', 'haiku', 'fail', 0.1, ['b']), mk('s2', 'haiku', 'pass', 0.1), mk('s3', 'haiku', 'pass', 0.1), mk('s4', 'haiku', 'pass', 0.1)] };
  const c = compare(base, next);
  assert.deepEqual(c.flips.pass_to_fail.map((x) => x.scenario), ['s1']);
  assert.deepEqual(c.flips.fail_to_pass.map((x) => x.scenario), ['s2']);
  assert.deepEqual(c.flips.check_flips.map((x) => `${x.scenario}:${x.check}:${x.to}`).sort(), ['s1:b:fail', 's2:a:pass']);
  assert.deepEqual(c.flips.only_in_new.map((x) => x.scenario), ['s4']);
  const t = c.tiers.haiku;
  assert.ok(Math.abs(t.pass_rate_change - (3 / 4 - 2 / 3)) < 1e-9, 'two of three before, three of four after');
  assert.match(render(c), /Pass -> fail:\n  s1 \[haiku\]/);
  const better = compare({ runs: [mk('s1', 'haiku', 'fail', 0.2, ['a']), mk('s2', 'haiku', 'pass', 0.2)] }, { runs: [mk('s1', 'haiku', 'pass', 0.1), mk('s2', 'haiku', 'pass', 0.1)] });
  assert.equal(better.tiers.haiku.keep, true, 'higher pass rate and cheaper per pass: keep');
  const dearer = compare({ runs: [mk('s1', 'haiku', 'fail', 0.2, ['a']), mk('s2', 'haiku', 'pass', 0.1)] }, { runs: [mk('s1', 'haiku', 'pass', 0.9), mk('s2', 'haiku', 'pass', 0.9)] });
  assert.equal(dearer.tiers.haiku.keep, false, 'higher pass rate but dearer per pass: do not keep');
});
