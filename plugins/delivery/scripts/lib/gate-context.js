// scripts/lib/gate-context.js — the reads the gates need, shared by role-gate.js, ready.js and evidence.js:
// who is running (role, instance, actor) and, for a bead, its story, surface, evidence and manifest.
const fs = require('fs');
const path = require('path');
const { findProjectRoot, loadManifest, expandInstances } = require('./manifest.js');
const { loadSurface } = require('./surface.js');
const G = require('./gates.js');

// Bring a checkout up to date with its origin, and nothing else: a fetch and a fast-forward. Two callers: freshRoot
// (below) and the host's hourly look (scripts/upgrade-teams.js followProjects). The rules, for both:
//   - only a fast-forward. Never a stash, reset, clean, checkout, commit or force. A local change, an untracked file and
//     an ignored one are never written over: git refuses the whole update (--no-overwrite-ignore: by default git replaces
//     an ignored file without a word), and the files it names are returned;
//   - a merge, rebase, cherry-pick, revert, bisect or a held index lock means somebody is at work there: left alone;
//   - local commits the remote does not have: left alone;
//   - no hook runs (core.hooksPath, and core.fsmonitor, which names a program too), and no setting of the project turns
//     this into something else (merge.autoStash, branch.<name>.mergeOptions, submodule.recurse, an automatic gc). A
//     project's post-merge hook installs packages, imports a database or talks to a service; that is right for a person
//     who typed git pull and a surprise from a job nobody watches;
//   - nobody is asked for a password, and the network has a time limit.
// anyBranch: follow origin's copy of whatever branch is checked out (freshRoot); else only the remote's default branch,
// as the remote names it now, and only when it is the one checked out.
// -> { state, why?, files?, branch?, from?, to? }: 'updated' | 'current' | 'none' (no git checkout) | 'no-remote' |
//    'unreachable' | 'branch' | 'busy' | 'ahead' (nothing to bring in, local commits not pushed) | 'diverged' |
//    'overlap' | 'failed'
const FOLLOW_PINS = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'merge.autoStash=false', 'submodule.recurse=false', 'gc.auto=0', 'maintenance.auto=false', 'credential.interactive=false'].flatMap((c) => ['-c', c]);
const AT_WORK = { MERGE_HEAD: 'a merge', 'rebase-merge': 'a rebase', 'rebase-apply': 'a rebase', CHERRY_PICK_HEAD: 'a cherry-pick', REVERT_HEAD: 'a revert', BISECT_LOG: 'a bisect', 'index.lock': 'another git command (index.lock)' };
function followMain(dir, { env = process.env, anyBranch = false, netMs = 20e3 } = {}) {
  if (!dir || !fs.existsSync(path.join(dir, '.git'))) return { state: 'none' };
  const { spawnSync } = require('child_process');
  // a GIT_DIR of the caller would point these at another repository; the owner's transport and config settings stay
  // (the pins above win over them). English, because git's list of the files in the way is read from its message
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)$/.test(k) && k !== 'SSH_ASKPASS'));
  Object.assign(clean, { GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C' });
  const git = (args, timeout = 30e3) => {
    const r = spawnSync('git', ['-C', dir, ...FOLLOW_PINS, ...args], { encoding: 'utf8', timeout, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
    const err = String(r.stderr || '');
    const line = err.split('\n').find((l) => /^(fatal|error):/.test(l)) || err.split('\n').find((l) => l.trim()) || (r.error && r.error.message) || `git ${args[0]} exited ${r.status}`;
    // an address may carry a login: it is never repeated
    return { ok: r.status === 0, out: String(r.stdout || '').trim(), err, why: r.error && r.error.code === 'ETIMEDOUT' ? `git ${args[0]} did not finish within ${Math.round(timeout / 1000)} s` : line.trim().replace(/\/\/[^/@\s]+@/g, '//').slice(0, 200) };
  };
  const at = git(['rev-parse', '--absolute-git-dir']);
  if (!at.ok) return { state: 'failed', why: at.why };
  if (!git(['remote', 'get-url', 'origin']).ok) return { state: 'no-remote' };
  const working = () => { const f = Object.keys(AT_WORK).find((n) => fs.existsSync(path.join(at.out, n))); return f ? { state: 'busy', why: `${AT_WORK[f]} is under way there` } : null; };
  const busy = working();
  if (busy) return busy;
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD']).out;
  if (!anyBranch) {
    const h = git(['ls-remote', '--symref', 'origin', 'HEAD'], netMs);
    if (!h.ok) return { state: 'unreachable', why: h.why };
    const main = (/^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(h.out) || [])[1];
    if (!main) return { state: 'unreachable', why: 'its remote names no default branch' };
    if (branch !== main) return { state: 'branch', why: `${branch ? `the branch ${branch} is checked out there` : 'no branch is checked out there'}, not ${main}` };
  } else if (!branch) return { state: 'branch', why: 'no branch is checked out there' };
  const ref = `refs/remotes/origin/${branch}`;
  // the + is for the remote-tracking name alone, as in git's own default: the checked-out branch is never forced
  const f = git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${branch}:${ref}`], anyBranch ? netMs : netMs * 3);
  if (!f.ok) return { state: 'unreachable', why: f.why };
  const from = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  const to = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (!from.ok || !to.ok) return { state: 'failed', why: from.ok ? to.why : from.why };
  if (from.out === to.out) return { state: 'current', branch };
  if (!git(['merge-base', '--is-ancestor', from.out, to.out]).ok) {
    const n = git(['rev-list', '--count', `${to.out}..${from.out}`]).out;
    const mine = `${n || 'some'} local commit${n === '1' ? ' is' : 's are'} not on the remote`;
    return git(['merge-base', '--is-ancestor', to.out, from.out]).ok ? { state: 'ahead', branch, why: mine } : { state: 'diverged', branch, why: `${mine}, and the remote has commits it does not have` };
  }
  const late = working(); // the fetch took time
  if (late) return late;
  // a local step, and one stopped halfway would leave files half written: its limit is only for a git that hangs
  const m = git(['merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-squash', '--quiet', to.out], 5 * 60e3);
  if (m.ok) return { state: 'updated', branch, from: from.out, to: to.out };
  const files = m.err.split('\n').filter((l) => l.startsWith('\t')).map((l) => l.trim());
  if (files.length || /overwritten|local changes|not uptodate/i.test(m.err)) return { state: 'overlap', branch, files, why: `local files are in the way of the update: ${files.length ? `${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}` : m.why}` };
  return { state: 'failed', branch, why: m.why };
}

// The gates read the project repo's root checkout, but role sessions commit in their own clones and push
// to its origin, and nothing else brings that work into the root: measured 2026-10-25, ready.js read a
// master four commits behind origin and reported "no readable story file" for a story already pushed.
// So before a gate reads, the root fast-forwards to origin's copy of its branch (followMain), at most once a
// minute, and every refusal is left as it is.
// The plugin's own scripts keep tracked records in the root (the warnings ledger, waves, bd's interactions log), so a
// root is rarely clean, and refusing on any change left the gates stale: only an overlapping change refuses.
// 'updated' | 'current' | 'no-remote' | 'dirty' | 'diverged' | 'recent' | 'skipped'
function freshRoot(root, { env = process.env, everyMs = 60e3, now = Date.now() } = {}) {
  try {
    if (!root || env.DELIVERY_NO_FRESH_ROOT === '1' || !fs.existsSync(path.join(root, '.git'))) return 'skipped';
    const g = require('child_process').spawnSync('git', ['-C', root, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', timeout: 8000, env });
    const stamp = path.join((g.stdout || '').trim() || path.join(root, '.git'), 'delivery-fresh-root');
    try { if (now - fs.statSync(stamp).mtimeMs < everyMs) return 'recent'; } catch (err) { /* never freshened */ }
    try { fs.writeFileSync(stamp, `${new Date(now).toISOString()}\n`); } catch (err) { /* best effort */ }
    const { state } = followMain(root, { env, anyBranch: true, netMs: 8000 });
    return { updated: 'updated', current: 'current', ahead: 'current', 'no-remote': 'no-remote', overlap: 'dirty', diverged: 'diverged' }[state] || 'skipped';
  } catch (err) { return 'skipped'; }
}

// { root, roleId, instance, actor, team, roleDir } for this session; role fields are null outside a role session.
// Which role session runs the command is read from the processes above it (lib/session-identity.js), never from
// the command's own environment or working directory, which the caller sets: `cd <another role's folder> &&
// DELIVERY_ROLE=<its instance> node <script>` is still the caller's own session. A role session above: its role and
// its project, whatever the command, its directory or --project say. No role session above (a shell, the host job,
// a Claude Code session in no role folder): outside any role session, as before, whatever role the command's
// variables or directory name (they never grant one). Refused, with the reason (an Error whose code is
// IDENTITY_REFUSED): a session is above and its role cannot be established, or the processes cannot be read while
// the command names a role. procs (tests): the processes above; identity: one already read.
const IDENTITY_REFUSED = 'DELIVERY_IDENTITY_REFUSED';
function identityError(why) {
  const err = new Error(`which role session runs this command cannot be established, so nothing that needs a role is done: ${why}. Run it as a command of the role session itself, outside any sandbox, or from a shell outside every role folder with no DELIVERY_ROLE variable set.`);
  err.code = IDENTITY_REFUSED;
  return err;
}
function whoAmI({ cwd = process.cwd(), env = process.env, project, procs, identity } = {}) {
  const SI = require('./session-identity.js');
  const id = identity || SI.identify(procs ? { procs } : {});
  const j = SI.judge(id, cwd, env);
  if (j.refused) throw identityError(j.refused);
  if (j.role) {
    freshRoot(id.projectRoot, { env });
    return { root: id.projectRoot, team: id.team, roleId: id.roleId, instance: id.instance, actor: SI.sessionActor(id), roleDir: id.roleDir };
  }
  return outsideWho({ cwd, env, project });
}
// whoAmI outside any role session: the project named, else the one the directory is in. For a caller that makes
// its own refusal from the identity (watchdog.js) where whoAmI refuses.
function outsideWho({ cwd = process.cwd(), env = process.env, project } = {}) {
  const root = project ? path.resolve(project) : findProjectRoot(cwd);
  if (root) freshRoot(root, { env });
  let team = null;
  if (root) { try { team = loadManifest(root).team; } catch (err) { team = null; } }
  return { root, team, roleId: null, instance: null, actor: env.BEADS_ACTOR || null, roleDir: null };
}

function readStory(root, bead) {
  const file = bead && bead.metadata && bead.metadata.story_file;
  if (!root || !file || path.basename(String(file)) !== String(file)) return null;
  try { return G.parseStory(fs.readFileSync(path.join(root, '.delivery', 'stories', file), 'utf8')); } catch (err) { return null; }
}

// Everything a gate reads about one bead. Missing pieces stay null; nothing throws on a bad read.
function gateInputs(root, bead, { bd, team } = {}) {
  const story = readStory(root, bead);
  let parent = null;
  if (bead.parent && bd) { try { parent = bd.show(bead.parent); } catch (err) { parent = null; } }
  // a bead with no story file (a bug, a fix) and no roadmap_ref names its initiative in metadata, or
  // takes its parent's initiative and surface, else it has no declared surface and its check could never
  // be planned
  const bm = bead.metadata || {};
  const fileless = !bm.story_file;
  const namedOf = (b) => { const v = String((b && b.metadata && b.metadata.initiative) || ''); return /^[a-z0-9][a-z0-9-]*$/.test(v) ? v : null; };
  const named = namedOf(bead);
  const inherited = fileless && !G.initiativeOf(bead) && !named ? G.initiativeOf(parent) || namedOf(parent) : null;
  const initiative = G.initiativeOf(bead) || (fileless ? named || inherited : null);
  const s = initiative ? loadSurface(root, initiative) : { surfaces: [], missing: true, problems: [], warnings: [] };
  const { id: surfaceId, surface } = G.storySurface(story || { meta: inherited && !bm.surface ? { surface: (parent.metadata || {}).surface } : {} }, bead, s.surfaces);
  let instances = [];
  try { instances = team ? expandInstances(team) : []; } catch (err) { instances = []; }
  const ev = G.readEvidenceChecked(root, bead.id);
  // no surface declared for this story (no surface.json, no initiative, several and none named):
  // evidence counts without the surface check, with a warning (R-09 is warn-level)
  const noSurface = !s.surfaces.length || !surfaceId;
  // the planned reality-check script (reality-check.js scriptRel), null when there is none
  let checkScript = null;
  try { checkScript = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'reality-checks', `${bead.id}.json`), 'utf8')); } catch (err) { checkScript = null; }
  // what a reality check and its evidence rows are planned against: the story, or for a bead that names
  // no story file, the criteria it states itself (G.storyFromBead); the ready gate keeps `story`
  const checkStory = story || (fileless ? G.storyFromBead(bead) : null);
  return { checkScript, story, checkStory, initiative, surfaces: s.surfaces, surfaceMissing: s.missing || s.problems.length > 0, surfaceId, surface, noSurface,
    rows: ev.rows, evidenceProblem: G.headProblem(ev, bead), instances, parent, parentStory: parent ? readStory(root, parent) : null };
}

// Gate records are written only from a role session, and the role comes from its marker (an
// environment variable alone is not enough). Fails closed: no valid marker, no write.
const EVIDENCE_WRITERS = ['delivery-lead', 'reality-checker'];
function writerProblem(who, allowed = ['delivery-lead']) {
  if (!who.roleId) return 'this writes a gate record and needs the Delivery Manager\'s role session; none is active here.';
  if (!allowed.includes(who.roleId)) return `this is the Delivery Manager's to do (this session is ${who.roleId}); message the Delivery Manager.`;
  return null;
}

// The owner's record: it verifies, and every captured input it rests on is the owner's own words
// (source human). A peer agent's message is captured as an input too and verifies as one, but it is
// never the owner. { ok, why, head, text, goal } where head is the record (or the input) itself.
function ownerRecord(root, id, verifyRecord) {
  let v;
  try { v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, id); } catch (err) { v = null; }
  if (!v || !v.ok) return { ok: false, why: `${id} does not verify (${v ? v.error || v.code : 'no result'})` };
  const chain = Array.isArray(v.chain) ? v.chain : [];
  const inputs = chain.filter((h) => h && h.kind === 'input');
  const notOwner = inputs.find((h) => h.source !== 'human');
  if (!inputs.length) return { ok: false, why: `${id} rests on no captured input from the owner` };
  if (notOwner) return { ok: false, why: `${id} rests on a ${notOwner.source || 'unknown'} message, not the owner's words` };
  const head = chain[0] || {};
  const labels = (head.scope && head.scope.labels) || [];
  // only the owner's own words: the verified quote and the captured input, never the statement or the
  // scope the recording agent wrote (PR 54 re-review I-a)
  // quote alone is the span the store checked against the input for a negation around it; text adds the
  // whole captured inputs, which may say anything else (PR 184 re-review: "never let builders run X")
  return { ok: true, head, inputs, quote: String(head.quote || ''), text: [head.quote, ...inputs.map((h) => h.text)].filter(Boolean).join(' '), goal: labels.some((l) => /^goal:/.test(String(l))) };
}

