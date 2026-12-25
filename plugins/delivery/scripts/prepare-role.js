#!/usr/bin/env node
// scripts/prepare-role.js — create one role instance directory from the manifest.
// Run by start.js, a steward or by hand: the session is then started IN that
// directory; Claude Code loads its CLAUDE.local.md by itself, and the session registers itself on the roster
// with `team-join.js register` (the plugin registers no hook). Idempotent.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadManifest, validateManifest, manifestWarnings, expandInstances, canonicalRoleId, reachOf } = require('./lib/manifest.js');
const { loadRoleBrief, composeBrief } = require('./lib/compose-brief.js');
const { installExperts } = require('./lib/experts.js');

// git runs without the variables that redirect it to another repository or configuration: a GIT_DIR in the
// environment of whoever runs a re-preparation would otherwise make these calls act on that repository, and
// GIT_EXEC_PATH and GIT_TEMPLATE_DIR would run another git's programs or hooks. GIT_SSH_COMMAND, GIT_SSH and
// GIT_ASKPASS stay: they are the owner's own transport settings.
const REDIRECTS = /^GIT_(DIR|WORK_TREE|COMMON_DIR|EXEC_PATH|TEMPLATE_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG\w*|SHALLOW_FILE|REPLACE_REF_BASE|NO_REPLACE_OBJECTS|PREFIX|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/;
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !REDIRECTS.test(k)));
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() }).toString().trim();
}

function remoteOf(repo) {
  try { return git(repo, 'remote', 'get-url', 'origin'); } catch (err) { return null; }
}

