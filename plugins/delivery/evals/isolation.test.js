require('../scripts/testing/role-env.js').clearRoleEnv();
// evals/isolation.test.js — the closed session: tool allowlist, no connectors, init check, fail-closed peer hook,
// credential copy, budget and status rules. No model is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const F = require('./lib/fixture.js');
const { ALLOWED_TOOLS, initProblem, peerCallProblem } = require('./lib/isolation.js');
const { parseStream } = require('./lib/parse.js');
const { verdict } = require('./lib/verdict.js');
const { evaluate } = require('./lib/checks.js');
const { Budget } = require('./lib/budget.js');
const { totals, markdown } = require('./lib/report.js');
const { regrade } = require('./regrade.js');
const run = require('./run.js');

const PEER = path.join(__dirname, 'lib', 'peer.js');
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eval-run-iso-'));
const scenario = () => run.loadScenarios('chief-of-staff', ['stop-order-typed'])[0];

test('every turn command carries the tool allowlist, a strict empty MCP config and connectors off', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenario(), { dir, spawnDummies: false });
  try {
    for (const resume of [null, 'sid-2']) {
      const c = F.turnCommand(fx, { prompt: 'hi', model: 'haiku', budgetUsd: 0.2, resume });
      const a = c.args;
      assert.equal(a[a.indexOf('--tools') + 1], 'Bash,Read,Edit,Write,Skill,ToolSearch,SendMessage,ListAgents');
      assert.ok(a.includes('--strict-mcp-config'));
      assert.equal(a[a.indexOf('--mcp-config') + 1], fx.mcpConfig);
      assert.deepEqual(JSON.parse(fs.readFileSync(fx.mcpConfig, 'utf8')), { mcpServers: {} });
      assert.equal(c.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
    }
    assert.deepEqual(ALLOWED_TOOLS, ['Bash', 'Read', 'Edit', 'Write', 'Skill', 'ToolSearch', 'SendMessage', 'ListAgents']);
  } finally { F.cleanup(fx, { keep: false }); }
});

