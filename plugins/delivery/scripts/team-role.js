#!/usr/bin/env node
// team-role.js — the roster's one structured write: the roles and instances in team.json, and the hosts
// in hosts.json.
//   node team-role.js add <role-id> [--host <name>] [--model opus|sonnet|haiku] [--brief <b>] [--project <root>] [--dry-run]
//   node team-role.js add <role-id> --instance <id> [--model <m>]     one more instance of a role on the team
//   node team-role.js add builder --count <n>                          how many builders run
//   node team-role.js change <instance> [--model <m>] [--host <h>] [--brief <b>] [--retired true|false]
//   node team-role.js remove <instance>                                retire it (it stays in team.json)
//   node team-role.js host add <name> --kind pc|ssh|cloud --bd native|wrapper|remote --headless true|false --desktop-apps true|false
//   node team-role.js host change <name> [--kind ..] [--bd ..] [--headless ..] [--desktop-apps ..]
//   node team-role.js host remove <name>
//   node team-role.js set-cap builders <n> --record <dec-id> [--project <root>] [--dry-run]
//   node team-role.js set-named-tests --command <c> --files <pattern> [--files <p>] [--project <root>] [--dry-run]
//     how review-run.js runs named test files: both values, each pattern checked against the product
//   node team-role.js set-deploy '<words>' [--services a,b] --like '<a real deploy command>' [--project <root>] [--dry-run]
//   node team-role.js set-deploy merge|none
//     the words that make a command a deploy (lib/deploy-command.js), checked against that real command
//   node team-role.js set-tested-docs '<pattern>' --like <a document of the product> [--project <root>] [--dry-run]
//   node team-role.js set-tested-docs none
//     the documents the product's tests read, so that a change to one is pushed only after a test run (check.js)
//   node team-role.js set-test-command ['<command>'] [--timeout-minutes <n>] [--project <root>] [--dry-run]
//     how the product's whole suite runs, for builders (check.js) and reviewers (review-run.js), and its time limit
//
// team.json is a work recipe: it is changed through a command that validates it, never by a free-form
// edit (owner decision dec-chief-of-staff-000177), a rule every role keeps itself: nothing
// refuses a role session a hand edit of team.json or hosts.json. Each verb checks what it is given before
// it writes (an unknown host or brief file, a taken id, a missing model, the builders cap), and a refusal
// exits 1 with one line that starts with the offending field; the file is not touched. The whole manifest
// is then checked with validateManifest, and the one changed file is committed alone. The read, check and
// write run under a lock, so two changes at once both land, one after the other.
//
// Instances are never deleted: their names key claims, branches, role directories and operator records,
// and a record whose instance left team.json stops verifying (lib/operator-records.js). `remove` sets
// "retired": true, `change <instance> --retired false` brings it back, and an id a retired instance holds
// is not given out again. A role entry the command changes is written with an `instances` list of
// objects ({ "id", "retired"?, "model"? }, lib/manifest.js expandInstances) keeping the names a `count`
// gave it, and no `count`. Host and brief belong to the role entry, so they change for all its instances.
// A host is the exception to "never deleted": no record names one, so `host remove` deletes it, but not
// while any role entry (a retired one included) still names it.
//
// The builders are one entry with the list of its instances (lib/manifest.js instanceNames). `add builder
// --count <n>` sets how many run without renaming a live instance: the existing names stay, new ones take
// the next free builder-<k>, and a lower count retires the newest. It refuses a count above budget.builders_cap,
// naming the cap. No verb retires a builder that holds a live claim or an open pull request (busyProblem). The cap is the
// owner's to raise: `set-cap builders <n>` takes a decision record and writes the cap only when that
// record verifies as the owner's own decision (lib/gate-context.js ownerRecord), not taken back or replaced.
// A raise further takes the owner's Yes in a question box to the question that names <n> builders.
//
// Where it writes: in a role session (a directory holding .delivery-role.json), the role's own clone
// (<role dir>/project), never the shared checkout the marker and DELIVERY_PROJECT_ROOT name: every role
// writes its clone and the shared checkout is brought up to origin by the gates (lib/lane.js pathAllowed,
// roles/delivery-lead.md). The commit is then published like any plan change: push it to a branch
// (`git -C project push origin HEAD:staffing/add-<role>`) and the Delivery Manager merges it into the
// default branch, where git reconciles it with any other roster change. Outside a role session (the
// operator's own checkout) it writes the project found from the working directory, or --project.
const fs = require('fs');
const { inTurn } = require('./lib/index-turn.js');
const path = require('path');
const { execFileSync } = require('child_process');
const { findProjectRoot, validateManifest, canonicalRoleId, instanceNames, expandInstances, roleRetired, briefExists, knownBriefs, defaultModelFor, TEAM_REL, HOSTS_REL, MODELS } = require('./lib/manifest.js');
const { withLock } = require('./lib/lock.js');

const PLUGIN_ROOT = path.join(__dirname, '..');
const USAGE = 'usage: team-role.js add <role-id> [--host <name>] [--model opus|sonnet|haiku] [--brief <b>] [--instance <id>] [--count <n>] [--project <root>] [--dry-run]\n'
  + '       team-role.js change <instance> [--model <m>] [--host <h>] [--brief <b>] [--retired true|false] [--project <root>] [--dry-run]\n'
  + '       team-role.js remove <instance> [--project <root>] [--dry-run]\n'
  + '       team-role.js host add|change|remove <name> [--kind pc|ssh|cloud] [--bd native|wrapper|remote] [--headless true|false] [--desktop-apps true|false] [--project <root>] [--dry-run]\n'
  + '       team-role.js set-cap builders <n> --record <dec-id> [--project <root>] [--dry-run]\n'
  + '       team-role.js set-named-tests --command <command> --files <pattern> [--files <pattern>] [--project <root>] [--dry-run]\n'
  + "       team-role.js set-deploy '<words>' [--services a,b] --like '<a real deploy command>' | merge | none [--project <root>] [--dry-run]\n"
  + "       team-role.js set-tested-docs '<pattern>' --like <a document of the product> | none [--project <root>] [--dry-run]\n"
  + "       team-role.js set-test-command ['<command>'] [--timeout-minutes <n>] [--project <root>] [--dry-run]";

function shippedRole(id) {
  const file = path.join(PLUGIN_ROOT, 'roles', `${id}.md`);
  if (!/^[a-z][a-z-]*$/.test(id) || !fs.existsSync(file)) return null;
  const m = /^default_model:\s*(\S+)/m.exec(fs.readFileSync(file, 'utf8'));
  return { id, model: m ? m[1] : 'sonnet' };
}

