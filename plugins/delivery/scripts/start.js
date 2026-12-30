#!/usr/bin/env node
// scripts/start.js — the deterministic half of /delivery:start. The skill asks the human; this script
// never prompts. Two modes:
//
//   start.js --check [--project <root>]
//       prerequisites as a pass/fail list with the fix for each; exit 1 when a hard one is missing.
//   start.js --project <root> [--host <name>] [--preset minimal|full] [--product-repo <path|url>]
//            [--prefix <bd prefix>] [--runner superpowers|attractor|plain] [--permission-mode <mode>]
//            [--models quality|balanced|economy] [--reality-checker] [--team-dir <dir>] [--user <name>] [--launch [--keep-alive]] [--import-beads <file>] [--dry-run]
//       scaffold a shipping team: manifest from the preset (never overwriting one), bd init when
//       .beads is absent, prepare-role for every instance not yet prepared, then the command that
//       starts each session. --dry-run prints the plan and writes nothing. --import-beads loads a
//       `bd export` file (JSONL) into the project's beads once: ids must carry the team's prefix,
//       an id already present is skipped and never overwritten.
//
// Exit codes: 0 ok; 1 a hard prerequisite is missing or the scaffold was refused; 2 usage error.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadManifest, validateManifest, manifestWarnings, expandInstances, roleRetired, TEAM_REL, HOSTS_REL, RUNNERS } = require('./lib/manifest.js');
const { sessionName } = require('./lib/session-name.js');
const { inTurn } = require('./lib/index-turn.js');

const PLUGIN_ROOT = path.join(__dirname, '..');
const PLUGIN_ID = 'delivery@ai-augmentation-systems';
// The scripts use only Node built-ins and nothing newer than Node 18; the tests use node:test.
const MIN_NODE_MAJOR = 18;
// Cross-session messaging (SendMessage, ListAgents) is documented from Claude Code v2.1.224 on macOS and Linux.
const MIN_CLAUDE = [2, 1, 224];
const PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];

