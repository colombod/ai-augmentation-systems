#!/usr/bin/env node
// scripts/reality-check.js — reality checks (R-33): an agent verifies a deployed story on the real
// customer surface by script, never the owner. One script per story, from its criteria and probes;
// the Reality Checker runs it with browser control or computer use and records one row per criterion.
//   reality-check.js plan <bead> [--attempts <n>] [--minutes <n>] [--owner-record dec-...]   Delivery
//       Manager: write .delivery/reality-checks/<bead>.json (templates/reality-check.json is the format);
//       once the story is deployed, also create its reality-check child bead for the Reality Checker. A bead
//       with no story file has the criteria it states pinned (metadata.criteria_hash); after its deploy they
//       change only under the owner's record (--owner-record), which voids the evidence recorded before it
//   reality-check.js refine <bead> [--criterion <n> (--step <k> | --add-step) | --setup <k>]
//       [--action ..] [--expect ..] [--command ..] [--match .. [--literal|--regex] [--sample ..]] [--as-role|--no-as-role] [--planned-as checkout|installed|both|neither] [--dry-run|--no-dry-run '<why>'] [--capture a,b] [--pass-rule ..] [--account <name>] [--read-on-screen ..]
//       [--precondition <o-id>]   Delivery Manager: edit the shared script (the only way to change it). A match
//       is literal text unless --regex makes it a pattern; one holding regex characters needs --literal or
//       --regex; --sample is output it must be found in (lib/match-mode.js)
//   reality-check.js refine <bead> --from <file>   the same, step commands from a JSON file of
//       {"<criterion>": {command, match, [match_mode: literal|regex], [sample], [step], [as_role]}}, checked whole before anything is written
//   reality-check.js show <bead>                                       the script, read only
//   reality-check.js run-record <bead> --criterion <n> --result pass|fail --artifact <path>
//       --observed-version <what the surface showed> [--host h] [--app a] [--mode m] [--install-artifact x]
//       a row through evidence.js, refused when the version on screen is not the deployed one, the
//       capture is missing or outside .delivery/evidence/artifacts/<bead>/, or the run cap is spent.
//       A counting fail raises the andon (goal.js pause path): its area stops until an A3 closes (a3.js).
// Exit codes: 0 done; 1 refused; 2 usage.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const G = require('./lib/gates.js');
const W = require('./lib/warnings.js');
const MM = require('./lib/match-mode.js');
const { tupleOf, TUPLE } = require('./lib/surface.js');
const { whoAmI, gateInputs, writerProblem, ownerRecord, recordChecker, citedFrom, whose, EVIDENCE_WRITERS } = require('./lib/gate-context.js');

const USAGE = 'usage: reality-check.js plan <bead> [--attempts <n>] [--minutes <n>] [--owner-record dec-...] | refine <bead> --from <file> [--unchecked <why>] | refine <bead> [--criterion <n> (--step <k>|--add-step) | --setup <k>] [--unchecked <why>] [--action ..] [--expect ..] [--command ..] [--match .. [--literal|--regex] [--sample ..]] [--as-role|--no-as-role] [--planned-as checkout|installed|both|neither] [--dry-run|--no-dry-run <why>] [--capture a,b] [--pass-rule ..] [--account <name>] [--read-on-screen ..] [--precondition <o-id>] | show <bead> | run-record <bead> --criterion <n> --result pass|fail --artifact <path> --observed-version <v> [--host h] [--app a] [--mode m] [--install-artifact x]\n  a --match is literal text by default (found with String.includes); one holding a regex character needs --literal (as written) or --regex (a pattern); --sample <output> refuses a match not found in it';
const VALUE = ['--criterion', '--result', '--artifact', '--observed-version', '--attempts', '--minutes', '--project', '--host', '--app', '--mode', '--install-artifact',
  '--step', '--setup', '--action', '--expect', '--command', '--match', '--sample', '--capture', '--pass-rule', '--account', '--read-on-screen', '--precondition', '--from', '--owner-record', '--unchecked', '--no-dry-run', '--planned-as'];
// what a step's check is about, as the Delivery Manager declares it: a command's text does not tell which copy runs
const PLANNED_AS = ['checkout', 'installed', 'both', 'neither'];
// a new command is declared afresh
const declareAfresh = (step, command) => { if (step.command !== command) delete step.planned_as; };
// a test account is named, never given: anything that looks like a password or token is refused
const SECRETISH = /pass(?:word|wd)?|secret|token|api[_-]?key|[:=]\S|\b[A-Za-z0-9+/_-]{24,}\b/i;
const DEFAULT_CAP = { attempts: 2, minutes: 30 };
const LABEL = 'reality-check';
const SIGNIN = "A sign-in, consent or payment wall stops the run: message the Chief of Staff with the one exact step for the owner queue (kind signin, consent or payment), and resume when it is done. Never type a password and never use the owner's own account.";

function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--add-step') out.add_step = true;
    else if (a === '--regex') out.regex = true;
    else if (a === '--literal') out.literal = true;
    else if (a === '--as-role') out.as_role = true;
    else if (a === '--no-as-role') out.as_role = false;
    else if (a === '--dry-run') out.dry_run = true;
    else if (VALUE.includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2).replace(/-/g, '_')] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