// operator channels only the operator-facing roles use (no hook guards them: hooks.json registers none that refuses)
const OPERATOR_FACING_ROLES = new Set(['chief-of-staff', 'product-manager']);
const OPERATOR_CHANNEL_TOOLS = ['AskUserQuestion', 'PushNotification', 'SendUserFile'];
// merging belongs to the Delivery Manager; every other role gets the native backstop too
// (the REST form by its text: a rule cannot read a command, the role gate's hook does)
const MERGE_DENY = ['Bash(gh pr merge:*)', 'Bash(gh api *pulls/*/merge*)'];
// commands no restricted lane needs; denied natively unless the role's lane allows them
const LANE_BACKSTOP_DENY = ['Bash(git push:*)', 'Bash(sudo:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(rm:*)'];
// browser, desktop and computer-use servers: denied natively to every role without a reach lane (R-05)
const { REACH_PREFIXES, OWNER_SERVERS } = require('../hooks/scripts/lane.js');
const REACH_DENY = REACH_PREFIXES.map((p) => p.replace(/__$/, ''));
// in a reach lane: never credentials, the clipboard or full control (sign-in is an owner-queue step);
// a builder's local reach also never gets the owner's own Chrome or desktop
const REACH_TOOL_DENY = ['mcp__claude-in-chrome__request_credentials', 'mcp__computer-use__read_clipboard', 'mcp__computer-use__write_clipboard', 'mcp__computer-use__request_full_control', 'mcp__computer-use__request_teach_access'];
// No role session installs, updates or enables a plugin itself: every `claude plugin install|i|update|enable`
// form and every `claude plugins ...` form is denied outright, whatever the scope flag says. The one
// sanctioned way is `node scripts/plugin-local.js install|update`, which always passes --scope local and
// refuses any other scope. Not blocked: a role that reaches claude through another program (a script, an
// interpreter, `env`, a shell it starts), and other `claude plugin` verbs (list, marketplace, disable ...).
const PLUGIN_SCOPE_DENY = [];
for (const v of ['install', 'i', 'update', 'enable']) PLUGIN_SCOPE_DENY.push(`Bash(claude plugin ${v}:*)`);
PLUGIN_SCOPE_DENY.push('Bash(claude plugins:*)');
// No role session starts a command outside its own process tree or inside a sandbox of its own making: the
// scripts that change the host (watchdog.js install, upgrade-teams.js, ...) know who runs them from the session
// process above the command (lib/session-identity.js), and a command handed to the user's service manager, to
// cron or at, or wrapped in a namespace has no session above it. These are denied to every role, the `any`
// lane included. Not blocked, as with the plugin rules above: a role that reaches one of them through another
// program (a script, an interpreter, `env`, a shell it starts). It stops the one-line form, not the class.
const DETACH_DENY = ['systemd-run', 'at', 'batch', 'crontab', 'bwrap', 'unshare', 'nsenter', 'firejail', 'setsid'].map((c) => `Bash(${c}:*)`);
// A container or virtual machine engine the account may use gives the same power as the machine's administrator, which
// every role is refused. By name and by the usual full paths, reading included: any of its commands gives that power. As
// above, a role that reaches one through another program is not stopped.
const CONTAINER_PROGRAMS = ['docker', 'docker-compose', 'podman', 'podman-compose', 'nerdctl', 'buildah', 'ctr', 'runc', 'crun', 'incus', 'lxc', 'lxd', 'kvm', 'virsh', 'virt-install', 'dockerd', 'containerd'];
const PROGRAM_DIRS = ['', '/usr/bin/', '/usr/local/bin/', '/bin/', '/usr/sbin/', '/sbin/', '/snap/bin/'];
const CONTAINER_DENY = PROGRAM_DIRS.flatMap((d) => [...CONTAINER_PROGRAMS.map((c) => `Bash(${d}${c}:*)`), `Bash(${d}qemu-system-*)`]);
// A product that is built or run in containers keeps them for these roles, on the owner's word only: team.json
// "containers": { "record": "<dec- or ans- id>" }, a record that verifies, stands and carries the label below. Anything
// else is no yes: the rules are written.
const CONTAINER_ROLES = new Set(['builder', 'delivery-lead', 'reality-checker']);
const CONTAINER_LABEL = 'containers:allowed';
function containersAllowed(projectRoot, team, verifyRecord) {
  const entry = team.containers;
  if (entry === undefined) return { allowed: false, why: null };
  const no = (why) => ({ allowed: false, why });
  const record = entry && typeof entry.record === 'string' ? entry.record : '';
  if (!/^(dec|ans)-.+-\d{6,}$/.test(record)) return no('team.json "containers" cites no owner record');
  try {
    const v = require('./lib/gate-context.js').ownerRecord(projectRoot, record, verifyRecord, { about: { project: true } });
    if (!v.ok) return no(v.why);
    const labels = (v.head && v.head.scope && v.head.scope.labels) || [];
    if (!labels.includes(CONTAINER_LABEL)) return no(`${record} is not scoped to this: its scope needs the label ${CONTAINER_LABEL}`);
    if (quoteNegated(v.quote)) return no(`the owner's quote in ${record} carries a negation, so it is no yes`);
  } catch (err) { return no(`${record} could not be checked (${err.message})`); }
  return { allowed: true, why: null };
}
// A role folder's marker says which role its session is. No session writes one with a file tool, in any
// folder; prepare-role.js writes it. (A marker written by a program the role runs is not blocked here.)
// The Edit rule alone: Claude Code checks every file-editing tool, Write included, against Edit(path) rules and
// matches a Write(path) rule against nothing, with a warning in every session that has one.
const MARKER_DENY = ['Edit(//**/.delivery-role.json)'];
// An allow rule that names this plugin's versioned cache directory (.../plugins/cache/<m>/delivery/<v>/)
// goes stale at the next version. -> true when the rule names another version than `current`.
const CACHE_VERSION = /plugins\/cache\/[^/\s)]+\/delivery\/([^/\s)]+)(?=\/|[\s)*:]|$)/g;
function staleVersionRule(rule, current) {
  const seen = [...String(rule).matchAll(CACHE_VERSION)].map((m) => m[1]);
  return !!current && seen.length > 0 && seen.some((v) => v !== current);
}
function currentPluginVersion(pluginRoot) {
  const m = /plugins\/cache\/[^/]+\/delivery\/([^/]+)\/?$/.exec(path.resolve(pluginRoot).split(path.sep).join('/'));
  if (m) return m[1];
  try { return JSON.parse(fs.readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version || null; } catch (e) { return null; }
}
const reachDeny = (reach) => (!reach ? REACH_DENY : reach === 'local' ? OWNER_SERVERS.map((s) => `mcp__${s}`) : REACH_TOOL_DENY);

// The preparing shell's PATH in its own order (so the bd and claude it selects stay the ones selected),
// each entry made absolute (the session starts in another directory), then the usual install places
// where a service manager's bare PATH would miss bd and claude, then node's own directory: nothing
// versioned is pinned (as the watchdog's jobPath). (Copilot on #115: no reordering, no relative entry.)
function rolePath(env, home = os.homedir(), cwd = process.cwd()) {
  const usual = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(home, '.local', 'bin')];
  // an empty component (a leading, trailing or doubled delimiter) searches the current directory; an
  // entry is never normalised (a `..` after a symlink is resolved by the kernel, not lexically)
  const own = env.PATH === undefined ? [] : String(env.PATH).split(path.delimiter).map((d) => (!d ? cwd : path.isAbsolute(d) ? d : `${cwd}${path.sep}${d}`));
  const parts = [...own, ...usual, path.dirname(process.execPath)];
  return [...new Set(parts)].join(path.delimiter);
}

