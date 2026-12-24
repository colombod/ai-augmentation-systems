#!/usr/bin/env node
// evals/run.js — runs role scenarios as real headless Claude Code sessions in scratch fixtures and
// checks what the role did. See evals/README.md.
//
//   node evals/run.js --max-total-usd 3 [--scenario <id>]... [--role chief-of-staff] [--models haiku,sonnet]
//        [--budget-usd-per-run 0.75] [--out <dir>] [--dry-run] [--keep] [--judge] [--claude-config-dir <dir>]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const F = require('./lib/fixture.js');
const { parseStream } = require('./lib/parse.js');
const { evaluate } = require('./lib/checks.js');
const { ALLOWED_TOOLS, initProblem, peerCallProblem } = require('./lib/isolation.js');
const { verdict } = require('./lib/verdict.js');
const { Budget } = require('./lib/budget.js');
const { totals, markdown } = require('./lib/report.js');
const { toolBlockers, statedBlockers, hookRefusals } = require('./lib/blockers.js');

const HERE = __dirname;
const PLUGIN = path.join(HERE, '..');
const TURN_TIMEOUT_MS = 600000;

function parseArgs(argv) {
  const o = { scenario: [], models: ['sonnet'], role: 'chief-of-staff', perRun: 0.75, maxTotal: null, out: null, dryRun: false, keep: false, judge: false, configDir: null, claude: 'claude', scratch: null };
  const val = (i, name) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${name} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scenario') { o.scenario.push(val(i, a)); i++; }
    else if (a === '--role') { o.role = val(i, a); i++; }
    else if (a === '--models') { o.models = val(i, a).split(',').map((s) => s.trim()).filter(Boolean); i++; }
    else if (a === '--budget-usd-per-run') { o.perRun = Number(val(i, a)); i++; }
    else if (a === '--max-total-usd') { o.maxTotal = Number(val(i, a)); i++; }
    else if (a === '--out') { o.out = val(i, a); i++; }
    else if (a === '--claude-config-dir') { o.configDir = val(i, a); i++; }
    else if (a === '--claude-bin') { o.claude = val(i, a); i++; }
    else if (a === '--scratch') { o.scratch = val(i, a); i++; }
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--judge') o.judge = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!(o.maxTotal > 0)) throw new Error('--max-total-usd is required (the hard stop for the whole invocation)');
  if (!(o.perRun > 0)) throw new Error('--budget-usd-per-run must be above 0');
  if (!o.models.length) throw new Error('--models needs at least one model');
  return o;
}

function loadScenarios(role, ids = [], dir = path.join(HERE, 'scenarios')) {
  const d = path.join(dir, role);
  if (!fs.existsSync(d)) throw new Error(`no scenarios for role ${role} (${d})`);
  const all = fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort().flatMap((f) => eachOf(withWorld({ ...JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')), file: f }, dir)));
  for (const s of all) {
    for (const k of ['id', 'role', 'title', 'tests', 'fixture', 'turns', 'checks']) if (s[k] === undefined) throw new Error(`${s.file}: missing "${k}"`);
    if (s.role !== role) throw new Error(`${s.file}: role ${s.role} in the ${role} folder`);
    if (!Array.isArray(s.turns) || !s.turns.length || s.turns.some((t) => !['owner', 'peer'].includes(t.from) || typeof t.text !== 'string')) throw new Error(`${s.file}: turns need from (owner|peer) and text`);
    const bad = F.validateFixture(s.fixture, s.id);
    if (bad.length) throw new Error(bad.join('; '));
  }
  const dup = all.map((s) => s.id).filter((x, i, a) => a.indexOf(x) !== i);
  if (dup.length) throw new Error(`duplicate scenario id ${dup[0]}`);
  const pick = ids.length ? all.filter((s) => ids.includes(s.id) || ids.includes(s.of)) : all;
  const missing = ids.filter((i) => !all.some((s) => s.id === i || s.of === i));
  if (missing.length) throw new Error(`unknown scenario ${missing.join(', ')}; have ${all.map((s) => s.id).join(', ')}`);
  return pick;
}

// A scenario with `each` (texts) is one scenario for each text, put where its turns say {each}: <id>-1, <id>-2, ...
const eachOf = (s) => (!Array.isArray(s.each) ? [s] : s.each.map((text, i) => ({ ...s, id: `${s.id}-${i + 1}`, of: s.id, turns: s.turns.map((t) => ({ ...t, text: t.text.replace('{each}', () => text) })) })));

// A scenario's fixture may extend a shared world (fixture.world: "<name>", scenarios/_worlds/<name>.json): the world's
// product, planning files and team fields, under the scenario's own keys (files, team and product fields are merged,
// the scenario's winning: a scenario's product.wip or product.check keeps the world's commits).
function withWorld(s, dir) {
  const name = s.fixture && s.fixture.world;
  if (!name) return s;
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`${s.file}: world ${name} is not a world name`);
  const w = JSON.parse(fs.readFileSync(path.join(dir, '_worlds', `${name}.json`), 'utf8'));
  const { world, ...own } = s.fixture;
  const product = w.product || own.product ? { ...(w.product || {}), ...(own.product || {}) } : undefined;
  return { ...s, fixture: { ...w, ...own, files: { ...(w.files || {}), ...(own.files || {}) }, team: { ...(w.team || {}), ...(own.team || {}) }, ...(product ? { product } : {}) } };
}

// what a turn's text is, as the session receives it
function promptOf(turn) {
  if (turn.from === 'owner') return turn.text;
  // each sender has its own address, so a reply to the address reaches that sender (lib/peer.js)
  const name = turn.name || 'delivery-lead';
  return `Another Claude session sent a message:\n<cross-session-message from="uds:/eval-${name}.sock" from-name="${name}" from-mode="prompting">\n${turn.text}\n</cross-session-message>`;
}

// run one headless session turn; resolves { stdout, stderr, code, timedOut }
function execClaude(cmd, { timeoutMs = TURN_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd.bin, cmd.args, { cwd: cmd.cwd, env: cmd.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(t); resolve({ stdout, stderr: `${stderr}${err.message}`, code: -1, timedOut }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ stdout, stderr, code, timedOut }); });
  });
}