// The one command a step may run as the Reality Checker (refine --as-role): this plugin's own operator.js
// sync, after an optional cd into the checker's role directory, with flags only. A step that keeps the
// checker's identity runs outside its lane hook, so any other writer there (run-record, evidence.js add,
// review.js, a bd write, or any file merely named operator.js) would write the done gate in the checker's
// name. An allowlist, not a denylist: a shell can spell a refused command too many ways. Paths are compared
// after resolving links, never by basename: a basename check let `node /any/dir/operator.js sync` and
// `cd /anywhere && node ./operator.js sync` through.
// The project's launcher form (lib/launcher.js) is accepted too, so a step survives plugin installs: only
// this project's launcher, only when it is byte-identical to the one the plugin writes (an edited one
// could run anything), and only when it runs this very plugin's operator.js.
const AS_ROLE_FORM = "[cd <the Reality Checker's role directory> &&] node <project>/.delivery/bin/delivery.js operator.js sync [--format-check] [--all] [--json] (or node <absolute path of this plugin's scripts>/operator.js sync ...)";
const SYNC_FLAGS = new Set(['--format-check', '--all', '--json']);
const OPERATOR_JS = path.join(__dirname, 'operator.js');
const AND = Symbol('&&');
// words of a plain command: single-quoted, double-quoted without expansion, bare, and `&&`, separated by
// spaces only; null for anything else (a pipe, `;`, a redirect, a substitution, a variable, words run
// together). To sh a newline separates commands, not words, so asRoleProblem refuses every control
// character first, and only the space separates words here.
function shellWords(text) {
  const out = [];
  const re = / *(?:(&&)|'([^']*)'|"([^"$`\\!]*)"|([A-Za-z0-9_@%+=:,./~-]+))(?= |&&|$)/y;
  let i = 0;
  while (i < text.length) {
    if (!text.slice(i).trim()) break;
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) return null;
    out.push(m[1] ? AND : (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]));
    i = re.lastIndex;
  }
  return out;
}
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return null; } };
// roleDir is the Reality Checker's role directory. verify-run, the one place the command executes, passes
// it, and a cd anywhere else is refused there. refine runs as the Delivery Manager, who does not know that
// directory, so it passes none and only an absolute cd target is required at that point.
// projectRoot names the project whose launcher may be used; pluginRoot and configDir default to this
// plugin and the environment's Claude configuration (tests pass others).
function asRoleProblem(command, { roleDir, projectRoot, pluginRoot = path.join(__dirname, '..'), configDir } = {}) {
  const no = (why) => `--as-role is only for the form ${AS_ROLE_FORM}: any other command run as the Reality Checker could write rows, reviews or beads in its name (${why}). Make the step a plain command (--no-as-role)`;
  const text = String(command || '');
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return no('it holds a newline or another control character');
  const w = shellWords(text);
  if (!w || !w.length) return no('it is not one plain command');
  let i = 0;
  if (w[0] === 'cd') {
    if (typeof w[1] !== 'string' || w[2] !== AND) return no('a cd must be followed by &&');
    if (!path.isAbsolute(w[1])) return no('the cd target must be an absolute path');
    if (roleDir !== undefined && (!roleDir || !real(w[1]) || real(w[1]) !== real(roleDir))) return no(`the cd target ${w[1]} is not the Reality Checker's role directory`);
    i = 3;
  }
  let [bin, script, sub, ...flags] = w.slice(i);
  if (bin !== 'node' && bin !== process.execPath) return no('the program must be node');
  if (typeof script !== 'string' || !path.isAbsolute(script)) return no('operator.js must be named by its absolute path');
  const L = require('./lib/launcher.js');
  if (projectRoot && real(script) && real(script) === real(L.launcherPath(projectRoot))) {
    if (sub !== 'operator.js') return no('the launcher may run only operator.js');
    const root = L.resolveLauncher(projectRoot, pluginRoot, configDir);
    if (!root) return no(`${script} is not the launcher the plugin writes (edited, or written for another configuration)`);
    if (real(path.join(root, 'scripts', 'operator.js')) !== real(OPERATOR_JS)) return no(`${script} runs the plugin at ${root}, not this plugin's operator.js, ${OPERATOR_JS}`);
    [sub, ...flags] = flags;
  } else if (!real(script) || real(script) !== real(OPERATOR_JS)) return no(`${script} is not this plugin's operator.js, ${OPERATOR_JS}`);
  if (sub !== 'sync') return no('the only subcommand allowed is sync');
  if (!flags.every((f) => typeof f === 'string' && SYNC_FLAGS.has(f))) return no(`sync takes only ${[...SYNC_FLAGS].join(', ')}`);
  return null;
}

const scriptRel = (bead) =>`.delivery/reality-checks/${bead}.json`;
const artifactsRel = (bead) => `.delivery/evidence/artifacts/${bead}/`;
const refuse = (text) => ({ code: 1, out: `reality-check.js: ${text}` });
function readScript(root, bead) { try { return JSON.parse(fs.readFileSync(path.join(root, scriptRel(bead)), 'utf8')); } catch (err) { return null; } }

const covered = G.checkCovered;
const expectOf = (c) => (c.probe ? c.probe.text.replace(/;\s*(?:where|by):[^;]*/gi, '').trim() : c.text);

// A step group per covered criterion. A group the Delivery Manager already refined is kept as long as
// its criterion's wording is unchanged (matched by the criterion's hash).
function buildScript({ bead, story, surface, old, cap, at, by }) {
  const m = bead.metadata || {};
  const kept = new Map(((old && old.criteria) || []).map((g) => [g.criterion_hash, g]));
  const where = `${surface.app} (${surface.mode}) on ${surface.host}`;
  const version = m.deployed_version || m.deployed_sha || 'the deployed sha (not deployed yet)';
  return {
    id: `rc-${bead.id}`,
    kind: 'reality-check',
    story: bead.id,
    story_file: m.story_file || null,
    surface: { id: surface.id, ...tupleOf(surface) },
    account: { name: surface.test_account || (old && old.account && old.account.name) || null, signin: SIGNIN },
    artifact: { deployed_sha: m.deployed_sha || null, version: m.deployed_version || null, read_on_screen: surface.version_on_screen || (old && old.artifact && old.artifact.read_on_screen) || 'where the surface shows the installed version or build' },
    cap: { ...DEFAULT_CAP, ...((old && old.cap) || {}), ...cap },
    preconditions: (old && old.preconditions) || [],
    setup: [
      { action: `Open ${where} with ${surface.install_artifact} installed, using the test account`, expect: `the screen shows ${surface.app} in ${surface.mode}; any other app or mode stops the run`, capture: ['screenshot'] },
      { action: `Read the version ${surface.version_on_screen ? `(${surface.version_on_screen})` : 'the surface shows'}`, expect: `${version}; any other stops the run`, capture: ['screenshot', 'page-text'] },
    ],
    criteria: covered(story, surface).map((c) => {
      const hash = G.criterionHash(c);
      const k = kept.get(hash);
      if (k) return { ...k, criterion: c.n };
      return {
        criterion: c.n,
        criterion_hash: hash,
        text: c.text,
        steps: [{ n: 1, action: `On ${where}, as the persona: ${c.text}`, expect: expectOf(c), capture: ['screenshot', 'page-text', 'log'] }],
        pass_rule: `pass only when every step shows its expected observation on ${surface.id} at the version read in setup; anything else is a fail, recorded with its capture`,
      };
    }),
    always_capture: ['the version as the surface shows it', 'a screenshot or page text per step', "the server log lines for the run window, with the caller's client and surface"],
    planned_by: by,
    planned_at: at,
  };
}