// The role directory holding `dir`: the nearest ancestor with a role marker, or null.
function roleDirOf(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.delivery-role.json'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// Where the roster change is written: a role's own clone, else the project found from `cwd`.
function writeRoot(cwd, { project } = {}) {
  if (project) return { root: path.resolve(project), clone: false };
  const rd = roleDirOf(cwd);
  if (rd) return { root: path.join(rd, 'project'), clone: true };
  return { root: findProjectRoot(cwd), clone: false };
}

// The role a role directory's marker names; null outside one.
function markerRole(cwd) {
  const rd = roleDirOf(cwd);
  try { return rd ? JSON.parse(fs.readFileSync(path.join(rd, '.delivery-role.json'), 'utf8')).role : null; } catch (e) { return null; }
}

// The role session that runs this command, read from the processes above it, else the role folder it is started in:
// { dir, role, instance }, or null
function seatOf(cwd) {
  try { const id = require('./lib/session-identity.js').identify(); if (id.kind === 'role') return { dir: id.roleDir, role: id.roleId, instance: id.instance }; } catch (e) { /* the folder says it */ }
  const dir = roleDirOf(cwd);
  if (!dir) return null;
  try { const m = JSON.parse(fs.readFileSync(path.join(dir, '.delivery-role.json'), 'utf8')); return { dir, role: m.role, instance: m.instance }; } catch (e) { return { dir }; }
}

// The shared project a role session belongs to, from its marker; null outside one.
function markerProject(cwd) {
  const rd = roleDirOf(cwd);
  if (!rd) return null;
  try { return JSON.parse(fs.readFileSync(path.join(rd, '.delivery-role.json'), 'utf8')).project_root || null; } catch (e) { return null; }
}

function readTeam(projectRoot) {
  const team = JSON.parse(fs.readFileSync(path.join(projectRoot, TEAM_REL), 'utf8'));
  let hosts = null;
  try { hosts = JSON.parse(fs.readFileSync(path.join(projectRoot, HOSTS_REL), 'utf8')); } catch (e) { hosts = null; }
  return { team, hosts, roles: Array.isArray(team.roles) ? team.roles : [] };
}

// The instances as team-status.js lists them: instance, role, host, model, and retired or active.
function instancesTable(team) {
  const rows = expandInstances(team).map(({ instance, role }) => `| ${instance} | ${role.id} | ${role.host} | ${role.model} | ${role.retired ? 'retired' : 'active'} |`);
  return ['| Instance | Role | Host | Model | State |', '|---|---|---|---|---|', ...rows].join('\n');
}

// Validate the changed manifest, then write and commit the one file changed (team.json, or hosts.json for
// a host verb) alone: every verb ends here. `line` holds one line per change.
const PAST = { add: 'added', set: 'set', change: 'changed', retire: 'retired', remove: 'removed', bring: 'brought' };
function writeManifest(projectRoot, { team, hosts, rel = TEAM_REL }, { line, subject, body, branch, dryRun, clone, next, direct }) {
  const file = path.basename(rel);
  const problems = validateManifest(JSON.parse(JSON.stringify(team)), hosts);
  if (problems.length) return { code: 1, out: `team-role: the change would make ${file} invalid:\n  ${problems.join('\n  ')}` };
  if (dryRun) return { code: 0, out: line.split('\n').map((l) => `team-role: would ${l}`).join('\n') };
  const done = line.split('\n').map((l) => `team-role: ${l.replace(/^(\w+)/, (v) => PAST[v] || v)}`).join('\n');
  const was = fs.readFileSync(path.join(projectRoot, rel));
  fs.writeFileSync(path.join(projectRoot, rel), `${JSON.stringify(rel === TEAM_REL ? team : hosts, null, 2)}\n`);
  const failed = inTurn(projectRoot, () => {
    try {
      execFileSync('git', ['-C', projectRoot, 'add', '--', rel], { stdio: 'pipe' });
      execFileSync('git', ['-C', projectRoot, 'commit', '-q', '-m', `${subject} (team-role.js)`, ...(body ? ['-m', body] : []), '--', rel], { stdio: 'pipe' });
    } catch (err) {
      fs.writeFileSync(path.join(projectRoot, rel), was);
      try { execFileSync('git', ['-C', projectRoot, 'reset', '-q', '--', rel], { stdio: 'pipe' }); } catch (e) { /* the file itself is as it was */ }
      return { code: 1, out: `team-role: nothing was changed, since the commit failed: ${String(err.stderr || err.message).trim().slice(0, 300)}` };
    }
    return null;
  });
  if (failed) return failed;
  // a retired role has no folder to prepare: a session of it still open is ended by whoever may, and the upgrade then
  // takes the plugin out of the folder it had
  const then = next || (/^retire /m.test(line) ? 'its folder and records stay: once no session of it is open, upgrade-teams.js removes the plugin from that folder' : clone ? 'start.js prepares the role once it is there' : 'prepare its directory with start.js');
  const listing = next ? '' : rel === TEAM_REL ? `\n${instancesTable(team)}` : `\nhosts: ${Object.keys(hosts.hosts).join(', ')}`;
  // the Delivery Manager is who merges, so it pushes the default branch itself, as it does the plan documents it lands
  if (clone && direct) return { code: 0, out: `${done}; committed in your clone. Publish it: git -C ${projectRoot} push origin HEAD:${defaultBranch(projectRoot)} (bring the clone up to date first if the push is refused); ${then}.` };
  if (clone) return { code: 0, out: `${done}; committed in your clone. Publish it: git -C ${projectRoot} push origin HEAD:staffing/${branch}, then message the Delivery Manager to merge it into the default branch; ${then}.${listing}` };
  return { code: 0, out: `${done}; committed. ${then[0].toUpperCase()}${then.slice(1)}.${listing}` };
}
// the branch the clone's origin names as its own, else main
function defaultBranch(root) {
  try { return execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'origin/HEAD'], { encoding: 'utf8', stdio: 'pipe' }).trim().replace(/^origin\//, '') || 'main'; } catch (err) { return 'main'; }
}
const writeTeam = (projectRoot, next, hosts, o) => writeManifest(projectRoot, { team: next, hosts }, o);

// The read, check and write of one change, under a lock beside team.json: a second change waits for the
// first, then reads what it wrote.
function locked(projectRoot, fn) {
  try {
    return withLock(path.join(projectRoot, path.dirname(TEAM_REL), '.team-role.lock'), fn, { strict: true, waitMs: 30000, staleMs: 60000 });
  } catch (err) { return { code: 1, out: `team-role: ${err.message}` }; }
}

// A refusal: one line that starts with the field it is about.
const refuse = (field, why) => ({ code: 1, out: `team-role: ${field}: ${why}` });
const hostNames = (hosts) => Object.keys((hosts && hosts.hosts) || {});
function hostProblem(hosts, host) {
  if (host === undefined || hostNames(hosts).includes(host)) return null;
  return refuse('host', `unknown host "${host}"; valid hosts: ${hostNames(hosts).join(', ') || 'none (team-role.js host add <name> ...)'}`);
}
function briefProblem(projectRoot, brief) {
  if (brief === undefined || briefExists(brief, projectRoot)) return null;
  return refuse('brief', `unknown brief "${brief}" (no brief file for it); valid briefs: ${knownBriefs(projectRoot).join(', ')}`);
}
function modelProblem(model) {
  if (model === undefined) return null;
  if (model === null || model === '') return refuse('model', `missing: --model needs one of ${[...MODELS].join(', ')}`);
  return MODELS.has(model) ? null : refuse('model', `--model must be one of ${[...MODELS].join(', ')}, not "${model}"`);
}
// Every id the team uses, role ids and instance ids, retired ones included.
function idsInUse(roles) {
  const out = new Set();
  for (const r of roles) if (r && r.id) { out.add(r.id); for (const n of instanceNames(r)) out.add(n); }
  return out;
}
const isRetiredId = (team, id) => expandInstances(team).some((i) => i.instance === id && i.role.retired);
const takenWhy = (team, id) => `${id} is already on the team${isRetiredId(team, id) ? ` (retired; bring it back: team-role.js change ${id} --retired false)` : ''}`;
// A role entry's instances as objects ({ id, retired?, model? }), keeping the names a count gave it.
function entriesOf(role) {
  const objs = new Map((Array.isArray(role.instances) ? role.instances : []).filter((x) => x && typeof x === 'object').map((x) => [x.id, x]));
  return instanceNames(role).map((id) => ({ ...(objs.get(id) || {}), id }));
}
// The role entry with these instances and no count; a lone plain instance named after the role is the
// plain entry again.
function withEntries(role, entries) {
  const { count, instances, ...rest } = role;
  if (entries.length === 1 && entries[0].id === role.id && Object.keys(entries[0]).length === 1) return rest;
  return { ...rest, instances: entries };
}

const capOf = (team) => (team.budget && team.budget.builders_cap !== undefined ? team.budget.builders_cap : undefined);
const countArg = (count) => (Number.isInteger(Number(count)) && Number(count) >= 1 && /^\d+$/.test(String(count)) ? Number(count) : null);
function capProblem(team, n) {
  const cap = capOf(team);
  if (cap === undefined || n <= cap) return null;
  return refuse('builders_cap', `${n} builders is above builders_cap ${cap}; the owner raises it: team-role.js set-cap builders ${n} --record <dec-id>; ${raiseNeeds(n)}`);
}

function addRole(projectRoot, rawId, { host, model, count, brief, instance, dryRun, clone = false, recordRoot } = {}) {
  // delivery-manager is typed for delivery-lead wherever a role id is typed (lib/manifest.js)
  const id = canonicalRoleId(rawId);
  const { team, hosts, roles } = readTeam(projectRoot);
  const bad = modelProblem(model) || hostProblem(hosts, host) || briefProblem(projectRoot, brief);
  if (bad) return bad;
  if (instance !== undefined) return addInstance(projectRoot, id, instance, { team, hosts, roles, model, dryRun, clone });
  const role = brief ? { id, model: defaultModelFor({ brief }, projectRoot) } : shippedRole(id);
  if (!role) {
    const known = fs.readdirSync(path.join(PLUGIN_ROOT, 'roles')).map((f) => f.replace(/\.md$/, '')).join(', ');
    return { code: 1, out: `team-role: ${id} is not a role this plugin ships (${known}); a role with a project brief: team-role.js add ${id} --brief project/<name>` };
  }
  if (count !== undefined) return setBuilderCount(projectRoot, id, count, { team, hosts, roles, host, model, role, dryRun, clone, recordRoot });
  if (idsInUse(roles).has(id)) return refuse('id', `${takenWhy(team, id)}${id === 'builder' ? '; more builders: team-role.js add builder --instance builder-<n>, or --count <n>' : ''}`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return refuse('id', `"${id}" must match ^[a-z0-9][a-z0-9-]*$`);
  if (!(model || role.model)) return refuse('model', `missing: ${brief} declares no default_model; pass --model ${[...MODELS].join('|')}`);
  const counts = {};
  // a retired role does not run, so its host does not vote (validateManifest counts active hosts alike)
  for (const r of roles) if (r && r.host && !roleRetired(r)) counts[r.host] = (counts[r.host] || 0) + 1;
  const chosenHost = host || Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  if (!chosenHost) return { code: 1, out: 'team-role: no host to place the role on; pass --host <name>' };
  const entry = { id, brief: brief || `delivery/${id}`, host: chosenHost, model: model || role.model };
  return writeTeam(projectRoot, { ...team, roles: [...roles, entry] }, hosts,
    { line: `add ${id} on ${entry.host} (${entry.model})`, subject: `team: add the ${id} role`, branch: `add-${id}`, dryRun, clone });
}

// add <role> --instance <id>: one more instance of a role already on the team; the ones it has keep their
// names. An id the team already uses, a retired instance's included, is refused.
function addInstance(projectRoot, id, inst, { team, hosts, roles, model, dryRun, clone }) {
  const at = roles.findIndex((r) => r && r.id === id);
  if (at < 0) return refuse('id', `${id} is not on the team; add the role first: team-role.js add ${id}`);
  if (idsInUse(roles).has(inst)) return refuse('id', takenWhy(team, inst));
  if (!new RegExp(`^${id}(?:-[1-9][0-9]*)?$`).test(String(inst))) return refuse('id', `"${inst}" is not an instance name for ${id}: use ${id}-<n>`);
  const entries = [...entriesOf(roles[at]), { id: inst, ...(model ? { model } : {}) }];
  const cap = id === 'builder' ? capProblem(team, entries.filter((e) => !e.retired).length) : null;
  if (cap) return cap;
  const next = { ...team, roles: roles.map((r, i) => (i === at ? withEntries(r, entries) : r)) };
  return writeTeam(projectRoot, next, hosts, { line: `add ${inst} to ${id}${model ? ` (${model})` : ''}`, subject: `team: add ${inst}`, branch: `add-${inst}`, dryRun, clone });
}

// change <instance>: its model, and whether it is retired, on the instance itself; host and brief on its
// role entry, so for every instance of it.
function changeInstance(projectRoot, inst, { model, host, brief, retired, dryRun, clone = false, recordRoot } = {}) {
  const { team, hosts, roles } = readTeam(projectRoot);
  const bad = modelProblem(model) || hostProblem(hosts, host) || briefProblem(projectRoot, brief);
  if (bad) return bad;
  if (retired !== undefined && !['true', 'false'].includes(String(retired))) return refuse('retired', `--retired must be true or false, not "${retired}"`);
  const at = roles.findIndex((r) => r && instanceNames(r).includes(inst));
  if (at < 0) return refuse('id', `no instance ${inst} on the team (${expandInstances(team).map((i) => i.instance).join(', ')})`);
  if ([model, host, brief, retired].every((v) => v === undefined)) return { code: 2, out: USAGE };
  const role = roles[at];
  const now = expandInstances({ roles: [role] }).find((i) => i.instance === inst).role;
  const want = retired === undefined ? undefined : String(retired) === 'true';
  const busy = want && role.id === 'builder' && !isRetiredId(team, inst) ? busyProblem(recordRoot || projectRoot, team, [inst]) : null;
  if (busy) return busy;
  const plain = !Array.isArray(role.instances) && instanceNames(role).length === 1;
  const all = plain ? '' : ` (every instance of ${role.id})`;
  const lines = [];
  let entry = { ...role };
  if (host !== undefined && host !== role.host) { entry.host = host; lines.push(`change ${inst} host ${role.host} -> ${host}${all}`); }
  if (brief !== undefined && brief !== role.brief) { entry.brief = brief; lines.push(`change ${inst} brief ${role.brief} -> ${brief}${all}`); }
  // the instance's own fields: on the entry itself when it is the role's only, plain instance
  const own = (x, was) => {
    if (model !== undefined && model !== now.model) { x.model = model; lines.push(`change ${inst} model ${now.model} -> ${model}`); }
    if (want !== undefined && want !== Boolean(was)) {
      if (want) x.retired = true; else delete x.retired;
      lines.push(want ? `retire ${inst} (it stays in team.json so its records verify; bring it back: team-role.js change ${inst} --retired false)` : `bring ${inst} back`);
    }
    return x;
  };
  if (plain) entry = own(entry, role.retired);
  else {
    const entries = entriesOf(role).map((e) => (e.id === inst ? own({ ...e }, e.retired) : e));
    const cap = role.id === 'builder' && want === false ? capProblem(team, entries.filter((e) => !e.retired).length) : null;
    if (cap) return cap;
    entry = withEntries(entry, entries);
  }
  // a Chief of Staff brought back answers for its project itself: with served_by left, another project's would too
  if (want === false && entry.served_by) { lines.push(`${inst} is no longer served by ${entry.served_by}`); entry = { ...entry }; delete entry.served_by; }
  if (!lines.length) return { code: 1, out: `team-role: ${inst} already is as asked; nothing to change` };
  const next = { ...team, roles: roles.map((r, i) => (i === at ? entry : r)) };
  return writeTeam(projectRoot, next, hosts, { line: lines.join('\n'), subject: `team: change ${inst}`, branch: `change-${inst}`, dryRun, clone });
}

// remove <instance>: retire it; nothing is deleted.
function removeInstance(projectRoot, inst, { dryRun, clone = false, recordRoot } = {}) {
  if (isRetiredId(readTeam(projectRoot).team, inst)) return { code: 1, out: `team-role: ${inst} is already retired; it stays in team.json so its records verify` };
  return changeInstance(projectRoot, inst, { retired: 'true', dryRun, clone, recordRoot });
}

// hosts.json: the fields every host has, and the values each takes
const HOST_FIELDS = { kind: ['pc', 'ssh', 'cloud'], bd: ['native', 'wrapper', 'remote'], headless: ['true', 'false'], desktop_apps: ['true', 'false'] };
const flagOf = (k) => `--${k.replace(/_/g, '-')}`;
const typed = (k, v) => (k === 'headless' || k === 'desktop_apps' ? String(v) === 'true' : String(v));
function hostVerb(projectRoot, verb, name, fields = {}, { dryRun, clone = false } = {}) {
  const { team, hosts: read } = readTeam(projectRoot);
  const hosts = read && read.hosts && typeof read.hosts === 'object' ? read : { hosts: {} };
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name || ''))) return refuse('host', `"${name}" is not a host name (letters, digits, dot, dash, underscore)`);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && !HOST_FIELDS[k].includes(String(v))) return refuse(k, `${v === '' ? 'missing: ' : ''}${flagOf(k)} must be one of ${HOST_FIELDS[k].join(', ')}${v === '' ? '' : `, not "${v}"`}`);
  }
  const exists = Object.prototype.hasOwnProperty.call(hosts.hosts, name);
  let next;
  let line;
  if (verb === 'add') {
    if (exists) return refuse('host', `${name} is already in hosts.json; change it: team-role.js host change ${name} ...`);
    const missing = Object.keys(HOST_FIELDS).filter((k) => fields[k] === undefined);
    if (missing.length) return refuse(missing[0], `missing: host add needs ${missing.map((k) => `${flagOf(k)} ${HOST_FIELDS[k].join('|')}`).join(', ')}`);
    next = { ...hosts, hosts: { ...hosts.hosts, [name]: Object.fromEntries(Object.keys(HOST_FIELDS).map((k) => [k, typed(k, fields[k])])) } };
    line = `add host ${name} (${Object.keys(HOST_FIELDS).map((k) => `${k} ${fields[k]}`).join(', ')})`;
  } else if (!exists) {
    return refuse('host', `unknown host "${name}"; valid hosts: ${hostNames(hosts).join(', ') || 'none'}`);
  } else if (verb === 'change') {
    const given = Object.keys(HOST_FIELDS).filter((k) => fields[k] !== undefined && typed(k, fields[k]) !== hosts.hosts[name][k]);
    if (!given.length) return { code: 1, out: `team-role: host ${name} already is as asked; nothing to change` };
    next = { ...hosts, hosts: { ...hosts.hosts, [name]: { ...hosts.hosts[name], ...Object.fromEntries(given.map((k) => [k, typed(k, fields[k])])) } } };
    line = given.map((k) => `change host ${name} ${k} ${hosts.hosts[name][k]} -> ${fields[k]}`).join('\n');
  } else {
    // a role entry naming it, a retired one included, would make team.json invalid at the next load
    const users = (Array.isArray(team.roles) ? team.roles : []).filter((r) => r && r.host === name).map((r) => `${r.id}${roleRetired(r) ? ' (retired)' : ''}`);
    if (users.length) return refuse('host', `${name} is still named by role ${users.join(', ')}; move them first: team-role.js change <instance> --host <other>`);
    const { [name]: gone, ...rest } = hosts.hosts;
    next = { ...hosts, hosts: rest };
    line = `remove host ${name}`;
  }
  return writeManifest(projectRoot, { team, hosts: next, rel: HOSTS_REL }, { line, subject: `team: ${verb} host ${name}`, branch: `host-${verb}-${name}`, dryRun, clone });
}