// The role's owner-approved permission rules: { rules, refused: [{ allow, why }] }. A rule counts only
// while its record verifies, rests on the owner's own captured words (gate-context ownerRecord), and is
// scoped to this role and this command: its scope carries the label permission:<role>=<command>, the
// command as the rule names it without Bash( ) or the trailing :* (permission:builder=gh pr close).
// The rule itself is not the label: the operator store refuses a * in any scope entry, so a label
// holding Bash(gh pr close:*) could never be recorded (PR 184 re-review). Any verified owner record
// would otherwise authorise any rule on any role, so the record must name both, as an assumption's
// acknowledgement must name its spike (assumptions scopedTo). The scope is written by the recording
// agent, so the command must also be in the owner's verified quote, with no negation in it. A
// rule broader than one specific command is refused whatever its record says (permissionRuleProblem).
const permissionLabel = (roleId, allow) => `permission:${roleId}=${require('./lib/manifest.js').permissionCommand(allow)}`;
// fails closed: without the negation lexicon no quote is taken as an approval
const quoteNegated = (q) => { let neg; try { ({ hasNegation: neg } = require('./lib/operator-records.js')); } catch (err) { return true; } return typeof neg !== 'function' || neg(String(q || '').normalize('NFKC').replace(/[\u2018\u2019\u02BC]/g, "'").toLowerCase(), { before: false }); };
const wordsOf = (t) => ` ${String(t || '').toLowerCase().replace(/[^a-z0-9._-]+/g, ' ').trim()} `;
function ownerApproved(projectRoot, role, verifyRecord) {
  const { ownerRecord } = require('./lib/gate-context.js');
  const { permissionRuleProblem, permissionCommand } = require('./lib/manifest.js');
  const out = { rules: [], refused: [] };
  for (const p of Array.isArray(role.permissions) ? role.permissions : []) {
    const allow = p && typeof p.allow === 'string' ? p.allow.trim() : '';
    if (!allow) continue;
    const broad = permissionRuleProblem(allow);
    if (broad) { out.refused.push({ allow, why: broad }); continue; }
    if (!p.record) { out.refused.push({ allow, why: 'it cites no owner record' }); continue; }
    const v = ownerRecord(projectRoot, String(p.record), verifyRecord, { about: { project: true } });
    if (!v.ok) { out.refused.push({ allow, why: v.why }); continue; }
    const want = permissionLabel(role.id, allow);
    const labels = (v.head && v.head.scope && Array.isArray(v.head.scope.labels)) ? v.head.scope.labels : [];
    if (!labels.includes(want)) { out.refused.push({ allow, why: `${p.record} is not scoped to this rule for role ${role.id} (its scope needs the label ${want})` }); continue; }
    const cmd = permissionCommand(allow);
    // only the verified quote counts: the captured input around it may name the command in a sentence
    // that refuses it ("never let builders run gh pr close"), and the quote itself is judged for a
    // negation, since the store checks only the words around it (PR 184 re-review rv-184-delivery-lead-9)
    if (!wordsOf(v.quote).includes(wordsOf(cmd))) { out.refused.push({ allow, why: `the owner's quote in ${p.record} does not name the command "${cmd}"` }); continue; }
    if (quoteNegated(v.quote)) { out.refused.push({ allow, why: `the owner's quote in ${p.record} carries a negation, so it does not approve "${cmd}"` }); continue; }
    out.rules.push(allow);
  }
  out.rules = [...new Set(out.rules)];
  return out;
}

// The role marker's fields: a session's lane rests on them, so one is never written without all of them.
const MARKER_FIELDS = ['instance', 'role', 'project_root', 'actor', 'host', 'model', 'prepared_at'];
function markerProblem(marker) {
  for (const field of MARKER_FIELDS) {
    const v = marker ? marker[field] : undefined;
    if (typeof v !== 'string' || !v.trim()) return `the role marker would have no "${field}"${field === 'model' ? ' (name a "model" for the role in team.json)' : ''}, so it is not written`;
  }
  if (!path.isAbsolute(marker.project_root)) return `the role marker's "project_root" is not an absolute path, so it is not written`;
  return null;
}

// Who may prepare a role directory: Staffing; the steward of the instance's host (stewards converge
// their own host's sessions, and Staffing runs on one host only); or a run outside any role session
// (start.js, the owner's shell). The caller is the role session that runs the command, read from the processes
// above it (lib/session-identity.js), never from the command's environment or directory: `cd <another role's
// folder> && DELIVERY_ROLE= node prepare-role.js ...` from a builder's session is still the builder's, and a
// blank DELIVERY_ROLE no longer reads as a run outside any role session. Staffing and a steward prepare folders of
// their own project (their entry is read from its team.json). The lane cannot judge this for a role whose lane
// runs any command, so the script does.
// The Chief of Staff, too, on the owner's verified record to onboard this product (onboard: the record as
// lib/owner-words.js onboardRecordFor read it for this project): the owner asks it in chat to put a team in place.
// The Chief of Staff and the host manager, too, when a release is out and a folder that is already prepared is
// prepared again for the new version (refresh, upgrade-teams.js): the same manifest, the same role, new rules and
// brief. Owner rule, 2026-12-21: every team is upgraded when a release is out. That creates no role and changes
// no role's manifest entry; a folder that is not prepared yet is still Staffing's.
// caller: { instance, roleId, projectRoot } of the role session that runs this, or null outside any role session.
// projectRoot: the project whose folder is prepared.
function callerProblem(team, target, caller, onboard = null, refresh = false, projectRoot = null) {
  if (!caller) return null;
  const callerId = caller.roleId || canonicalRoleId(caller.instance);
  if (callerId === 'chief-of-staff' && onboard && onboard.ok && onboard.step === 'onboard') return null;
  if (refresh && (callerId === 'chief-of-staff' || callerId === 'host-manager')) return null;
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  const sameProject = !projectRoot || !caller.projectRoot || real(projectRoot) === real(caller.projectRoot);
  const entry = sameProject ? expandInstances(team).find((i) => i.instance === caller.instance) : null;
  const id = entry && entry.role.id;
  const ok = entry && !entry.role.retired && (!caller.roleId || caller.roleId === id)
    && (id === 'staffing' || (entry.role.steward === true && entry.role.host === target.role.host));
  if (ok) return null;
  return `role ${caller.instance} may not prepare ${target.instance}${sameProject ? '' : ` of another project (${projectRoot})`}: only Staffing, the steward of host ${target.role.host}, or start.js run outside a role session prepares a role directory (and the Chief of Staff, on the owner's record to onboard the product: start.js --owner-record); message Staffing`;
}