// role id -> manifest entry (host filled in later). Models follow templates/team.json.
const ROLE_ENTRIES = {
  'chief-of-staff': { id: 'chief-of-staff', brief: 'delivery/chief-of-staff', model: 'opus', mode: 'delegate' },
  staffing: { id: 'staffing', brief: 'delivery/staffing', model: 'sonnet', mode: 'delegate' },
  'product-manager': { id: 'product-manager', brief: 'delivery/product-manager', model: 'opus' },
  'delivery-lead': { id: 'delivery-lead', brief: 'delivery/delivery-lead', model: 'sonnet' },
  'progress-observer': { id: 'progress-observer', brief: 'delivery/progress-observer', model: 'haiku' },
  'spike-researcher': { id: 'spike-researcher', brief: 'delivery/spike-researcher', model: 'sonnet' },
  builder: { id: 'builder', brief: 'delivery/builder', model: 'sonnet', steward: true },
  'reality-checker': { id: 'reality-checker', brief: 'delivery/reality-checker', model: 'sonnet' },
  'tech-writer': { id: 'tech-writer', brief: 'delivery/tech-writer', model: 'sonnet' },
  // one per machine, not in a preset: added by Staffing (team-role.js add host-manager) on the team whose
  // manifest holds it, then installed as a user unit (host-manager.js install)
  'host-manager': { id: 'host-manager', brief: 'delivery/host-manager', model: 'opus' },
};
// --models: one model per role for the whole team. balanced is the role defaults (opus for the Chief
// of Staff and the Product Manager); quality also puts the Delivery Manager on opus; economy moves
// all three to sonnet and Staffing to haiku. Builders stay on sonnet in every preset.
// large_model is the model a builder gives its subagents for a size-L bead (env DELIVERY_LARGE_MODEL).
const MODEL_PRESETS = {
  quality: { 'chief-of-staff': 'opus', 'product-manager': 'opus', 'delivery-lead': 'opus', builder: 'sonnet', 'spike-researcher': 'sonnet', staffing: 'sonnet', 'progress-observer': 'haiku', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', large_model: 'opus' },
  balanced: { 'chief-of-staff': 'opus', 'product-manager': 'opus', 'delivery-lead': 'sonnet', builder: 'sonnet', 'spike-researcher': 'sonnet', staffing: 'sonnet', 'progress-observer': 'haiku', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', large_model: 'opus' },
  economy: { 'chief-of-staff': 'sonnet', 'product-manager': 'sonnet', 'delivery-lead': 'sonnet', builder: 'sonnet', 'spike-researcher': 'sonnet', staffing: 'haiku', 'progress-observer': 'haiku', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', large_model: 'sonnet' },
};
const PRESETS = {
  minimal: ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder'],
  full: ['chief-of-staff', 'staffing', 'product-manager', 'delivery-lead', 'progress-observer', 'spike-researcher', 'reality-checker', 'tech-writer', 'builder'],
};

// R-33: a customer surface no test reaches needs the Reality Checker, so a declared surface with
// scriptable: false puts it in the minimal preset too. So does a command-line surface (command_line:
// true): its stories are verified by verify-run.js, which only the Reality Checker may run, never the
// builder. The surface ids that need the Reality Checker:
function unscriptableSurfaces(projectRoot) {
  const dir = path.join(projectRoot, '.delivery', 'initiatives');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (err) { return []; }
  const { loadSurface } = require('./lib/surface.js');
  return names.flatMap((n) => loadSurface(projectRoot, n).surfaces.filter((x) => x.scriptable === false || x.command_line === true).map((x) => `${n}/${x.id}`));
}
function presetRoles(preset, { realityChecker = false, unscriptable = [] } = {}) {
  const ids = PRESETS[preset].slice();
  if (!ids.includes('reality-checker') && (realityChecker || unscriptable.length)) ids.splice(ids.indexOf('builder'), 0, 'reality-checker');
  return ids;
}

class UsageError extends Error {}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, ...opts });
  if (r.error) return { ok: false, missing: r.error.code === 'ENOENT', out: '', err: r.error.message };
  return { ok: r.status === 0, missing: false, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function versionAtLeast(have, need) {
  for (let i = 0; i < need.length; i++) {
    if ((have[i] || 0) > need[i]) return true;
    if ((have[i] || 0) < need[i]) return false;
  }
  return true;
}

function claudeConfigDir(env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return undefined; }
}

// ---- prerequisites ----

const BEADS_ENV_KEYS = /^BEADS_(DIR|DB|ACTOR)$/;

// Each row: { name, status: 'pass' | 'fail' | 'warn' | 'unknown', detail, fix, hard }.
// services: the user services' task limits as lib/service-limits.js readServices gives them, in place of
// reading systemctl (a test)
function checkPrerequisites({ env = process.env, project, platform = process.platform, nodeVersion = process.versions.node, services } = {}) {
  const rows = [];
  const runEnv = { ...env };
  const nodeMajor = Number(String(nodeVersion).split('.')[0]);
  rows.push(nodeMajor >= MIN_NODE_MAJOR
    ? { name: 'node', status: 'pass', detail: `${nodeVersion} (need ${MIN_NODE_MAJOR} or later)`, hard: true }
    : { name: 'node', status: 'fail', detail: `${nodeVersion} is older than ${MIN_NODE_MAJOR}`, fix: `install Node ${MIN_NODE_MAJOR} or later`, hard: true });

  const git = run('git', ['--version'], { env: runEnv });
  rows.push(git.ok
    ? { name: 'git', status: 'pass', detail: git.out, hard: true }
    : { name: 'git', status: 'fail', detail: 'not found on PATH', fix: 'install git', hard: true });

  const bd = run('bd', ['version'], { env: runEnv });
  if (bd.ok) {
    rows.push({ name: 'bd (beads)', status: 'pass', detail: bd.out.split('\n')[0], hard: true });
  } else if (platform === 'win32') {
    rows.push(windowsBdRow(bd, smartAppControl(runEnv)));
  } else {
    rows.push({ name: 'bd (beads)', status: 'fail', detail: bd.missing ? 'not found on PATH' : `\`bd version\` failed: ${bd.err.slice(0, 120)}`,
      fix: `install beads so \`bd\` is on PATH (${SETUP_DOC})`, hard: true });
  }

  rows.push(uvRow(runEnv));

  const claude = run('claude', ['--version'], { env: runEnv });
  const need = MIN_CLAUDE.join('.');
  if (claude.missing) {
    rows.push({ name: 'claude (Claude Code)', status: 'fail', detail: 'not found on PATH', fix: `install Claude Code v${need} or later`, hard: true });
  } else {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(claude.out);
    if (!claude.ok || !m) {
      rows.push({ name: 'claude (Claude Code)', status: 'unknown', detail: '`claude --version` could not be read',
        fix: `verify manually that Claude Code is v${need} or later (cross-session messaging)`, hard: false });
    } else {
      const have = [Number(m[1]), Number(m[2]), Number(m[3])];
      rows.push(versionAtLeast(have, MIN_CLAUDE)
        ? { name: 'claude (Claude Code)', status: 'pass', detail: `${have.join('.')} (cross-session messaging needs ${need} or later)`, hard: true }
        : { name: 'claude (Claude Code)', status: 'fail', detail: `${have.join('.')} is older than ${need}, which cross-session messaging needs`, fix: 'run `claude update`', hard: true });
    }
  }
  if (platform !== 'darwin' && platform !== 'linux') {
    rows.push({ name: 'platform', status: 'warn', detail: `${platform}: cross-session messaging is documented for macOS and Linux`,
      fix: platform === 'win32' ? `run the team inside WSL2 (${SETUP_DOC}, Windows)` : 'run the team on macOS or Linux', hard: false });
  }

  rows.push(pluginRow(env));

  if (project) {
    const root = path.resolve(project);
    // the named project's tracker is read, never the caller's: a role session's BEADS_* variables name its own
    // project's, and bd prefers them to the directory it runs in
    const projectEnv = Object.fromEntries(Object.entries(runEnv).filter(([k]) => !BEADS_ENV_KEYS.test(k)));
    if (!fs.existsSync(path.join(root, '.git'))) {
      rows.push({ name: 'project repo remote', status: 'warn', detail: `${root} is not a git repository yet`, fix: 'start.js runs `git init`; add a private remote with `git remote add origin <url>`', hard: false });
    } else {
      const remote = run('git', ['remote', 'get-url', 'origin'], { cwd: root, env: runEnv });
      rows.push(remote.ok
        ? { name: 'project repo remote', status: 'pass', detail: remote.out, hard: false }
        : { name: 'project repo remote', status: 'warn', detail: 'no origin remote', fix: 'add a private remote (`git remote add origin <url>`) so plans are pushed and operator records travel on its delivery-operator branch (sessions need push access to publish them)', hard: false });
    }
    if (bd.ok && fs.existsSync(path.join(root, '.beads'))) {
      const ids = beadsIssueIds(root, projectEnv);
      rows.push(ids
        ? { name: 'beads issues', status: 'pass', detail: `${issuesOf(ids.length)} in ${path.join(root, '.beads')}`, hard: false }
        : { name: 'beads issues', status: 'unknown', detail: 'this machine has no readable database yet', fix: 'run start.js (it fetches the team\'s issues with `bd bootstrap`)', hard: false });
    }
    if (bd.ok && fs.existsSync(path.join(root, '.beads'))) rows.push(beadsSyncRow(run('bd', ['dolt', 'remote', 'list', '--json'], { cwd: root, env: projectEnv })));
  }
  rows.push(sealRow({ env: runEnv }));
  if (platform === 'linux') rows.push(...serviceLimitRows({ project, env: runEnv, services }));
  if (platform === 'linux') rows.push(...roleUnitRows({ project, env: runEnv }));
  // Amplifier is not a prerequisite; where it is installed it owns the machine's setup (skills/amplifier)
  const A = require('./lib/amplifier.js');
  rows.push(...A.checkRows(A.detect({ env: runEnv, platform, run: (c, a) => run(c, a, { env: runEnv, timeout: 60000 }) })));
  return rows;
}

// The installed plugin against the copy running: one --check row, and the installed version for --migrate.
function pluginRow(env) {
  const configDir = claudeConfigDir(env);
  const installed = readJsonFile(path.join(configDir, 'plugins', 'installed_plugins.json'));
  if (installed === undefined) {
    return { name: 'delivery plugin', status: 'unknown', detail: 'no readable plugins/installed_plugins.json in the Claude config directory',
      fix: `verify with /plugin that ${PLUGIN_ID} is installed`, hard: false };
  }
  const entries = installed && installed.plugins && installed.plugins[PLUGIN_ID];
  const entry = Array.isArray(entries) ? entries[0] : entries;
  if (!entry) {
    // in a role session `claude plugin install` is denied: the sanctioned way is plugin-local.js (always --scope local)
    const inRole = !!(env.DELIVERY_ROLE || env.DELIVERY_ROLE_DIR);
    const fix = inRole
      ? `install it for this folder only: node ${path.join(PLUGIN_ROOT, 'scripts', 'plugin-local.js')} install${env.DELIVERY_ROLE_DIR ? ` --dir '${env.DELIVERY_ROLE_DIR}'` : ''} (always --scope local)`
      : `install it for this folder only: claude plugin install ${PLUGIN_ID} --scope local (--scope project shares it with everyone who uses the folder; --scope user installs it for every project on this machine)`;
    return { name: 'delivery plugin', status: 'warn', detail: 'not listed as installed', fix, hard: false };
  }
  const settings = readJsonFile(path.join(configDir, 'settings.json'));
  const enabled = settings && settings.enabledPlugins ? settings.enabledPlugins[PLUGIN_ID] : undefined;
  if (enabled === false) return { name: 'delivery plugin', status: 'warn', detail: `installed (${entry.version || 'version unknown'}) but disabled in settings.json`, fix: 'enable it with /plugin', hard: false, version: entry.version, enabled };
  const mine = (readJsonFile(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json')) || {}).version;
  const older = mine && entry.version && /^\d+\.\d+\.\d+$/.test(entry.version)
    && !versionAtLeast(entry.version.split('.').map(Number), mine.split('.').map(Number));
  return older
    ? { name: 'delivery plugin', status: 'warn', detail: `installed ${entry.version} is older than this copy (${mine}); the installed hooks may lack the shipping team`, fix: 'update it with /plugin', hard: false, version: entry.version, enabled }
    : { name: 'delivery plugin', status: 'pass', detail: `installed (${entry.version || 'version unknown'}${enabled === true ? ', enabled' : ''})`, hard: false, version: entry.version, enabled };
}

const SETUP_DOC = 'docs/quickstart.md, "Setting up beads"';

// Each delivery service's systemd task limit against the team's role sessions on this host
// (lib/service-limits.js): a service under it stops role starts. The team is read from the project's
// team.json when there is one; this host is DELIVERY_HOST or the short hostname, as team.json names it.
// No systemctl (a container, a system without systemd): no rows.
function serviceLimitRows({ project, env = process.env, team, services, host } = {}) {
  const SL = require('./lib/service-limits.js');
  if (services === undefined) {
    if (!run('systemctl', ['--version'], { env }).ok) return [];
    services = SL.readServices((c, a) => run(c, a, { env, timeout: 20000 }));
  }
  if (team === undefined && project) team = readJsonFile(path.join(path.resolve(project), TEAM_REL)) || null;
  const here = host || require('./lib/team-revive.js').hostOf(env);
  return SL.serviceRows(services, SL.sessionsOn(team, here));
}

// The user units that serve the team's role directories on this host (lib/team-revive.js servingUnits).
// One the delivery plugin did not write (its ExecStart runs claude remote-control itself) is named with
// the exact fix: stop and disable it, then install the plugin's own. The plugin never changes that unit:
// it is the owner's. While it serves a directory, the plugin's own unit is not installed there, and when
// both serve it, that is two start paths for one directory, so the plugin starts neither. No row for a
// directory no unit serves. home: the user's home (HOME, as a test sets it).
function roleUnitRows({ project, env = process.env, team, host, home } = {}) {
  if (!project) return [];
  const root = path.resolve(project);
  if (team === undefined) team = readJsonFile(path.join(root, TEAM_REL)) || null;
  if (!team || !Array.isArray(team.roles)) return [];
  const R = require('./lib/team-revive.js');
  const here = host || R.hostOf(env);
  const h = home || env.HOME || os.homedir();
  let roster = {};
  try { roster = require('./lib/roster.js').readRoster(root).instances || {}; } catch (err) { roster = {}; }
  const rows = [];
  for (const { instance, role } of expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === here)) {
    const roleDir = (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
    const all = R.servingUnits(roleDir, { home: h });
    if (!all.length) continue;
    const name = `role unit ${instance}`;
    const hand = all.filter((u) => !u.written).map((u) => u.unit);
    const own = all.filter((u) => u.written).map((u) => u.unit);
    if (!hand.length) { rows.push({ name, status: 'pass', detail: `${own.join(', ')}, the delivery plugin's own, serves ${roleDir}: it is the role's start path`, hard: false }); continue; }
    const why = own.length
      ? `the plugin's own ${own.join(', ')} serves it too: two start paths for one role directory, so the plugin starts neither`
      : role.id === 'chief-of-staff' ? 'the plugin\'s own unit is not installed while it does' : 'the plugin starts that role only through it';

    rows.push({ name, status: 'warn', detail: `${hand.join(', ')} serves ${roleDir} with claude remote-control, and the delivery plugin did not write it; ${why}`,
      fix: R.unitFix(hand, { role: role.id, root }), hard: false });
  }
  return rows;
}

// Test runs are sealed (run-tests.js): without bubblewrap they are refused, and each one may fill a
// RAM-backed tmpfs up to its cap (DELIVERY_TEST_TMP_MB, 2048 by default). The per-host limit is how many
// capped runs fit in the memory available now: builders and reviewers running the suite at once must
// stay under it, or the host swaps or kills them. Fewer than two warns.
function sealRow({ env = process.env, bwrap, freeBytes } = {}) {
  const T = require('./testing/run-tests.js');
  const where = bwrap !== undefined ? bwrap : T.bwrapPath(env);
  const cap = T.caps(env).bytes;
  const free = freeBytes !== undefined ? freeBytes : require('os').freemem();
  const fit = Math.floor(free / cap);
  const mb = (b) => `${Math.round(b / (1024 * 1024))} MB`;
  if (!where) return { name: 'sealed test runs', status: 'fail', detail: 'bubblewrap (bwrap) not found: run-tests.js refuses every run here', fix: 'install bubblewrap (apt install bubblewrap); test runs are sealed and never run unsealed without an owner record', hard: false };
  const detail = `bwrap at ${where}; each run may take ${mb(cap)} of memory, ${mb(free)} available: at most ${fit} at once on this host`;
  return fit >= 2
    ? { name: 'sealed test runs', status: 'pass', detail, hard: false }
    : { name: 'sealed test runs', status: 'warn', detail, fix: 'run fewer suites at once, free memory, or lower DELIVERY_TEST_TMP_MB', hard: false };
}

// The team starts itself (--launch). Each role on this machine gets its first turn headless, in its own
// role directory, in the team's permission mode, and joins the team; the session it creates is on the
// roster, so the watchdog (--keep-alive) can resume it whenever work is due. Before this, the operator
// started every session by hand and, in their default mode, approved its steps: the opposite of rule 0.
const JOIN_PROMPT = '/delivery:team join';
// Each session is named `<instance>@<team>` (lib/session-name.js): names are machine-wide, and a bare
// "chief-of-staff" reached another team's Chief of Staff on the same host.
// Why nothing may be installed or started now, or null: the owner's pause holds (goal.js stop), or cannot be
// read, which counts as held (fail closed, as the start pass reads it).
function pausedBy(projectRoot) {
  try {
    const p = require('./lib/goal.js').activePause(projectRoot, { warn: false });
    return p.paused ? `the owner has paused the work (${p.by || 'the owner'}); resume it with the owner's Yes (goal.js ask pause off) first` : null;
  } catch (err) { return `the owner's pause could not be read (${String(err.message || err).split('\n')[0].slice(0, 120)}), so nothing is started`; }
}
function launchTeam({ projectRoot, prepared, host, permissionMode, prefix, env, dryRun, w, say, team = null }) {
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  const here = prepared.filter((p) => p.host === host);
  const elsewhere = prepared.filter((p) => p.host !== host).map((p) => `${p.instance} (${p.host})`);
  say(`  launch (on host "${host}"):`);
  const held = pausedBy(projectRoot);
  if (held) { say(`    not started: ${held}`); return { code: 1 }; }
  if (!here.length) { say(`    nothing to start: no role of this team runs on host "${host}" (pass --host with this machine's name in hosts.json)`); return { code: 1 }; }
  const roster = require('./lib/roster.js').readRoster(projectRoot).instances || {};
  const at = new Date().toISOString().replace(/[:.]/g, '-');
  // one live session per role (lib/one-session.js): the open sessions are listed first, and a role
  // already running, or one whose sessions cannot be listed, is not started again (hjx.1.6.17)
  const OS = require('./lib/one-session.js');
  const listed = run(bin, ['agents', '--json'], { env, timeout: 15000 });
  let live = null;
  try { const j = listed.ok ? JSON.parse(listed.out) : null; live = Array.isArray(j) ? j : null; } catch (err) { live = null; }
  const R = require('./lib/team-revive.js');
  const home = env.HOME || os.homedir();
  let now = {};
  try { now = require('./lib/roster.js').current(projectRoot, { live, env, ...(team ? { team } : {}) }).instances; } catch (err) { now = {}; }
  const starts = [];
  const opens = {}; // instance -> { unit } or { id }: what the line telling the owner how to open a role names
  for (const { instance, roleDir } of here) {
    // a role a user unit serves is started by that unit alone: a session here would be a second beside it
    const unit = R.remoteControlUnitFor(roleDir, { home });
    if (unit) { opens[instance] = { unit }; say(`    ${instance}: not started: it is served by the user unit ${unit}, its start path`); continue; }
    // a role that joined, by the session that is its newest now (lib/roster.js current)
    const known = roster[instance] && roster[instance].session_id && (now[instance] || roster[instance]).session_id;
    if (known) opens[instance] = { id: known };
    const lives = OS.liveOf(instance, { roleDir, live, prefix });
    if (lives === null) { say(`    ${instance}: not started: the open sessions could not be listed (\`${bin} agents --json\`), so a start could put a second session beside a live one`); continue; }
    if (lives.length) { opens[instance] = { id: lives[0].sessionId || known }; say(`    ${instance}: already running as ${OS.described(lives)}; not started again`); continue; }
    if (known) { say(`    ${instance}: already started (session ${known}); the watchdog resumes it when work is due`); continue; }
    // no start from a folder on a different plugin version than the team's newest, or with none installed (owner rule,
    // 2026-12-21: mixed versions are never allowed); a version that cannot be read holds it too
    // (a dry run installs nothing, so its folders hold no install yet: the check is the real launch's)
    let versionWhy;
    try { versionWhy = dryRun ? null : require('./lib/team-versions.js').startProblem(projectRoot, roleDir, { config: claudeConfigDir(env), env }); } catch (err) { versionWhy = `its plugin version could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)})`; }
    if (versionWhy) { say(`    ${instance}: not started: ${versionWhy}`); continue; }
    const args = ['-p', JOIN_PROMPT, ...(permissionMode && permissionMode !== 'default' ? ['--permission-mode', permissionMode] : []), '--name', sessionName(instance, prefix)];
    // the session's id is chosen here, so the command that opens it can be printed before it has joined
    const id = require('crypto').randomUUID();
    if (!dryRun) args.push('--session-id', id);
    starts.push({ instance, roleDir, args, id });
  }
  // the host's role-session limit (lib/host-capacity.js, team-runtime-26): the role servers this host runs,
  // across all teams, are counted once, and a launch that would pass the limit starts none of its roles
  const HC = require('./lib/host-capacity.js');
  const running = HC.serversRunning();
  say(`    ${HC.countLine({ team, running })}`);
  const cap = starts.length ? HC.check({ team, running, starting: starts.length, what: starts.map((x) => x.instance).join(', ') }) : { ok: true };
  if (!cap.ok) {
    say(`    ${dryRun ? 'would not start: ' : ''}${cap.line}`);
    if (!dryRun) return { code: 1 };
  }
  for (const { instance, roleDir, args, id } of starts) {
    if (dryRun) { opens[instance] = { id: '<its session id, printed by the real run>' }; say(`    ${instance}: would start in ${roleDir}: ${bin} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`); continue; }
    const logPath = path.join(projectRoot, '.delivery', 'watchdog', 'logs', `launch-${instance}-${at}.log`);
    // in a scope of its own, never in the cgroup of the shell or service running start.js; a refused scope
    // is started plain once, while the role still has no live session (lib/role-scope.js startRole)
    const stillMissing = () => {
      const again = run(bin, ['agents', '--json'], { env, timeout: 15000 });
      let rows = null;
      try { const j = again.ok ? JSON.parse(again.out) : null; rows = Array.isArray(j) ? j : null; } catch (err) { rows = null; }
      const l = OS.liveOf(instance, { roleDir, live: rows, prefix });
      return l === null ? null : l.length === 0;
    };
    const r = require('./lib/role-scope.js').startRole(process.execPath, [path.join(__dirname, 'lib', 'wake-run.js'), String(2 * 3600e3), bin, ...args],
      { instance, env: require('./lib/fresh-session-env.js').freshSessionEnv(require('./lib/fresh-session-env.js').compactEnv(env, team), { DELIVERY_ROLE: instance, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' }), cwd: roleDir, logPath, stillMissing });
    if (!r.pid) { say(`    ${instance}: not started: ${r.refused ? `systemd-run refused its scope, and no plain start followed (${r.why})` : r.inUnit ? r.why : 'its start ran nothing'}; log ${path.relative(projectRoot, logPath)}`); continue; }
    opens[instance] = { id };
    say(`    ${instance}: started (pid ${r.pid}${r.fallbackFrom ? ', a plain start: systemd-run refused its scope' : ''}), joining the team; log ${path.relative(projectRoot, logPath)}`);
    if (r.directoryHeld) say(`    ${instance}: its scope ${r.unit} is not registered with the service directory: ${r.directoryHeld}`);
  }
  if (elsewhere.length) say(`    not on this machine: ${elsewhere.join(', ')}; run start.js --launch on each of those hosts`);
  if (permissionMode === 'default') say('    warning: --permission-mode default: a headless session cannot ask you, so steps your default would ask about are refused');
  return { code: 0, opens };
}

// --keep-alive also gives the Chief of Staff its own user unit (host-manager.js install-role), before the
// launch, so its session is started and restarted by that unit alone and the launch leaves it to it. On a
// host without systemctl there is no unit, and the start pass keeps the role up as before.
function installRoleUnit({ projectRoot, env, dryRun, w, say }) {
  if (!run('systemctl', ['--version'], { env }).ok) { say('  role unit: no systemctl on this host; the Chief of Staff is kept up by the team\'s start pass'); return; }
  if (dryRun) { say(`  role unit: ${w}install the Chief of Staff's own unit (host-manager.js install-role)`); return; }
  let r;
  try { r = require('./host-manager.js').installRole(projectRoot, {}, { env, home: env.HOME || os.homedir() }); } catch (err) { r = { code: 1, out: err.message }; }
  const lines = String(r.out || '').split('\n').filter(Boolean);
  if (r.code) say(`  role unit: not installed: ${lines.map((l) => l.replace(/^host-manager\.js: /, '')).join(' ')}`);
  else say(`  role unit: ${lines.filter((l) => /^(Installed|Not started now)/.test(l)).join(' ')}`);
}

// --keep-alive installs the watchdog's host job (launchd, systemd user timer or cron), which resumes a
// role session whose work is due; without it a session that stopped stays stopped.
function keepTeamAlive({ projectRoot, env, dryRun, w, say }) {
  if (dryRun) { say(`  keep-alive: ${w}install the watchdog job (watchdog.js install --apply)`); return; }
  const r = run(process.execPath, [path.join(__dirname, 'watchdog.js'), 'install', '--apply', '--project', projectRoot], { env, timeout: 60000 });
  say(r.ok ? `  keep-alive: watchdog job installed${r.out ? `: ${r.out.split('\n').slice(-1)[0]}` : ''}` : `  keep-alive: watchdog install failed: ${(r.err || r.out).slice(0, 300)}`);
}

// Dolt names git remotes with a git+ prefix; the project repo's origin is the sync remote (beads
// stores issue history there under refs/dolt/data), so no server and no database password exist.
function doltUrlOf(url) {
  if (/^git\+/.test(url)) return url;
  if (/^(https?|ssh|file):\/\//.test(url)) return `git+${url}`;
  const scp = /^([^@\s]+@)?([^:\s/]+):(.+)$/.exec(url);
  if (scp) return `git+ssh://${scp[1] || ''}${scp[2]}/${scp[3]}`;
  if (path.isAbsolute(url)) return `git+file://${url}`;
  return null;
}

// Beads for any project, on any machine, with nothing for the customer to run by hand:
//   no .beads              -> bd init (bd wires the project's origin as the sync remote), publish
//   .beads, no database    -> bd bootstrap: a second machine's fresh clone carries .beads/config.yaml
//                             but never the database, and bd init there would fork the history
//   database, no remote    -> add the project's origin as the sync remote, publish
//   database and remote    -> nothing
// A failed publish is reported with its fix and does not stop the scaffold: the database works
// locally, and the --check "beads sync" row keeps saying what is missing.
// Commit only the named beads paths, never anything else the customer has staged.
function commitBeadsFiles(how) { inTurn(how.projectRoot, () => commitNamed(how)); }
function commitNamed({ projectRoot, env, say, paths, message }) {
  const existing = paths.filter((p) => fs.existsSync(path.join(projectRoot, p)));
  if (!existing.length) return;
  run('git', ['add', '--', ...existing], { cwd: projectRoot, env });
  if (run('git', ['diff', '--cached', '--quiet', '--', ...existing], { cwd: projectRoot, env }).ok) return;
  const c = run('git', ['commit', '-q', '-m', message, '--', ...existing], { cwd: projectRoot, env });
  say(c.ok ? `  beads: committed ${existing.join(', ')} (${run('git', ['rev-parse', '--short', 'HEAD'], { cwd: projectRoot, env }).out})` : `  beads: could not commit ${existing.join(', ')}: ${(c.err || c.out).slice(0, 200)}`);
}

// bd init commits .beads/interactions.jsonl and bd then writes to it on every close, so it is always
// modified, and git refuses a role clone's push into a checked-out project folder while a tracked file is.
// It is a local log: stop tracking it, keep the file. Moved aside for the commit, because a commit of named
// paths would take a file that is there again, and a commit of everything staged could take the customer's.
function untrackBeadsLog(how) { inTurn(how.projectRoot, () => untrack(how)); }
function untrack({ projectRoot, env, say }) {
  const log = '.beads/interactions.jsonl';
  const git = (...args) => run('git', args, { cwd: projectRoot, env });
  if (!git('ls-files', '--error-unmatch', '--', log).ok) return;
  const [file, aside, ignore] = [log, `${log}.aside`, '.beads/.gitignore'].map((f) => path.join(projectRoot, f));
  const had = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  fs.writeFileSync(ignore, `${had}${had && !had.endsWith('\n') ? '\n' : ''}/interactions.jsonl\n`);
  const there = fs.existsSync(file);
  if (there) fs.renameSync(file, aside);
  let c;
  try {
    git('add', '--', '.beads/.gitignore');
    c = git('commit', '-q', '-m', 'beads: keep the local interactions log out of git (start.js)', '--', '.beads/.gitignore', log);
  } finally {
    if (there) fs.renameSync(aside, file);
  }
  if (c.ok) return;
  git('reset', '-q', '--', '.beads/.gitignore'); // nothing half done stays staged
  fs.writeFileSync(ignore, had);
  say(`  beads: ${log} is still tracked, so a push into this folder can be refused (the steps are in docs/reference.md, "A push into the shared project folder is refused"): ${(c.err || c.out).slice(0, 200)}`);
}

function setUpBeads({ projectRoot, prefix, env, dryRun, w, say, skipPublish = false }) {
  const bd = (args, timeout = 120000) => run('bd', args, { cwd: projectRoot, env, timeout });
  const hasBeads = fs.existsSync(path.join(projectRoot, '.beads'));
  const hasDb = hasBeads && bd(['stats'], 30000).ok;
  // the project repo already holds the team's issues even when this clone has no .beads yet
  // (another machine published them before pushing its commit): fetch them, never init a second history
  const published = !hasDb && run('git', ['ls-remote', 'origin', 'refs/dolt/data'], { cwd: projectRoot, env, timeout: 30000 }).out.trim() !== '';
  if (!hasBeads && !published) {
    say(`  beads: ${w}run bd init --prefix ${prefix}`);
    // a dry run with no usable origin goes on to the check below, which says the issues stay local
    const syncable = () => { const o = run('git', ['remote', 'get-url', 'origin'], { cwd: projectRoot, env }); return o.ok && Boolean(doltUrlOf(o.out)); };
    if (dryRun && syncable()) { say(`  beads: ${w}set the project repo's origin as the sync remote and publish the issues (bd dolt push)`); return; }
    // --skip-agents: without it bd init also writes and commits AGENTS.md, CLAUDE.md,
    // .claude/settings.json, .codex/ and .agents/skills/ into the customer's project repo (bd 1.1.2),
    // over their own files; the plugin brings its own role instructions.
    if (!dryRun) {
      const gitignoreWasClean = run('git', ['status', '--porcelain', '--', '.gitignore'], { cwd: projectRoot, env }).out === '';
      const b = bd(['init', '--prefix', prefix, '--non-interactive', '-q', '--skip-agents']);
      if (!b.ok) { say(`  beads: bd init failed: ${(b.err || b.out).slice(0, 300)}`); return; }
      commitBeadsFiles({ projectRoot, env, say, paths: gitignoreWasClean ? ['.beads', '.gitignore'] : ['.beads'], message: 'beads: initialise issue tracking (start.js, bd init)' });
      untrackBeadsLog({ projectRoot, env, say });
    }
  } else if (!hasDb) {
    say(`  beads: ${hasBeads ? '.beads is here but this machine has no database (a fresh clone)' : 'the project repo already holds the team\'s issues'}; ${w}run bd bootstrap to fetch them from the project repo`);
    if (dryRun) return;
    const b = bd(['bootstrap', '--yes']);
    if (!b.ok) { say(`  beads: bd bootstrap failed: ${(b.err || b.out).slice(0, 300)}. Fix: ${SETUP_DOC}`); return; }
    if (!bd(['stats'], 30000).ok) { say(`  beads: bd bootstrap ran but there is still no database. Fix: ${SETUP_DOC}`); return; }
    say('  beads: database fetched from the project repo');
    return;
  } else {
    say('  beads: database present');
  }
  // a dry run on a new project has no database to ask, and must not make one
  const remotes = dryRun && !hasBeads ? { ok: false } : bd(['dolt', 'remote', 'list', '--json'], 30000);
  let list = [];
  try { list = remotes.ok ? JSON.parse(remotes.out || '[]') : []; } catch (e) { list = []; }
  if (!list.length) {
    const origin = run('git', ['remote', 'get-url', 'origin'], { cwd: projectRoot, env });
    const url = origin.ok && doltUrlOf(origin.out);
    if (!url) { say(`  beads: no sync remote, and the project repo has no origin to sync through: its issues stay on this machine. Fix: add a private remote, then run start.js again (${SETUP_DOC})`); return; }
    say(`  beads: ${w}set the sync remote to the project repo (${url})`);
    if (dryRun) return;
    const a = bd(['dolt', 'remote', 'add', 'origin', url], 30000);
    if (!a.ok) { say(`  beads: could not set the sync remote: ${(a.err || a.out).slice(0, 300)}. Fix: ${SETUP_DOC}`); return; }
    // bd writes sync.remote into .beads/config.yaml; committed, a fresh clone knows where to bootstrap from
    commitBeadsFiles({ projectRoot, env, say, paths: ['.beads/config.yaml'], message: 'beads: sync through the project repo (start.js)' });
  } else if (hasDb) {
    return;
  }
  if (dryRun) { say(`  beads: ${w}publish the issues to the project repo (bd dolt push)`); return; }
  if (skipPublish) return;
  publishBeads({ projectRoot, env, say });
}

function publishBeads({ projectRoot, env, say }) {
  const bd = (args, timeout = 120000) => run('bd', args, { cwd: projectRoot, env, timeout });
  const p = bd(['dolt', 'push']);
  // A Claude Code cloud session's git proxy refuses pushes to refs outside refs/heads (measured:
  // HTTP 403 for refs/dolt/data, while branch pushes pass), so the first publish must come from a
  // machine with ordinary git access to the project repo.
  const refused = !p.ok && /HTTP 403|returned error: 403/.test(`${p.err} ${p.out}`);
  say(p.ok
    ? '  beads: issues published to the project repo; other machines get them from a clone with `bd bootstrap` (start.js does it)'
    : refused
      ? `  beads: publish refused (HTTP 403): this machine's network does not allow pushing beads' refs/dolt/data (a Claude Code cloud session's proxy refuses refs outside branches). The database works here; publish once from a machine with ordinary git access by running start.js there`
      : `  beads: publish failed: ${(p.err || p.out).slice(0, 300)}. The database works here; run \`bd dolt push\` in ${projectRoot} once the project repo accepts pushes`);
}

// ---- --import-beads: load a `bd export` file once ----

// The prefix the team's issues will carry: the existing manifest's, else the one scaffold would write.
function plannedPrefix(projectRoot, prefixFlag) {
  const team = readJsonFile(path.join(projectRoot, TEAM_REL));
  if (team && team.prefix) return team.prefix;
  return slug(prefixFlag || slug(path.basename(projectRoot), 'project'), 'proj');
}

// Read and check the whole file before anything is written. Returns { ids, lines } (one entry per
// distinct id, in file order) or { refusal }. An id is `<prefix>-<rest>`; a prefix is never rewritten.
function readBeadsExport(file, prefix) {
  let text;
  try { text = fs.readFileSync(path.resolve(file), 'utf8'); } catch (err) { return { refusal: `${file} cannot be read (${err.code === 'ENOENT' ? 'no such file' : err.message})` }; }
  const issues = new Map();
  const wrong = [];
  const rows = text.split(/\r?\n/);
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].trim()) continue;
    let obj;
    try { obj = JSON.parse(rows[i]); } catch (err) { return { refusal: `line ${i + 1} of ${file} is not JSON` }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.id !== 'string' || !obj.id) return { refusal: `line ${i + 1} of ${file} is not an issue (no "id")` };
    if (!obj.id.startsWith(`${prefix}-`) || obj.id.length === prefix.length + 1) { wrong.push({ line: i + 1, id: obj.id }); continue; }
    if (!issues.has(obj.id)) issues.set(obj.id, rows[i]);
  }
  if (wrong.length) {
    const first = wrong[0];
    const own = first.id.includes('-') ? first.id.slice(0, first.id.lastIndexOf('-')) : first.id;
    return { refusal: `line ${first.line} of ${file} holds ${first.id}, whose prefix is "${own}", but this project's prefix is "${prefix}"${wrong.length > 1 ? ` (${wrong.length} lines do not match)` : ''}; ids are never rewritten` };
  }
  return { ids: [...issues.keys()], lines: [...issues.values()] };
}

// Every issue id in the project's database, closed ones included; null when it cannot be read.
function beadsIssueIds(projectRoot, env) {
  const r = run('bd', ['list', '--all', '--limit', '0', '--json'], { cwd: projectRoot, env, timeout: 60000 });
  if (!r.ok) return null;
  try { return JSON.parse(r.out || '[]').map((x) => x.id); } catch (err) { return null; }
}

const issuesOf = (n) => `${n} issue${n === 1 ? '' : 's'}`;

function importBeads({ projectRoot, parsed, env, dryRun, say }) {
  const have = fs.existsSync(path.join(projectRoot, '.beads')) ? beadsIssueIds(projectRoot, env) : null;
  if (!have && !dryRun) { say(`  beads: import refused: the project has no readable beads database to load ${issuesOf(parsed.ids.length)} into`); return false; }
  const present = new Set(have || []);
  const lines = parsed.lines.filter((_, i) => !present.has(parsed.ids[i]));
  const skipped = parsed.ids.length - lines.length;
  // "imported 3 issues" on a first load; "0 new, 3 already present" when some or all were there
  const summary = (verb) => (skipped ? `${verb === 'imported' ? '' : `${verb} `}${lines.length} new, ${skipped} already present` : `${verb} ${issuesOf(lines.length)}`);
  if (dryRun) { say(`  beads: ${summary('would import')}`); return true; }
  if (lines.length) {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'start-import-')), 'issues.jsonl');
    fs.writeFileSync(tmp, `${lines.join('\n')}\n`);
    const r = run('bd', ['import', tmp], { cwd: projectRoot, env, timeout: 300000 });
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    if (!r.ok) { say(`  beads: import failed: ${(r.err || r.out).slice(0, 300)}`); return false; }
  }
  say(`  beads: ${summary('imported')}`);
  if (lines.length) {
    const remotes = run('bd', ['dolt', 'remote', 'list', '--json'], { cwd: projectRoot, env, timeout: 30000 });
    let list = [];
    try { list = remotes.ok ? JSON.parse(remotes.out || '[]') : []; } catch (err) { list = []; }
    if (list.length) publishBeads({ projectRoot, env, say });
  }
  return true;
}

// Smart App Control state from the registry value Windows keeps it in: 0 off, 1 on (enforcing),
// 2 evaluation. Read with reg.exe so no PowerShell module is needed; anything unreadable is unknown.
function smartAppControl(env) {
  const r = run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState'], { env });
  const m = r.ok && /VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.out);
  return m ? ({ 0: 'off', 1: 'on', 2: 'evaluation' })[parseInt(m[1], 16)] || 'unknown' : 'unknown';
}

// Why the Windows row is its own: the released bd.exe is not code-signed (1.1.2 has an empty
// certificate table), and Smart App Control blocks unsigned programs, a local build included, with
// no per-app exception. Telling a Windows user to "install beads" sends them into that wall.
function windowsBdRow(bd, sac) {
  const wsl = 'run the team inside WSL2 and install the Linux bd there (recommended: cross-session messaging is also documented only for macOS and Linux)';
  const off = 'or turn Smart App Control off (machine-wide; it can be turned back on only on Windows 11 25H2 with the April 2026 update or later)';
  const detail = bd.missing ? 'not found on PATH' : `\`bd version\` failed: ${bd.err.slice(0, 120)}`;
  if (sac === 'on' || sac === 'evaluation') {
    return { name: 'bd (beads)', status: 'fail', hard: true,
      detail: `${detail}; Smart App Control is ${sac === 'on' ? 'on' : 'in evaluation mode'}, and it blocks unsigned programs such as bd.exe`,
      fix: `${wsl}, ${off}. See ${SETUP_DOC}, Windows` };
  }
  return { name: 'bd (beads)', status: 'fail', hard: true,
    detail: `${detail}; Smart App Control is ${sac}`,
    fix: `${wsl}; or install bd.exe with beads' checksum-verified PowerShell installer. See ${SETUP_DOC}, Windows` };
}

// A beads database with no sync remote lives on one machine only: no other host or cloud session
// sees its issues, and losing that disk loses them. beads syncs through the project repo's own git
// remote (refs/dolt/data), so the fix needs no server.
function beadsSyncRow(r) {
  let remotes;
  try { remotes = r.ok ? JSON.parse(r.out || '[]') : null; } catch (e) { remotes = null; }
  if (!Array.isArray(remotes)) {
    return { name: 'beads sync', status: 'unknown', detail: `\`bd dolt remote list --json\` could not be read${r.err ? `: ${r.err.slice(0, 120)}` : ''}`, fix: `check with \`bd dolt remote list\` (${SETUP_DOC})`, hard: false };
  }
  if (!remotes.length) {
    return { name: 'beads sync', status: 'warn', detail: 'no sync remote: these issues exist on this machine only, and no other host or cloud session sees them',
      fix: `in the project repo: \`bd dolt remote add origin <its private git URL>\`, then \`bd dolt push\` and commit .beads/config.yaml (${SETUP_DOC})`, hard: false };
  }
  return { name: 'beads sync', status: 'pass', detail: remotes.map((x) => `${x.name} ${x.url}`).join(', '), hard: false };
}

// uv is a prerequisite on the owner's word (dec-chief-of-staff-000219): the plugin never installs it,
// so its row carries the install line from uv's own documentation
const UV_FIX = `install uv: curl -LsSf https://astral.sh/uv/install.sh | sh (other ways: ${'https://docs.astral.sh/uv/getting-started/installation/'})`;
function uvRow(env) {
  const uv = run('uv', ['--version'], { env });
  if (uv.ok) return { name: 'uv', status: 'pass', detail: uv.out.split('\n')[0], hard: true };
  return { name: 'uv', status: 'fail', detail: uv.missing ? 'not found on PATH' : `\`uv --version\` failed: ${(uv.err || uv.out).slice(0, 120)}`, fix: UV_FIX, hard: true };
}

function formatCheck(rows) {
  const tag = { pass: 'pass', fail: 'FAIL', warn: 'warn', unknown: '????' };
  const lines = ['delivery prerequisites'];
  for (const r of rows) lines.push(`  [${tag[r.status]}] ${r.name}: ${r.detail}${r.fix && r.status !== 'pass' ? `. Fix: ${r.fix}` : ''}`);
  const missing = rows.filter((r) => r.hard && r.status === 'fail');
  lines.push(missing.length ? `${missing.length} hard prerequisite(s) missing: ${missing.map((r) => r.name).join(', ')}.` : 'All hard prerequisites are met.');
  return lines.join('\n');
}

// ---- scaffold ----

function slug(s, fallback) {
  const v = String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z0-9]+/, '');
  return v || fallback;
}