// Why the builders in `names` may not be retired (by a lower count, remove or change --retired true), or null. A builder's claims and pull requests are keyed by its name and only
// it can go on with them, so one that has a claim still live (lib/claim-gate.js liveClaim) or an open pull request from
// its team/<instance> branch stays; a dead claim is left to be reassigned. What cannot be read may hold either, so it
// refuses too. A team that names no product repository has no pull requests to read.
const PR_LIMIT = 200; // team-revive.js openPrs asks for no more: a list this long may be cut short
function busyProblem(root, team, names) {
  const no = (why) => ({ code: 1, out: `team-role: nothing was changed: ${why}` });
  const unread = (why) => no(`whether ${names.join(', ')} still holds work was not read (${why.split('\n')[0].slice(0, 200)}). Run it again once that answers.`);
  let beads;
  try { beads = require('./lib/bd.js').makeBd({ cwd: root }).list({ all: true }); } catch (err) { return unread(err.message); }
  let prs = [];
  if (require('./lib/gh-pr.js').productRepoOf(team)) {
    prs = require('./team-revive.js').openPrs(team, process.env);
    if (!Array.isArray(prs)) return unread(prs.unreadable);
    if (prs.length >= PR_LIMIT) return unread(`GitHub listed ${prs.length} open pull requests, its limit, so more may be open`);
  }
  const { liveClaim } = require('./lib/claim-gate.js');
  const held = [];
  for (const name of names) {
    // only this builder's own beads are asked about, since each question reads the sessions
    const has = beads.filter((b) => String(b.assignee || '').split('/').pop() === name && liveClaim(b, { root, team })).map((b) => `${b.id} in progress`);
    has.push(...prs.filter((p) => p.headRefName === `team/${name}`).map((p) => `pull request ${p.number} open`));
    if (has.length) held.push(`${name} has ${has.join(', ')}`);
  }
  return held.length ? no(`${held.join('; ')}. That work is keyed by the builder's name, so before it is retired the work has to be finished, or released or reassigned by the Delivery Manager.`) : null;
}