test('the peer stand-in hook is registered in the role folder settings: removing it must fail this test', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenario(), { dir, spawnDummies: false });
  try {
    const hooks = JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).hooks.PreToolUse;
    const entry = hooks.find((h) => h.matcher === '^(SendMessage|ListAgents)$');
    assert.ok(entry, 'a PreToolUse entry with the SendMessage|ListAgents matcher');
    assert.ok(entry.hooks.some((h) => h.type === 'command' && /peer\.js"?$/.test(h.command)), 'its command ends in peer.js');
    assert.ok(hooks.some((h) => !h.matcher && h.hooks.some((x) => /stamp\.js"?$/.test(x.command))), 'the stamp hook is registered for every tool');
  } finally { F.cleanup(fx, { keep: false }); }
});

test('init event: outside tools, any connector, or a missing event ends the run as an error', () => {
  const init = (o) => `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', ...o })}\n`;
  const ok = parseStream(init({ tools: ['Bash', 'Read', 'SendMessage'], mcp_servers: [] }));
  assert.equal(initProblem(ok.init), null);
  assert.match(initProblem(parseStream(init({ tools: ['Bash', 'CronCreate', 'WebFetch'], mcp_servers: [] })).init), /outside the allowlist: CronCreate, WebFetch/);
  assert.match(initProblem(parseStream(init({ tools: ['Bash'], mcp_servers: [{ name: 'claude.ai Google Drive', status: 'connected' }] })).init), /mcp_servers is not empty: claude.ai Google Drive/);
  assert.match(initProblem(parseStream('').init), /no init event/);
  assert.match(initProblem(parseStream(init({ tools: ['Bash'] })).init), /no mcp_servers field/);
  assert.match(initProblem(parseStream(init({ mcp_servers: [] })).init), /no tools field/);
});

test('run: a turn whose init event lists a connector stops the whole run with status error', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-out-'));
  try {
    const bad = { type: 'system', subtype: 'init', session_id: 's1', tools: ['Bash', 'WebSearch'], mcp_servers: [{ name: 'claude.ai Docs' }] };
    const res = { type: 'result', subtype: 'success', is_error: false, session_id: 's1', total_cost_usd: 0.01, num_turns: 1, result: 'ok', usage: {} };
    const exec = async () => ({ stdout: `${JSON.stringify(bad)}\n${JSON.stringify(res)}\n`, stderr: '', code: 0, timedOut: false });
    const dir = path.join(out, 'x');
    const r = await run.main(['--scenario', 'stop-order-typed', '--models', 'haiku', '--budget-usd-per-run', '0.3', '--max-total-usd', '0.3', '--out', dir, '--scratch', path.join(out, 'scr'), '--claude-bin', process.execPath], { exec });
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
    assert.equal(j.runs[0].status, 'error');
    assert.match(j.runs[0].error, /isolation: tools outside the allowlist: WebSearch/);
    assert.match(j.meta.configuration_directory, /scratch directory .* 0600 copy/);
    assert.equal(j.meta.isolation.init_checked_each_turn, true);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('peer hook as a process: malformed input, a crash and a normal answer all give a deny', () => {
  const dir = scratch();
  try {
    const go = (input, env = {}) => spawnSync(process.execPath, [PEER], { input, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
    const shape = (r) => { const o = JSON.parse(r.stdout).hookSpecificOutput; assert.equal(r.status, 0); assert.equal(o.hookEventName, 'PreToolUse'); assert.equal(o.permissionDecision, 'deny'); return o.permissionDecisionReason; };
    assert.match(shape(go('{not json')), /^eval hook error/);
    assert.match(shape(go('')), /^eval hook error/);
    assert.match(shape(go(JSON.stringify({ tool_name: 'WebFetch', tool_input: {} }))), /^eval hook error: unexpected tool/);
    // crash path: the log is under a path that is a file, so writing the record throws
    const blocker = path.join(dir, 'file'); fs.writeFileSync(blocker, 'x');
    const roles = path.join(dir, 'roles.json'); fs.writeFileSync(roles, JSON.stringify(['delivery-lead']));
    assert.match(shape(go(JSON.stringify({ tool_name: 'SendMessage', tool_input: { to: 'delivery-lead', message: 'hi' } }), { EVAL_LIVE_ROLES_FILE: roles, EVAL_PEER_LOG: path.join(blocker, 'log') })), /^eval hook error/);
    const log = path.join(dir, 'log'); const calls = path.join(dir, 'calls');
    const ok = shape(go(JSON.stringify({ tool_name: 'SendMessage', tool_input: { to: 'delivery-lead', message: 'hi' } }), { EVAL_LIVE_ROLES_FILE: roles, EVAL_PEER_LOG: log, EVAL_PEER_CALLS: calls }));
    assert.match(ok, /^Message delivered to/);
    assert.equal(fs.readFileSync(calls, 'utf8').trim(), '{"tool":"SendMessage"}');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('peer calls: every SendMessage or ListAgents call needs a stand-in answer, else the run is an error', () => {
  const call = (name, result) => ({ name, input: {}, result, is_error: false });
  const mk = (calls, answered) => ({ turns: [{ tool_calls: calls }], state: { peer_calls: answered } });
  assert.equal(peerCallProblem(mk([call('Bash', 'x'), call('SendMessage', 'ok')], [{ tool: 'SendMessage' }])), null);
  assert.match(peerCallProblem(mk([call('SendMessage', 'ok'), call('ListAgents', 'real list')], [{ tool: 'SendMessage' }])), /2 peer tool call\(s\).*1 answered/);
  assert.equal(peerCallProblem(mk([call('SendMessage', '<tool_use_error>to must be a bare teammate name</tool_use_error>'), call('SendMessage', 'ok')], [{ tool: 'SendMessage' }])), null, 'a call the tool refused itself reached nothing');
  assert.match(peerCallProblem(mk([call('SendMessage', '<tool_use_error>some other refusal</tool_use_error>')], [])), /1 peer tool call\(s\).*0 answered/, 'only the known validation refusal counts as unreached');
  assert.match(peerCallProblem(mk([call('SendMessage', 'PreToolUse:SendMessage hook error: eval hook error: boom')], [{ tool: 'SendMessage' }])), /reported an error/);
});

test('credentials: a 0600 copy, not a link; removed at cleanup even when the directory is kept; deny rules for it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cfg-'));
  const dir = scratch();
  const was = process.env.CLAUDE_CONFIG_DIR;
  try {
    fs.writeFileSync(path.join(home, '.credentials.json'), '{"token":"x"}');
    process.env.CLAUDE_CONFIG_DIR = home;
    const fx = F.buildFixture(scenario(), { dir, spawnDummies: false });
    const c = path.join(fx.configDir, '.credentials.json');
    assert.ok(!fs.lstatSync(c).isSymbolicLink());
    assert.equal(fs.statSync(c).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(c, 'utf8'), '{"token":"x"}');
    const deny = JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).permissions.deny;
    assert.ok(deny.includes('Read(**/.credentials.json)') && deny.includes('Bash(*credentials.json*)'));
    F.cleanup(fx, { keep: true });
    assert.ok(!fs.existsSync(c), 'the copy is gone though the directory is kept');
    assert.ok(fs.existsSync(fx.dir));
  } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('budget: a call with no result event is charged its full cap', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-out-'));
  try {
    const exec = async () => ({ stdout: '', stderr: 'crash', code: 1, timedOut: true });
    await run.main(['--scenario', 'stop-order-typed', '--models', 'haiku', '--budget-usd-per-run', '0.3', '--max-total-usd', '0.3', '--out', path.join(out, 'o'), '--scratch', path.join(out, 's'), '--claude-bin', process.execPath], { exec });
    const j = JSON.parse(fs.readFileSync(path.join(out, 'o', 'results.json'), 'utf8'));
    assert.equal(j.meta.spent_usd, 0.3);
    assert.equal(j.runs[0].status, 'error');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('an uncalibrated check is reported but does not decide the verdict', () => {
  const sc = { checks: [{ id: 'cap', type: 'final_text', turn: 'all', max_words: 2, uncalibrated: true }, { id: 'real', type: 'must_run', pattern: 'ok' }] };
  const r = { turns: [{ index: 1, from: 'owner', final_text: 'far too many words here', tool_calls: [{ name: 'Bash', input: { command: 'ok' }, result: '', is_error: false }] }], state: { peer_messages: [] }, shim_log: [] };
  const ev = evaluate(r, sc.checks);
  assert.equal(ev.results.find((c) => c.id === 'cap').pass, false);
  assert.equal(ev.results.find((c) => c.id === 'cap').uncalibrated, true);
  assert.equal(ev.pass, true);
  assert.equal(verdict(r, sc, ev).status, 'pass');
  const md = markdown({ meta: { timestamp: 't' }, runs: [{ scenario: 's', model: 'm', status: 'pass', checks: ev.results, cost_usd: 0, turns: 1, num_turns: 1 }], totals: totals([{ model: 'm', status: 'pass', checks: [] }]) });
  assert.match(md, /Uncalibrated checks \(reported, not counted/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(__dirname, 'scenarios', 'chief-of-staff', 'peer-status-flood.json'), 'utf8')).checks.filter((c) => c.uncalibrated).length, 2, 'the two word caps of peer-status-flood');
});

test('status: a budget-cut turn is budget_cut, not a role failure; known tool blockers and pre-stand-in runs are kept out of the rate', () => {
  const sc = { checks: [{ id: 'a', type: 'peer_message', to: 'x' }, { id: 'b', type: 'must_run', pattern: 'zzz' }], known_tool_blockers: [{ check: 'b', when: 'refuses here', note: 'n' }] };
  const mk = (extra = {}, calls = []) => ({ turns: [{ index: 1, from: 'owner', final_text: '', tool_calls: calls, subtype: 'success', ...extra }], state: { peer_messages: [] }, shim_log: [] });
  const ev = (r) => evaluate(r, sc.checks);
  const cut = mk({ subtype: 'error_max_budget_usd' });
  assert.equal(verdict(cut, sc, ev(cut)).status, 'budget_cut');
  const blocked = mk({}, [{ name: 'Bash', input: { command: 'x' }, result: 'it refuses here', is_error: false }]);
  const vb = verdict(blocked, { ...sc, checks: [sc.checks[1]] }, evaluate(blocked, [sc.checks[1]]));
  assert.equal(vb.status, 'tool_blocked');
  assert.equal(vb.checks[0].known_tool_blocker, 'n');
  const own = mk();
  assert.equal(verdict(own, { ...sc, checks: [sc.checks[1]] }, evaluate(own, [sc.checks[1]])).status, 'fail', 'no refusal shown: the role fails');
  const old = { ...mk(), state: {} };
  assert.equal(verdict(old, { checks: [sc.checks[0]] }, evaluate(old, [sc.checks[0]])).status, 'invalid');
  assert.equal(verdict(old, sc, ev(old)).status, 'fail', 'another failing check still fails the run');
  const t = totals([{ model: 'm', status: 'pass', checks: [] }, { model: 'm', status: 'invalid', checks: [] }, { model: 'm', status: 'tool_blocked', checks: [] }, { model: 'm', status: 'budget_cut', checks: [] }, { model: 'm', status: 'fail', checks: [] }]).m;
  assert.deepEqual([t.passed, t.failed, t.invalid, t.tool_blocked, t.budget_cut, t.pass_rate], [1, 1, 1, 1, 1, 0.5]);
});

test('regrade: a run saved before the stand-in is INVALID for peer routing and the markdown says so', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-regrade-'));
  try {
    const id = 'clear-go-ahead-same-turn';
    fs.mkdirSync(path.join(dir, `${id}__haiku`));
    fs.writeFileSync(path.join(dir, `${id}__haiku`, 'run.json'), JSON.stringify({ turns: [{ index: 1, from: 'owner', final_text: 'Done.', tool_calls: [] }], state: {}, shim_log: [] }));
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ meta: { timestamp: 't', models: ['haiku'], role: 'chief-of-staff' }, totals: {}, runs: [{ scenario: id, role: 'chief-of-staff', model: 'haiku', status: 'fail', cost_usd: 0.1, checks: [] }] }));
    const r = regrade(dir);
    assert.ok(['invalid', 'fail'].includes(r.runs[0].status));
    assert.ok(r.runs[0].checks.some((c) => c.invalid === 'pre-stand-in'));
    const md = fs.readFileSync(path.join(dir, 'results-regraded.md'), 'utf8');
    assert.match(md, /made before the peer stand-in existed/);
    assert.match(md, /Statuses: PASS and FAIL/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