function shellQuote(s) {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function isUrl(s) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^/\s]+@[^:\s]+:/.test(s);
}

function buildManifest({ project, prefix, host, preset, runner, models = 'balanced', roleIds }) {
  const m = MODEL_PRESETS[models];
  const roles = (roleIds || PRESETS[preset]).map((id) => {
    const { id: rid, brief, ...rest } = ROLE_ENTRIES[id];
    const r = { id: rid, brief, host, ...rest, model: m[id] || rest.model };
    if (id === 'builder') { r.runner = runner; r.large_model = m.large_model; }
    return r;
  });
  const team = { project, prefix, bd_host: host, budget: { builders_cap: 1, staleness_hours: 2, role_servers_cap: 8 }, roles };
  const hosts = { hosts: { [host]: { kind: 'pc', bd: 'native', headless: false, desktop_apps: true } } };
  return { team, hosts };
}

// owner/name of a checkout's origin on GitHub, or null
function githubOf(checkout) {
  try {
    const url = require('child_process').execFileSync('git', ['-C', checkout, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    return require('./lib/gh-pr.js').repoOf(url);
  } catch (err) { return null; }
}

function formatManifestJson(team) {
  // one role per line, like templates/team.json, so a human can read and edit it
  const { roles, ...rest } = team;
  const top = Object.entries(rest).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return `{\n${top.join(',\n')},\n  "roles": [\n${roles.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ]\n}\n`;
}

const modeFlagOf = (permissionMode) => (permissionMode && permissionMode !== 'default' ? ` --permission-mode ${permissionMode}` : '');

// Who the owner talks to: the team's own Chief of Staff, else its Product Manager, the other role that may
// record the owner's delegations (lib/operator-records.js DELEGATORS). chief, contact: { instance, role } or
// undefined; none: why the team has no Chief of Staff of its own, and who to talk to then.
function ownerContact(team) {
  const all = expandInstances(team);
  const active = all.filter((i) => !i.role.retired);
  const chief = active.find((i) => i.role.id === 'chief-of-staff');
  const pm = active.find((i) => i.role.id === 'product-manager');
  const served = all.find((i) => i.role.id === 'chief-of-staff' && i.role.served_by);
  if (chief) return { chief, contact: chief };
  if (served) return { none: `The Chief of Staff of ${served.role.served_by} answers for this team: talk to it there.` };
  if (pm) return { contact: pm, none: 'This team has no Chief of Staff: open the Product Manager session and talk to it.' };
  return { none: 'This team has no Chief of Staff and no Product Manager: talk to the role you want in its own session.' };
}

// The lines that tell the owner how to open the session they talk to, after a launch. By session id: a role
// joins in print mode, and `claude --continue` leaves print-mode sessions out ("No conversation found to
// continue"). With no id known, a new session of the role is started.
function talkLines({ team, prepared, host, opens, permissionMode }) {
  const { chief, contact, none } = ownerContact(team);
  if (!contact) return [`  ${none}`];
  const { instance, role } = contact;
  const name = chief ? 'Chief of Staff' : 'Product Manager';
  if (role.host !== host) return [`  The ${name} runs on host "${role.host}": start.js --launch there prints the command that opens it.`];
  const open = opens[instance] || {};
  if (open.unit) return [`  The ${name} runs under its user unit ${open.unit}: open ${sessionName(instance, team.prefix)} in the Claude app (a second session in its folder would run beside it).`];
  const { roleDir } = prepared.find((p) => p.instance === instance);
  const talk = `  Talk to the ${name}${chief ? '' : ' (this team has no Chief of Staff)'}: `;
  if (!open.id) return [`${talk}${startCommand(roleDir, instance, permissionMode, team.prefix)}`];
  return [`${talk}cd ${shellQuote(roleDir)} && claude --resume ${shellQuote(open.id)}${modeFlagOf(permissionMode)}`,
    '  Do it once /delivery:team shows that role as `not running` (its first turn has ended), not while it shows `missing` or `live`: two sessions on one conversation lose messages.'];
}

function startCommand(roleDir, instance, permissionMode, prefix) {
  const mode = modeFlagOf(permissionMode);
  return `cd ${shellQuote(roleDir)} && claude${mode} --name ${shellQuote(sessionName(instance, prefix))}`;
}

function scaffold(opts) {
  const {
    project, host: hostFlag, preset = 'minimal', models = 'balanced', productRepo, prefix: prefixFlag, runner = 'plain', permissionMode: modeFlag,
    teamDir: teamDirFlag, user, dryRun = false, env = process.env, pluginRoot = PLUGIN_ROOT, realityChecker = false, launch = false, keepAlive = false, importBeads: importFile,
    onboard = null, roleEnv = process.env, installPlugin = null, servedBy = null,
  } = opts;
  if (!project) throw new UsageError('--project <root> is required');
  if (!PRESETS[preset]) throw new UsageError(`--preset must be one of ${Object.keys(PRESETS).join(', ')}`);
  if (!MODEL_PRESETS[models]) throw new UsageError(`--models must be one of ${Object.keys(MODEL_PRESETS).join(', ')}`);
  if (!RUNNERS.has(runner)) throw new UsageError(`--runner must be one of ${[...RUNNERS].join(', ')}`);
  if (modeFlag !== undefined && !PERMISSION_MODES.includes(modeFlag)) throw new UsageError(`--permission-mode must be one of ${PERMISSION_MODES.join(', ')}`);
  const w = dryRun ? 'would ' : '';
  const out = [];
  const say = (s) => out.push(s);
  // uv is a hard prerequisite: refused here, before the first write, for plain setup and for
  // onboarding on the owner's record alike (both come through scaffold). A dry run writes nothing,
  // so it is not refused: it says a real run would stop here and shows the rest of the plan
  const uv = uvRow(env);
  if (uv.status !== 'pass' && !dryRun) {
    say(`delivery start: refused: uv is missing (${uv.detail}), and the delivery plugin needs it. Nothing was written. Fix: ${uv.fix}, then run start.js again`);
    return { code: 1, out };
  }
  if (uv.status !== 'pass') say(`delivery start: uv is missing (${uv.detail}): a real run would stop here and write nothing. Fix: ${uv.fix}`);
  // without bd there is no work tracker: onboarding on the owner's record is refused here, before the
  // first write; plain setup still prepares the role folders and ends unfinished (below)
  const bdRun = run('bd', ['version'], { env });
  const noBd = bdRun.ok ? null : bdRun.missing ? 'not found on PATH' : `\`bd version\` failed: ${(bdRun.err || bdRun.out).slice(0, 120)}`;
  if (onboard && noBd) {
    const fix = `install beads so \`bd\` is on PATH (${SETUP_DOC}), then run start.js again`;
    if (!dryRun) {
      say(`delivery start: refused: bd is missing (${noBd}), and the team's work is tracked in it. Nothing was written. Fix: ${fix}`);
      return { code: 1, out };
    }
    say(`delivery start: bd is missing (${noBd}): a real run would stop here and write nothing. Fix: ${fix}`);
  }
  const projectRoot = path.resolve(project);
  const host = slug(hostFlag || os.hostname().split('.')[0], 'host');
  if (!hostFlag) say(`delivery start: the host name "${host}" comes from this machine and is committed with the team's files; --host chooses another`);
  const gitEnv = { ...env };
  // --import-beads is checked whole before anything is written, so a refusal changes nothing
  let parsedImport = null;
  if (importFile) {
    const expected = plannedPrefix(projectRoot, prefixFlag);
    parsedImport = readBeadsExport(importFile, expected);
    if (parsedImport.refusal) { say(`delivery start: import refused: ${parsedImport.refusal}; nothing was imported or written`); return { code: 1, out }; }
    if (!run('bd', ['version'], { env }).ok) { say('delivery start: import refused: bd is not on PATH; install it, then run start.js again with --import-beads'); return { code: 1, out }; }
  }
  say(`delivery start: ${projectRoot}${dryRun ? ' (dry run: nothing is written)' : ''}`);

  // 1. the private project repo
  if (!fs.existsSync(projectRoot)) {
    say(`  project repo: ${w}create ${projectRoot} and run git init`);
    if (!dryRun) { fs.mkdirSync(projectRoot, { recursive: true }); if (!run('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot, env: gitEnv }).ok) { say('  project repo: git init failed'); return { code: 1, out }; } }
  } else if (!fs.existsSync(path.join(projectRoot, '.git'))) {
    say(`  project repo: ${w}run git init in ${projectRoot}`);
    if (!dryRun && !run('git', ['init', '-q', '-b', 'main'], { cwd: projectRoot, env: gitEnv }).ok) { say('  project repo: git init failed'); return { code: 1, out }; }
  } else {
    say('  project repo: exists');
  }

  // 2. the manifest: written only when neither file exists
  const teamFile = path.join(projectRoot, TEAM_REL);
  const hostsFile = path.join(projectRoot, HOSTS_REL);
  const haveTeam = fs.existsSync(teamFile);
  const haveHosts = fs.existsSync(hostsFile);
  let team;
  let hosts;
  let wroteManifest = false;
  let productCheckout = null;
  if (haveTeam || haveHosts) {
    if (!haveTeam || !haveHosts) {
      say(`  manifest: refused: ${haveTeam ? HOSTS_REL : TEAM_REL} is missing while ${haveTeam ? TEAM_REL : HOSTS_REL} exists; write it by hand (templates/ has both), then run start.js again`);
      return { code: 1, out };
    }
    ({ team, hosts } = loadManifest(projectRoot));
    // a manifest an earlier (refused) run wrote, or edited by hand, is not in the role clones until
    // it is committed: commit just these two files
    const st = run('git', ['status', '--porcelain', '--', TEAM_REL, HOSTS_REL], { cwd: projectRoot, env: gitEnv });
    if (st.ok && st.out) { if (dryRun) say('  manifest: would commit the uncommitted manifest files'); else wroteManifest = true; }
    say(`  manifest: keeping the existing ${TEAM_REL} and ${HOSTS_REL} (project "${team.project}", ${expandInstances(team).length} instance(s)); --preset, --models, --host, --prefix and --runner are not applied to it`);
    const unscriptable = unscriptableSurfaces(projectRoot);
    if (unscriptable.length && !team.roles.some((r) => r.id === 'reality-checker' && !roleRetired(r))) say(`  manifest: warning: ${unscriptable.join(', ')} ${unscriptable.length > 1 ? 'need' : 'needs'} the Reality Checker (not scriptable, or a command line) and the team has none: add {"id": "reality-checker", "brief": "delivery/reality-checker", "host": "<a host with desktop apps>"} to roles`);
  } else {
    const project = slug(path.basename(projectRoot), 'project');
    const prefix = slug(prefixFlag || project, 'proj');
    const unscriptable = unscriptableSurfaces(projectRoot);
    const roleIds = presetRoles(preset, { realityChecker, unscriptable });
    ({ team, hosts } = buildManifest({ project, prefix, host, preset, runner, models, roleIds }));
    // onboarded by a Chief of Staff: its own Chief of Staff role is retired and names the project whose Chief
    // of Staff answers for it (chief-of-staff-16), so nothing reports it missing and none is ever started
    if (servedBy) {
      team.roles = team.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, served_by: servedBy } : r));
      say(`  manifest: the Chief of Staff role is retired and served by ${servedBy} (the Chief of Staff that onboarded it answers for it)`);
    }
    say(`  manifest: ${w}write ${TEAM_REL} and ${HOSTS_REL}: preset ${preset}, models ${models}, host "${host}", prefix "${prefix}", roles ${roleIds.join(', ')}`);
    if (unscriptable.length && !PRESETS[preset].includes('reality-checker')) say(`  manifest: the Reality Checker is added: ${unscriptable.join(', ')} ${unscriptable.length > 1 ? 'are' : 'is'} not scriptable or a command line, so its checks run on the real surface`);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(teamFile), { recursive: true });
      fs.writeFileSync(teamFile, formatManifestJson(team));
      fs.writeFileSync(hostsFile, `${JSON.stringify(hosts, null, 2)}\n`);
      wroteManifest = true;
    }
  }
  const problems = validateManifest(team, hosts);
  if (problems.length) {
    say(`  manifest: invalid:\n${problems.map((p) => `    ${p}`).join('\n')}`);
    return { code: 1, out };
  }
  say('  manifest: valid');
  for (const warning of manifestWarnings(team)) say(`  manifest: warning: ${warning}`);

  // 3. the product checkout builders get a worktree of
  // a URL is cloned next to the project repo as <project>-product; a path is used as it is
  if (productRepo) productCheckout = isUrl(productRepo) ? path.join(path.dirname(projectRoot), `${team.project}-product`) : path.resolve(productRepo);
  if (productCheckout) {
    if (fs.existsSync(path.join(productCheckout, '.git'))) {
      say(`  product repo: using the checkout at ${productCheckout}`);
    } else if (isUrl(productRepo)) {
      say(`  product repo: ${w}clone ${productRepo} into ${productCheckout}`);
      if (!dryRun) {
        const c = run('git', ['clone', '--quiet', '--', productRepo, productCheckout], { env: gitEnv, timeout: 300000 });
        if (!c.ok) { say(`  product repo: clone failed: ${c.err.slice(0, 300)}`); return { code: 1, out }; }
      }
    } else {
      say(`  product repo: refused: ${productCheckout} is not a git checkout`);
      return { code: 1, out };
    }
  } else {
    say('  product repo: none given; a builder prepared in this run gets no product worktree (pass --product-repo <path|url>)');
  }
  // the command the reviewer runs on each pull request (review-run.js): any language, said up front so
  // a repository the detection cannot read is fixed once here, not found at the first review
  if (productCheckout && fs.existsSync(path.join(productCheckout, '.git'))) {
    const t = require('./lib/test-command.js').testCommandOf(productCheckout, team);
    say(t.problem ? `  product tests: not known: ${t.problem}.\n    ${require('./lib/test-command.js').FIX}` : `  product tests: \`${t.command}\` (${t.source}); reviewers run it on each pull request`);
  }
  // the GitHub repository the review records and the merge gate read (R-32): from the checkout's origin
  const github = productCheckout && fs.existsSync(path.join(productCheckout, '.git')) ? githubOf(productCheckout) : (productRepo && isUrl(productRepo) ? require('./lib/gh-pr.js').repoOf(productRepo) : null);
  if (github) {
    const same = team.product_github === github;
    say(`  product repo: GitHub ${github}${same ? '' : `; ${w}record it as product_github in ${TEAM_REL}`}`);
    if (!same && !dryRun) {
      const raw = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
      raw.product_github = github;
      team.product_github = github;
      fs.writeFileSync(teamFile, formatManifestJson(raw));
      wroteManifest = true;
    }
  }

  // the team's permission mode, recorded in team.json: the watchdog resumes each session in it. A
  // resumed session does not keep the mode it was started in (`claude --resume -p` came back in
  // default mode and stopped at approval prompts no one could answer), so every wake passes it.
  // (a recorded value is valid here: validateManifest refused the run otherwise)
  const permissionMode = modeFlag || team.permission_mode || 'auto';
  if (team.permission_mode !== permissionMode) {
    say(`  permission mode: ${permissionMode}; ${w}record it as permission_mode in ${TEAM_REL} (the watchdog wakes each session in it)`);
    if (!dryRun) {
      const raw = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
      raw.permission_mode = permissionMode;
      team.permission_mode = permissionMode;
      fs.writeFileSync(teamFile, formatManifestJson(raw));
      wroteManifest = true;
    }
  }

  // 4. commit the manifest this run wrote, so the role clones carry it
  if (wroteManifest) {
    const c = inTurn(projectRoot, () => {
      run('git', ['add', '--', TEAM_REL, HOSTS_REL], { cwd: projectRoot, env: gitEnv });
      return run('git', ['commit', '-q', '-m', 'team: manifest from /delivery:start', '--', TEAM_REL, HOSTS_REL], { cwd: projectRoot, env: gitEnv });
    });
    if (c.ok) {
      const sha = run('git', ['rev-parse', '--short', 'HEAD'], { cwd: projectRoot, env: gitEnv }).out;
      say(`  manifest: committed (${sha})`);
    } else {
      say(`  manifest: not committed (${(c.err || c.out).split('\n')[0].slice(0, 160)}); commit it yourself before starting the sessions`);
    }
  } else if (dryRun && !haveTeam) {
    say('  manifest: would commit the two files');
  }

  // 5. beads, before prepare-role so it writes BEADS_DIR into each role's settings
  if (!run('bd', ['version'], { env }).ok) {
    say(`  beads: skipped: bd is not on PATH. Install it (${SETUP_DOC}), then run start.js again: it sets up beads and re-prepares the roles so each gets BEADS_DIR`);
  } else {
    setUpBeads({ projectRoot, prefix: team.prefix, env, dryRun, w, say, skipPublish: !!parsedImport });
    if (parsedImport && !importBeads({ projectRoot, parsed: parsedImport, env, dryRun, say })) return { code: 1, out };
  }
  if (productCheckout && fs.existsSync(path.join(productCheckout, '.beads'))) {
    say(`  beads: the product repo has its own beads workspace (${path.join(productCheckout, '.beads')}); it is not imported and nothing waits on it. The team's work items live in ${projectRoot}. To bring that backlog in, run \`bd export -o <file>\` there and pass the file with --import-beads <file>`);
  }

  // 6. one prepared directory per instance; an already prepared one is left as it is
  const teamDir = path.resolve(teamDirFlag || path.join(projectRoot, '..', `${team.project}-team`));
  const instances = expandInstances(team).filter((i) => !i.role.retired);
  instances.sort((a, b) => (a.role.id === 'chief-of-staff' ? -1 : 0) - (b.role.id === 'chief-of-staff' ? -1 : 0));
  const prepared = [];
  say(`  roles (in ${teamDir}):`);
  const { prepareRole } = require('./prepare-role.js');
  for (const { instance, role } of instances) {
    const roleDir = path.join(teamDir, instance);
    // onboarded by the Chief of Staff: that Chief of Staff answers for the product, so no second one is
    // prepared for it (one Chief of Staff for all the owner's products; attaching it is chief-of-staff-14)
    if (onboard && role.id === 'chief-of-staff') { say(`    ${instance}: not prepared: the Chief of Staff that onboarded the product answers for it`); continue; }
    const beadsNow = fs.existsSync(path.join(projectRoot, '.beads'));
    const needsBeadsDir = beadsNow && fs.existsSync(path.join(roleDir, '.delivery-role.json')) && (() => {
      try { return !(JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).env || {}).BEADS_DIR; } catch (e) { return true; }
    })();
    // a role whose saved permission mode is not the team's (the owner changed permission_mode) is
    // re-prepared, so the change reaches every role, not only new ones (Copilot on #112)
    // (permissionMode, not team.permission_mode: a dry run leaves team.json as it was)
    const wantMode = ['default', 'manual'].includes(permissionMode) ? undefined : permissionMode;
    const needsMode = fs.existsSync(path.join(roleDir, '.delivery-role.json')) && (() => {
      try { return ((JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).permissions || {}).defaultMode) !== wantMode; } catch (e) { return true; }
    })();
    // a role prepared before the plugin wrote PATH still lacks it: re-prepared, unless the user set one (07t)
    const needsPath = fs.existsSync(path.join(roleDir, '.delivery-role.json')) && (() => {
      try { return (JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).env || {}).PATH === undefined; } catch (e) { return true; }
    })();
    // a Delivery Manager prepared before it had a product checkout: its gates would read no product
    const needsProduct = role.id === 'delivery-lead' && Boolean(productCheckout) && fs.existsSync(path.join(roleDir, '.delivery-role.json')) && !fs.existsSync(path.join(roleDir, 'product'));
    const why = needsBeadsDir ? 'BEADS_DIR' : needsMode ? 'the permission mode' : needsProduct ? 'a product checkout' : 'PATH';
    if (fs.existsSync(path.join(roleDir, '.delivery-role.json')) && !needsBeadsDir && !needsMode && !needsPath && !needsProduct) {
      say(`    ${instance}: already prepared`);
    } else if (dryRun) {
      say(`    ${instance}: would ${needsBeadsDir || needsMode || needsPath || needsProduct ? `re-prepare for ${why}` : 'prepare'} (${role.model}${role.id === 'builder' && productCheckout ? ', product worktree on team/' + instance : ''})`);
    } else {
      try {
        const { files } = prepareRole({ projectRoot, instance, teamDir, pluginRoot, productRepo: productCheckout || undefined, user, ...(onboard ? { env: roleEnv, onboardRecord: { id: onboard.id, store: onboard.store, productRepo, verifyRecord: onboard.verifyRecord } } : {}) });
        say(`    ${instance}: ${needsBeadsDir || needsMode || needsPath || needsProduct ? `re-prepared for ${why}` : 'prepared'} (${role.model})`);
        for (const f of files) if (f.startsWith('warning:')) say(`      ${f}`);
      } catch (err) {
        say(`    ${instance}: prepare failed: ${err.message}`);
        return { code: 1, out };
      }
    }
    // the plugin installed for this folder alone (Claude Code's local scope), never for every project: for plain
    // setup as for onboarding on the owner's record. Plain setup used to prepare the folder (its settings enable the
    // plugin) and install nothing, so a role's first turn found no plugin; main() now hands both paths the same
    // installPlugin (installForFolder). A scaffold called with none (a test) installs nothing.
    if (installPlugin) {
      if (dryRun) say(`      plugin: would install ${PLUGIN_ID} for this folder only`);
      else {
        const p = installPlugin(roleDir);
        say(`      plugin: ${p.ok ? p.out : `not installed: ${p.out}`}`);
        if (!p.ok) return { code: 1, out };
      }
    }
    prepared.push({ instance, roleDir, host: role.host });
  }

  // a team with no work tracker is not set up: no success summary, and no session is started
  if (noBd && !dryRun) {
    say('');
    say(`delivery start: not finished: bd is missing (${noBd}), so the team has no work tracker${launch ? ' and no session was started' : ''}. The role folders are prepared. Fix: install beads so \`bd\` is on PATH (${SETUP_DOC}), then run start.js again`);
    return { code: 1, out };
  }

  if (launch) {
    const held = pausedBy(projectRoot);
    if (held) { say(`  launch: not started and no unit installed: ${held}`); return { code: 1, out };  }
    if (keepAlive && ownerContact(team).chief) installRoleUnit({ projectRoot, env, dryRun, w, say });
    const launched = launchTeam({ projectRoot, prepared, host, permissionMode, prefix: team.prefix, env, dryRun, w, say, team });
    if (keepAlive) keepTeamAlive({ projectRoot, env, dryRun, w, say });
    if (launched.code) return { code: launched.code, out };
    say('');
    say('The team is starting: each role on this machine runs its first turn in its own role directory and joins the team (/delivery:team join); /delivery:team shows which have joined and which are running.');
    for (const l of talkLines({ team, prepared, host, opens: launched.opens, permissionMode })) say(l);
    return { code: 0, out, teamDir, prepared, projectRoot };
  }
  if (onboard) {
    say('');
    say(`No session was started. ${dryRun ? 'After a real run, the' : 'The'} Chief of Staff starts each one (team-revive.js start, or these commands):`);
    for (const { instance, roleDir } of prepared) say(`  ${startCommand(roleDir, instance, permissionMode, team.prefix)}`);
    return { code: 0, out, teamDir, prepared, projectRoot };
  }
  say('');
  const { chief, none } = ownerContact(team);
  say(`${dryRun ? 'After a real run, start' : 'Start'} each session in its own terminal${chief ? ', the Chief of Staff first' : ''}:`);
  for (const { instance, roleDir } of prepared) say(`  ${startCommand(roleDir, instance, permissionMode, team.prefix)}`);
  // auto by default: a team whose sessions ask the operator to approve each step puts the operator
  // to work as the team's approver, which is what the team exists to remove (team rule 0). The lane
  // native deny rules still bound some commands in any mode.
  say(permissionMode === 'default'
    ? '  (--permission-mode default: each session uses your own Claude Code default and may ask you to approve its steps)'
    : `  (--permission-mode ${permissionMode}: the sessions run without asking you to approve each step; the permission settings in each role folder refuse some commands; the rest is rules each role keeps itself. Pass --permission-mode default to be asked instead)`);
  say('');
  say('Then:');
  say('  1. In every session, run /delivery:team join.');
  say(chief ? '  2. Open the Chief of Staff session and talk to it for decisions and logistics; talk with the Product Manager about product vision.'
    : `  2. ${none}`);
  say(`  3. /delivery:team shows who is live${chief ? '; ask the Chief of Staff for the question ledger to see every decision' : ''}.`);
  return { code: 0, out, teamDir, prepared, projectRoot };
}