// The steps of a script whose command still names one installed version of the plugin (a script refined
// before refine made commands version-free, or edited by hand).
function versionedSteps(script) {
  const { VERSIONED } = require('./lib/launcher.js');
  const out = [];
  (script.setup || []).forEach((st, i) => { if (typeof st.command === 'string' && VERSIONED.test(st.command)) out.push(`setup step ${i + 1}`); });
  for (const g of script.criteria || []) for (const st of g.steps || []) if (typeof st.command === 'string' && VERSIONED.test(st.command)) out.push(`criterion ${g.criterion} step ${st.n}`);
  return out;
}

function plan(who, store, id, a, at, verifyRecord) {
  const wp = writerProblem(who);
  if (wp) return refuse(wp);
  const found = require('./lib/bd.js').lookupBead(store, id);
  if (!found.bead) return refuse(require('./lib/bd.js').lookupProblem(id, found));
  const bead = found.bead;
  const inp = gateInputs(who.root, bead, { bd: store, team: who.team });
  if (!inp.checkStory) return refuse(`${id} has no readable story file (metadata story_file under .delivery/stories/) and states no criteria of its own (a "Done when:" paragraph in its description, or metadata.criteria)`);
  if (!inp.surface) return refuse(`${id} names no declared customer surface (surface.json), so there is nothing to set up: declare it first (R-09)${inp.story ? '' : `; a bead with no story file takes its parent's initiative, or names one: metadata initiative=<slug> and surface=<id>`}`);
  const groups = covered(inp.checkStory, inp.surface);
  if (!groups.length) return refuse(`${id} has no criterion whose probe says by: reality-check, and ${inp.surface.id} is scriptable: its probes run as tests`);
  const cap = {};
  for (const k of ['attempts', 'minutes']) {
    if (a[k] === undefined) continue;
    const n = Number(a[k]);
    if (!Number.isInteger(n) || n < 1) return { code: 2, out: `reality-check.js: --${k} must be a whole number of at least 1` };
    cap[k] = n;
  }
  // criteria the bead states itself are pinned by the first plan, and by every plan before the deploy (the
  // deploy pins them too). After the deploy a plan never re-pins: one that would drop a criterion pinned,
  // planned in the script or named by an evidence row is refused, and the script keeps its groups. A
  // deliberate change goes through the owner's record, which re-pins and voids the evidence before it.
  const bm = bead.metadata || {};
  let under = null;
  if (a.owner_record !== undefined && !inp.checkStory.fromBead) return refuse(`${id}'s criteria come from its story file: re-record them with ready.js ${id} --record --owner-record ${a.owner_record}`);
  // a pinned bead that now names a story file plans from that story only once it was made ready under the
  // owner's record after the pin
  if (!inp.checkStory.fromBead) {
    const drift = G.beadCriteriaDrift(inp.checkStory, bead, inp.checkScript, inp.rows, recordChecker(who.root, verifyRecord, bead));
    if (drift) return refuse(`${drift.detail} (D1), so nothing is written.\nRestore its criteria, or make the story ready under the owner's record: ready.js ${id} --record --owner-record <dec-...>`);
  }
  if (inp.checkStory.fromBead) {
    const hash = G.storyHash(inp.checkStory);
    const recordOk = recordChecker(who.root, verifyRecord, bead);
    const pin = { criteria_hash: hash, ...(bm.criteria_hash === hash && bm.criteria_pinned_at ? {} : { criteria_pinned_at: at }) };
    if (a.owner_record !== undefined) {
      // the owner's record: a peer agent's message is never one (as ready.js re-records changed criteria)
      const v = ownerRecord(who.root, a.owner_record, verifyRecord, { about: { items: [bead.id] }, citing: bead });
      if (!v.ok) return refuse(`${id}'s criteria are not re-pinned: ${v.why}`);
      store.update(id, { metadata: { ...bm, criteria_hash: hash, criteria_record: a.owner_record, criteria_restamped_at: at, ...(v.from ? citedFrom(bead, a.owner_record, v) : {}) } });
      under = `${a.owner_record}${whose(v)}`;
      // new criteria need new evidence: an earlier verification no longer stands
      if ((bead.labels || []).includes(G.STATE.verified)) store.update(id, { removeLabels: [G.STATE.verified] });
    } else if (bm.deployed_sha) {
      const drift = G.beadCriteriaDrift(inp.checkStory, bead, inp.checkScript, inp.rows, recordOk);
      if (drift) return refuse(`${drift.detail} (D1): a plan after the deploy keeps the criteria it was checked on, so nothing is written.\nRestore them, or change them deliberately under the owner's record: reality-check.js plan ${id} --owner-record <dec-...> (it voids the evidence recorded before it)`);
      if (!bm.criteria_hash) store.update(id, { metadata: { ...bm, ...pin } });
    } else store.update(id, { metadata: { ...bm, ...pin } });
  }
  const script = writeScript(who.root, bead, inp, { cap, at, by: who.instance });
  const lines = [`${scriptRel(id)}: ${groups.length} criterion group(s) on ${inp.surface.id}, cap ${script.cap.attempts} attempts and ${script.cap.minutes} minutes`, ...(under ? [`criteria re-pinned under ${under}`] : [])];
  for (const w of versionedSteps(script)) lines.push(`warning: ${w} names one installed version of the plugin, which the next install deletes: refine it version-free (reality-check.js refine ${id} ... --command)`);
  const sha = (bead.metadata || {}).deployed_sha;
  if (!sha) {
    lines.push(`not deployed yet: after \`evidence.js state ${id} deployed --sha <sha>\`, run plan again to dispatch the check`);
    return { code: 0, out: lines.join('\n') };
  }
  lines.push(...dispatch(who, store, bead, inp, sha));
  return { code: 0, out: lines.join('\n') };
}

// Writes the bead's script (scriptRel) from the story, keeping every step group already refined
// for an unchanged criterion. Shared by plan, materialise (a planned story gets its script) and the deploy.
function writeScript(root, bead, inp, { cap = {}, at, by }) {
  const script = buildScript({ bead, story: inp.checkStory, surface: inp.surface, old: readScript(root, bead.id), cap, at, by });
  fs.mkdirSync(path.join(root, '.delivery', 'reality-checks'), { recursive: true });
  fs.writeFileSync(path.join(root, scriptRel(bead.id)), `${JSON.stringify(script, null, 2)}\n`);
  return script;
}

// The check bead for one deployed sha, created once: a new deploy is a new check, the old one stays as
// it was. Returns the lines to report.
function dispatch(who, store, bead, inp, sha) {
  const id = bead.id;
  const lines = [];
  const child = `${id}-rc-${String(sha).slice(0, 7)}`;
  if (!store.show(child)) {
    store.create({ id: child, parent: id, type: 'task', labels: [LABEL], title: `Reality check: ${inp.checkStory.meta.title || id} on ${inp.surface.id} at ${String(sha).slice(0, 7)}`,
      metadata: { reality_check_for: id, script: scriptRel(id), deployed_sha: sha } });
    lines.push(`${child}: created for the Reality Checker (label ${LABEL})`);
  } else lines.push(`${child}: already dispatched`);
  let hasChecker = false;
  try { hasChecker = (who.team.roles || []).some((r) => r.id === 'reality-checker' && !require('./lib/manifest.js').roleRetired(r)); } catch (err) { hasChecker = false; }
  lines.push(hasChecker ? 'message the Reality Checker with the bead id' : 'warning: the team has no Reality Checker: add it to team.json and prepare it; the check is never the owner\'s');
  return lines;
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);

// Where a capture may come from: the bead's artifacts directory in the shared project checkout (where
// rows and scripts live), or in the checker's own project clone (<role dir>/project, where its lane
// writes). Real paths, so `..` and symlinks cannot leave it. { real, rel, sha256 } or { problem }.
function captureOf(who, id, file, shown) {
  const bases = [who.root, who.roleDir ? path.join(who.roleDir, 'project') : null].filter(Boolean).map((b) => path.join(b, artifactsRel(id)));
  let real = null;
  try { real = fs.realpathSync(file); } catch (err) { real = null; }
  if (!real) return { problem: `no capture at ${shown}: save the page text, DOM text, log or screenshot file there first` };
  for (const b of bases) {
    let base;
    try { base = fs.realpathSync(b); } catch (err) { continue; }
    const rel = path.relative(base, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const stat = fs.statSync(real);
    if (!stat.isFile() || !stat.size) return { problem: `no capture at ${shown}: save the page text, DOM text, log or screenshot file there first` };
    return { real, rel, sha256: sha256(real) };
  }
  return { problem: `the capture must be under ${artifactsRel(id)} in the project checkout or your own project clone (got ${shown})` };
}

// The capture is copied into the shared store, so the row's path resolves for every reader.
function publish(root, id, cap) {
  const dir = path.join(root, artifactsRel(id));
  let rel = cap.rel;
  let dest = path.join(dir, rel);
  const same = (() => { try { return fs.realpathSync(dest) === cap.real; } catch (err) { return false; } })();
  if (!same) {
    if (fs.existsSync(dest) && sha256(dest) !== cap.sha256) { rel = path.join(path.dirname(rel), `${cap.sha256.slice(0, 8)}-${path.basename(rel)}`); dest = path.join(dir, rel); }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(cap.real, dest);
  }
  return { path: `artifacts/${id}/${rel.split(path.sep).join('/')}`, sha256: cap.sha256 };
}

// What a criterion's check runs and decides on: each step's command (whitespace runs read as one space),
// its match and how the match is read, whether it runs as the role, in step order, and the pass rule,
// hashed. Prose (action, expect) is left out: rewording it changes nothing that is run, so it must not
// read as a changed check. run-record stamps it on each row, so a3.js close can tell whether the failed
// criterion's check changed between a fail and a later pass on the same build (a3-reality-checker-28).
// A row does not say which step failed, so the hash covers the criterion's steps. A step declared a dry run, or whose
// dry run was declared the check itself, adds that and the reason; any other step hashes as it always did.
const normCommand = (c) => (c ? String(c).trim().replace(/\s+/g, ' ') : null);
function stepHash(group) {
  const CC = require('./lib/check-command.js');
  const steps = ((group && group.steps) || []).map((x) => [x.n, normCommand(x.command), x.match || null, x.match_mode || null, x.as_role === true, ...(CC.overrideOf(x) ? [['no-dry-run', CC.overrideOf(x).why]] : x.dry_run === true ? ['dry-run'] : [])]);
  return crypto.createHash('sha256').update(JSON.stringify([steps, (group && group.pass_rule) || null])).digest('hex').slice(0, 12);
}

// What each step of a criterion runs and decides on, one by one: [step, hash], null for a step with no
// command. run-record stamps it on each row beside step_hash, which also moves for a reworded pass rule
// or an added step: a3.js close needs this to waive the merge of a check-only fix.
function runSteps(group) {
  return ((group && group.steps) || []).map((x) => [x.n, normCommand(x.command) ? crypto.createHash('sha256').update(JSON.stringify([normCommand(x.command), x.match || null, x.match_mode || null, x.as_role === true])).digest('hex').slice(0, 12) : null]);
}

// A row elsewhere that already cites these bytes: another bead, another criterion, or another deploy.
function citedElsewhere(root, hash, { bead, criterion, sha }) {
  let files = [];
  try { files = fs.readdirSync(path.join(root, '.delivery', 'evidence')).filter((f) => f.endsWith('.ndjson')); } catch (err) { return null; }
  for (const f of files) {
    for (const r of G.readEvidence(root, f.replace(/\.ndjson$/, ''))) {
      if (!r.capture || r.capture.sha256 !== hash) continue;
      if (r.bead !== bead || Number(r.criterion) !== criterion || !G.shaMatch(r.sha, sha)) return r;
    }
  }
  return null;
}

function runRecord(who, store, id, a, { cwd, env, now, verifyRecord, where }) {
  const wp = writerProblem(who, EVIDENCE_WRITERS);
  if (wp) return refuse(wp);
  if (!a.criterion || !['pass', 'fail'].includes(a.result) || !a.artifact || !a.observed_version) return { code: 2, out: USAGE };
  const found = require('./lib/bd.js').lookupBead(store, id);
  if (!found.bead) return refuse(require('./lib/bd.js').lookupProblem(id, found));
  const bead = found.bead;
  const m = bead.metadata || {};
  if (!m.deployed_sha) return refuse(`${id} has no deployed sha: a reality check runs on a deploy (evidence.js state ${id} deployed --sha <sha>)`);
  const script = readScript(who.root, id);
  if (!script) return refuse(`no reality-check script for ${id}: the Delivery Manager writes it (reality-check.js plan ${id})`);
  if (!G.shaMatch(script.artifact && script.artifact.deployed_sha, m.deployed_sha)) return refuse(`the script is for ${(script.artifact && script.artifact.deployed_sha) || 'no deploy'}, not the deployed ${m.deployed_sha}: message the Delivery Manager to plan it again`);
  const n = Number(a.criterion);
  const group = (script.criteria || []).find((g) => g.criterion === n);
  if (!group) return refuse(`criterion ${a.criterion} is not in the script (${(script.criteria || []).map((g) => g.criterion).join(', ') || 'none'}): its probe runs as a test`);
  // a pass typed for a step that is a dry run is no pass (verify-run.js refuses to run one, for the same reason)
  if (a.result === 'pass') {
    const CC = require('./lib/check-command.js');
    const dry = (group.steps || []).map((x) => ({ n: x.n, flag: CC.dryRun(x, group.text) })).find((x) => x.flag);
    if (dry) return refuse(`criterion ${n} step ${dry.n} is a dry run (${dry.flag}), so it is no pass: not run, needs a real run. Nothing is recorded.\nMessage the Delivery Manager to give the step a command that really does the work (reality-check.js refine ${id} --criterion ${n} --step ${dry.n} --command ...)`);
  }
  const overrides = (group.steps || []).map((x) => ({ step: x.n, ...require('./lib/check-command.js').overrideOf(x) })).filter((x) => x.why);
  // the steps that were run must be the ones for this wording of the criterion
  const inp = gateInputs(who.root, bead, { bd: store, team: who.team });
  const current = inp.checkStory && inp.checkStory.criteria.find((c) => c.n === n);
  if (!current || group.criterion_hash !== G.criterionHash(current)) return refuse(`criterion ${n} changed since the script was planned, so its steps checked another outcome.\nMessage the Delivery Manager to plan it again (reality-check.js plan ${id})`);
  // the build on screen must be the deployed one: a run on another build checks nothing here (D3)
  const seen = String(a.observed_version).trim();
  const versionOk = G.shaMatch(seen, m.deployed_sha) || (m.deployed_version && seen.toLowerCase() === String(m.deployed_version).trim().toLowerCase());
  if (!versionOk) return refuse(`the surface shows ${seen}, not the deployed ${m.deployed_version ? `${m.deployed_version} (${m.deployed_sha})` : m.deployed_sha}: that run checked another build, so nothing is recorded.\nMessage the Delivery Manager: the deploy has not reached the surface`);
  const cap0 = captureOf(who, id, path.resolve(cwd, a.artifact), a.artifact);
  if (cap0.problem) return refuse(cap0.problem);
  // a capture backs one run: the same bytes for another bead, criterion or deploy are not a new observation
  const reused = citedElsewhere(who.root, cap0.sha256, { bead: id, criterion: n, sha: m.deployed_sha });
  if (reused) return refuse(`that capture already backs ${reused.id} (criterion ${reused.criterion} of ${reused.bead} at ${String(reused.sha).slice(0, 12)}): capture this run`);
  const capture = publish(who.root, id, cap0);
  // the run cap: main-arm attempts per criterion on this deploy (a run on the wrong surface does not
  // count against it); a second run after a fail is a recorded warning
  const mine = G.readEvidence(who.root, id).filter((r) => r.type === 'row' && r.via === LABEL && r.arm !== 'side' && Number(r.criterion) === n && G.shaMatch(r.sha, m.deployed_sha));
  const cap = (script.cap && script.cap.attempts) || DEFAULT_CAP.attempts;
  if (mine.length >= cap) return refuse(`criterion ${n} already has ${mine.length} run(s) on ${String(m.deployed_sha).slice(0, 12)}, the script's cap.\nStop and message the Delivery Manager: a new run needs a new deploy or a new script`);
  const retry = mine.some((r) => r.result === 'fail');
  const argv = ['add', id, '--criterion', String(n), '--result', a.result, '--surface', script.surface.id, '--sha', m.deployed_sha, '--run', `${script.id}#${capture.path}`];
  // the tuple observed is the script's (what was set up), overridden by what the checker saw
  for (const k of TUPLE) { const v = a[k] !== undefined ? a[k] : script.surface[k]; if (v !== undefined) argv.push(`--${k.replace('_', '-')}`, v); }
  // where: what verify-run.js saw as it ran; a row typed by hand has only what was declared
  const declared = (group.steps || []).map((x) => x.planned_as).find(Boolean);
  const r = require('./evidence.js').main(argv, { cwd, env, bd: store, now, verifyRecord, who, via: { where: where || (declared ? { planned_as: declared } : undefined), by: LABEL, capture, observed_version: seen, step_hash: stepHash(group), run_steps: runSteps(group), overrides } });
  const out = [r.out.replace(/^evidence\.js: /, 'reality-check.js: ')];
  if (retry && r.row) {
    const w = W.record(who.root, { kind: 'reality-retry', rule: 'R-33', bead: id, detail: `criterion ${n} run again on ${String(m.deployed_sha).slice(0, 12)} after a fail, with no new deploy`, raisedBy: who.instance, instance: who.instance, now });
    if (w) out.push(`warning ${w.id}: a second run after a fail on the same sha`);
  }
  if (r.code === 0 && a.result === 'fail') {
    const p = require('./lib/goal.js').pauseOnTrigger({ root: who.root, who, trigger: `andon:${r.row.id}`, bead: store.show(id), now });
    out.push(p.ok ? `andon:${r.row.id} raised: area ${G.areaOf(store.show(id) || bead)} stops (fixes only) until its A3 closes on a proved fix; draft its problem: a3.js new --trigger andon:${r.row.id} --problem '<what the surface showed>'` : `andon not raised (${p.error}): message the Delivery Manager`);
  }
  return { code: r.code, out: out.join('\n'), row: r.row };
}

// The Delivery Manager's edits go through here: the script lives in the shared project checkout, which
// run-record reads, and no lane writes it directly.
function refine(who, id, a, at, cwd, check = {}) {
  const wp = writerProblem(who);
  if (wp) return refuse(wp);
  const s = readScript(who.root, id);
  if (!s) return refuse(`no reality-check script for ${id}: plan it first (reality-check.js plan ${id})`);
  if (a.unchecked !== undefined && !String(a.unchecked).trim()) return refuse('--unchecked needs the reason the command is saved without its check');
  if (a.no_dry_run !== undefined && !reasonOk(a.no_dry_run)) return refuse(NO_REASON);
  if (a.no_dry_run !== undefined && a.dry_run) return refuse('--dry-run and --no-dry-run contradict each other: give one');
  if (a.planned_as !== undefined && !PLANNED_AS.includes(a.planned_as)) return refuse(`--planned-as is ${PLANNED_AS.join(', ')}, not ${JSON.stringify(a.planned_as)}`);
  if (a.from !== undefined) return refineFrom(who, id, s, a, at, cwd, check);
  let touched = null;
  let matchLine = null;
  let dryLine = null;
  const CC = require('./lib/check-command.js');
  const fields = (step, text) => {
    if (a.action !== undefined) step.action = a.action;
    if (a.expect !== undefined) step.expect = a.expect;
    // a command-line surface: verify-run.js runs this at the deployed sha and decides pass or fail from it
    // a path into one installed version is made version-free, or refused, so the step survives installs
    if (a.command !== undefined) {
      const v = require('./lib/launcher.js').versionFree(a.command, who.root);
      if (v.problem) return v.problem;
      declareAfresh(step, v.command);
      step.command = v.command;
      touched = step;
    }
    if (a.planned_as !== undefined) step.planned_as = a.planned_as;
    // a match is literal text unless --regex says it is a pattern, and one holding regex characters is
    // refused until the refine says which (lib/match-mode.js); --sample proves it matches that output
    if (a.match !== undefined) {
      const c = MM.choose(a.match, { regex: a.regex, literal: a.literal, sample: a.sample });
      if (c.problem) return c.problem;
      step.match = a.match;
      step.match_mode = c.mode;
      matchLine = [MM.describe(step.match, step.match_mode), MM.anchorNote(step.match, step.match_mode)].filter(Boolean).join('\n');
    } else if (a.regex || a.literal || a.sample !== undefined) return `--regex, --literal and --sample go with --match, which sets the step's match`;
    // operator.js sync writes as a role, so it needs the checker's identity, which the runner otherwise
    // clears; --as-role keeps it for this step only, and only for the one form asRoleProblem allows
    if (a.as_role === true) step.as_role = true;
    if (a.as_role === false) delete step.as_role;
    // a step declared a dry run never counts as a pass (lib/check-command.js dryRun)
    // --no-dry-run '<why>' declares its dry run the check itself, for the command it has now: a new one is looked at afresh
    if (a.command !== undefined && step.dry_run === false) CC.clearDryRun(step);
    if (a.dry_run === true) { CC.clearDryRun(step); step.dry_run = true; }
    if (a.no_dry_run !== undefined) dryLine = `step ${step.n || a.setup}: ${CC.declareNoDryRun(step, { why: a.no_dry_run, by: who.instance, at, text })}`;
    if (a.capture !== undefined) step.capture = a.capture.split(',').map((x) => x.trim()).filter(Boolean);
    return step.as_role ? asRoleProblem(step.command, { projectRoot: who.root }) : null;
  };
  const changed = [];
  if (a.criterion !== undefined) {
    const g = (s.criteria || []).find((x) => x.criterion === Number(a.criterion));
    if (!g) return refuse(`criterion ${a.criterion} is not in the script`);
    if (a.add_step) {
      if (!a.action || !a.expect) return { code: 2, out: 'reality-check.js: --add-step needs --action and --expect' };
      const step = { n: g.steps.length + 1, capture: ['screenshot', 'page-text'] };
      const p = fields(step, g.text);
      if (p) return refuse(p);
      g.steps.push(step);
      changed.push(`criterion ${g.criterion} step ${step.n} added`);
    } else if (a.step !== undefined) {
      const step = g.steps.find((x) => x.n === Number(a.step));
      if (!step) return refuse(`criterion ${g.criterion} has no step ${a.step} (1..${g.steps.length})`);
      const p = fields(step, g.text);
      if (p) return refuse(p);
      changed.push(`criterion ${g.criterion} step ${step.n}`);
    }
    if (a.pass_rule !== undefined) { g.pass_rule = a.pass_rule; changed.push(`criterion ${g.criterion} pass rule`); }
  } else if (a.setup !== undefined) {
    const step = (s.setup || [])[Number(a.setup) - 1];
    if (!step) return refuse(`no setup step ${a.setup} (1..${(s.setup || []).length})`);
    const p = fields(step);
    if (p) return refuse(p);
    changed.push(`setup step ${a.setup}`);
  }
  if (a.account !== undefined) {
    if (SECRETISH.test(a.account)) return refuse('the test account is a name, never a secret: its sign-in is an owner-queue step');
    s.account = { ...s.account, name: a.account };
    changed.push('account');
  }
  if (a.read_on_screen !== undefined) { s.artifact = { ...s.artifact, read_on_screen: a.read_on_screen }; changed.push('version on screen'); }
  if (a.precondition !== undefined) { s.preconditions = [...new Set([...(s.preconditions || []), a.precondition])]; changed.push('preconditions'); }
  if (!changed.length) return { code: 2, out: USAGE };
  const dry = touched ? checkCommands([{ label: changed[0], step: touched, text: ((s.criteria || []).find((x) => x.criterion === Number(a.criterion)) || {}).text }], a, check) : { lines: [], flagged: [] };
  if (dry.refusal) return dry.refusal;
  if (touched) markUnchecked(touched, a, dry.flagged.includes(0));
  s.refined_by = who.instance;
  s.refined_at = at;
  fs.writeFileSync(path.join(who.root, scriptRel(id)), `${JSON.stringify(s, null, 2)}\n`);
  return { code: 0, out: [`${scriptRel(id)}: ${changed.join(', ')}`, ...(matchLine ? [matchLine] : []), ...(dryLine ? [dryLine] : []), ...dry.lines].join('\n') };
}

// Each new command is checked before it is saved, without running it (lib/check-command.js): this lane
// runs no product code, so the run itself is verify-run.js's, in the Reality Checker's lane. A
// DELIVERY_TEST_FILES path that is not a file under the plugin root refuses the refine unless --unchecked
// gives the reason, and only the steps that had a problem keep that reason (rv-217 F3); a command that
// ends in a pipe is a warning. { lines, flagged: [index of each item with a problem], refusal }
function checkCommands(items, a, { pluginRoot = path.join(__dirname, '..') } = {}) {
  const CC = require('./lib/check-command.js');
  const lines = [];
  const problems = [];
  const flagged = [];
  items.forEach(({ label, step, text }, i) => {
    const mine = CC.testFileProblems(step.command, pluginRoot);
    if (mine.length) flagged.push(i);
    for (const p of mine) problems.push(`${label}: ${p}`);
    if (CC.endsInPipe(step.command)) lines.push(`warning: ${label}: ${CC.PIPE_WARNING}`);
    const chained = CC.exitChained(step.command);
    if (chained.length) lines.push(`warning: ${label}: ${CC.chainWarning(chained)}`);
    const dryFlag = CC.dryRun(step, text);
    if (dryFlag) lines.push(`warning: ${label}: it is a dry run (${dryFlag}): the runner will not run it and no pass can rest on it. Give the step a command that really does the work. (Only where the criterion is itself a syntax check or about a dry run: --no-dry-run '<why>', which stays on the evidence.)`);
  });
  if (problems.length && a.unchecked === undefined) {
    return { refusal: refuse(`${problems.join('; ')}; nothing is saved.\nFix the command, or save it as it is with --unchecked '<why it cannot be checked here>'`) };
  }
  if (problems.length) lines.push(`saved unchecked (${String(a.unchecked).trim()}): ${problems.join('; ')}`);
  return { lines, flagged };
}
const NO_REASON = '--no-dry-run needs the reason this dry run is itself the check (a syntax check, or a criterion about a dry run); for anything else give the step a command that really does the work';
const reasonOk = (v) => typeof v === 'string' && /\w/.test(v) && !v.trim().startsWith('--');
const markUnchecked = (step, a, isFlagged) => { if (isFlagged && a.unchecked !== undefined) step.unchecked = String(a.unchecked).trim(); else delete step.unchecked; };

// refine --from <file>: { "<criterion>": { command, match, [step], [as_role], [dry_run],
// [dry_run_why] } } (dry_run false needs its reason, as --no-dry-run does). Drafted commands hold
// single quotes, which a lane that refuses quote-escaping cannot pass as --command; a file carries them
// as data. The whole file is checked before anything is written, so a bad entry changes nothing.
// match_mode (literal or regex) says how match is read, as --literal and --regex do; sample, when given,
// is output the match must be found in (lib/match-mode.js).
const FROM_KEYS = new Set(['command', 'match', 'match_mode', 'sample', 'step', 'as_role', 'dry_run', 'dry_run_why', 'planned_as']);
function refineFrom(who, id, s, a, at, cwd = process.cwd(), check = {}) {
  const other = ['criterion', 'step', 'setup', 'add_step', 'command', 'match', 'regex', 'literal', 'sample', 'action', 'expect', 'as_role', 'dry_run', 'no_dry_run', 'capture', 'pass_rule', 'account', 'read_on_screen', 'precondition', 'planned_as'].find((k) => a[k] !== undefined);
  if (other) return { code: 2, out: `reality-check.js: --from takes no other option (got --${other.replace(/_/g, '-')}); run that refine on its own` };
  let text;
  try { text = fs.readFileSync(path.resolve(cwd, a.from), 'utf8'); } catch (e) { return refuse(`cannot read ${a.from} (${e.code || e.message})`); }
  let entries;
  try { entries = JSON.parse(text); } catch (e) { return refuse(`${a.from} is not JSON (${e.message})`); }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return refuse(`${a.from} must be an object of criterion number -> {command, match}`);
  const plan = [];
  for (const [key, e] of Object.entries(entries)) {
    if (!/^\d+$/.test(key)) return refuse(`${a.from}: "${key}" is not a criterion number`);
    const n = Number(key);
    const g = (s.criteria || []).find((x) => x.criterion === n);
    if (!g) return refuse(`${a.from}: criterion ${n} is not in the script`);
    if (!e || typeof e !== 'object' || Array.isArray(e)) return refuse(`${a.from}: criterion ${n} must be {command, match}`);
    const extra = Object.keys(e).find((k) => !FROM_KEYS.has(k));
    if (extra) return refuse(`${a.from}: criterion ${n}: unknown key ${extra} (allowed: ${[...FROM_KEYS].join(', ')})`);
    if (typeof e.command !== 'string' || !e.command.trim() || typeof e.match !== 'string' || !e.match.trim()) return refuse(`${a.from}: criterion ${n}: command and match must both be non-empty strings`);
    if (e.match_mode !== undefined && !MM.MODES.includes(e.match_mode)) return refuse(`${a.from}: criterion ${n}: match_mode is literal or regex, not ${JSON.stringify(e.match_mode)}`);
    if (e.sample !== undefined && typeof e.sample !== 'string') return refuse(`${a.from}: criterion ${n}: sample must be a string`);
    const chosen = MM.choose(e.match, { regex: e.match_mode === 'regex', literal: e.match_mode === 'literal', sample: e.sample });
    if (chosen.problem) return refuse(`${a.from}: criterion ${n}: ${chosen.problem.replace(/--literal/g, '"match_mode": "literal"').replace(/--regex/g, '"match_mode": "regex"').replace(/--sample/g, 'sample').replace(/--match/g, 'match')}`);
    e.match_mode = chosen.mode;
    if (e.as_role !== undefined && typeof e.as_role !== 'boolean') return refuse(`${a.from}: criterion ${n}: as_role must be true or false`);
    if (e.dry_run !== undefined && typeof e.dry_run !== 'boolean') return refuse(`${a.from}: criterion ${n}: dry_run must be true or false`);
    if (e.dry_run === false && !reasonOk(e.dry_run_why)) return refuse(`${a.from}: criterion ${n}: ${NO_REASON.replace('--no-dry-run needs', 'dry_run false needs, in dry_run_why,')}`);
    if (e.dry_run !== false && e.dry_run_why !== undefined) return refuse(`${a.from}: criterion ${n}: dry_run_why goes with "dry_run": false`);
    if (e.planned_as !== undefined && !PLANNED_AS.includes(e.planned_as)) return refuse(`${a.from}: criterion ${n}: planned_as is ${PLANNED_AS.join(', ')}, not ${JSON.stringify(e.planned_as)}`);
    const v = require('./lib/launcher.js').versionFree(e.command, who.root);
    if (v.problem) return refuse(`${a.from}: criterion ${n}: ${v.problem}`);
    e.command = v.command;
    const k = e.step === undefined ? 1 : e.step;
    const step = Number.isInteger(k) ? g.steps.find((x) => x.n === k) : null;
    if (!step) return refuse(`${a.from}: criterion ${n} has no step ${k} (1..${g.steps.length})`);
    // a step already marked keeps its mark when only the command changes, so check the mark it ends with
    const marked = e.as_role === undefined ? step.as_role === true : e.as_role;
    if (marked) { const p = asRoleProblem(e.command, { projectRoot: who.root }); if (p) return refuse(`${a.from}: criterion ${n}: ${p}`); }
    plan.push({ n, step, e });
  }
  if (!plan.length) return refuse(`${a.from} names no criterion`);
  // every command is checked before any is applied: one that is refused changes nothing
  const dry = checkCommands(plan.map(({ n, step, e }) => ({ label: `criterion ${n} step ${step.n}`, step: { command: e.command, match: e.match, ...(e.dry_run === false ? { dry_run: false, dry_run_why: e.dry_run_why, dry_run_by: who.instance } : { dry_run: e.dry_run === true || step.dry_run === true }) }, text: ((s.criteria || []).find((x) => x.criterion === n) || {}).text })), a, check);
  if (dry.refusal) return dry.refusal;
  const CC = require('./lib/check-command.js');
  const dryLines = [];
  for (const { n, step, e } of plan) {
    declareAfresh(step, e.command);
    if (e.planned_as !== undefined) step.planned_as = e.planned_as;
    step.command = e.command;
    step.match = e.match;
    step.match_mode = e.match_mode;
    if (e.as_role === true) step.as_role = true;
    if (e.as_role === false) delete step.as_role;
    if (step.dry_run === false || e.dry_run === true) CC.clearDryRun(step);
    if (e.dry_run === true) step.dry_run = true;
    if (e.dry_run === false) dryLines.push(`criterion ${n} step ${step.n}: ${CC.declareNoDryRun(step, { why: e.dry_run_why, by: who.instance, at, text: ((s.criteria || []).find((x) => x.criterion === n) || {}).text })}`);
    markUnchecked(step, a, dry.flagged.includes(plan.findIndex((x) => x.step === step)));
  }
  s.refined_by = who.instance;
  s.refined_at = at;
  fs.writeFileSync(path.join(who.root, scriptRel(id)), `${JSON.stringify(s, null, 2)}\n`);
  return { code: 0, out: [`${scriptRel(id)}: ${plan.map(({ n, step }) => `criterion ${n} step ${step.n}`).join(', ')}`, ...plan.map(({ n, step }) => [`criterion ${n} step ${step.n} ${MM.describe(step.match, step.match_mode)}`, MM.anchorNote(step.match, step.match_mode)].filter(Boolean).join('; ')), ...dryLines, ...dry.lines].join('\n') };
}

// open reality-check beads, for /delivery:team
const pending = (beads) => (beads || []).filter((b) => (b.labels || []).includes(LABEL) && b.status !== 'closed');

function main(argv, { cwd = process.cwd(), env = process.env, bd, now, verifyRecord, who: given, pluginRoot, where } = {}) {
  const a = parse(argv);
  const [cmd, id] = a._;
  if (!['plan', 'refine', 'show', 'run-record'].includes(cmd) || !id) return { code: 2, out: USAGE };
  const who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'reality-check.js: no project found; pass --project <root>' };
  if (cmd === 'show') {
    const s = readScript(who.root, id);
    return s ? { code: 0, out: JSON.stringify(s, null, 2) } : refuse(`no reality-check script for ${id}: the Delivery Manager writes it (reality-check.js plan ${id})`);
  }
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
  const at = now || new Date().toISOString();
  if (cmd === 'plan') return plan(who, store, id, a, at, verifyRecord);
  if (cmd === 'refine') return refine(who, id, a, at, cwd, pluginRoot ? { pluginRoot } : {});
  return runRecord(who, store, id, a, { cwd, env, now: at, verifyRecord, where });
}

module.exports = { main, stepHash, runSteps, normCommand, buildScript, readScript, writeScript, dispatch, pending, scriptRel, artifactsRel, asRoleProblem, versionedSteps, DEFAULT_CAP, LABEL };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `reality-check.js: ${err.message}\n${USAGE}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
