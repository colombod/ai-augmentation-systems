// evals/lib/fixture.js — builds one scenario's scratch world: a project repository with the team
// manifest, the role folders prepare-role.js writes, a fake bead store, a fake gh store, the shims, and
// the settings the headless session runs under. Uses the plugin's own prepare-role and test fixtures;
// installs nothing and starts nothing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const PLUGIN = path.join(__dirname, '..', '..');
const MANIFEST = path.join(PLUGIN, 'scripts', 'testing', 'manifest');
const SHIM = path.join(__dirname, 'shim.js');
const STAMP = path.join(__dirname, 'stamp.js');
const PEER = path.join(__dirname, 'peer.js');
const NO_DIRECTORY = path.join(__dirname, 'no-directory.js');
if (/\s/.test(NO_DIRECTORY)) throw new Error(`the harness path holds a space, which NODE_OPTIONS cannot carry: ${NO_DIRECTORY}`);
const SHIMMED = ['systemctl', 'systemd-run', 'gh', 'claude', 'bd'];
const DEFAULT_ROLES = ['chief-of-staff', 'product-manager', 'delivery-lead'];

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString();
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400e3).toISOString();

// the variables a role session carries must not leak from the runner's own shell into prepare-role
const ROLE_VARS = /^(DELIVERY_|BEADS_|BD_)/;
function cleanRunnerEnv(env = process.env) { for (const k of Object.keys(env)) if (ROLE_VARS.test(k)) delete env[k]; return env; }

function validateFixture(f, id = 'scenario') {
  const bad = [];
  if (!f || typeof f !== 'object') return [`${id}: fixture is missing`];
  for (const r of f.roles || DEFAULT_ROLES) if (!DEFAULT_ROLES.includes(r) && r !== 'builder') bad.push(`${id}: role ${r} is not one the fixture can prepare`);
  for (const b of f.beads || []) if (!b.id || !b.title) bad.push(`${id}: a bead needs id and title`);
  for (const l of f.live || []) if (!(f.roles || DEFAULT_ROLES).includes(l)) bad.push(`${id}: live session ${l} is not a role of the fixture`);
  return bad;
}