// recordOk(id) for the gates: a cut, waiver or reason must cite the owner's record, still verifying.
function recordChecker(root, verifyRecord) {
  const seen = new Map();
  return (id) => {
    if (!id) return false;
    if (!seen.has(id)) seen.set(id, ownerRecord(root, id, verifyRecord).ok);
    return seen.get(id);
  };
}

const maxUnverified = (team) => { const v = team && team.budget ? team.budget.max_unverified : undefined; return Number.isInteger(v) && v >= 0 ? v : G.DEFAULT_MAX_UNVERIFIED; };

// The role marker in or above cwd, found by walking up from cwd only (never the environment's role directory,
// which a session sets), valid or not: { marker } | { unreadable } | null when there is none. A marker is valid
// only while DELIVERY_ROLE names its instance (hooks/scripts/role-context.js), so a command can unmake that;
// a caller that decides who may act reads the marker this way, and the environment only where there is none.
function markerAt(cwd) {
  for (let d = path.resolve(cwd); ;) {
    const f = path.join(d, '.delivery-role.json');
    if (fs.existsSync(f)) {
      try { const m = JSON.parse(fs.readFileSync(f, 'utf8')); return m && typeof m === 'object' ? { marker: m, file: f } : { unreadable: f }; } catch (err) { return { unreadable: f }; }
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// The marker of the role session that runs now. With DELIVERY_ROLE or DELIVERY_ROLE_DIR set (a role session)
// the role is the marker in DELIVERY_ROLE_DIR (else the one found from cwd); a marker found from cwd that is
// another directory than DELIVERY_ROLE_DIR, or another instance than DELIVERY_ROLE, is not this session's:
// { disagrees: text } and nothing it names may be acted on. With neither set, the marker found from cwd.
// -> { marker, file } | { unreadable } | { disagrees, marker } | null
function sessionMarker(cwd, env = process.env) {
  const near = markerAt(cwd);
  const role = env.DELIVERY_ROLE || null;
  const envDir = env.DELIVERY_ROLE_DIR && path.isAbsolute(env.DELIVERY_ROLE_DIR) ? env.DELIVERY_ROLE_DIR : null;
  if (!role && !envDir) return near;
  if (near && near.unreadable) return near;
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  let own = near;
  if (envDir) {
    const file = path.join(envDir, '.delivery-role.json');
    try { own = { marker: JSON.parse(fs.readFileSync(file, 'utf8')), file }; } catch (err) { return { unreadable: file }; }
    if (!own.marker || typeof own.marker !== 'object') return { unreadable: file };
    if (near && real(path.dirname(near.file)) !== real(envDir)) return { disagrees: `the working directory is the role directory ${path.dirname(near.file)}, not this session's own (${envDir})`, marker: near.marker };
  }
  if (!own) return null;
  if (role && own.marker.instance !== role) return { disagrees: `the role marker names ${own.marker.instance}, this session is ${role}`, marker: own.marker };
  return own;
}

module.exports = { sessionMarker, markerAt, followMain, freshRoot, whoAmI, outsideWho, identityError, IDENTITY_REFUSED, readStory, gateInputs, maxUnverified, writerProblem, recordChecker, ownerRecord, EVIDENCE_WRITERS };