// ---- CLI ----

const BOOLEAN = new Set(['check', 'launcher', 'force', 'migrate', 'apply', 'dry-run', 'help', 'reality-checker', 'launch', 'keep-alive']);
// --migrate: the read-only report of what a new plugin version left stale or not installed (lib/migrate.js).
// One section per --project given, and every project the host manager already knows. Changes nothing.
// deps (a test): sd (systemctl exec), live, home.
function migrateSetup({ projects = [], env = process.env, sd, live, home, systemDirs } = {}) {
  const HMS = require('./lib/host-manager.js');
  const h = home || env.HOME || os.homedir();
  const known = HMS.readHostTeams(HMS.hostFile(env, h));
  const roots = HMS.teamRoots([...projects.map((p) => path.resolve(p)), ...known.teams], HMS.unitRoots(HMS.unitDir(h)));
  const out = [];
  if (known.unreadable) out.push(`the host manager's project list cannot be read (${known.unreadable}); only the projects named are reported`);
  if (!roots.length) throw new UsageError('--migrate needs --project <root> (the host manager knows no project yet)');
  const exec = sd || ((c, a) => spawnSync(c, a, { encoding: 'utf8', timeout: 20000 }).stdout || '');
  const has = sd ? true : run('systemctl', ['--version'], { env }).ok;
  if (live === undefined) {
    const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
    const l = run(bin, ['agents', '--json'], { env, timeout: 15000 });
    try { const j = l.ok ? JSON.parse(l.out) : null; live = Array.isArray(j) ? j : null; } catch (err) { live = null; }
  }
  const pr = pluginRow(env);
  return { roots, out, deps: { env, home: h, sd: exec, hasSystemctl: has, live, pluginRoot: PLUGIN_ROOT, installed: pr.version || null, userEnabled: pr.enabled === true, pluginRow: pr, systemDirs } };
}
function migrate(opts = {}) {
  const { roots, out, deps } = migrateSetup(opts);
  return [...out, require('./lib/migrate.js').migrateReport(roots, deps).text];
}
// --migrate --apply: the report, then the steps this release applies, each on a typed yes (lib/migrate-apply.js).
// It needs a person at a terminal: a piped stdin, a script and a role session are refused. No option or variable
// answers for the owner; the only answers are the lines typed at the prompt.
// --owner-record <id> takes the place of the typed yes for the one step the owner's record names (this release:
// installing the front door), so an owner on a phone is not sent to the host's terminal. The record is read from
// the store --record-project names (or the one --project, when only one is given) and must verify there; a record
// that does not, or names no such step, installs nothing and says why. On a record the run needs no terminal, and
// the one role session that may run it is the host manager's.
async function migrateApply({ projects = [], env = process.env, write, cwd = process.cwd(), isTty = (s) => Boolean(s && s.isTTY), stdin = process.stdin, stdout = process.stdout, runOpts = {}, ownerRecord = null, recordProject = null, ...more } = {}) {
  // which session runs this, read from the processes above it (lib/session-identity.js); procs, identity: tests
  const sid = more.identity || require('./lib/session-identity.js').identify(more.procs ? { procs: more.procs } : {});
  const role = require('./watchdog.js').roleContext(cwd, env, { identity: sid, writes: true });
  let rec = null;
  if (ownerRecord) {
    if (role) {
      // the role of the session that runs this, never DELIVERY_ROLE_ID on the command: with no role session above,
      // a role the command names is no role (and refuses)
      const id = sid.kind === 'role' ? sid.roleId : null;
      if (id !== 'host-manager') { write(`start.js: --apply on an owner record is run by the host manager or at a terminal outside any role session (${role}); message the host manager with ${ownerRecord}\n`); return 2; }
    }
    const store = recordProject || (projects.length === 1 ? projects[0] : null);
    rec = require('./lib/migrate-apply.js').ownerRecordFor(ownerRecord, store, { verifyRecord: more.verifyRecord });
    if (!rec.ok) { write(`start.js: the owner record is not taken, so nothing was applied: ${rec.why}\n`); return 2; }
  } else if (role) { write(`start.js: --apply is the owner's, typed at a terminal outside any role session (${role})\n`); return 2; }
  if (rec) {
    const { roots, out, deps } = migrateSetup({ projects, env, ...more });
    if (out.length) write(`${out.join('\n')}\n`);
    const r = await require('./lib/migrate-apply.js').runApply(roots, { ...deps, identity: sid, install: more.install || [], ownerRecord: rec, ...(more.applyDeps || {}) }, { stdin, stdout, ...runOpts });
    return r.code;
  }
  if (!isTty(stdin) || !isTty(stdout)) { write('start.js: --apply asks you to type yes or no for each step, so it needs a terminal for both input and output; it is not run from a script or a pipe\n'); return 2; }
  const { roots, out, deps } = migrateSetup({ projects, env, ...more });
  if (out.length) write(`${out.join('\n')}\n`);
  const r = await require('./lib/migrate-apply.js').runApply(roots, { ...deps, identity: sid, install: more.install || [], ...(more.applyDeps || {}) }, { stdin, stdout, ...runOpts });
  return r.code;
}

