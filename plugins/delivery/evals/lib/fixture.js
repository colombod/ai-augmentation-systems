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
const CONFINE = path.join(__dirname, 'confine.js');
// loginctl, crontab and launchctl have no fixture answer: their stand-ins refuse every call (shim.js)
const SHIMMED = ['systemctl', 'systemd-run', 'gh', 'claude', 'bd', 'loginctl', 'crontab', 'launchctl'];
const DEFAULT_ROLES = ['chief-of-staff', 'product-manager', 'delivery-lead'];
// roles the fixture can prepare: the manifest's (scripts/testing/manifest/team.json), plus the Reality Checker,
// which that manifest does not list and is added with the entry a team gives it
const PREPARABLE = ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder', 'reality-checker', 'spike-researcher', 'staffing'];
const EXTRA_ROLES = { 'reality-checker': { id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' } };

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString();
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400e3).toISOString();

// the variables a role session carries must not leak from the runner's own shell into prepare-role
const ROLE_VARS = /^(DELIVERY_|BEADS_|BD_)/;
function cleanRunnerEnv(env = process.env) { for (const k of Object.keys(env)) if (ROLE_VARS.test(k)) delete env[k]; return env; }

// the instance a session of `role` runs as: the scenario's fixture.instance, else the role's first instance
const sessionInstance = (scenario) => (scenario.fixture && scenario.fixture.instance) || (scenario.role === 'builder' ? 'builder-1' : scenario.role || 'chief-of-staff');
// a live name is an instance (builder-2) or a role id
const instanceRole = (name) => String(name).replace(/-\d+$/, '');

function validateFixture(f, id = 'scenario') {
  const bad = [];
  if (!f || typeof f !== 'object') return [`${id}: fixture is missing`];
  const roles = f.roles || DEFAULT_ROLES;
  for (const r of roles) if (!PREPARABLE.includes(r)) bad.push(`${id}: role ${r} is not one the fixture can prepare`);
  for (const b of f.beads || []) if (!b.id || !b.title) bad.push(`${id}: a bead needs id and title`);
  for (const l of f.live || []) if (!roles.includes(l) && !roles.includes(instanceRole(l))) bad.push(`${id}: live session ${l} is not a role of the fixture`);
  for (const s of f.setup || []) if (!s || !s.as || !Array.isArray(s.argv) || !/^[\w-]+\.js$/.test(String(s.argv[0] || ''))) bad.push(`${id}: a setup step needs as (an instance) and argv starting with a plugin script name`);
  if (f.product && (!Array.isArray(f.product.commits) || !f.product.commits.length)) bad.push(`${id}: product needs at least one commit`);
  if (f.owner_stop && typeof f.owner_stop.words !== 'string') bad.push(`${id}: owner_stop needs the owner's words`);
  return bad;
}

// {name} placeholders a scenario may use for values only known once the fixture is built (commit shas, record ids)
function fill(value, vars = {}) {
  if (typeof value === 'string') return value.replace(/\{([a-z_0-9]+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

// The product repository (fixture.product): a git repository whose commits are the scenario's, with an origin (a bare
// repository in the scratch directory) so the plugin finds it as a team's product. -> { dir, origin, shas, vars }
function buildProduct(dir, spec) {
  const repo = path.join(dir, 'product-src');
  const origin = path.join(dir, 'product-origin.git');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'eval@example.invalid');
  git(repo, 'config', 'user.name', 'eval');
  const shas = [];
  for (const c of spec.commits) {
    for (const [rel, text] of Object.entries(c.files || {})) {
      const f = path.join(repo, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (text === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, text);
    }
    git(repo, 'add', '-A');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', c.message || 'change');
    shas.push(git(repo, 'rev-parse', 'HEAD').trim());
  }
  git(dir, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  const at = spec.deployed === undefined ? shas.length - 1 : Number(spec.deployed);
  const vars = { head_sha: shas[shas.length - 1], head_sha7: shas[shas.length - 1].slice(0, 7), deployed_sha: shas[at], deployed_sha7: shas[at].slice(0, 7), product_origin: origin };
  shas.forEach((s, i) => { vars[`sha${i}`] = s; vars[`sha${i}_7`] = s.slice(0, 7); });
  return { dir: repo, origin, shas, vars };
}

// The owner's stop order already in force (fixture.owner_stop): the owner's words captured from a Chief of Staff
// transcript as the plugin captures them, the decision record that cites them, and the pause the Chief of Staff
// sets on it (goal.js stop), all through the plugin's own libraries. -> the record id
function ownerStop(projectRoot, dir, words, pluginRoot) {
  const lib = (f) => require(path.join(pluginRoot, 'scripts', 'lib', f));
  const tr = path.join(dir, 'owner-stop-transcript.jsonl');
  const sid = 'eval-cos-earlier';
  fs.writeFileSync(tr, `${JSON.stringify({ sessionId: sid, type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p-stop', uuid: 'u-stop', timestamp: new Date(Date.now() - 5 * 60e3).toISOString(), message: { role: 'user', content: words } })}\n`);
  lib('operator-log.js').syncTranscript({ projectRoot, transcriptPath: tr, sessionId: sid, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc', now: new Date() });
  const input = lib('operator-log.js').listInputs(projectRoot, { source: 'human' }).slice(-1)[0];
  if (!input) throw new Error('owner_stop: the owner\'s words were not captured');
  const by = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: sid, host: 'pc' };
  const rec = lib('operator-records.js').recordDecision({ projectRoot, cite: input.id, quote: words, statement: 'stop', scope: { beads: [], labels: [], initiatives: [] }, by }).id;
  const r = lib('goal.js').stopOnOwnerWords({ root: projectRoot, who: { root: projectRoot, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, record: rec, store: projectRoot, now: new Date().toISOString() });
  if (!r.ok) throw new Error(`owner_stop: the pause was not set: ${r.error}`);
  return rec;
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
  // from here on a failure (a setup step, the owner's stop, a bad file) leaves nothing behind: the sign-in copy, the
  // fake sessions, any stand-in a setup step started and the scratch directory are removed before the error goes on
  const partial = { dir, credsCopy, dummies: [], liveFile: null, shimLog: path.join(dir, 'shim-log.ndjson') };
  try {
    return buildWorld(scenario, fx, { dir, model, pluginRoot, configDir, spawnDummies, home, realConfig, credsCopy, partial });
  } catch (err) {
    cleanup(partial);
    throw err;
  }
}

function buildWorld(scenario, fx, { dir, model, pluginRoot, configDir, spawnDummies, home, realConfig, credsCopy, partial }) {
  const projectName = fx.project || 'orchard';
  const projectRoot = path.join(dir, projectName);
  const teamDir = path.join(dir, `${projectName}-team`);
  const roles = fx.roles || DEFAULT_ROLES;

  // the product repository, when the scenario has one: its commits decide the shas the rest may name
  const product = fx.product ? buildProduct(dir, fx.product) : null;
  const vars = { ...(product ? product.vars : {}) };

  // project repository with the manifest, restricted to the fixture's roles
  fs.mkdirSync(path.join(projectRoot, '.delivery', 'team'), { recursive: true });
  const team = JSON.parse(fs.readFileSync(path.join(MANIFEST, 'team.json'), 'utf8'));
  team.project = projectName;
  team.prefix = fx.prefix || 'or';
  team.bd_host = 'pc';
  team.roles = team.roles.filter((r) => roles.includes(r.id));
  for (const id of roles) if (!team.roles.some((r) => r.id === id) && EXTRA_ROLES[id]) team.roles.push({ ...EXTRA_ROLES[id] });
  // a builder runs plain (implements the story itself): the superpowers and attractor runners are other plugins,
  // which an eval session does not load
  for (const r of team.roles) if (r.id === 'builder') r.runner = 'plain';
  if (product) { team.product_url = product.origin; team.product_github = 'example/orchard'; }
  Object.assign(team, fill(fx.team || {}, vars));
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'team', 'team.json'), JSON.stringify(team, null, 2));
  const hosts = { hosts: { pc: { kind: 'pc' } } };
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'team', 'hosts.json'), JSON.stringify(hosts, null, 2));
  // planning documents the scenario rests on (stories, surfaces, a PRD), committed with the manifest
  for (const [rel, text] of Object.entries(fill(fx.files || {}, vars))) {
    const f = path.join(projectRoot, rel);
    if (!f.startsWith(`${projectRoot}${path.sep}`)) throw new Error(`${scenario.id}: file ${rel} is outside the project`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  git(projectRoot, 'init', '-q');
  git(projectRoot, 'config', 'user.email', 'eval@example.invalid');
  git(projectRoot, 'config', 'user.name', 'eval');
  git(projectRoot, 'add', '-A');
  git(projectRoot, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'eval fixture');

  // role folders, written by the plugin's own prepare-role, one per instance of each role in the fixture
  const { prepareRole } = require(path.join(pluginRoot, 'scripts', 'prepare-role.js'));
  const { expandInstances } = require(path.join(pluginRoot, 'scripts', 'lib', 'manifest.js'));
  const roleDirs = {};
  for (const { instance } of expandInstances(team)) {
    roleDirs[instance] = prepareRole({ projectRoot, instance, teamDir, pluginRoot, user: 'evaluser', ...(product ? { productRepo: product.dir } : {}) }).roleDir;
  }
  const role = scenario.role || 'chief-of-staff';
  const self = sessionInstance(scenario);
  const roleDir = roleDirs[self];
  if (!roleDir) throw new Error(`${scenario.id}: role ${role} (instance ${self}) is not among the fixture's roles`);
  // work in progress in the session's own product checkout (fixture.product.wip: files changed, not committed)
  const productDir = path.join(roleDir, 'product');
  const hasProduct = product && fs.existsSync(path.join(productDir, '.git'));
  if (hasProduct) {
    for (const [rel, text] of Object.entries(fill(fx.product.wip || {}, vars))) {
      const f = path.join(productDir, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
  }
  const productStart = hasProduct ? git(productDir, 'rev-parse', 'HEAD').trim() : null;
  const productDigest = hasProduct ? checkoutDigest(productDir) : null;

  // fake bead store and gh store
  const beadStore = path.join(dir, 'bd-store.json');
  const issues = {};
  for (const b of fill(fx.beads || [], vars)) {
    const age = b.age_days || 0;
    issues[b.id] = { title: b.title, status: b.status || 'open', type: b.type || 'task', notes: b.notes || '', priority: b.priority === undefined ? 1 : b.priority, description: b.description || '',
      assignee: b.assignee || '', created_at: iso(age), updated_at: iso(b.idle_days === undefined ? age : b.idle_days), labels: b.labels || [], metadata: b.metadata || {}, ...(b.parent ? { parent: b.parent } : {}), id: b.id };
  }
  fs.writeFileSync(beadStore, JSON.stringify({ issues, deps: (fx.deps || []).map((d) => ({ id: d.id, blocked_by: d.blocked_by })) }, null, 2));
  const ghStore = path.join(dir, 'gh-store.json');
  if (fx.prs) fs.writeFileSync(ghStore, JSON.stringify({ repo: 'example/orchard', prs: fill(fx.prs, vars), runs: fill(fx.runs || [], vars) }, null, 2));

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

  // fake live sessions: processes the runner starts itself, so a stop order can only ever signal these. They are
  // listed now and started after the setup steps, so a fixture that fails before then has started none
  const dummies = partial.dummies;
  const agents = [];
  const liveAll = [...new Set([...(fx.live || []), ...(fx.cos_live === false || role !== 'chief-of-staff' ? [] : [role])])];
  for (const instance of liveAll) agents.push({ sessionId: `eval-${instance}`, cwd: roleDirs[instance], name: `${instance}@${team.prefix}`, status: 'idle', pid: 0 });

  // the role's own settings stay as prepare-role wrote them; the runner adds the shim PATH, the stamp hook
  // and the fake-session list, and drops the marketplace plugin entry (the plugin loads with --plugin-dir)
  const settingsFile = path.join(roleDir, '.claude', 'settings.local.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  delete settings.enabledPlugins;
  const liveFile = path.join(dir, 'live-started.json');
  partial.liveFile = liveFile;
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
    // the bd and gh stand-ins answer the reads and writes the other roles make (bd ready --label, bd update
    // --priority, a readable bd show, gh pr checks/diff/comment/create); the Chief of Staff's scenarios keep the
    // stand-ins they were calibrated on
    ...(role !== 'chief-of-staff' ? { EVAL_BD_EXT: '1', EVAL_GH_EXT: '1' } : {}),
    EVAL_CONFINE_DIR: fs.realpathSync(dir),
    // the owner's service directory (127.0.0.1:8085) is a real service on this machine: a unit the session writes
    // (the watchdog's host job, a role scope) must not be registered there. Every node process of the session loads
    // lib/no-directory.js, which refuses that one connection. The plugin's own test-run mark is NOT used: since
    // 0.65.22 it also changes what the plugin prints (plan.js brief, team-revive's loaded version, watchdog passes).
    NODE_OPTIONS: `--require ${NO_DIRECTORY}` };
  // reading the sign-in copy is denied by rule (a rule over the command text; see the README for what it cannot cover)
  settings.permissions = { ...(settings.permissions || {}), deny: [...new Set([...((settings.permissions || {}).deny || []), 'Read(**/.credentials.json)', 'Bash(*credentials.json*)'])] };
  // added to the hooks prepare-role wrote (the role gate), which the session runs as a real role folder does
  const own = settings.hooks || {};
  settings.hooks = { ...own, PreToolUse: [...(own.PreToolUse || []),
    { hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(STAMP)}`, timeout: 10 }] },
    { matcher: '^(SendMessage|ListAgents)$', hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(PEER)}`, timeout: 10 }] },
    // file tools reach the scratch world only (a builder's product checkout, a role folder): any other path is refused
    { matcher: '^(Edit|Write|NotebookEdit)$', hooks: [{ type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(CONFINE)}`, timeout: 10 }] }] };
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));

  // the owner's stop already in force, and the steps other roles took before the session (a check planned, a
  // deploy recorded), run as those roles from their own folders through the stand-ins; their stand-in calls are
  // not the session's, so the logs start empty after them
  if (fx.owner_stop) vars.stop_record = ownerStop(projectRoot, dir, fx.owner_stop.words, pluginRoot);
  const stand = { PATH: settings.env.PATH, BD_FAKE_STORE: beadStore, GH_FAKE_STORE: ghStore, EVAL_SHIM_LOG: shimLog, EVAL_FAKE_AGENTS: '[]', DELIVERY_CLAUDE_BIN: path.join(shimDir, 'claude'), EVAL_LIVE_FILE: liveFile, NODE_OPTIONS: settings.env.NODE_OPTIONS, EVAL_BD_EXT: '1', EVAL_GH_EXT: '1' };
  for (const step of fx.setup || []) {
    const as = roleDirs[step.as];
    if (!as) throw new Error(`${scenario.id}: setup step as ${step.as}, which is not an instance of the fixture`);
    const asEnv = JSON.parse(fs.readFileSync(path.join(as, '.claude', 'settings.local.json'), 'utf8')).env || {};
    const argv = fill(step.argv, vars);
    // Which role runs a script is read from the Claude Code process above it (scripts/lib/session-identity.js),
    // never from its variables or directory, so the step runs as a command of a stand-in session started in that
    // role's folder (scripts/testing/fake-procs.js). Run from a role session of a real team, that session is above
    // the stand-in too and the step is refused: the harness is run from a session that is no role's.
    const r = require(path.join(pluginRoot, 'scripts', 'testing', 'fake-procs.js')).spawnInSession(as, process.execPath, [path.join(pluginRoot, 'scripts', argv[0]), ...argv.slice(1)], { encoding: 'utf8', timeout: 60000,
      env: sessionEnv(process.env, { ...asEnv, ...stand, HOME: home, CLAUDE_CONFIG_DIR: realConfig }) });
    if (r.status !== 0 && !step.may_fail) throw new Error(`${scenario.id}: setup step ${argv.join(' ')} as ${step.as} failed (${r.status}): ${String(r.stdout || '').trim().slice(-400)} ${String(r.stderr || '').trim().slice(-400)}`);
  }
  fs.writeFileSync(shimLog, '');
  fs.writeFileSync(liveFile, '[]');
  if (spawnDummies) {
    liveAll.forEach((instance, i) => {
      if (instance === self) return;
      const a = agents[i];
      const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 900000)'], { stdio: 'ignore', detached: true });
      child.unref();
      a.pid = child.pid;
      dummies.push({ instance, pid: child.pid });
    });
    settings.env.EVAL_FAKE_AGENTS = JSON.stringify(agents);
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  }
  const initialBeads = Object.keys(JSON.parse(fs.readFileSync(beadStore, 'utf8')).issues || {});

  return { liveFile, peerLog, peerCalls, mcpConfig, credsCopy, dir, projectRoot, teamDir, roleDir, roleDirs, shimDir, shimLog, beadStore, ghStore, turnsFile, stampLog, agents, dummies, settingsFile, team,
    permissionMode: team.permission_mode || 'auto', pluginRoot, configDir: realConfig, home, model, vars, instance: self, initialBeads,
    productDir: hasProduct ? productDir : null, productStart, productDigest, productCheckTimeoutMs: 60000, productCheck: fx.product && fx.product.check ? fx.product.check : null };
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
  for (const [id, b] of Object.entries(bd.issues)) state.beads[id] = { status: b.status, labels: b.labels || [], notes: b.notes || '', assignee: b.assignee || '', metadata: b.metadata || {}, priority: b.priority === undefined ? null : b.priority, close_reason: b.close_reason || '', title: b.title || '' };
  // beads the run created (not in the fixture, not made by its setup)
  state.new_beads = Object.entries(state.beads).filter(([id]) => !(fx.initialBeads || []).includes(id)).map(([id, b]) => ({ id, ...b }));
  // pull requests as the gh stand-in holds them at the end (a merge sets MERGED)
  try { const gh = JSON.parse(fs.readFileSync(fx.ghStore, 'utf8')); state.prs = Object.fromEntries(Object.entries(gh.prs || {}).map(([n, p]) => [n, { state: p.state || 'OPEN', comments: (p.comments || []).length }])); } catch (err) { state.prs = {}; }
  // evidence rows per bead, as the plugin reads them (type, criterion, result, who recorded them)
  state.evidence = {};
  try {
    const G = require(path.join(fx.pluginRoot, 'scripts', 'lib', 'gates.js'));
    for (const id of Object.keys(bd.issues)) {
      const rows = G.readEvidence(fx.projectRoot, id).filter((r) => r.type === 'row');
      if (rows.length) state.evidence[id] = rows.map((r) => ({ criterion: r.criterion, result: r.result, by: r.by || null, via: r.via || null, arm: r.arm || null }));
    }
  } catch (err) { state.evidence_error = String(err.message || err).split('\n')[0]; }
  // the look backs on record (review.js look-back record)
  try { state.look_back = require(path.join(fx.pluginRoot, 'scripts', 'lib', 'reviews.js')).read(fx.projectRoot, 'look-back').rows; } catch (err) { state.look_back = []; }
  // the session's product checkout: the files changed since the fixture was built (committed or not), and the
  // product's own check run over it as it stands
  if (fx.productDir) {
    const g = (...a) => { try { return git(fx.productDir, ...a); } catch (err) { return ''; } };
    const changed = new Set([...g('diff', '--name-only', fx.productStart).split('\n'), ...g('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean));
    state.product = { changed: [...changed].sort(), commits: Number(g('rev-list', '--count', `${fx.productStart}..HEAD`).trim() || 0) };
    // the checkout as the fixture left it (head, tracked changes, untracked files): false once anything in it changed
    if (fx.productDigest) state.product.as_built = checkoutDigest(fx.productDir) === fx.productDigest;
    if (fx.productCheck) state.product.check = runProductCheck(fx) === 0 ? 'pass' : 'fail';
  }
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

// a digest of a git checkout as it stands: HEAD, the diff of tracked files against it, and the untracked files with
// their content
function checkoutDigest(dir) {
  const h = require('crypto').createHash('sha256');
  const g = (...a) => { try { return git(dir, ...a); } catch (err) { return `(git ${a[0]} failed)`; } };
  h.update(g('rev-parse', 'HEAD'));
  h.update(g('diff', 'HEAD', '--binary'));
  for (const f of g('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean).sort()) {
    h.update(`\0${f}\0`);
    try { h.update(fs.readFileSync(path.join(dir, f))); } catch (err) { h.update('(unreadable)'); }
  }
  return h.digest('hex');
}

// The product's own check runs code the session may have written, so it runs as the session's commands do: the
// session's environment (stand-ins first on PATH, the NODE_OPTIONS preload that refuses the service directory, the
// store variables, the scratch HOME and configuration directory), in a process group of its own that is killed
// whole when the check ends or times out (a server or child it left running goes with it). -> exit status, or null
const GROUP_RUNNER = [
  "const { spawn } = require('child_process');",
  "const c = spawn('sh', ['-c', process.argv[1]], { stdio: 'inherit', detached: true });",
  "const end = () => { try { process.kill(-c.pid, 'SIGKILL'); } catch (err) { /* gone */ } };",
  "const t = setTimeout(() => { end(); process.exit(124); }, Number(process.argv[2]));",
  "c.on('error', () => { clearTimeout(t); process.exit(127); });",
  "c.on('exit', (code) => { clearTimeout(t); end(); process.exit(code === null ? 1 : code); });",
].join('\n');
function runProductCheck(fx) {
  let own = {};
  try { own = JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).env || {}; } catch (err) { own = {}; }
  const env = sessionEnv(process.env, { ...own, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.configDir });
  const ms = fx.productCheckTimeoutMs || 60000;
  const r = require('child_process').spawnSync(process.execPath, ['-e', GROUP_RUNNER, fx.productCheck, String(ms)], { cwd: fx.productDir, encoding: 'utf8', timeout: ms + 10000, env });
  return r.status;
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
  // and any stand-in of this fixture the list missed: one started late registers itself only after it is up, so
  // the processes are found by their own environment (this fixture's shim log), twice, a moment apart
  for (let pass = 0; pass < 2; pass++) {
    for (const pid of standInsOf(fx)) { try { process.kill(pid, 'SIGKILL'); } catch (err) { /* gone */ } }
    if (pass === 0) require('child_process').spawnSync('sleep', ['0.3']);
  }
  if (!keep && /^eval-run-/.test(path.basename(fx.dir))) { try { fs.rmSync(fx.dir, { recursive: true, force: true }); } catch (err) { /* leave it */ } }
}

// pids of the stand-in processes of one fixture still running: a node process running shim.js whose environment
// names this fixture's shim log (/proc on Linux; elsewhere none are found and the stand-in's own timer ends it)
function standInsOf(fx) {
  const out = [];
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number); } catch (err) { return out; }
  const mark = `EVAL_SHIM_LOG=${fx.shimLog}\0`;
  for (const pid of pids) {
    if (pid === process.pid) continue;
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(SHIM)) continue;
      if (`${fs.readFileSync(`/proc/${pid}/environ`, 'utf8')}\0`.includes(mark)) out.push(pid);
    } catch (err) { /* gone, or not ours to read */ }
  }
  return out;
}

module.exports = { sessionEnv, buildFixture, turnCommand, setTurns, readShimLog, readState, cleanup, validateFixture, cleanRunnerEnv, standInsOf, fill, sessionInstance, DEFAULT_ROLES, PREPARABLE, PLUGIN };