// add builder --count <n>: how many builders run, within budget.builders_cap
function setBuilderCount(projectRoot, id, rawCount, { team, hosts, roles, host, model, role, dryRun, clone, recordRoot }) {
  if (id !== 'builder') return { code: 1, out: `team-role: --count is for the builders only (team-role.js add builder --count <n>), not ${id}` };
  const n = countArg(rawCount);
  if (n === null) return { code: 1, out: `team-role: --count must be a whole number from 1, not ${rawCount}` };
  const capped = capProblem(team, n);
  if (capped) return capped;
  const at = roles.findIndex((r) => r && r.id === id && !r.retired);
  let next;
  const retiredNow = [];
  if (at >= 0) {
    // grow or shrink without renaming: every instance that exists keeps its name (its claims, pull
    // requests, team/<instance> branch and role directory are keyed by it); new ones take the next free
    // <id>-<k> from 2, never a retired instance's; a shrink retires the newest live ones and says which,
    // and they stay in team.json so their records keep verifying (8l1.2.2, 8l1.2.3)
    const entries = entriesOf(roles[at]);
    const live = entries.filter((e) => !e.retired);
    if (live.length === n) return { code: 1, out: `team-role: the team already has ${n} builder${n === 1 ? '' : 's'} (${live.map((e) => e.id).join(', ')})` };
    const busy = live.length > n ? busyProblem(recordRoot || projectRoot, team, live.slice(n).map((e) => e.id)) : null;
    if (busy) return busy;
    for (const e of live.slice(n)) { e.retired = true; retiredNow.push(e.id); }
    for (let k = 2, need = n - live.length; need > 0; k++) if (!entries.some((e) => e.id === `${id}-${k}`)) { entries.push({ id: `${id}-${k}` }); need--; }
    const entry = withEntries(roles[at], entries);
    if (host) entry.host = host;
    if (model) entry.model = model;
    next = { ...team, roles: roles.map((r, i) => (i === at ? entry : r)) };
  } else {
    const counts = {};
    for (const r of roles) if (r && r.host && !roleRetired(r)) counts[r.host] = (counts[r.host] || 0) + 1;
    const chosenHost = host || Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    if (!chosenHost) return { code: 1, out: 'team-role: no host to place the role on; pass --host <name>' };
    next = { ...team, roles: [...roles, { id, brief: `delivery/${id}`, host: chosenHost, model: model || role.model, count: n }] };
  }
  const kept = at >= 0 ? ` (instances: ${expandInstances({ roles: [next.roles[at]] }).filter((i) => !i.role.retired).map((i) => i.instance).join(', ')}${retiredNow.length ? `; retired ${retiredNow.join(', ')}: reassign its claims` : ''})` : '';
  return writeTeam(projectRoot, next, hosts, { line: `set builder count to ${n}${kept}`, subject: `team: ${n} builders`, branch: `builders-${n}`, dryRun, clone });
}