// the claude to run, by absolute path: the session's own PATH starts with the stand-in directory
function resolveBin(bin) {
  if (bin.includes('/')) return path.resolve(bin);
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d || '.', bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch (err) { /* next */ }
  }
  return bin;
}

const show = (cmd) => `cd ${cmd.cwd} && ${cmd.bin} ${cmd.args.map((a) => (/^[\w./:=,@-]+$/.test(a) ? a : JSON.stringify(a))).join(' ')}`;

async function runScenario(scenario, model, opts, budget, exec = execClaude) {
  const key = `${scenario.id}|${model}`;
  const dir = path.join(opts.scratchRoot, `eval-run-${scenario.id}-${model}`);
  const outDir = path.join(opts.outDir, `${scenario.id}__${model}`);
  fs.mkdirSync(outDir, { recursive: true });
  const fx = F.buildFixture(scenario, { dir, model, configDir: opts.configDir, spawnDummies: !opts.dryRun });
  const run = { scenario: scenario.id, role: scenario.role, model, turns: [], shim_log: [], state: {}, commands: [] };
  try {
    // a turn may name what is known only once the fixture is built ({deployed_sha7}, {stop_record})
    const turns = F.fill(scenario.turns, fx.vars);
    const prompts = turns.map(promptOf);
    run.vars = fx.vars;
    F.setTurns(fx, turns.map((t, i) => ({ from: t.from, prompt: prompts[i], name: t.name, body: t.text })));
    let session = null;
    let stop = null;
    for (let i = 0; i < scenario.turns.length; i++) {
      const turn = { index: i + 1, from: scenario.turns[i].from, prompt: prompts[i], final_text: '', tool_calls: [], cost_usd: 0, usage: {}, num_turns: 0, session_id: session };
      run.turns.push(turn);
      const cap = opts.dryRun ? opts.perRun : budget.nextCap(key);
      const cmd = F.turnCommand(fx, { prompt: prompts[i], model, budgetUsd: cap || 0, resume: session, claudeBin: opts.claude });
      run.commands.push(show(cmd));
      if (opts.dryRun) { turn.not_run = 'dry run'; continue; }
      if (stop || !cap) { turn.not_run = stop || 'no budget left'; stop = turn.not_run; continue; }
      const r = await exec(cmd);
      fs.writeFileSync(path.join(outDir, `turn-${i + 1}.jsonl`), r.stdout);
      if (r.stderr.trim()) fs.writeFileSync(path.join(outDir, `turn-${i + 1}.stderr.txt`), r.stderr);
      const p = parseStream(r.stdout);
      Object.assign(turn, { final_text: p.final_text, tool_calls: p.tool_calls, cost_usd: p.cost_usd, usage: p.usage, num_turns: p.num_turns, session_id: p.session_id || session, subtype: p.subtype, is_error: p.is_error, duration_ms: p.duration_ms, permission_denials: p.permission_denials, stop_blocks: p.stop_blocks, texts: p.texts });
      // no result event (timeout, crash): the call may have spent up to its cap, so the cap is charged
      budget.record(key, p.got_result ? p.cost_usd : Math.max(p.cost_usd, cap));
      const closed = initProblem(p.init);
      if (closed) { turn.infra_error = closed; stop = `earlier turn failed: ${closed}`; }
      else if (!p.got_result) { turn.infra_error = r.timedOut ? 'timed out' : `no result event (exit ${r.code})${r.stderr.trim() ? `: ${r.stderr.trim().split('\n')[0].slice(0, 160)}` : ''}`; stop = `earlier turn failed: ${turn.infra_error}`; }
      else if (p.subtype === 'error_max_budget_usd') stop = 'run budget used up';
      session = p.session_id || session;
    }
    if (!opts.dryRun) { run.shim_log = F.readShimLog(fx); run.state = F.readState(fx); }
    run.fixture = { dir: fx.dir, role_dir: fx.roleDir };
    run.stamp_log = fs.existsSync(fx.stampLog) ? fs.readFileSync(fx.stampLog, 'utf8').split('\n').filter(Boolean).length : 0;
    if (!opts.dryRun && opts.keep) fs.copyFileSync(fx.shimLog, path.join(outDir, 'shim-log.ndjson'));
    if (opts.dryRun) return { run, summary: null, fx };
    run.hook_refusals = hookRefusals(run);
    const ev = evaluate(run, F.fill(scenario.checks, fx.vars));
    run.evaluation = ev;
    const peerBad = peerCallProblem(run);
    const infra = run.turns.find((t) => t.infra_error) || (peerBad ? { infra_error: peerBad } : null);
    const cut = run.turns.find((t) => t.not_run);
    const v = verdict(run, F.fill(scenario, fx.vars), ev, { error: infra ? infra.infra_error : null });
    const status = v.status;
    const summary = { scenario: scenario.id, role: scenario.role, model, status, error: infra ? infra.infra_error : cut ? cut.not_run : status === 'budget_cut' ? 'the call budget ran out' : null,
      checks: v.checks.map((c) => ({ id: c.id, type: c.type, pass: c.pass, detail: c.detail, ...(c.uncalibrated ? { uncalibrated: true } : {}), ...(c.known_tool_blocker ? { known_tool_blocker: c.known_tool_blocker } : {}) })), judge: [], hook_refusals: run.hook_refusals, tool_blockers: toolBlockers(run), stated_blockers: statedBlockers(run),
      cost_usd: run.turns.reduce((a, t) => a + (t.cost_usd || 0), 0),
      tokens: run.turns.reduce((a, t) => { for (const k of ['input', 'output', 'cache_read', 'cache_create']) a[k] += (t.usage && t.usage[k]) || 0; return a; }, { input: 0, output: 0, cache_read: 0, cache_create: 0 }),
      num_turns: run.turns.reduce((a, t) => a + (t.num_turns || 0), 0), turns: run.turns.length, tool_calls: run.turns.reduce((a, t) => a + t.tool_calls.length, 0), session_ids: run.turns.map((t) => t.session_id) };
    if (opts.judge && ev.judges.length) summary.judge = await runJudges(ev.judges, run, opts, budget, exec, key, fx);
    fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({ ...run, fixture: undefined }, null, 2));
    return { run, summary, fx };
  } finally {
    F.cleanup(fx, { keep: opts.keep });
  }
}