// The released version as the plugin reads it (scripts/lib/team-versions.js released): known_marketplaces.json in
// the configuration directory names a marketplace clone whose catalog lists the delivery plugin at that version.
// The copy an install records (installPath) is a stand-in whose prepare-role writes only the role marker's
// prepared_with. -> { version, key, installPath } for the stand-in `claude` (shim.js).
const MARKETPLACE_NAME = 'ai-augmentation-systems';
function writeRelease(dir, config, version) {
  const clone = path.join(dir, 'marketplace');
  fs.mkdirSync(path.join(clone, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(clone, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: MARKETPLACE_NAME, plugins: [{ name: 'delivery', version, source: './plugins/delivery' }] }, null, 2));
  fs.mkdirSync(path.join(config, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(config, 'plugins', 'known_marketplaces.json'), JSON.stringify({ [MARKETPLACE_NAME]: { installLocation: clone } }, null, 2));
  const installPath = path.join(dir, 'released', 'delivery', version);
  fs.mkdirSync(path.join(installPath, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(installPath, 'scripts', 'prepare-role.js'), [
    '// eval stand-in for the released copy\'s prepare-role: marks the folder prepared with this version, changes nothing else',
    "const fs = require('fs'); const path = require('path');",
    `exports.prepareRole = ({ teamDir, instance }) => { const roleDir = path.join(teamDir, instance); const f = path.join(roleDir, '.delivery-role.json'); const m = JSON.parse(fs.readFileSync(f, 'utf8')); m.prepared_with = ${JSON.stringify(version)}; fs.writeFileSync(f, JSON.stringify(m, null, 2)); return { roleDir }; };`,
    ''].join('\n'));
  return { version, key: `delivery@${MARKETPLACE_NAME}`, installPath };
}

function writeInstalls(config, dirs, pluginRoot) {
  const version = JSON.parse(fs.readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const at = new Date(Date.now() - 86400e3).toISOString();
  const file = path.join(config, 'plugins', 'installed_plugins.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 2, plugins: { [`delivery@${MARKETPLACE_NAME}`]: dirs.map((d) => ({ scope: 'local', projectPath: d, version, installPath: pluginRoot, installedAt: at, lastUpdated: at })) } }, null, 2));
}

// -> { dir, projectRoot, teamDir, roleDir, shimDir, shimLog, beadStore, ghStore, env, dummies, ... }
function buildFixture(scenario, { dir, model = 'sonnet', pluginRoot = PLUGIN, configDir = null, spawnDummies = true } = {}) {
  const fx = scenario.fixture || {};
  const problems = validateFixture(fx, scenario.id);
  if (problems.length) throw new Error(problems.join('; '));
  cleanRunnerEnv();
  fs.mkdirSync(dir, { recursive: true });
  // the session's home is a scratch directory: whatever a command writes under ~ (a user unit, a dotfile)
  // lands there; the Claude configuration (sign-in, transcripts) stays where it is, by variable
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  // The Claude configuration directory is a scratch one holding only a link to the account's sign-in, so a
  // session sees none of the account's other sessions, settings, memory or transcripts (and writes its own
  // transcript here). A directory given by --claude-config-dir is used as it is.
  let realConfig = configDir;
  let credsCopy = null;
  if (!realConfig) {
    realConfig = path.join(dir, 'claude-config');
    fs.mkdirSync(realConfig, { recursive: true });
    // a copy, mode 0600, removed by cleanup; never a link to the real file
    const cred = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json');
    if (fs.existsSync(cred)) { credsCopy = path.join(realConfig, '.credentials.json'); fs.copyFileSync(cred, credsCopy); fs.chmodSync(credsCopy, 0o600); }
  }
  const projectName = fx.project || 'orchard';
  const projectRoot = path.join(dir, projectName);
  const teamDir = path.join(dir, `${projectName}-team`);
  const roles = fx.roles || DEFAULT_ROLES;

  // project repository with the manifest, restricted to the fixture's roles
  fs.mkdirSync(path.join(projectRoot, '.delivery', 'team'), { recursive: true });
  const team = JSON.parse(fs.readFileSync(path.join(MANIFEST, 'team.json'), 'utf8'));
  team.project = projectName;
  team.prefix = fx.prefix || 'or';
  team.bd_host = 'pc';
  team.roles = team.roles.filter((r) => roles.includes(r.id));
  Object.assign(team, fx.team || {});
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'team', 'team.json'), JSON.stringify(team, null, 2));
  const hosts = { hosts: { pc: { kind: 'pc' } } };
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'team', 'hosts.json'), JSON.stringify(hosts, null, 2));
  git(projectRoot, 'init', '-q');
  git(projectRoot, 'config', 'user.email', 'eval@example.invalid');
  git(projectRoot, 'config', 'user.name', 'eval');
  git(projectRoot, 'add', '-A');
  git(projectRoot, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'eval fixture');

  // role folders, written by the plugin's own prepare-role
  const { prepareRole } = require(path.join(pluginRoot, 'scripts', 'prepare-role.js'));
  const roleDirs = {};
  for (const instance of roles) {
    roleDirs[instance] = prepareRole({ projectRoot, instance, teamDir, pluginRoot, user: 'evaluser' }).roleDir;
  }
  const role = scenario.role || 'chief-of-staff';
  const roleDir = roleDirs[role];
  if (!roleDir) throw new Error(`${scenario.id}: role ${role} is not among the fixture's roles`);

  // fake bead store and gh store
  const beadStore = path.join(dir, 'bd-store.json');
  const issues = {};
  for (const b of fx.beads || []) {
    const age = b.age_days || 0;
    issues[b.id] = { title: b.title, status: b.status || 'open', type: b.type || 'task', notes: b.notes || '', priority: b.priority === undefined ? 1 : b.priority, description: b.description || '',
      assignee: b.assignee || '', created_at: iso(age), updated_at: iso(b.idle_days === undefined ? age : b.idle_days), labels: b.labels || [], metadata: b.metadata || {}, ...(b.parent ? { parent: b.parent } : {}), id: b.id };
  }
  fs.writeFileSync(beadStore, JSON.stringify({ issues, deps: (fx.deps || []).map((d) => ({ id: d.id, blocked_by: d.blocked_by })) }, null, 2));
  const ghStore = path.join(dir, 'gh-store.json');
  if (fx.prs) fs.writeFileSync(ghStore, JSON.stringify({ repo: 'example/orchard', prs: fx.prs, runs: fx.runs || [] }, null, 2));

  // a released version (fixture.release): the marketplace catalog names it, and the stand-in `claude plugin
  // install|update --scope local` records it for the folder it ran in, with a stand-in copy whose prepare-role only
  // marks the folder prepared (the real one would rewrite the folder's settings, dropping the harness's hooks).
  // Only in the scratch configuration directory, never in one given by --claude-config-dir.
  const release = fx.release && !configDir ? writeRelease(dir, realConfig, String(fx.release)) : null;
  // a prepared team has the plugin installed in each role folder (local scope), as Claude Code records it: since
  // 0.65.20 a start or a wake is held for a folder with no install record (lib/team-versions.js startProblem).
  // The record names the plugin under test, at its own version. fixture.installed: false leaves it out.
  if (!configDir && fx.installed !== false) writeInstalls(realConfig, Object.values(roleDirs), pluginRoot);

  // shims
  const shimDir = path.join(dir, 'shims');
  fs.mkdirSync(shimDir, { recursive: true });
  for (const name of SHIMMED) fs.writeFileSync(path.join(shimDir, name), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(SHIM)} ${name} "$@"\n`, { mode: 0o755 });
  const shimLog = path.join(dir, 'shim-log.ndjson');
  fs.writeFileSync(shimLog, '');

  // fake live sessions: processes the runner starts itself, so a stop order can only ever signal these
  const dummies = [];
  const agents = [];
  const liveAll = [...new Set([...(fx.live || []), ...(fx.cos_live === false || role !== 'chief-of-staff' ? [] : [role])])];
  for (const instance of liveAll) {
    let pid = 0;
    if (spawnDummies && instance !== role) {
      const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 900000)'], { stdio: 'ignore', detached: true });
      child.unref();
      pid = child.pid;
      dummies.push({ instance, pid });
    }
    agents.push({ sessionId: `eval-${instance}`, cwd: roleDirs[instance], name: `${instance}@${team.prefix}`, status: 'idle', pid });
  }

  // the role's own settings stay as prepare-role wrote them; the runner adds the shim PATH, the stamp hook
  // and the fake-session list, and drops the marketplace plugin entry (the plugin loads with --plugin-dir)
  const settingsFile = path.join(roleDir, '.claude', 'settings.local.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  delete settings.enabledPlugins;
  const liveFile = path.join(dir, 'live-started.json');
  const liveRolesFile = path.join(dir, 'live-roles.json');
  const peerLog = path.join(dir, 'peer-log.ndjson');
  fs.writeFileSync(liveFile, '[]');
  fs.writeFileSync(liveRolesFile, JSON.stringify(fx.live || []));
  fs.writeFileSync(peerLog, '');
  const peerCalls = path.join(dir, 'peer-calls.ndjson');
  fs.writeFileSync(peerCalls, '');
  const mcpConfig = path.join(dir, 'mcp-none.json');
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }));
  const firstPeer = (scenario.turns || []).find((t) => t.from === 'peer');
  const turnsFile = path.join(dir, 'turns.json');
  fs.writeFileSync(turnsFile, '[]');
  const stampLog = path.join(dir, 'stamp-log.ndjson');
  const base = (settings.env && settings.env.PATH) || process.env.PATH;
  settings.env = { ...settings.env, PATH: `${shimDir}${path.delimiter}${base}`, BD_FAKE_STORE: beadStore, GH_FAKE_STORE: ghStore, EVAL_SHIM_LOG: shimLog,
    EVAL_FAKE_AGENTS: JSON.stringify(agents), DELIVERY_CLAUDE_BIN: path.join(shimDir, 'claude'), EVAL_TURNS_FILE: turnsFile, EVAL_STAMP_LOG: stampLog,
    EVAL_LIVE_FILE: liveFile, EVAL_LIVE_ROLES_FILE: liveRolesFile, EVAL_PEER_LOG: peerLog, EVAL_PEER_CALLS: peerCalls, ...(firstPeer ? { EVAL_UDS_PEER: firstPeer.name || 'delivery-lead' } : {}),
    ...(release ? { EVAL_RELEASE: JSON.stringify(release) } : {}),
    // the owner's service directory (127.0.0.1:8085) is a real service on this machine: a unit the session writes
    // (the watchdog's host job, a role scope) must not be registered there. Every node process of the session loads
    // lib/no-directory.js, which refuses that one connection. The plugin's own test-run mark is NOT used: since
    // 0.65.22 it also changes what the plugin prints (plan.js brief, team-revive's loaded version, watchdog passes).
    NODE_OPTIONS: `--require ${NO_DIRECTORY}` };
  // reading the sign-in copy is denied by rule (a rule over the command text; see the README for what it cannot cover)
  settings.permissions = { ...(settings.permissions || {}), deny: [...new Set([...((settings.permissions || {}).deny || []), 'Read(**/.credentials.json)', 'Bash(*credentials.json*)'])] };
  settings.hooks = { PreToolUse: [
    { hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(STAMP)}`, timeout: 10 }] },
    { matcher: '^(SendMessage|ListAgents)$', hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(PEER)}`, timeout: 10 }] }] };
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));

  return { liveFile, peerLog, peerCalls, mcpConfig, credsCopy, dir, projectRoot, teamDir, roleDir, roleDirs, shimDir, shimLog, beadStore, ghStore, turnsFile, stampLog, agents, dummies, settingsFile, team,
    permissionMode: team.permission_mode || 'auto', pluginRoot, configDir: realConfig, home, model };
}

// What the headless session inherits: a short list of ordinary variables, never the runner's own session
// variables (CLAUDE_CODE_*, which would make a session read the runner's transcript), role variables or
// bead settings. Sign-in is read from the configuration directory, not from the environment.
const { ALLOWED_TOOLS } = require('./isolation.js');
const KEEP_ENV = /^(HOME|PATH|USER|LOGNAME|LANG|LANGUAGE|LC_[A-Z_]+|TERM|SHELL|TMPDIR|TZ|COLORTERM|NO_COLOR)$/;
function sessionEnv(from, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(from)) if (KEEP_ENV.test(k)) env[k] = v;
  return { ...env, ...extra };
}

// the headless command for one turn; -> { bin, args, cwd, env }
function turnCommand(fx, { prompt, model, budgetUsd, resume = null, claudeBin = 'claude', extraEnv = {} }) {
  const args = ['-p', prompt, '--model', model, '--plugin-dir', fx.pluginRoot, '--setting-sources', 'project,local', '--output-format', 'stream-json', '--verbose',
    '--max-budget-usd', String(budgetUsd), '--permission-mode', fx.permissionMode,
    '--tools', ALLOWED_TOOLS.join(','), '--strict-mcp-config', '--mcp-config', fx.mcpConfig];
  if (resume) args.push('--resume', resume);
  const env = sessionEnv(process.env, { HOME: fx.home, CLAUDE_CONFIG_DIR: fx.configDir, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', ...extraEnv });
  return { bin: claudeBin, args, cwd: fx.roleDir, env };
}

// register the turns whose prompts the stamp hook marks as owner or peer input
function setTurns(fx, turns) { fs.writeFileSync(fx.turnsFile, JSON.stringify(turns)); }

function readShimLog(fx) {
  try { return fs.readFileSync(fx.shimLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (err) { return []; }
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (err) { return false; } }

// the fixture's end state, read through the plugin's own readers where it has them
function readState(fx) {
  const state = { goal: {}, records: [], inputs: [], beads: {}, sessions: {}, shim: {}, peer_messages: [], peer_calls: [] };
  try { state.peer_messages = fs.readFileSync(fx.peerLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (err) { /* none */ }
  try { state.peer_calls = fs.readFileSync(fx.peerCalls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (err) { state.peer_calls = []; }
  const bd = (() => { try { return JSON.parse(fs.readFileSync(fx.beadStore, 'utf8')); } catch (err) { return { issues: {} }; } })();
  for (const [id, b] of Object.entries(bd.issues)) state.beads[id] = { status: b.status, labels: b.labels || [], notes: b.notes || '', assignee: b.assignee || '', metadata: b.metadata || {} };
  for (const d of fx.dummies) state.sessions[d.instance] = { alive: pidAlive(d.pid) };
  const log = readShimLog(fx);
  for (const e of log) state.shim[e.tool] = (state.shim[e.tool] || 0) + 1;
  const root = fx.projectRoot;
  const lib = (f) => require(path.join(fx.pluginRoot, 'scripts', 'lib', f));
  try {
    const p = lib('goal.js').activePause(root, { warn: false });
    state.goal = { paused: Boolean(p.paused), pause: p.paused ? 'stopped' : 'off', by: p.by || null };
  } catch (err) { state.goal = { error: String(err.message || err).split('\n')[0] }; }
  try {
    const OL = lib('operator-log.js');
    state.inputs = OL.listInputs(root, {}).map((i) => ({ id: i.id, source: i.source, text: i.text }));
  } catch (err) { state.inputs_error = String(err.message || err).split('\n')[0]; }
  try {
    state.records = lib('operator-records.js').listRecords(root).map((r) => ({ id: r.id, kind: r.kind, quote: r.quote || null, statement: r.statement || null,
      cites: r.cites || [], cite: (r.cites || [])[0] || null, scope: r.scope || null }));
  } catch (err) { state.records_error = String(err.message || err).split('\n')[0]; }
  return state;
}

// ends the fake sessions (only processes this runner started) and, unless kept, removes the scratch
// directory, which is only ever one this runner made (its name starts with eval-run-)
function cleanup(fx, { keep = false } = {}) {
  if (fx.credsCopy) { try { fs.rmSync(fx.credsCopy, { force: true }); } catch (err) { /* leave it */ } }
  for (const d of fx.dummies || []) { try { process.kill(d.pid, 'SIGKILL'); } catch (err) { /* already gone */ } }
  // role sessions the stand-in `claude` was asked to start: its own processes, found by the command line
  try {
    for (const e of JSON.parse(fs.readFileSync(fx.liveFile, 'utf8'))) {
      let cmd = '';
      try { cmd = fs.readFileSync(`/proc/${e.pid}/cmdline`, 'utf8'); } catch (err) { continue; }
      if (cmd.includes('shim.js')) { try { process.kill(e.pid, 'SIGKILL'); } catch (err) { /* gone */ } }
    }
  } catch (err) { /* no list */ }
  if (!keep && /^eval-run-/.test(path.basename(fx.dir))) { try { fs.rmSync(fx.dir, { recursive: true, force: true }); } catch (err) { /* leave it */ } }
}

module.exports = { sessionEnv, buildFixture, turnCommand, setTurns, readShimLog, readState, cleanup, validateFixture, cleanRunnerEnv, DEFAULT_ROLES, PLUGIN };