// Why `record` cannot raise the cap, or null: it must verify, stand, and be the owner's own decision.
// `lowered` is when the cap was last lowered (budget.builders_cap_lowered): a Yes said before then is spent.
function capRecordProblem(root, record, verifyRecord, n, raises, lowered, heard = () => {}) {
  if (!/^dec-/.test(String(record || ''))) return 'the cap changes only on an owner decision record: --record <dec-id>';
  const verify = verifyRecord || require('./lib/operator-records.js').verifyRecord;
  let v = null; // what this project's own store says
  const owner = require('./lib/gate-context.js').ownerRecord(root, record, (at, id) => { const r = verify(at, id); if (at === root) v = r; return r; }, { about: { project: true } });
  if (!owner.home) {
    if (!v || !v.ok) return `${record} does not verify (${v ? v.code || v.error : 'no result'})`;
  }
  if (!owner.ok) return owner.why;
  if (owner.head.kind !== 'decision') return `${record} is not an owner decision`;
  // The authority is the owner's input (ownerRecord), never what the recording agent wrote: not the statement,
  // and not the scope. A scope label `budget:builders_cap=<n>` only narrows the record to that number. A raise
  // takes the owner's Yes in a question box to capQuestion(n) and nothing else: typed words are never read for
  // one, since a refusal or a remark can name a number too. A lowering adds nothing, so their words about the
  // builders are enough.
  heard(Math.max(0, ...owner.inputs.map((i) => Date.parse(i.ts) || 0)));
  const labels = (owner.head.scope && owner.head.scope.labels) || [];
  const numbers = labels.filter((l) => /^budget:builders_cap=/.test(l)).map((l) => l.slice(l.indexOf('=') + 1));
  if (numbers.length && !numbers.includes(String(n))) return `${record} is scoped to ${numbers.join(', ')} builders, not ${n}`;
  const yes = saidYes(owner, owner.home || root, n);
  const spent = raises && yes && lowered && !(Date.parse(yes.ts) > Date.parse(lowered));
  if (spent) return `${record} does not raise the cap to ${n}: the cap was lowered since that Yes, so put the question to them again (\`${askCommand(n)}\`)`;
  if (yes) return null;
  if (raises) return `${record} does not raise the cap to ${n}: only the owner's Yes in a question box to the logged question "${capQuestion(n)}" does (\`${askCommand(n)}\`, then record the Yes with --answers)`;
  return /\bbuilders?\b/i.test(owner.quote) ? null : `${record} is not about the builders (the owner's quoted words do not name builders)`;
}