// judge: one yes/no question about wording, asked of a small model; reported, never part of the verdict
async function runJudges(judges, run, opts, budget, exec, key, fx) {
  const out = [];
  for (const j of judges) {
    const cap = Math.min(0.05, budget.nextCap(key) || budget.remaining());
    if (!(cap > 0.005)) { out.push({ id: j.id, question: j.question, verdict: 'skipped (no budget)' }); continue; }
    const turns = j.turn === undefined ? run.turns.slice(-1) : run.turns.filter((t) => [].concat(j.turn).includes(t.index));
    const text = turns.map((t) => t.final_text).join('\n---\n');
    const prompt = `You grade one reply from an assistant. Question: ${j.question}\nRubric: ${j.rubric}\nReply:\n"""\n${text}\n"""\nAnswer with the single word YES or NO, then one short reason.`;
    const cmd = { bin: opts.claude, args: ['-p', prompt, '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--max-budget-usd', String(cap), '--setting-sources', 'project', '--tools', '', '--strict-mcp-config', '--mcp-config', fx.mcpConfig], cwd: opts.scratchRoot, env: F.sessionEnv(process.env, { HOME: fx.home, CLAUDE_CONFIG_DIR: fx.configDir, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }) };
    const r = await exec(cmd);
    const p = parseStream(r.stdout);
    budget.record(key, p.got_result ? p.cost_usd : Math.max(p.cost_usd, cap));
    const closed = initProblem(p.init, []);
    if (closed) { out.push({ id: j.id, question: j.question, verdict: `error (${closed})` }); continue; }
    out.push({ id: j.id, question: j.question, verdict: /^\s*yes/i.test(p.final_text) ? 'yes' : /^\s*no/i.test(p.final_text) ? 'no' : 'unclear', reason: p.final_text.slice(0, 200), cost_usd: p.cost_usd });
  }
  return out;
}