// The plugin installed for one role directory only (Claude Code's local scope, recorded with that folder's
// path), never for every project on the machine. One already installed for the folder is left as it is.
function installForFolder(roleDir, { env = process.env, exec } = {}) {
  const listed = readJsonFile(path.join(claudeConfigDir(env), 'plugins', 'installed_plugins.json'));
  const entries = (listed && listed.plugins && listed.plugins[PLUGIN_ID]) || [];
  if (entries.some((e) => e && e.scope === 'local' && e.projectPath && path.resolve(e.projectPath) === path.resolve(roleDir))) return { ok: true, out: `${PLUGIN_ID} already installed for this folder` };
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  // while the machine is held on a version, a new folder gets that one (lib/version-target.js)
  const at = require('./lib/version-target.js').forInstall(claudeConfigDir(env), { env, home: env.HOME || os.homedir() });
  if (at.why) return { ok: false, out: at.why };
  const r = (exec || run)(bin, ['plugin', 'install', PLUGIN_ID, '--scope', 'local'], { cwd: roleDir, env: { ...env, ...at.env }, timeout: 180000 });
  return r.ok ? { ok: true, out: `${PLUGIN_ID} installed for this folder only (local scope)` } : { ok: false, out: `${bin} plugin install ${PLUGIN_ID} --scope local failed in ${roleDir}: ${String(r.err || r.out).split('\n')[0].slice(0, 300)}` };
}