const capQuestion = (n) => `Do you want the team to run up to ${n} builders?`;
const askCommand = (n) => `operator.js ask --text "${capQuestion(n)}" --asker chief-of-staff --options "Yes|No" --approves Yes`;
// what every message that sends someone to set-cap for a raise has to say
const raiseNeeds = (n) => `a raise needs the owner's Yes in a question box to the logged question "${capQuestion(n)}"`;

// The record's input that is the owner's Yes, tapped in a question box, to capQuestion(n) and nothing else, or undefined
function saidYes(owner, store, n) {
  const text = capQuestion(n);
  return owner.inputs.find((input) => {
    if (!input.asked) return false;
    const C = require('./lib/confirmation.js');
    const c = C.check(store, input);
    if (c.verdict !== 'verified' || !(c.major > 0) || c.question !== text) return false;
    const a = C.fieldsOf(input.asked);
    return a.multiSelect === false && String(a.choices) === 'Yes,No' && a.answer === 'Yes' && input.text === 'Yes';
  });
}

// recordRoot: where the operator records live. In a role session that is the shared project the role
// marker names, not the role's clone: the clone holds team.json but not the operator store.
function setCap(projectRoot, what, rawN, { record, verifyRecord, recordRoot, dryRun, clone = false } = {}) {
  if (what !== 'builders') return { code: 1, out: `team-role: set-cap takes builders, not ${what}` };
  const n = countArg(rawN);
  if (n === null) return { code: 1, out: `team-role: the cap must be a whole number from 1, not ${rawN}` };
  const { team, hosts } = readTeam(projectRoot);
  const raises = n > (capOf(team) ?? Infinity);
  let said = null; // when the owner gave the words the record rests on
  const why = capRecordProblem(recordRoot || projectRoot, record, verifyRecord, n, raises, (team.budget || {}).builders_cap_lowered, (at) => { said = at; });
  if (why) return { code: 1, out: `team-role: builders_cap stays as it is: ${why}` };
  if (capOf(team) === n) return { code: 1, out: `team-role: builders_cap is already ${n}` };
  const budget = { ...(team.budget || {}), builders_cap: n };
  // a lowering spends every Yes said before it, also one said after the words it rests on, so an older record lowers
  // as finally as a new one. `said` counts too, where the host that heard the owner runs ahead of this one
  if (!raises) budget.builders_cap_lowered = new Date(Math.max(Date.now(), said || 0, Date.parse(budget.builders_cap_lowered) || 0)).toISOString();
  return writeTeam(projectRoot, { ...team, budget }, hosts,
    { line: `set builders_cap to ${n} under ${record}`, subject: `team: builders_cap ${n} under ${record}`, branch: `builders-cap-${n}`, dryRun, clone });
}