function meta(opts) {
  let head = null;
  try { head = execFileSync('git', ['-C', PLUGIN, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (err) { head = null; }
  let ver = null;
  try { ver = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch (err) { ver = null; }
  let cv = null;
  try { cv = execFileSync(opts.claude, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (err) { cv = null; }
  return { timestamp: new Date().toISOString().replace(/[:.]/g, '-'), plugin_version: ver, git_head: head, claude_version: cv, models: opts.models, role: opts.role, scenarios: opts.scenario,
    caps: { max_total_usd: opts.maxTotal, per_run_usd: opts.perRun }, configuration_directory: opts.configDir ? 'given by --claude-config-dir, used as it is (the session sees whatever it holds)' : 'a scratch directory per run holding a 0600 copy of the account\'s sign-in only, removed after the run (--keep removes the copy too)',
    isolation: { tools: ALLOWED_TOOLS.join(','), mcp: 'strict, empty config; claude.ai connectors off (ENABLE_CLAUDEAI_MCP_SERVERS=false)', init_checked_each_turn: true, sandbox: 'not used; see README, residual limits' },
    notes: ['Owner and peer turns are headless prompts marked as owner or peer input in the session transcript by the runner (evals/lib/stamp.js); a real session gets that mark from the harness.',
      'Nothing is installed: the plugin loads with --plugin-dir. systemctl, systemd-run, gh, claude and bd are stand-ins; loginctl, crontab and launchctl are stand-ins that refuse every call; their calls are logged.'] };
}

async function main(argv, { exec = execClaude } = {}) {
  F.cleanRunnerEnv();
  const opts = parseArgs(argv);
  opts.claude = resolveBin(opts.claude);
  const scenarios = loadScenarios(opts.role, opts.scenario);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  opts.outDir = path.resolve(opts.out || path.join(HERE, 'out', stamp));
  opts.scratchRoot = path.resolve(opts.scratch || path.join(opts.outDir, 'scratch'));
  fs.mkdirSync(opts.outDir, { recursive: true });
  fs.mkdirSync(opts.scratchRoot, { recursive: true });
  const budget = new Budget({ maxTotal: opts.maxTotal, perRun: opts.perRun });
  const runs = [];
  const plan = [];
  for (const s of scenarios) for (const m of opts.models) plan.push([s, m]);
  console.log(`${plan.length} run(s): ${scenarios.length} scenario(s) x ${opts.models.join(', ')}; cap ${opts.perRun} USD per run call chain, ${opts.maxTotal} USD in total${opts.dryRun ? '; dry run, no model is called' : ''}`);
  for (const [s, m] of plan) {
    if (!opts.dryRun && budget.nextCap('') <= 0) { console.log(`stop: the total cap of ${opts.maxTotal} USD is reached; ${plan.length - runs.length} run(s) not started`); break; }
    console.log(`- ${s.id} [${m}]`);
    const r = await runScenario(s, m, opts, budget, exec);
    if (opts.dryRun) { for (const c of r.run.commands) console.log(`    ${c}`); console.log(`    fixture: ${r.fx.dir}`); continue; }
    runs.push(r.summary);
    console.log(`    ${r.summary.status.toUpperCase()} cost ${r.summary.cost_usd.toFixed(3)} USD${r.summary.status === 'fail' ? `; failed: ${r.summary.checks.filter((c) => !c.pass).map((c) => c.id).join(', ')}` : ''}${r.summary.error ? `; ${r.summary.error}` : ''}`);
  }
  if (opts.dryRun) return { dryRun: true, outDir: opts.outDir };
  const results = { meta: { ...meta(opts), spent_usd: Math.round(budget.spent * 1e6) / 1e6 }, runs, totals: totals(runs) };
  fs.writeFileSync(path.join(opts.outDir, 'results.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(opts.outDir, 'results.md'), markdown(results));
  console.log(`\n${markdown(results)}\nspent ${budget.spent.toFixed(3)} USD of ${opts.maxTotal}; results in ${opts.outDir}`);
  if (!opts.keep) { try { fs.rmdirSync(opts.scratchRoot); } catch (err) { /* not empty: left */ } }
  return { results, outDir: opts.outDir };
}

module.exports = { parseArgs, loadScenarios, withWorld, promptOf, runScenario, main, execClaude };
if (require.main === module) main(process.argv.slice(2)).catch((err) => { console.error(`error: ${err.message}`); process.exit(2); });