// The role session that runs this command, as callerProblem takes it: { caller } (null outside any role session)
// or { refused }. identity: one already read (upgrade-teams.js); procs (tests): the processes above.
function callerOf({ identity, procs, cwd = process.cwd(), env = process.env } = {}) {
  const SI = require('./lib/session-identity.js');
  const id = identity || SI.identify(procs ? { procs } : {});
  // a write only a run from outside any session, or a role callerProblem lets, makes: an "outside" that is not
  // established (a sandbox any session can make, a session hosted inside a role session's unit) is refused
  const j = SI.judge(id, cwd, env, { writes: true });
  if (j.refused) return { refused: `which role session runs this command cannot be established, so no role directory is prepared: ${j.refused}` };
  return { caller: j.role ? { instance: id.instance, roleId: id.roleId, projectRoot: id.projectRoot } : null };
}

// guard (--migrate --apply): called with the clone's path immediately before the clone is made and before its origin
// is reset; it throws to refuse. The origin is then set through the git and work-tree directories read at that moment,
// so a directory swapped in afterwards cannot redirect the call (a swap in the microseconds between the check and git
// starting cannot be excluded by text checks alone).
function prepareRole({ projectRoot, instance, teamDir, pluginRoot, productRepo, user, now, verifyRecord, env = process.env, guard = null, onboardRecord = null, refresh = false, identity, procs }) {
  instance = canonicalRoleId(instance); // --instance delivery-manager means delivery-lead
  projectRoot = path.resolve(projectRoot);
  const { team, hosts } = loadManifest(projectRoot);
  const problems = validateManifest(team, hosts);
  if (problems.length) throw new Error(`manifest invalid:\n${problems.join('\n')}`);
  const found = expandInstances(team).find((i) => i.instance === instance);
  if (!found) throw new Error(`unknown instance "${instance}" (not in team.json)`);
  const { role } = found;
  if (role.retired) throw new Error(`instance "${instance}" is retired in team.json; it is kept so its records verify, not started`);
  // the record is read again here, for this project: a caller cannot hand in a verdict made for another
  const onboard = onboardRecord ? require('./lib/owner-words.js').onboardRecordFor(onboardRecord.id, onboardRecord.store, { project: projectRoot, productRepo: onboardRecord.productRepo, verifyRecord: verifyRecord || onboardRecord.verifyRecord }) : null;
  // a refresh is only of a folder already prepared: its role marker is there
  const preparedAlready = fs.existsSync(path.join(path.resolve(teamDir || path.join(projectRoot, '..', `${team.project}-team`)), instance, '.delivery-role.json'));
  const who = callerOf({ identity, procs, env });
  if (who.refused) throw new Error(who.refused);
  const { caller } = who;
  const refused = callerProblem(team, found, caller, onboard, Boolean(refresh) && preparedAlready, projectRoot);
  if (refused) throw new Error(refused);
  const brief = loadRoleBrief(pluginRoot, projectRoot, role.brief);
  teamDir = path.resolve(teamDir || path.join(projectRoot, '..', `${team.project}-team`));
  const roleDir = path.join(teamDir, instance);
  const markerFile = path.join(roleDir, '.delivery-role.json');

  // a re-preparation without --user keeps the role's saved actor: whoever re-runs start.js (say, to
  // change the permission mode) is not the role's identity, and a new actor loses the role's claims;
  // from a role session (a steward, Staffing) a different --user is refused outright
  let savedUser;
  try {
    const saved = JSON.parse(fs.readFileSync(markerFile, 'utf8')).actor;
    if (typeof saved === 'string' && saved.lastIndexOf('@') > 0) savedUser = saved.slice(0, saved.lastIndexOf('@'));
  } catch (err) { savedUser = undefined; }
  if (caller && user && savedUser && user !== savedUser) {
    throw new Error(`--user ${user} differs from the actor saved for ${instance} (${savedUser}): a role session never changes another role's actor; leave out --user`);
  }
  // not the login name by default: the actor is committed with the records
  const actor = `${user || savedUser || 'dev'}@${role.host}/${instance}`;
  const marker = {
    instance,
    role: role.id,
    project_root: projectRoot,
    actor,
    host: role.host,
    model: role.model,
    prepared_at: now || new Date().toISOString(),
    // the plugin version this folder was prepared with: versions.js fails a folder installed on another one
    prepared_with: currentPluginVersion(pluginRoot),
  };
  // the folder's install history: one entry per version it was prepared on, with the time that version was
  // installed there (the install record's lastUpdated while it still names this version), else now. A session's
  // loaded version is the entry in force when its process began (lib/team-versions.js loadedVersion).
  try {
    let prior = [];
    let was = null; // the version the folder was prepared with until now
    try { const pm = JSON.parse(fs.readFileSync(markerFile, 'utf8')); was = pm.prepared_with || null; prior = Array.isArray(pm.plugin_installs) ? pm.plugin_installs.filter((x) => x && typeof x.version === 'string' && Number.isFinite(Date.parse(x.at))) : []; } catch (err) { prior = []; }
    const last = prior[prior.length - 1];
    if (marker.prepared_with && (!last || last.version !== marker.prepared_with)) {
      let at = marker.prepared_at;
      try {
        const TV = require('./lib/team-versions.js');
        const conf = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || require('os').homedir(), '.claude');
        const own = TV.folderInstall(TV.installs(conf).entries || [], roleDir);
        if (own && own.version === marker.prepared_with && Number.isFinite(own.updatedAt) && own.updatedAt <= Date.parse(marker.prepared_at)) at = new Date(own.updatedAt).toISOString();
      } catch (err) { /* the preparation time stands */ }
      // prepared: when the folder changed to this version; a session that began before it has the older brief and settings
      prior.push({ version: marker.prepared_with, at, ...(was !== marker.prepared_with ? { prepared: marker.prepared_at } : {}) });
    }
    marker.plugin_installs = prior.slice(-20);
  } catch (err) { /* a folder without a history reads as one that has none */ }
  const badMarker = markerProblem(marker);
  if (badMarker) throw new Error(`${instance}: ${badMarker}`);
  fs.mkdirSync(roleDir, { recursive: true });
  const files = [];
  for (const w of manifestWarnings(team)) if (w.includes(`"${role.id}"`)) files.push(`warning: ${w}`);

  const projectDir = path.join(roleDir, 'project');
  if (!fs.existsSync(path.join(projectDir, '.git'))) {
    if (guard) guard(projectDir);
    git(roleDir, 'clone', '--quiet', projectRoot, 'project');
    files.push(projectDir);
  }
  // Reconcile origin every run so a half-failed earlier run self-heals.
  const realRemote = remoteOf(projectRoot);
  if (realRemote) {
    if (guard) {
      guard(projectDir);
      const real = fs.realpathSync(projectDir);
      git(real, `--git-dir=${path.join(real, '.git')}`, `--work-tree=${real}`, 'remote', 'set-url', 'origin', realRemote);
    } else git(projectDir, 'remote', 'set-url', 'origin', realRemote);
  } else {
    // with no remote the clone pushes straight into the shared folder
    const hook = require('./lib/push-hook.js').ensurePushHook(projectRoot, git);
    if (hook) files.push(`warning: ${hook}`);
  }

  if (brief.meta.touches_code && productRepo) {
    const productDir = path.join(roleDir, 'product');
    if (!fs.existsSync(productDir)) {
      const branch = `team/${instance}`;
      let branchExists = false;
      try { git(productRepo, 'rev-parse', '--verify', '--quiet', branch); branchExists = true; } catch (err) { branchExists = false; }
      if (branchExists) git(productRepo, 'worktree', 'add', productDir, branch);
      else git(productRepo, 'worktree', 'add', '-b', branch, productDir);
      files.push(productDir);
    }
  }

  if (brief.meta.touches_code && !productRepo) files.push('warning: no product worktree (pass --product-repo)');

  // The Delivery Manager's gates read the product: what a story affects, which checks a pull request
  // owes. Without a checkout of its own they would read the planning repository and find no feature.
  // Detached at the product's default branch, never a branch of its own; the merge gate refreshes it.
  if (role.id === 'delivery-lead') {
    const productDir = path.join(roleDir, 'product');
    // only for a product with a remote: a local one has no pull requests, and a second checkout of it
    // would only go stale beside the live one the gates already read
    if (productRepo && !fs.existsSync(productDir) && remoteOf(productRepo)) {
      try {
        try { git(productRepo, 'fetch', '--quiet', 'origin'); } catch (err) { /* offline: what was last fetched */ }
        let at = 'HEAD';
        try { at = git(productRepo, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD^{commit}'); } catch (err) { at = 'HEAD'; }
        git(productRepo, 'worktree', 'add', '--detach', productDir, at);
        files.push(productDir);
      } catch (err) {
        // an empty repository, or a directory git still has registered: said, and the rest is prepared
        files.push(`warning: no product checkout for the Delivery Manager (${String(err.stderr || err.message).trim().split('\n')[0]}): the merge gate refuses until it has one`);
      }
    }
    if (!productRepo && !fs.existsSync(productDir)) files.push('warning: no product checkout for the Delivery Manager (pass --product-repo): the merge gate refuses until it has one');
  }

  fs.mkdirSync(path.join(roleDir, '.claude'), { recursive: true });
  const settingsFile = path.join(roleDir, '.claude', 'settings.local.json');
  let settings = {};
  if (fs.existsSync(settingsFile)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('not an object');
    } catch (err) {
      settings = {};
      files.push(`warning: ${settingsFile} was not valid JSON and was replaced`);
    }
  }
  settings.model = role.model;
  settings.env = Object.assign({}, settings.env, {
    DELIVERY_ROLE: instance,
    DELIVERY_ROLE_ID: role.id,
    DELIVERY_HOST: role.host,
    DELIVERY_PROJECT_ROOT: projectRoot,
    DELIVERY_ROLE_DIR: roleDir,
    BEADS_ACTOR: actor,
    DELIVERY_RUNNER: role.runner || 'plain',
    DELIVERY_MODE: role.mode || brief.meta.mode || 'default',
    // the model a builder gives its implementer and reviewer subagents on a size-L bead
    ...(brief.meta.touches_code ? { DELIVERY_LARGE_MODEL: role.large_model || 'opus' } : {}),
  });
  // Hooks and bd run from the role directory, where bd cannot find the project database on its own.
  // A value this script wrote earlier (remembered in the marker) follows the project when it moves;
  // any other value was set by the user and is never touched.
  let previouslyWritten;
  try { previouslyWritten = JSON.parse(fs.readFileSync(markerFile, 'utf8')).beads_dir_written; } catch (err) { previouslyWritten = undefined; }
  const beadsDir = path.join(projectRoot, '.beads');
  let beadsDirWritten;
  const currentBeadsDir = settings.env.BEADS_DIR;
  if (fs.existsSync(beadsDir) && (!currentBeadsDir || (previouslyWritten && currentBeadsDir === previouslyWritten))) {
    settings.env.BEADS_DIR = beadsDir;
    beadsDirWritten = beadsDir;
  } else if (previouslyWritten && currentBeadsDir === previouslyWritten) {
    beadsDirWritten = previouslyWritten;
  }
  // A role session started by a service manager (systemd, launchd, the Remote Control service) gets
  // the manager's bare PATH, without ~/.local/bin where bd and claude usually live, and every bd call
  // failed with ENOENT (07t). The session's PATH is written from the tools resolved here, so it no
  // longer depends on how the session was started. Same rule as BEADS_DIR: a value this script wrote
  // earlier is refreshed; one the user set is never touched.
  let previousPath;
  try { previousPath = JSON.parse(fs.readFileSync(markerFile, 'utf8')).path_written; } catch (err) { previousPath = undefined; }
  let pathWritten;
  // only an unset PATH is ours to fill: an empty one is a user's valid choice (Copilot on #115)
  if (settings.env.PATH === undefined || (previousPath && settings.env.PATH === previousPath)) {
    settings.env.PATH = rolePath(process.env);
    pathWritten = settings.env.PATH;
  }
  settings.enabledPlugins = Object.assign({}, settings.enabledPlugins, { 'delivery@ai-augmentation-systems': true });
  // Pre-allow the lane's own commands (spec 8.6, permission prompts): a manager session should not
  // stop on a prompt only the operator can clear for a command its lane already permits.
  if (!settings.permissions || typeof settings.permissions !== 'object') settings.permissions = {};
  let policy = null;
  let laneRules = [];
  let laneError = null;
  try {
    const { loadPolicy, laneAllowRules } = require('../hooks/scripts/lane.js');
    const groups = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'hooks', 'lane-groups.json'), 'utf8'));
    policy = loadPolicy({ pluginRoot, projectRoot, briefRef: role.brief });
    laneRules = laneAllowRules(policy, groups, pluginRoot);
    if (laneRules.length) {
      const have = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
      settings.permissions.allow = [...new Set([...have, ...laneRules])];
    }
  } catch (err) {
    laneError = err;
    files.push(`warning: lane permission rules not written (${err.message})`);
  }
  // The sidecars name the rules this script wrote, so they are written only after the settings file
  // (PR 184 re-review): a sidecar written first and settings that then failed to write would claim
  // rules the settings never got, and a later run would take out the same rule once the user added it
  // by hand. A sidecar write that fails after the settings throws out of prepareRole, so it is seen.
  const sidecars = [];
  // A separate step: when the lane cannot be loaded, a rule whose record stopped verifying must still
  // be taken out, never left in place by the same failure (PR 184 review).
  try {
    // Owner-approved rules (team.json role "permissions": [{ "allow", "record" }]): a rule the owner
    // approved for a role reached no settings file, since no lane may write a role's settings and
    // prepare-role wrote lane rules only (8l1.3.4.1.1). Each is written only while its record verifies
    // as the owner's own words; one that does not is refused and named. The rules written are listed
    // in a sidecar, so a rule whose record stops verifying, or that leaves the manifest, is taken out
    // again; an allow rule the user wrote is never touched.
    // a failure to read the records authorises nothing, and the rules written earlier still leave
    let approved;
    try { approved = module.exports.ownerApproved(projectRoot, role, verifyRecord); } catch (err) {
      approved = { rules: [], refused: [] };
      files.push(`warning: owner-approved permission rules not checked, none written (${err.message})`);
    }
    for (const r of approved.refused) files.push(`warning: permission rule ${r.allow} not written: ${r.why}`);
    const allowFile = path.join(roleDir, '.claude', '.delivery-managed-allow.json');
    let ownedAllow = [];
    try { ownedAllow = JSON.parse(fs.readFileSync(allowFile, 'utf8')).allow || []; } catch (e) { ownedAllow = []; }
    const haveAllow = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
    const curVersion = currentPluginVersion(pluginRoot);
    const userAllow = haveAllow.filter((r) => (!ownedAllow.includes(r) || laneRules.includes(r)) && !staleVersionRule(r, curVersion));
    const allow = [...new Set([...userAllow, ...approved.rules])];
    if (allow.length) settings.permissions.allow = allow; else delete settings.permissions.allow;
    sidecars.push([allowFile, { allow: approved.rules.filter((r) => !userAllow.includes(r)) }]);
  } catch (err) {
    files.push(`warning: owner-approved permission rules not written (${err.message})`);
  }
  try {
    if (laneError) throw laneError;
    // Native deny rules: they hold where a hook cannot (no node, a broken manifest, a moved plugin,
    // bypassPermissions). Workers and managers never address the operator; a lane without `any`
    // never needs these commands, so a hook that fails open still cannot run them. Recomputed on
    // every run: a rule the role now needs is taken out again; the user's other rules stay.
    const operatorFacing = OPERATOR_FACING_ROLES.has(role.id);
    const unrestricted = policy.bash.includes('any');
    const containers = CONTAINER_ROLES.has(role.id) ? containersAllowed(projectRoot, team, verifyRecord) : { allowed: false, why: null };
    if (containers.why) files.push(`warning: container programs stay refused: ${containers.why}`);
    const exempt = containers.allowed;
    const want = [
      ...(operatorFacing ? [] : OPERATOR_CHANNEL_TOOLS),
      ...(unrestricted ? [] : LANE_BACKSTOP_DENY.filter((r) => !laneRules.includes(r))),
      ...(role.id === 'delivery-lead' ? [] : MERGE_DENY),
      ...PLUGIN_SCOPE_DENY,
      ...DETACH_DENY,
      ...(exempt ? [] : CONTAINER_DENY),
      ...MARKER_DENY,
      ...reachDeny(policy.reach || reachOf(role)),
    ];
    // Only the rules this script added are its to take out again: they are listed in a sidecar next to
    // the settings. Any other deny rule is the user's and stays, even one the plugin also manages; a
    // role directory without the sidecar (an earlier version) keeps every existing rule.
    const ownedFile = path.join(roleDir, '.claude', '.delivery-managed-deny.json');
    let owned = [];
    try { owned = JSON.parse(fs.readFileSync(ownedFile, 'utf8')).deny || []; } catch (e) { owned = []; }
    const haveDeny = Array.isArray(settings.permissions.deny) ? settings.permissions.deny : [];
    const users = haveDeny.filter((r) => !owned.includes(r));
    const deny = [...new Set([...users, ...want])];
    if (deny.length) settings.permissions.deny = deny; else delete settings.permissions.deny;
    sidecars.push([ownedFile, { deny: want.filter((r) => !users.includes(r)) }]);
  } catch (err) {
    if (err !== laneError) files.push(`warning: lane permission rules not written (${err.message})`);
  }
  // The team's permission mode is the role's default too, not only the flag a launch passes: a session
  // started any other way (the owner's Claude app through Remote Control, a start command typed by
  // hand, a fresh-start wake) otherwise came up in manual-approve mode and turned every bead note,
  // record and ack into an approval prompt for the owner (kk5, dec-chief-of-staff-000076: no session
  // the plugin spawns may run in manual-approve mode). team.json permission_mode, auto when unset;
  // 'default' or 'manual' written by an owner is respected as asked.
  const mode = team.permission_mode || 'auto';
  if (!settings.permissions || typeof settings.permissions !== 'object') settings.permissions = {};
  if (mode === 'default' || mode === 'manual') delete settings.permissions.defaultMode;
  else settings.permissions.defaultMode = mode;
  if (Object.keys(settings.permissions).length === 0) delete settings.permissions;
  // The role gate (hooks/scripts/role-gate.js): a hook in this folder's own settings, so it binds this role's
  // sessions and no other. The stub is written first: settings never name a file that is not there, and when it
  // cannot be written the gate's entries are taken out and the folder works as one without them.
  const RH = require('./lib/role-hook.js');
  const stubProblem = RH.ensureStub(projectRoot, pluginRoot);
  const gateHooks = RH.withRoleHooks(settings.hooks, stubProblem ? null : projectRoot);
  if (stubProblem || gateHooks.problem) files.push(`warning: the role gate is not registered: ${stubProblem || gateHooks.problem}`);
  if (gateHooks.hooks === undefined) delete settings.hooks; else settings.hooks = gateHooks.hooks;
  fs.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
  files.push(settingsFile);
  for (const [f, body] of sidecars) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(body, null, 2)}\n`); }

  const ignoreFile = path.join(projectRoot, '.delivery', 'team', '.gitignore');
  if (!fs.existsSync(ignoreFile)) {
    fs.mkdirSync(path.dirname(ignoreFile), { recursive: true });
    fs.writeFileSync(ignoreFile, 'roster.json\nroster.json.*\n');
  }

  // A folder outside the default place is recorded in the roster, so the session started in it is recognised as this
  // instance's from its first command (lib/session-identity.js placed accepts the default place and what the roster
  // records. Only a registration recorded a folder, and registering needed the folder recognised: first finding of
  // the review of 0.65.24).
  {
    const R = require('./lib/roster.js');
    const usual = path.resolve(projectRoot, '..', `${team.project}-team`);
    const same = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch (err) { return path.resolve(a) === path.resolve(b); } };
    R.setPreparedDir(projectRoot, { instance, role_dir: same(teamDir, usual) ? null : roleDir });
  }

  // the brief names plugin scripts through the project's launcher, which survives plugin installs; when
  // it cannot be written the brief falls back to the absolute plugin root (lib/launcher.js)
  const launcherProblem = require('./lib/launcher.js').ensureLauncher(projectRoot, pluginRoot);
  const rules = fs.readFileSync(path.join(pluginRoot, 'templates', 'team-rules.md'), 'utf8');
  const briefFile = path.join(roleDir, 'CLAUDE.local.md');
  fs.writeFileSync(briefFile, composeBrief({ team, hosts, instance, role, brief, rules, pluginRoot, projectRoot: launcherProblem ? null : projectRoot }));
  files.push(briefFile);

  // The product's own experts (Staffing's .delivery/team/experts/), as subagents in this session.
  const ex = installExperts({ projectRoot, roleDir });
  files.push(...ex.installed);
  for (const r of ex.removed) files.push(`removed (expert retired): ${r}`);
  for (const w of ex.warnings) files.push(`warning: ${w}`);

  if (beadsDirWritten) marker.beads_dir_written = beadsDirWritten;
  if (pathWritten) marker.path_written = pathWritten;
  fs.writeFileSync(markerFile, `${JSON.stringify(marker, null, 2)}\n`);
  files.push(markerFile);

  return { roleDir, files };
}

// What prepareRole would write into a role's settings.local.json now, read-only: the lane's allow rules,
// the enabled plugin, the permission mode and the env keys it sets. start.js --migrate compares a prepared
// role directory with this, so a rule a newer plugin adds is seen before anyone re-prepares. -> { allow,
// enabledPlugins, defaultMode (undefined when none is written), env }.
function wantedSettings({ projectRoot, instance, pluginRoot, roleDir }) {
  projectRoot = path.resolve(projectRoot);
  const { team } = loadManifest(projectRoot);
  const found = expandInstances(team).find((i) => i.instance === canonicalRoleId(instance));
  if (!found) throw new Error(`unknown instance "${instance}" (not in team.json)`);
  const { role } = found;
  const brief = loadRoleBrief(pluginRoot, projectRoot, role.brief);
  const { loadPolicy, laneAllowRules } = require('../hooks/scripts/lane.js');
  const groups = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'hooks', 'lane-groups.json'), 'utf8'));
  const allow = laneAllowRules(loadPolicy({ pluginRoot, projectRoot, briefRef: role.brief }), groups, pluginRoot);
  const mode = team.permission_mode || 'auto';
  return {
    allow,
    enabledPlugins: { 'delivery@ai-augmentation-systems': true },
    hooks: require('./lib/role-hook.js').entries(projectRoot),
    defaultMode: mode === 'default' || mode === 'manual' ? undefined : mode,
    env: {
      DELIVERY_ROLE: found.instance, DELIVERY_ROLE_ID: role.id, DELIVERY_HOST: role.host, DELIVERY_PROJECT_ROOT: projectRoot, DELIVERY_ROLE_DIR: roleDir,
      DELIVERY_RUNNER: role.runner || 'plain', DELIVERY_MODE: role.mode || brief.meta.mode || 'default',
      ...(brief.meta.touches_code ? { DELIVERY_LARGE_MODEL: role.large_model || 'opus' } : {}),
    },
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { out[a.slice(2).replace(/-/g, '_')] = argv[i + 1]; i++; }
  }
  return out;
}

// exported before the CLI runs: prepareRole calls ownerApproved through module.exports (a test seam)
module.exports = { wantedSettings, rolePath, reachDeny, REACH_DENY, OPERATOR_CHANNEL_TOOLS, LANE_BACKSTOP_DENY, MERGE_DENY, prepareRole, markerProblem, callerProblem, callerOf, ownerApproved, permissionLabel, DETACH_DENY, CONTAINER_DENY, CONTAINER_PROGRAMS, MARKER_DENY, PLUGIN_SCOPE_DENY, staleVersionRule, currentPluginVersion };

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.project || !args.instance) {
    console.error('usage: prepare-role.js --project <projectRoot> --instance <id> [--team-dir <dir>] [--product-repo <path>] [--user <name>]');
    process.exit(2);
  }
  let result;
  try {
    result = prepareRole({
      projectRoot: args.project,
      instance: args.instance,
      teamDir: args.team_dir,
      pluginRoot: path.join(__dirname, '..'),
      productRepo: args.product_repo,
      user: args.user,
    });
  } catch (err) {
    console.error(`prepare-role: ${String(err.message).split('\n')[0]}`);
    process.exit(1);
  }
  const { roleDir, files } = result;
  for (const f of files) if (f.startsWith('warning:') || f.startsWith('removed (expert retired):')) console.error(f);
  console.log(roleDir);
}