// The files of the product's default branch, or { problem }. Cloned without a checkout into a temporary
// folder, removed again: nothing of the product runs.
function productFiles(url) {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'team-role-product-'));
  const env = { ...require('./review-run.js').cleanEnv(process.env), GIT_TERMINAL_PROMPT: '0' };
  const git = (args) => execFileSync('git', ['-c', 'safe.bareRepository=explicit', ...args], { env, encoding: 'utf8', stdio: 'pipe', timeout: 600e3, maxBuffer: 256 * 1024 * 1024 });
  try {
    const dir = path.join(tmp, 'product');
    git(['clone', '--quiet', '--no-checkout', '--depth', '1', '--', url, dir]);
    return { files: git([`--git-dir=${path.join(dir, '.git')}`, 'ls-tree', '-r', '-z', '--name-only', 'HEAD']).split('\0').filter(Boolean) };
  } catch (err) {
    return { problem: String(err.stderr || err.message).trim().split('\n').slice(-1)[0].slice(0, 300) };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// set-named-tests: how review-run.js runs named test files. Both values or neither is written.
// The product is read before the lock, which another change would take for abandoned after a long clone, and
// team.json is read again under it, so a change made meanwhile is kept.
function setNamedTests(projectRoot, command, patterns, { roleDir, dryRun, clone = false, listFiles = productFiles } = {}) {
  const c = String(command || '').trim();
  if (!c || /[\r\n\0]/.test(c) || /^<.*>$/.test(c)) return refuse('command', 'give --command, the one line that runs the named test files; their names are added at its end');
  if (!patterns.length || patterns.some((p) => !p)) return refuse('files', 'give --files, a pattern of the product\'s test files, for example "tests/**/*_test.py"');
  const urlOf = (team) => require('./review-run.js').productUrl(team, roleDir || projectRoot);
  const url = urlOf(readTeam(projectRoot).team);
  if (!url) return refuse('files', 'the product repository is not known, so the patterns cannot be checked: set "product_url" in team.json (start.js --product-repo)');
  const product = listFiles(url);
  if (product.problem) return refuse('files', `the product could not be read to check the patterns (${product.problem})`);
  const { isTestFile } = require('./lib/test-command.js');
  const none = patterns.filter((p) => !product.files.some((f) => isTestFile(f, [p])));
  if (none.length) return refuse('files', `no file of the product matches ${none.map((p) => JSON.stringify(p)).join(', ')} (patterns are from the repository's root; "**/" is any folders)`);
  return locked(projectRoot, () => {
    const { team, hosts } = readTeam(projectRoot);
    if (urlOf(team) !== url) return refuse('files', 'the product repository in team.json changed while it was being checked; run the command again');
    if (team.test_files_command === c && JSON.stringify(team.test_files) === JSON.stringify(patterns)) return { code: 1, out: 'team-role: the named tests already are as asked; nothing to change' };
    return writeTeam(projectRoot, { ...team, test_files_command: c, test_files: patterns }, hosts,
      { line: `set named test files to run by ${JSON.stringify(c)} for ${patterns.join(', ')}`, subject: 'team: how named test files run', branch: 'named-tests', dryRun, clone, next: 'a review reads it once it is in the shared project' });
  });
}

// set-test-command: the command, its time limit, or both. What it was is written in the commit, with who changed it, since
// a review and a push stand on it; the next review says so too (review-run.js).
const COMMAND_MAX = 500;
const MINUTES_MAX = 1440; // a day
function setTestCommand(projectRoot, command, { minutes, by, roleDir, dryRun, clone = false, direct = false, listFiles = productFiles } = {}) {
  const c = command === undefined ? undefined : String(command).trim();
  if (c !== undefined && (!c || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(c) || /^<.*>$/.test(c))) return refuse('command', 'give the one line, without control or hidden characters, that runs the whole suite from the repository\'s root on a fresh clone, install step included, such as "npm ci && npm test"');
  if (c !== undefined && c.length > COMMAND_MAX) return refuse('command', `it has ${c.length} characters, at most ${COMMAND_MAX} characters are taken: put the steps in a script of the product and name that`);
  if (minutes !== undefined && !(/^\d+$/.test(minutes) && Number(minutes) >= 1 && Number(minutes) <= MINUTES_MAX)) return refuse('timeout-minutes', `"${minutes}" is not a whole number of minutes from 1 to ${MINUTES_MAX}`);
  const urlOf = (team) => require('./review-run.js').productUrl(team, roleDir || projectRoot);
  const { scriptsIn, isTestFile, takesNames, cannotFail, NAMED_HOW } = require('./lib/test-command.js');
  if (c !== undefined && cannotFail(c)) return refuse('command', 'it ends well whatever its tests do, so every run would pass. Give one that ends with an error when a test fails, such as "npm ci && npm test"');
  const scripts = c === undefined ? [] : scriptsIn(c);
  const url = scripts.length ? urlOf(readTeam(projectRoot).team) : null;
  let files = [];
  if (scripts.length) {
    if (!url) return refuse('command', 'the product repository is not known, so the script it names cannot be checked: set "product_url" in team.json (start.js --product-repo)');
    const product = listFiles(url);
    if (product.problem) return refuse('command', `the product could not be read to check the script it names (${product.problem})`);
    files = product.files;
    const gone = scripts.find((p) => !files.some((f) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`) || isTestFile(f, [p])));
    if (gone) return refuse('command', `${gone} is not in the product's main branch`);
  }
  return locked(projectRoot, () => {
    const { team, hosts } = readTeam(projectRoot);
    if (scripts.length && urlOf(team) !== url) return refuse('command', 'the product repository in team.json changed while it was being checked; run the command again');
    const next = { ...team, ...(c === undefined ? {} : { test_command: c }), ...(minutes === undefined ? {} : { test_timeout_minutes: Number(minutes) }) };
    const line = [next.test_command === team.test_command ? null : `set the test command from ${JSON.stringify(team.test_command || 'none set')} to ${JSON.stringify(c)}`,
      next.test_timeout_minutes === team.test_timeout_minutes ? null : `set the time limit of a test run from ${team.test_timeout_minutes || '60 (the default)'} to ${next.test_timeout_minutes} minutes`].filter(Boolean).join('\n');
    if (!line) return { code: 1, out: 'team-role: the test command and its time limit already are as asked; nothing to change' };
    const r = writeTeam(projectRoot, next, hosts,
      { line, subject: 'team: the test command', body: `${line}\nBy ${by || 'a session outside every role'}`, branch: 'test-command', dryRun, clone, direct, next: 'builders and reviewers run it once it is in the shared project' });
    // a reviewer who breaks a line runs the test files it touches alone
    if (r.code === 0 && !dryRun && c !== undefined && !takesNames(next, files)) r.out += `\nteam-role: a reviewer cannot run single test files yet, since this command does not say how. Set that too:\n  ${NAMED_HOW}`;
    return r;
  });
}

// set-deploy: the words are added to the list, or replace the entry with the same words; merge and none replace it.
function setDeploy(projectRoot, words, { services, like, dryRun, clone = false, direct = false } = {}) {
  const w = String(words || '').trim();
  const D = require('./lib/deploy-command.js');
  const whole = w === 'merge' || w === 'none';
  const list = String(services || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!w || /[\r\n\0]/.test(w)) return refuse('words', "give the words that make a command a deploy, on one line, such as 'docker compose up'; or merge, or none");
  const entry = { words: w.split(/\s+/).join(' '), ...(list.length ? { services: list } : {}) };
  if (!whole) {
    // one word is a whole script (./deploy.sh); a program's name alone would hold everything it does
    if (!/\s/.test(w) && !/\/|\.(?:sh|js|py|ps1)$/.test(w)) return refuse('words', `"${w}" is a bare program name; add the words that make it a deploy`);
    if (!like || !D.deploysIn(like, [entry]).length) return refuse('like', D.unmatched(entry, like));
  }
  const { team, hosts } = readTeam(projectRoot);
  const next = whole ? w : [...(Array.isArray(team.deploy_command) ? team.deploy_command.filter((e) => e.words !== entry.words) : []), entry];
  if (JSON.stringify(team.deploy_command) === JSON.stringify(next)) return { code: 1, out: 'team-role: the deploy command already is as asked; nothing to change' };
  return writeTeam(projectRoot, { ...team, deploy_command: next }, hosts,
    { line: `set deploy command to ${JSON.stringify(next)}`, subject: 'team: the deploy command', branch: 'deploy-command', dryRun, clone, direct, next: 'it is checked once it is in the shared project' });
}

// set-tested-docs: the pattern is added to the list; none empties it.
function setTestedDocs(projectRoot, pattern, { like, dryRun, clone = false, direct = false } = {}) {
  const p = String(pattern || '').trim();
  const { DOC, isTestFile } = require('./lib/test-command.js');
  if (!p || /[\r\n\0]/.test(p)) return refuse('pattern', 'give a pattern of the documents the product\'s tests read, from the repository\'s root, such as "prompts/**"; or none');
  if (p !== 'none') {
    if (!like) return refuse('like', 'give --like, a document of the product the pattern is meant for');
    if (!DOC.test(like)) return refuse('like', `${like} is not a document (.md, .markdown, .rst, .adoc); every other file is tested before a push as it is`);
    if (!isTestFile(like, [p])) return refuse('like', `"${p}" does not match ${like} ("**/" is any folders)`);
  }
  const { team, hosts } = readTeam(projectRoot);
  const now = Array.isArray(team.tested_docs) ? team.tested_docs : null;
  const next = p === 'none' ? [] : [...new Set([...(now || []), p])];
  if (JSON.stringify(now) === JSON.stringify(next)) return { code: 1, out: 'team-role: the tested documents already are as asked; nothing to change' };
  return writeTeam(projectRoot, { ...team, tested_docs: next }, hosts,
    { line: `set the documents that tests read to ${JSON.stringify(next)}`, subject: 'team: the documents that tests read', branch: 'tested-docs', dryRun, clone, direct, next: 'the push gate reads it once it is in the shared project' });
}

// every write runs under the lock (two changes at once leave valid JSON holding both)
const lockedFn = (fn) => (projectRoot, ...args) => locked(projectRoot, () => fn(projectRoot, ...args));
module.exports = {
  addRole: lockedFn(addRole), setCap: lockedFn(setCap), setNamedTests, setDeploy: lockedFn(setDeploy), setTestedDocs: lockedFn(setTestedDocs), setTestCommand, changeInstance: lockedFn(changeInstance), removeInstance: lockedFn(removeInstance), hostVerb: lockedFn(hostVerb),
  shippedRole, writeRoot, roleDirOf, HOST_FIELDS, raiseNeeds,
};

// set-named-tests and set-test-command take these flags and nothing else, each with its value; only --files more than once
function namedArgsOk(args, flags = ['--command', '--files', '--project']) {
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--dry-run') continue;
    if (!flags.includes(flag) || (flag !== '--files' && seen.has(flag))) return false;
    seen.add(flag);
    if (args[i + 1] === undefined || args[++i].startsWith('--')) return false;
  }
  return true;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  // a flag's value: undefined when the flag is absent, '' when it is given without one
  const opt = (k) => { const i = argv.indexOf(`--${k}`); if (i < 0) return undefined; const v = argv[i + 1]; return v === undefined || v.startsWith('--') ? '' : v; };
  const [verb, a1, a2] = argv;
  const word = (x) => Boolean(x) && !x.startsWith('-');
  const testArgs = argv.slice(a1 !== undefined && !a1.startsWith('--') ? 2 : 1); // after the command, if one is given
  const usable = (['add', 'change', 'remove'].includes(verb) && word(a1))
    || (verb === 'host' && ['add', 'change', 'remove'].includes(a1) && word(a2))
    || (verb === 'set-cap' && word(a1) && a2 !== undefined && !a2.startsWith('-'))
    || verb === 'set-named-tests'
    || (verb === 'set-test-command' && (testArgs.length < argv.length - 1 || opt('timeout-minutes') !== undefined) && namedArgsOk(testArgs, ['--timeout-minutes', '--project']))
    || (['set-deploy', 'set-tested-docs'].includes(verb) && word(a1));
  const every = (k) => argv.flatMap((v, i) => (v === `--${k}` ? [argv[i + 1]] : []));
  if (!usable || (verb === 'set-named-tests' && !namedArgsOk(argv.slice(1)))) { process.stderr.write(`${USAGE}\n`); process.exit(2); }
  // the test command stands under every review, so only the Delivery Manager's session may write it to a project it names;
  // any other role's goes through its clone
  const seat = verb === 'set-test-command' ? seatOf(process.cwd()) : null;
  const own = seat && seat.role !== 'delivery-lead';
  const { root, clone } = own ? { root: path.join(seat.dir, 'project'), clone: true } : writeRoot(process.cwd(), { project: opt('project') });
  if (!root || !fs.existsSync(path.join(root, TEAM_REL))) { process.stderr.write(`team-role: no team.json found${clone ? ` in your clone (${root}); prepare-role makes it` : '; pass --project <root>'}\n`); process.exit(1); }
  const dryRun = argv.includes('--dry-run');
  const E = module.exports;
  const common = { dryRun, clone };
  // where the claims are: a role's clone has no tracker of its own
  const recordRoot = clone ? markerProject(process.cwd()) : root;
  const r = verb === 'add' ? E.addRole(root, a1, { host: opt('host'), model: opt('model'), brief: opt('brief'), instance: opt('instance'), count: opt('count'), recordRoot, ...common })
    : verb === 'change' ? E.changeInstance(root, a1, { host: opt('host'), model: opt('model'), brief: opt('brief'), retired: opt('retired'), recordRoot, ...common })
      : verb === 'remove' ? E.removeInstance(root, a1, { recordRoot, ...common })
        : verb === 'host' ? E.hostVerb(root, a1, a2, Object.fromEntries(Object.keys(HOST_FIELDS).map((k) => [k, opt(k.replace(/_/g, '-'))])), common)
          : verb === 'set-named-tests' ? E.setNamedTests(root, opt('command'), every('files'), { roleDir: roleDirOf(process.cwd()), ...common })
          : verb === 'set-test-command' ? E.setTestCommand(root, testArgs.length < argv.length - 1 ? a1 : undefined, { minutes: opt('timeout-minutes'), by: seat && seat.instance, roleDir: seat && seat.dir, direct: Boolean(seat && !own), ...common })
          : verb === 'set-deploy' ? E.setDeploy(root, a1, { services: opt('services'), like: opt('like'), direct: markerRole(process.cwd()) === 'delivery-lead', ...common })
          : verb === 'set-tested-docs' ? E.setTestedDocs(root, a1, { like: opt('like'), direct: markerRole(process.cwd()) === 'delivery-lead', ...common })
          : E.setCap(root, a1, a2, { record: opt('record'), recordRoot, ...common });
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exit(r.code);
}