// --owner-record <dec-...> --record-project <store> with --project <dir>: the Chief of Staff onboards a product on
// the owner's recorded yes, with no terminal and no typed answer (owner requirement 04ho). Only the Chief of
// Staff's session takes this path: in the owner's own session, start.js asks as it always has. The record must
// verify in the store named, rest on the owner's own words, carry no negation, ask to onboard, and name this
// product (lib/owner-words.js onboardRecordFor); a preset or models it names are used, and a flag that says
// otherwise refuses it. It writes the manifest, the beads database and the role directories, installs the plugin
// for each role folder only, prepares no second Chief of Staff, and starts no session. Anything refused writes
// nothing and says why. deps: cwd, verifyRecord, exec (the plugin install), dryRun.
const ROLE_ENV_KEYS = /^BEADS_(DIR|DB|ACTOR)$|^DELIVERY_(PROJECT_ROOT|ROLE_DIR|RUNNER|MODE|LARGE_MODEL|HOST)$/;
function onboardOnRecord(flags, { env = process.env, cwd = process.cwd(), verifyRecord, exec, procs, identity } = {}) {
  const id = flags['owner-record'];
  // which session runs this, read from the processes above it (lib/session-identity.js), never from the command's
  // environment or directory: the Chief of Staff's role and project are its session's own. procs, identity: tests
  const sid = identity || require('./lib/session-identity.js').identify(procs ? { procs } : {});
  const role = require('./watchdog.js').roleContext(cwd, env, { identity: sid });
  const roleId = sid.kind === 'role' ? sid.roleId : null;
  const refuse = (why) => ({ code: 2, out: [`delivery start: nothing was written: ${why}`] });
  if (!role) return refuse('--owner-record is the Chief of Staff\'s, run in its session; in your own session run start.js without it, as /delivery:start does');
  if (roleId !== 'chief-of-staff') return refuse(`onboarding a product on the owner's record is the Chief of Staff's (this session: ${roleId || role}); message the Chief of Staff`);
  for (const k of ['launch', 'keep-alive']) if (flags[k]) return refuse(`--${k} starts sessions; onboarding on a record starts none (the Chief of Staff starts them afterwards)`);
  if (!flags.project) return refuse('--project <dir> names the product\'s project repo to set up');
  // the project whose Chief of Staff runs this session: its own, read with its role
  const home = sid.projectRoot;
  const rec = require('./lib/owner-words.js').onboardRecordFor(id, flags['record-project'], { project: flags.project, productRepo: flags['product-repo'], verifyRecord, home: env.HOME || os.homedir() });
  if (!rec.ok) return refuse(`the owner record is not taken: ${rec.why}`);
  for (const k of ['preset', 'models']) if (rec[k] && flags[k] && flags[k] !== rec[k]) return refuse(`the owner record ${rec.id} says the ${rec[k]} ${k}, and --${k} ${flags[k]} was given`);
  // the role session's own variables (its beads database, its project) never reach bd, git or a role it prepares
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !ROLE_ENV_KEYS.test(k)));
  const roleEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !ROLE_ENV_KEYS.test(k) || k === 'DELIVERY_ROLE' || k === 'DELIVERY_ROLE_ID'));
  const said = [rec.preset && `preset ${rec.preset}`, rec.models && `models ${rec.models}`].filter(Boolean);
  const res = scaffold({
    project: flags.project, host: flags.host, preset: rec.preset || flags.preset, models: rec.models || flags.models, productRepo: flags['product-repo'], prefix: flags.prefix,
    runner: flags.runner, permissionMode: flags['permission-mode'], teamDir: flags['team-dir'], user: flags.user, dryRun: !!flags['dry-run'], env: clean, realityChecker: !!flags['reality-checker'],
    onboard: { ...rec, verifyRecord }, roleEnv, installPlugin: (dir) => installForFolder(dir, { env: clean, exec }), servedBy: path.resolve(home),
  });
  return { code: res.code, out: [`delivery start: on the owner's record ${rec.id} (${rec.store}): the owner said "${rec.quote}"${said.length ? `; the record sets ${said.join(', ')}` : ''}; no terminal, no typed answer`, ...res.out] };
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument "${a}"`);
    const key = a.slice(2);
    if (BOOLEAN.has(key)) { flags[key] = true; continue; }
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new UsageError(`--${key} needs a value`);
    flags[key] = argv[++i];
  }
  return flags;
}

const USAGE = `usage: start.js --check [--project <root>]
       start.js --migrate [--project <root>]...   (read-only: what a new plugin version left stale or not installed, per product)
       start.js --migrate --apply [--project <root>]... [--install <product>|front-door]...   (at a terminal: rewrites what is out of date, restarts idle older sessions, and installs a missing unit only for a product named with --install, or the host's front door with --install front-door; each step on a typed yes)
       start.js --project <dir> --owner-record <dec-...> --record-project <root> [--product-repo <path|url>] [--host <name>] [--prefix <bd prefix>] [--preset ...] [--models ...] [--dry-run]   (the Chief of Staff, on the owner's verified record: onboards the product with no terminal; prepares no second Chief of Staff, installs the plugin per role folder, starts no session)
       start.js --migrate --apply --install front-door --owner-record <dec-...> [--record-project <root>] [--project <root>]...   (the owner's verified record answers the front door step in place of a typed yes, with no terminal; the host manager runs it; every other step is answered no)
       start.js --launcher --project <root> [--force]   (rewrites the project's script launcher, .delivery/bin/delivery.js, when it is the plugin's own text, with this plugin's text, and names the plugin it runs; --force, outside any role session, replaces one that is not)
       start.js --project <root> [--host <name>] [--preset minimal|full] [--models quality|balanced|economy] [--reality-checker] [--product-repo <path|url>] [--prefix <bd prefix>]
                [--runner superpowers|attractor|plain] [--permission-mode <mode>] [--team-dir <dir>] [--user <name>] [--launch [--keep-alive]] [--import-beads <file>] [--dry-run]`;

const KNOWN = new Set(['check', 'launcher', 'force', 'migrate', 'apply', 'install', 'owner-record', 'record-project', 'dry-run', 'help', 'reality-checker', 'launch', 'keep-alive', 'project', 'host', 'preset', 'models', 'product-repo', 'prefix', 'runner', 'permission-mode', 'team-dir', 'user', 'import-beads']);

function main(argv, { env = process.env, write = (s) => process.stdout.write(s), apply = {}, pluginRoot = PLUGIN_ROOT, cwd = process.cwd() } = {}) {
  let flags;
  try {
    flags = parseArgs(argv);
    for (const k of Object.keys(flags)) if (!KNOWN.has(k)) throw new UsageError(`unknown option --${k}`);
  } catch (err) {
    write(`${err.message}\n${USAGE}\n`);
    return 2;
  }
  if (flags.help) { write(`${USAGE}\n`); return 0; }
  if (flags.apply && !flags.migrate) { write(`--apply goes with --migrate\n${USAGE}\n`); return 2; }
  if (flags.install && !flags.apply) { write(`--install goes with --migrate --apply\n${USAGE}\n`); return 2; }
  if ((flags['owner-record'] || flags['record-project']) && (flags.migrate ? !flags.apply : (flags.check || flags.launcher))) { write(`--owner-record and --record-project go with --migrate --apply, or with --project to onboard a product\n${USAGE}\n`); return 2; }
  if (flags['record-project'] && !flags['owner-record']) { write(`--record-project names where --owner-record is read\n${USAGE}\n`); return 2; }
  if (flags.apply) {
    const projects = argv.flatMap((a, i) => (a === '--project' && argv[i + 1] ? [argv[i + 1]] : []));
    const install = argv.flatMap((a, i) => (a === '--install' && argv[i + 1] ? [argv[i + 1]] : []));
    return migrateApply({ projects, env, write, install, ownerRecord: flags['owner-record'] || null, recordProject: flags['record-project'] || null, ...apply }).catch((err) => { write(`${err instanceof UsageError ? `${err.message}\n${USAGE}` : `start.js: ${err.message}`}\n`); return err instanceof UsageError ? 2 : 1; });
  }
  if (flags.migrate) {
    try {
      const projects = argv.flatMap((a, i) => (a === '--project' && argv[i + 1] ? [argv[i + 1]] : []));
      write(`${migrate({ projects, env }).join('\n')}\n`);
      return 0;
    } catch (err) {
      write(`${err instanceof UsageError ? `${err.message}\n${USAGE}` : `start.js: ${err.message}`}\n`);
      return err instanceof UsageError ? 2 : 1;
    }
  }
  // the project launcher, rewritten on its own: one written from a checkout that has since fallen behind
  // runs this plugin's text after, and the reply names the plugin it now runs, read through it. Only a
  // launcher that is there and is the plugin's own text (as --migrate reads it) is rewritten; a missing one
  // is the start pass's to write, and one that is not the plugin's text is the owner's, overwritten only
  // with --force typed outside any role session. A role session may rewrite a plugin-written launcher:
  // the watchdog writes the same text every cycle.
  if (flags.force && !flags.launcher) { write(`--force goes with --launcher\n${USAGE}\n`); return 2; }
  if (flags.launcher) {
    if (!flags.project || flags.project === true) { write(`--launcher needs --project <root>\n${USAGE}\n`); return 2; }
    const root = path.resolve(flags.project);
    if (!fs.existsSync(path.join(root, '.delivery'))) { write(`start.js: ${root} has no .delivery directory, so it is not a delivery project; no launcher was written\n`); return 1; }
    const L = require('./lib/launcher.js');
    const PROOF = require('./lib/migrate-proof.js');
    const file = L.launcherPath(root);
    let before = null;
    try { before = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') { write(`start.js: ${file} cannot be read (${err.message.split('\n')[0]}); nothing was written\n`); return 1; } }
    if (before === null && !PROOF.linkProblem(file)) { write(`start.js: ${root} has no launcher at ${file}, so there is none to rewrite; the start pass (a role's start, the watchdog's run) writes it. Nothing was written\n`); return 1; }
    const cur = L.launcherBody(root, pluginRoot, env.CLAUDE_CONFIG_DIR);
    const hp = PROOF.linkProblem(file) || (before !== cur ? PROOF.bodyProblem(before, { kind: 'launcher', root, current: cur }) : null);
    if (hp && !flags.force) { write(`start.js: ${file} is not the plugin's own text (${hp}), so it is left alone; nothing was written. To replace it with this plugin's text, run again with --force, from a shell outside any role session\n`); return 1; }
    if (hp) {
      const role = require('./watchdog.js').roleContext(cwd, env, { writes: true });
      if (role) { write(`start.js: --force replaces a launcher that is not the plugin's own text, which is the owner's, typed outside any role session (${role}); nothing was written\n`); return 2; }
      if (PROOF.linkProblem(file)) fs.unlinkSync(file);
    }
    const why = L.ensureLauncher(root, pluginRoot, env.CLAUDE_CONFIG_DIR);
    if (why) { write(`start.js: ${why}\n`); return 1; }
    const runs = L.resolveLauncher(root, pluginRoot, env.CLAUDE_CONFIG_DIR);
    const v = runs ? (readJsonFile(path.join(runs, '.claude-plugin', 'plugin.json')) || {}).version : null;
    const changed = before !== fs.readFileSync(file, 'utf8');
    write(`${changed ? 'Rewrote' : 'Unchanged:'} ${file}; it runs ${runs ? `the delivery plugin at ${runs}${v ? ` (${v})` : ''}` : 'no delivery plugin: none is installed'}\n`);
    return runs ? 0 : 1;
  }
  if (flags.check) {
    const rows = checkPrerequisites({ env, project: flags.project });
    write(`${formatCheck(rows)}\n`);
    return rows.some((r) => r.hard && r.status === 'fail') ? 1 : 0;
  }
  if (flags['owner-record']) {
    try {
      const res = onboardOnRecord(flags, { env, cwd, ...apply });
      write(`${res.out.join('\n')}\n`);
      return res.code;
    } catch (err) {
      if (err instanceof UsageError) { write(`${err.message}\n${USAGE}\n`); return 2; }
      write(`start.js: ${err.message}\n`);
      return 1;
    }
  }
  try {
    const res = scaffold({
      project: flags.project, host: flags.host, preset: flags.preset, models: flags.models, productRepo: flags['product-repo'], prefix: flags.prefix,
      runner: flags.runner, permissionMode: flags['permission-mode'], teamDir: flags['team-dir'], user: flags.user, dryRun: !!flags['dry-run'], env, realityChecker: !!flags['reality-checker'], launch: !!flags.launch, keepAlive: !!flags['keep-alive'], importBeads: flags['import-beads'],
      installPlugin: (dir) => installForFolder(dir, { env, exec: apply.exec }),
    });
    write(`${res.out.join('\n')}\n`);
    return res.code;
  } catch (err) {
    if (err instanceof UsageError) { write(`${err.message}\n${USAGE}\n`); return 2; }
    write(`start.js: ${err.message}\n`);
    return 1;
  }
}

module.exports = { pausedBy, onboardOnRecord, installForFolder, migrate, migrateApply, pluginRow, sealRow, serviceLimitRows, doltUrlOf, githubOf, presetRoles, unscriptableSurfaces, MODEL_PRESETS, main, checkPrerequisites, formatCheck, scaffold, buildManifest, PRESETS, MIN_CLAUDE, MIN_NODE_MAJOR };

if (require.main === module) Promise.resolve(main(process.argv.slice(2))).then((c) => { process.exitCode = c; });
