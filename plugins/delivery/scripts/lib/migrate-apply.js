// scripts/lib/migrate-apply.js — start.js --migrate --apply. It runs the same report as --migrate (lib/migrate.js),
// then offers two steps, each role or session on its own and each only on a typed yes: (3) re-prepare a role
// directory whose settings differ from what prepare-role.js writes now; (6) restart an idle session that runs an
// older plugin, through the start pass's own stale-session restart (team-revive.js, restartOnly: that session
// and nothing else), after showing what that pass would do for it. A busy session is listed and left; one that
// never registered is named with how and by whom it is restarted. (2) the launcher and the watchdog job shim, and
// (4) a plugin-written unit or timer, out of date, are rewritten on a typed yes by the plugin's own writer (the
// fix command the report names; the launcher by lib/launcher.js), each file it writes kept first as
// <file>.bak-<date>, and a unit that was disabled before is disabled again; (5) a unit or timer that is not
// installed is offered only for a product the owner named with --install <product>, still on a typed yes. One
// command that fixes several rows (the watchdog timer and its shim) is asked once.
// A row the report calls hand-written or unknown is never offered. The only source of an answer is the owner's
// typed line (`ask`): no flag or variable answers for them, and a terminal is required. The one exception is the
// owner's own recorded yes (--owner-record, ownerRecordFor below), which answers only the step it names. The prompt is
// asynchronous (readline), so Ctrl-C, SIGTERM and SIGHUP are handled while it waits: the lock is released and the
// run exits 130, 143 or 129; a closed terminal exits 129 and end of input ends the run, both with nothing further
// applied.
const fs = require('fs');
const path = require('path');
const L = require('./launcher.js');
const MG = require('./migrate.js');
const PROOF = require('./migrate-proof.js');

const first = (err) => String((err && err.message) || err).split('\n')[0];
// the owner's typed yes: y or yes, any case, nothing else ('yes please' and an empty line are no)
const yes = (a) => /^y(es)?$/i.test(String(a == null ? '' : a).trim());
const plain = (s) => MG.ID.test(String(s));
// a word in a printed command: left bare only when it is plainly safe
const q = (s) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);
const readOrNull = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (err) { return null; } };
class Ended extends Error {}
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
const gitOut = (dir, ...args) => { try { return require('child_process').execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, env: gitEnv() }).toString().trim(); } catch (err) { return null; } };
// A role's project clone is the role's own only when <clone>/.git is a real directory that git itself resolves to
// that same place: a symlink, a gitfile (also a submodule's or a worktree's), a commondir or a config link points at
// a repository elsewhere, whose origin a re-prepare would then rewrite. -> null (no clone, or its own), or the words
// that say why it is left alone.
function cloneProblem(clone) {
  if (PROOF.linkProblem(clone)) return `${clone} is a symlink pointing elsewhere: left alone, nothing is written for it`;
  const g = path.join(clone, '.git');
  let st;
  try { st = fs.lstatSync(g); } catch (err) { return null; }
  const left = (what) => `${g} is ${what}: left alone, nothing is written for it`;
  if (st.isSymbolicLink()) return left('a symlink pointing elsewhere');
  if (!st.isDirectory()) return left('a file pointing elsewhere');
  for (const x of ['commondir', 'config']) { let l = null; try { l = fs.lstatSync(path.join(g, x)); } catch (err) { l = null; } if (x === 'commondir' && l) return left('a repository that shares another one (commondir)'); if (x === 'config' && l && l.isSymbolicLink()) return left('a repository whose config is a symlink pointing elsewhere'); }
  let real;
  try { real = fs.realpathSync(clone); } catch (err) { return left('not readable'); }
  if (gitOut(clone, 'rev-parse', '--show-toplevel') !== real) return left('not this directory\'s own repository');
  return null;
}

// <file>.bak-<date>, or -2, -3 ... : the copy is made under a temporary name and published with a hard link,
// which fails when the name exists, so a backup is never overwritten and a half-written one is never named.
// A failure throws (the step that asked does not go on). fsx: the fs calls, a test replaces one.
function backup(file, date, fsx = fs) {
  if (!fs.existsSync(file)) return null;
  const tmp = `${file}.${process.pid}.bak-tmp`;
  try {
    fsx.copyFileSync(file, tmp, fs.constants.COPYFILE_EXCL);
    for (let n = 1; ; n++) {
      const to = n === 1 ? `${file}.bak-${date}` : `${file}.bak-${date}-${n}`;
      try { fsx.linkSync(tmp, to); return to; } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  } finally { try { fs.unlinkSync(tmp); } catch (err) { /* none left */ } }
}
// the same, from bytes read earlier (a file a re-prepare changed that was not copied first)
function backupBytes(file, bytes, date, fsx = fs) {
  const tmp = `${file}.${process.pid}.bak-tmp`;
  try {
    fsx.writeFileSync(tmp, bytes, { flag: 'wx' });
    for (let n = 1; ; n++) {
      const to = n === 1 ? `${file}.bak-${date}` : `${file}.bak-${date}-${n}`;
      try { fsx.linkSync(tmp, to); return to; } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  } finally { try { fs.unlinkSync(tmp); } catch (err) { /* none left */ } }
}

// One --migrate --apply at a time per product: a lock file holding the pid, made with an exclusive create. A
// lock whose process is gone, or is alive but is not start.js with --apply (the pid was reused), is stale: it is
// moved aside with one atomic rename, then the exclusive create is tried again. A rename that took a lock another
// run had just made is put back. A live process whose command line cannot be read is trusted to be a run.
// -> { file, release } or { file, held: pid }
function isApplyRun(pid) {
  let c;
  try { c = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch (err) { return null; }
  const args = c.split('\0');
  return args.some((a) => path.basename(a) === 'start.js') && args.includes('--apply');
}
function lockOf(root, { applyRun = isApplyRun, fsx = fs } = {}) {
  const file = path.join(root, '.delivery', 'watchdog', 'migrate-apply.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let tries = 0; tries < 4; tries++) {
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      return { file, release: () => { try { if (Number(readOrNull(file)) === process.pid) fs.unlinkSync(file); } catch (err) { /* gone */ } } };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number(readOrNull(file));
      let alive = false;
      if (pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
      if (alive && applyRun(pid) !== false) return { held: pid, file };
      const aside = `${file}.stale-${process.pid}-${tries}`;
      try { fsx.renameSync(file, aside); } catch (e) { continue; } // another run moved it first
      // what was moved is the lock judged stale; a different pid in it is a run that just took the lock
      const moved = Number(readOrNull(aside));
      if (moved !== pid) { try { fs.linkSync(aside, file); } catch (e) { /* taken again already */ } try { fs.unlinkSync(aside); } catch (e) { /* gone */ } return { held: moved || 'unknown', file }; }
      try { fs.unlinkSync(aside); } catch (e) { /* gone */ }
    }
  }
  return { held: 'unknown', file };
}

// the plain files a re-prepare may rewrite, read before: the role directory (not its project clone or product
// checkout), the team directory's .gitignore and the project's launcher directory. -> { file: bytes }
const SKIP = new Set(['project', 'product', '.git', 'node_modules']);
function snapshot(roleDir, root) {
  const out = {};
  const take = (dir, deep) => { let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return; } for (const e of names) { const f = path.join(dir, e.name); if (e.isFile()) { try { out[f] = fs.readFileSync(f); } catch (err) { /* unreadable: not compared */ } } else if (deep && e.isDirectory() && !SKIP.has(e.name)) take(f, true); } };
  take(roleDir, true); take(path.join(root, '.delivery', 'team'), false); take(path.join(root, '.delivery', 'bin'), false);
  return out;
}
// the systemctl the restart of a unit-served session uses, after the service directory is read (team-revive.js unitOps)
function realOps(root) {
  const TR = require('../team-revive.js');
  const exec = (c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ...TR.unitOps(root, { exec, now: new Date().toISOString() }), unitSettle: TR.unitSettleOf(exec) };
}
// a fix command the report names, run through the project launcher in this shell (its output shown); throws on failure
function runFix(root, script, args, env) {
  require('child_process').execFileSync(process.execPath, [L.launcherPath(root), script, ...args], { stdio: ['ignore', 'inherit', 'inherit'], env, timeout: 120000 });
}
// the revive pass's line for one instance (its Stale:, Restart: or Restarted: line)
const lineFor = (res, instance) => ((res && res.lines) || []).find((l) => l.startsWith(`Stale: ${instance} `) || l.startsWith(`Restart: ${instance},`) || l.startsWith(`Restarted: ${instance} `)) || null;
const isBak = (f) => /\.bak-\d{4}-\d{2}-\d{2}(-\d+)?$/.test(f);

// The owner's record in place of the typed yes (--owner-record): an owner on a phone cannot type at the host's
// terminal, so the host manager runs the step on the record the Chief of Staff made of the owner's words. The
// record is read from the one store named (ids are per store: the same id means another decision in another
// project), must verify and rest on the owner's own captured input (gate-context ownerRecord), and answers only
// the steps its quote names: the owner's verified words, never the statement the recording agent wrote, and
// never a quote that carries a negation. This release lets a record answer one step, installing or rewriting the
// host's front door; every other step is answered no and stays the owner's typed yes at a terminal.
// -> { ok, why } | { ok, id, store, quote, host, steps }
const FRONT_DOOR = 'front-door';
const STEP_WORDS = { [FRONT_DOOR]: [/\bfront[\s-]*door\b/i, /\binstall/i] };
function ownerRecordFor(id, store, { verifyRecord } = {}) {
  if (!store) return { ok: false, why: `${id}: name the project whose operator records hold it (--record-project <root>); a record id is only unique within one store` };
  const root = path.resolve(store);
  if (!fs.existsSync(path.join(root, '.delivery'))) return { ok: false, why: `${id}: ${root} holds no .delivery directory, so it is no record store` };
  const v = require('./gate-context.js').ownerRecord(root, String(id), verifyRecord);
  if (!v.ok) return { ok: false, why: v.why };
  const quote = String(v.quote || '').normalize('NFKC').replace(/[\u2018\u2019\u02BC]/g, "'");
  let negated = true;
  try { negated = require('./operator-records.js').hasNegation(quote.toLowerCase(), { before: false }); } catch (err) { negated = true; }
  const steps = negated ? [] : Object.keys(STEP_WORDS).filter((k) => STEP_WORDS[k].every((re) => re.test(quote)));
  const why = negated ? `the owner's quote in ${id} carries a negation ("${quote}")` : `the owner's quote in ${id} ("${quote}") names no step this run takes on a record (it must name installing the front door)`;
  if (!steps.length) return { ok: false, why };
  return { ok: true, id: String(id), store: root, quote, host: (v.head && v.head.by && v.head.by.host) || null, steps };
}

// deps: the report's (env, home, sd, hasSystemctl, live, pluginRoot, installed, userEnabled, pluginRow, systemDirs)
// plus migrateReport, applyRun, fsx. io: ask(question) -> Promise of the
// typed line or null at end of input, say(line), now (a Date, in a test), onLock(lock) / offLock(lock).
async function applyMigrate(roots, deps, io) {
  const say = (...ls) => ls.flat().forEach((l) => io.say(l));
  const date = (io.now || new Date()).toISOString().slice(0, 10);
  const env = deps.env;
  const fsx = deps.fsx || fs;
  const pluginRoot = path.resolve(deps.pluginRoot);
  const report = (deps.migrateReport || MG.migrateReport)(roots, deps);
  say(report.text);
  const done = [];
  const touched = [];
  const rec = deps.ownerRecord || null;
  // with an owner record no one is asked: the step the record names is a yes on it, any other is a no
  const confirm = async (qn, step = null, problem = null) => {
    if (rec) {
      const why = problem || (step && rec.steps.includes(step) ? null : `the owner record ${rec.id} does not name this step; it is asked only at a terminal, on a typed yes`);
      say(`${qn} ${why ? `no: ${why}` : `yes, on the owner's record ${rec.id} (${rec.store}): the owner said "${rec.quote}"`}`);
      return !why;
    }
    const a = await io.ask(`${qn} [y/N] `); if (a === null) throw new Ended(); return yes(a);
  };
  const refused = (what) => say(`    not done: ${what}`);
  const ok = (lines) => { for (const l of lines) say(`    ${l}`); };

  if (rec) say('', `On the owner's record ${rec.id} from ${rec.store}: it answers ${rec.steps.join(', ')}; every other step is answered no.`);
  try {
    // 1. the host's front door (team-runtime-28): offered when it is absent or not this version's text, after
    // the unit, its command line and directory, and the undo are shown; installed only on a typed yes
    await frontDoorStep(report.frontDoor, { roots, deps, say, confirm, refused, ok, done, touched, date, fsx });
    for (const p of report.products) {
      const settings = p.rows.filter((r) => r.state === 'out of date' && r.act && r.act.kind === 'settings');
      const sessions = p.rows.filter((r) => r.state === 'older session' && r.act && r.act.kind === 'session');
      const unregistered = p.rows.filter((r) => r.state === 'not registered' && r.act);
      const holders = p.rows.filter((r) => r.state === 'stale holder' && r.act && r.act.kind === 'stale');
      const named = (deps.install || []).includes(p.name);
      const writes = p.rows.filter((r) => r.act && (r.act.kind === 'command' || r.act.kind === 'launcher') && (r.state === 'out of date' || (r.state === 'not installed' && named)));
      const reportOnly = p.rows.filter((r) => r.fix && (r.state === 'out of date' || r.state === 'not installed') && !(r.act && r.act.kind === 'settings') && !writes.includes(r));
      say('', `== ${p.name} (${p.root}) ==`);
      for (const r of reportOnly) say(`  ${r.item} (${r.state}): ${r.state === 'not installed' && r.act ? `not offered: installing it is your choice; to be asked, run again with --install ${q(p.name)}` : 'reported only; the fix command above stays'}`);
      for (const r of unregistered) say(`  ${r.item}: not on the roster, so no restart rule reaches it; it must be restarted ${r.fix}`);
      if (!settings.length && !sessions.length && !holders.length && !writes.length) { say('  Nothing here this release applies.'); continue; }
      const root = p.root;
      const lock = lockOf(root, { applyRun: deps.applyRun, fsx });
      if (lock.held) { say(`  another --migrate --apply is running for it (pid ${lock.held}, lock ${lock.file}); skipped. If that process is not an apply run, remove ${q(lock.file)} and run again`); continue; }
      if (io.onLock) io.onLock(lock);
      try {

        // one fix, once: the rows it covers are asked about together (the watchdog timer and its job shim run one command)
        const groups = new Map();
        for (const r of writes) {
          const key = r.act.kind === 'launcher' ? 'launcher' : `${r.act.script} ${r.act.args.join(' ')}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(r);
        }
        const step = async (rs) => {
          const items = rs.map((r) => r.item).join(' and ');
          const files = [...new Set(rs.flatMap((r) => r.act.files || []))];
          const a = rs[0].act;
          // every fix command rewrites the project launcher when its text differs (ensureLauncher): it is kept and
          // named like the files the command writes, and one that is not the plugin's own stops the step
          let alsoLauncher = '';
          if (a.kind === 'command') {
            const lf = L.launcherPath(root);
            const lt = readOrNull(lf);
            const want = L.launcherBody(root, pluginRoot, env.CLAUDE_CONFIG_DIR);
            if (lt !== null && lt !== want) {
              const foreign = PROOF.linkProblem(lf) ? 'a symlink' : PROOF.bodyProblem(lt, { kind: 'launcher', root, current: want });
              if (foreign) { refused(`${items}: the command also rewrites the project launcher ${q(lf)}, which is not the plugin's own text (${foreign}), so it is left alone and nothing is written`); return; }
              if (!files.includes(lf)) files.push(lf);
              alsoLauncher = `; it also rewrites the project launcher ${q(lf)}, which differs from this version's text`;
            }
          }
          const link = files.find((f) => PROOF.linkProblem(f));
          if (link) { refused(`${items}: ${q(link)} is a symlink, so it is left alone and nothing is written for it`); return; }
          const install = rs.some((r) => r.state === 'not installed');
          const what = a.kind === 'launcher' ? `it will rewrite ${q(files[0])} with this version's text (the code behind a re-prepare); no command is run` : `it will run: node ${q(L.launcherPath(root))} ${a.script} ${a.args.map(q).join(' ')}${alsoLauncher}`;
          const offBefore = rs.filter((r) => r.act.unit && r.act.enabled && r.act.enabled !== 'enabled');
          const stillBefore = rs.filter((r) => r.act.unit && r.act.active && r.act.active !== 'active');
          say(`  ${items} (${rs.map((r) => r.state).join(', ')}): ${rs.map((r) => r.detail).join('; ')}`, `    ${what}`,
            `    undo: each file it writes is first kept as <file>.bak-${date}${install ? '; an installed unit is removed by its uninstall command' : ''}${offBefore.length ? '; a unit that is not enabled now is disabled again after' : ''}${stillBefore.length ? '; a unit that is not running now is stopped again after' : ''}`);
          if (!await confirm(`    ${install ? 'Install' : 'Rewrite'} ${items} for ${p.name}?`)) { refused(`${items} ${install ? 'not installed' : 'left as it was'}`); return; }
          // the prompt can wait for hours: a file that became a symlink meanwhile is not written
          const nowLink = files.find((f) => PROOF.linkProblem(f));
          if (nowLink) { refused(`${items}: ${q(nowLink)} is a symlink: it changed while the question was open; nothing was changed`); return; }
          const kept = [];
          try { for (const f of files) { const b = backup(f, date, fsx); if (b) kept.push(b); } } catch (err) {
            for (const b of kept) { try { fs.unlinkSync(b); } catch (e) { /* stays */ } }
            refused(`${items}: a backup could not be made (${first(err)}); nothing was changed`); return;
          }
          if (kept.length) say(`    backups made before any write: ${kept.map(q).join(', ')}`);
          let failure = null;
          try {
            if (a.kind === 'launcher') { const why = (deps.ensureLauncher || L.ensureLauncher)(root, pluginRoot, env.CLAUDE_CONFIG_DIR); if (typeof why === 'string') throw new Error(why); }
            else (deps.runFix || runFix)(root, a.script, a.args, env);
          } catch (err) { failure = err; }
          // a unit that was installed and not enabled, or not running, before stays so: the writer enables and
          // starts what it writes
          const restore = [];
          for (const r of offBefore) {
            try { deps.sd('systemctl', ['--user', 'disable', r.act.unit]); restore.push(`${r.act.unit} disabled again, as it was`); } catch (err) { restore.push(`warning: ${r.act.unit} could not be disabled again (${first(err)}): systemctl --user disable ${q(r.act.unit)}`); }
          }
          for (const r of stillBefore) {
            try { deps.sd('systemctl', ['--user', 'stop', r.act.unit]); restore.push(`${r.act.unit} stopped again, as it was (${r.act.active})`); } catch (err) { restore.push(`warning: ${r.act.unit} could not be stopped again (${first(err)}): systemctl --user stop ${q(r.act.unit)}`); }
          }
          const undo = kept.map((b) => `undo: cp ${q(b)} ${q(b.replace(/\.bak-\d{4}-\d{2}-\d{2}(-\d+)?$/, ''))}`);
          if (failure) { refused(`${items}: ${first(failure)}`); if (kept.length || restore.length) { ok(['it may have changed:', ...undo, ...restore]); touched.push(items); } return; }
          ok([`changed: ${items} ${install ? 'installed' : 'rewritten'}`, ...undo, ...restore]);
          done.push(items);
        };

        // 2. the launcher and the watchdog job shim
        for (const [key, rs] of groups) if (rs.every((r) => r.act.kind === 'launcher' || r.item === 'watchdog job shim')) { await step(rs); groups.delete(key); }

        // 3. role settings: the roles with one difference are shown together, each confirmed on its own
        for (const r of settings) {
          say(`  role settings: ${r.act.detail}`);
          const { prepareRole } = require('../prepare-role.js');
          for (let k = 0; k < r.act.instances.length; k++) {
            const instance = r.act.instances[k];
            const roleDir = r.act.dirs[k];
            if (!plain(instance)) { refused(`${JSON.stringify(String(instance))} is not a plain instance id, so it is skipped`); continue; }
            if (path.basename(roleDir) !== instance) { refused(`${instance}: its recorded directory ${q(roleDir)} is not named for it, so it is left alone`); continue; }
            const launcher = L.launcherPath(root);
            const files = [path.join(roleDir, '.claude', 'settings.local.json'), path.join(roleDir, 'CLAUDE.local.md'), path.join(roleDir, '.delivery-role.json'), launcher];
            // the role's project clone: a re-prepare resets its origin to the project's own remote, and makes the clone when it is missing
            const clone = path.join(roleDir, 'project');
            const link = [roleDir, path.join(roleDir, '.claude'), clone, ...files].find((f) => PROOF.linkProblem(f));
            if (link) { refused(`${instance}: ${q(link)} is a symlink, so it is left alone and nothing is written for it`); continue; }
            const bad = cloneProblem(clone);
            if (bad) { refused(`${instance}: ${bad}`); continue; }
            const hasClone = (() => { try { fs.lstatSync(path.join(clone, '.git')); return true; } catch (err) { return false; } })();
            const projectRemote = gitOut(root, 'remote', 'get-url', 'origin');
            const origin = hasClone ? gitOut(clone, 'remote', 'get-url', 'origin') : null;
            if (hasClone && projectRemote && origin !== projectRemote && ![root, path.resolve(root)].includes(origin)) { refused(`${instance}: clone has its own remote (${origin === null ? 'no origin' : q(origin)}, the project's is ${q(projectRemote)}): left alone, and the role with it`); continue; }
            const cloneNote = !hasClone ? `the project clone ${q(clone)} is missing and will be made from ${q(root)}` : projectRemote && origin !== projectRemote ? `the project clone's origin changes from ${q(origin)} to ${q(projectRemote)}` : `the project clone ${q(clone)} is not changed`;
            // a re-prepare also rewrites the project launcher when its text differs: only the plugin's own text
            const lt = readOrNull(launcher);
            const want = L.launcherBody(root, pluginRoot);
            const foreign = lt !== null && lt !== want ? PROOF.bodyProblem(lt, { kind: 'launcher', root, current: want }) : null;
            if (foreign) { refused(`${instance}: ${q(launcher)} is not the plugin's own text (${foreign}) and a re-prepare would replace it, so it is left alone`); continue; }
            say(`    ${instance}: it will call prepareRole({ projectRoot: ${q(root)}, instance: ${q(instance)}, teamDir: ${q(path.dirname(roleDir))} }) (the code behind prepare-role.js --project ${q(root)} --instance ${q(instance)}); no command is run`,
              `      it rewrites ${q(path.join(roleDir, '.claude', 'settings.local.json'))}, CLAUDE.local.md and .delivery-role.json, and where they differ the .delivery-managed-* files, the experts it installed earlier and has since retired (removed), the project launcher ${q(launcher)} and the team directory's .gitignore; each file it changes is first kept as <file>.bak-${date}; ${cloneNote}; the product checkout is not touched`);
            if (!await confirm(`    Re-prepare ${instance}?`)) { refused(`${instance} left as it was`); continue; }
            // the prompt can wait for hours: the clone is checked again now, before any backup or write
            const nowLink = [roleDir, path.join(roleDir, '.claude'), clone, ...files].find((f) => PROOF.linkProblem(f));
            const nowBad = nowLink ? `${q(nowLink)} is a symlink` : cloneProblem(clone);
            if (nowBad) { refused(`${instance}: ${nowBad}: it changed while the question was open; nothing was changed`); continue; }
            // the three files it always rewrites are kept first; one copy that fails ends the step with nothing changed
            const before = snapshot(roleDir, root);
            const always = files.slice(0, 3).filter((f) => f in before);
            const kept = {};
            try { for (const f of always) kept[f] = backup(f, date, fsx); } catch (err) {
              for (const b of Object.values(kept)) { try { fs.unlinkSync(b); } catch (e) { /* stays */ } }
              refused(`${instance}: a backup could not be made (${first(err)}); nothing was changed`); continue;
            }
            if (always.length) say(`    backups made before any write: ${Object.values(kept).map(q).join(', ')}`);
            let failure = null;
            try { prepareRole({ projectRoot: root, instance, teamDir: path.dirname(roleDir), pluginRoot, env, guard: (dir) => { const why = PROOF.linkProblem(dir) ? `${dir} is a symlink` : cloneProblem(dir); if (why) throw new Error(`${why}: it changed after the question; left alone`); } }); } catch (err) { failure = err; }
            // the clone is read once more: one that changed during the step is not this run's to describe or undo
            const postClone = failure ? null : cloneProblem(clone);
            if (postClone) failure = new Error(`it changed during the step (${postClone}); not done`);
            const after = snapshot(roleDir, root);
            const undo = [];
            const created = [];
            let lost = null;
            const removedFiles = [];
            let createdClone = null;
            for (const f of Object.keys(after)) {
              if (isBak(f)) continue;
              if (!(f in before)) { created.push(f); continue; }
              if (Buffer.compare(before[f], after[f]) === 0) { if (kept[f]) { try { fs.unlinkSync(kept[f]); } catch (err) { /* stays */ } } continue; }
              if (kept[f]) { undo.push(`cp ${q(kept[f])} ${q(f)}`); continue; }
              try { undo.push(`cp ${q(backupBytes(f, before[f], date, fsx))} ${q(f)}`); } catch (err) { lost = `${f} changed and its backup failed (${first(err)})`; }
            }
            // a file the re-prepare removed (a retired expert): kept from the bytes read before
            for (const f of Object.keys(before)) {
              if (f in after || isBak(f)) continue;
              try { undo.push(`cp ${q(backupBytes(f, before[f], date, fsx))} ${q(f)}`); } catch (err) { lost = `${f} was removed and its backup failed (${first(err)})`; }
              created.push(null);
              removedFiles.push(f);
            }
            if (hasClone && origin !== null && !cloneProblem(clone)) { const now = gitOut(clone, 'remote', 'get-url', 'origin'); if (now !== origin) undo.push(`git -C ${q(clone)} remote set-url origin ${q(origin)}`); }
            if (!hasClone && !cloneProblem(clone) && fs.existsSync(path.join(clone, '.git'))) createdClone = clone;
            const changed = [...undo.map((u) => `undo: ${u}`), ...created.filter(Boolean).map((c) => `created: ${c} (undo: rm ${q(c)})`), ...removedFiles.map((f) => `removed: ${f} (kept as a backup above)`), ...(createdClone ? [`created: ${createdClone} (undo: rm -r ${q(createdClone)})`] : []), ...(lost ? [`warning: ${lost}`] : [])];
            if (failure) { refused(`${instance}: ${first(failure)}`); if (changed.length) { ok(['it had already changed:', ...changed]); touched.push(`settings ${instance}`); } continue; }
            ok([`changed: ${instance} re-prepared`, ...changed]);
            done.push(`settings ${instance}`);
          }
        }

        // 4. a plugin-written unit or timer out of date, then 5. one not installed (only on the product's name)
        for (const [key, rs] of groups) if (!rs.some((r) => r.state === 'not installed')) { await step(rs); groups.delete(key); }
        for (const rs of groups.values()) await step(rs);

        // 6. sessions on an older plugin: each idle one is shown with what the start pass's restart would do for
        // it (a dry run of that pass), and restarted by that pass on a typed yes, for that instance only
        if (sessions.length) {
          const revive = deps.revive || require('../team-revive.js').revive;
          let team = null;
          try { team = require('./manifest.js').loadManifest(root).team; } catch (err) { team = null; }
          for (const r of sessions) {
            const instance = r.act.instance;
            if (!plain(instance)) { refused(`${JSON.stringify(String(instance))} is not a plain instance id, so it is skipped`); continue; }
            if (!team) { refused(`${instance}: the team manifest could not be read, so no restart is offered; restart it yourself ${r.fix}`); continue; }
            if (!r.act.idle) { say(`  ${r.item}: it is ${r.act.state || 'busy'}; a session is restarted only when idle between turns, so it is left; run --migrate --apply again when it is idle`); continue; }
            const ops = deps.reviveOps ? deps.reviveOps(root) : realOps(root);
            let plan;
            try { plan = revive(root, team, { start: true, dryRun: true, force: [instance], env, home: deps.home, ...ops }); } catch (err) { refused(`${instance}: what a restart would do could not be read (${first(err)}); restart it yourself ${r.fix}`); continue; }
            const it = ((plan.a && plan.a.stale) || []).find((x) => x.instance === instance);
            const line = lineFor(plan, instance);
            if (!it || it.stale.skip || it.stale.held || !plan.a.restart) { say(`  ${r.item}: not offered: ${line || 'the start pass does not list it as a session to restart'}; restart it yourself ${r.fix}`); continue; }
            say(`  ${r.item}: ${line}`, `    there is no undo: the old session ends and a new one starts on the installed plugin; nothing else is started or restarted`);
            if (!await confirm(`    Restart ${instance}?`)) { refused(`${instance} left running as it was`); continue; }
            // the prompt can wait for hours: the plan is read again, and a session that is no longer on an older
            // plugin (another pass restarted it meanwhile) or is now held or skipped is not restarted on that yes
            let again;
            try { again = revive(root, team, { start: true, dryRun: true, force: [instance], env, home: deps.home, ...ops }); } catch (err) { refused(`${instance}: what a restart would do could not be read again (${first(err)}); nothing was changed`); continue; }
            const now = ((again.a && again.a.stale) || []).find((x) => x.instance === instance);
            const PV = require('./plugin-version.js');
            if (!now || now.stale.skip || now.stale.held || !again.a.restart || !now.stale.version || !now.stale.installed || PV.compare(now.stale.version, now.stale.installed) !== -1) { refused(`${instance}: it changed while the question was open (${lineFor(again, instance) || 'no longer a session to restart'}); nothing was changed`); continue; }
            let res;
            try { res = revive(root, team, { start: true, force: [instance], restartOnly: [instance], env, home: deps.home, cwd: root, ...ops }); } catch (err) { refused(`${instance}: ${first(err)}`); continue; }
            const x = res.restarted && res.restarted[instance];
            if (res.a && res.a.locked) refused(`${instance}: another start pass holds the start lock; not restarted now, run --migrate --apply again`);
            else if (x && x.failed) { refused(`${instance}: restarted, then ${x.why}`); touched.push(`session ${instance}`); }
            else if (x && x.why && x.stopped) { refused(`${instance}: ${x.why}`); ok([`changed: ${instance}'s old session ${x.stopped === true ? 'was stopped and no new one runs' : 'may have been stopped'}; the next start pass starts it, or run start.js --project ${q(root)} --launch`]); touched.push(`session ${instance}`); }
            else if (x && x.why) refused(`${instance}: ${x.why}`);
            else if (x && x.unit) { ok([`changed: ${instance} restarted through ${x.unit}`]); done.push(`session ${instance}`); }
            else if (x && x.pid) { ok([`changed: ${instance} restarted (pid ${x.pid}, log ${x.log})`]); done.push(`session ${instance}`); }
            else refused(`${instance}: ${lineFor(res, instance) || 'the start pass did not restart it'}`);
          }
        }
        // 7. a stale holder (team-runtime-25): an idle session not live on the roster that holds its role's one
        // place, whatever plugin it runs. Shown with what the start pass would do for it and the lost-messages
        // warning, replaced on a typed yes (default no) by that pass for that instance alone, and only when a
        // fresh read of the sessions and the roster still finds it a stale holder.
        if (holders.length) {
          const revive = deps.revive || require('../team-revive.js').revive;
          const OS = require('./one-session.js');
          let team = null;
          try { team = require('./manifest.js').loadManifest(root).team; } catch (err) { team = null; }
          for (const r of holders) {
            const instance = r.act.instance;
            if (!plain(instance)) { refused(`${JSON.stringify(String(instance))} is not a plain instance id, so it is skipped`); continue; }
            if (!team) { refused(`${instance}: the team manifest could not be read, so no replace is offered`); continue; }
            const ops = deps.reviveOps ? deps.reviveOps(root) : realOps(root);
            let plan;
            try { plan = revive(root, team, { start: true, dryRun: true, force: [instance], env, home: deps.home, ...ops }); } catch (err) { refused(`${instance}: what a replace would do could not be read (${first(err)})`); continue; }
            const it = ((plan.a && plan.a.stale) || []).find((x) => x.instance === instance);
            const line = lineFor(plan, instance);
            if (!it || it.stale.skip || it.stale.held || !plan.a.restart) { say(`  ${r.item}: stale holder, not offered: ${line || 'the start pass does not list it as a session to restart'}`); continue; }
            say(`  ${r.item}: stale holder: ${line}`, `    ${OS.lostWarning(instance)}`, '    there is no undo: the old session ends and a new one starts; nothing else is started or restarted');
            if (!await confirm(`    Replace ${instance}?`)) { refused(`${instance} left running as it was`); continue; }
            // the prompt can wait for hours: replaced only if it is still the stale holder it was
            let live = null;
            try { live = deps.relist ? deps.relist() : require('../host-manager.js').sessionsNow({ env }); } catch (err) { live = null; }
            let roster = null;
            try { const rr = require('./roster.js').readRoster(root); roster = rr.recovered_from ? null : rr.instances; } catch (err) { roster = null; }
            const roleDir = (roster && roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
            const still = roster ? OS.staleHolder(instance, { roleDir, live, prefix: team.prefix, roster, staleMs: OS.staleMsOf(root), now: deps.now ? Date.parse(deps.now) : Date.now() }) : null;
            if (!still || still.sessionId !== r.act.session) { refused(`${instance}: it changed while the question was open (${live === null ? 'the open sessions could not be listed again' : roster === null ? 'the roster could not be read again' : 'it is no longer a stale holder'}); nothing was changed`); continue; }
            let res;
            try { res = revive(root, team, { start: true, force: [instance], replaceOnly: [instance], env, home: deps.home, cwd: root, ...ops }); } catch (err) { refused(`${instance}: ${first(err)}`); continue; }
            const x = res.restarted && res.restarted[instance];
            if (res.a && res.a.locked) refused(`${instance}: another start pass holds the start lock; not replaced now, run --migrate --apply again`);
            else if (x && x.failed) { refused(`${instance}: replaced, then ${x.why}`); touched.push(`stale holder ${instance}`); }
            else if (x && x.why && x.stopped) { refused(`${instance}: ${x.why}`); ok([`changed: ${instance}'s old session ${x.stopped === true ? 'was stopped and no new one runs' : 'may have been stopped'}; the next start pass starts it, or run start.js --project ${q(root)} --launch`]); touched.push(`stale holder ${instance}`); }
            else if (x && x.why) refused(`${instance}: ${x.why}`);
            else if (x && x.unit) { ok([`changed: ${instance} replaced through ${x.unit}`]); done.push(`stale holder ${instance}`); }
            else if (x && x.pid) { ok([`changed: ${instance} replaced (pid ${x.pid}, log ${x.log})`]); done.push(`stale holder ${instance}`); }
            else refused(`${instance}: ${lineFor(res, instance) || 'the start pass did not replace it'}`);
          }
        }
      } finally { lock.release(); if (io.offLock) io.offLock(lock); }
    }
  } catch (err) {
    if (!(err instanceof Ended)) throw err;
    say('', `Input ended; nothing further was applied.${done.length ? ` Changed so far: ${done.join('; ')}.` : ''}${touched.length ? ` Not done, but changed in part: ${touched.join('; ')}.` : ''}`);
    return { code: 0, done };
  }
  const partly = touched.length ? ` Not done, but changed in part (see above): ${touched.join('; ')}.` : '';
  say('', done.length ? `Changed: ${done.join('; ')}.${partly} Run start.js --migrate again to read the result.` : touched.length ? `Nothing was completed.${partly}` : 'Nothing was changed.');
  return { code: 0, done };
}

// The front door's step. A hand-written listener is named and never touched; the writer is host-manager.js
// install-front-door (deps.installFrontDoor in a test), which writes only its own unit and directory.
async function frontDoorStep(fd, { roots, deps, say, confirm, refused, ok, done, touched, date, fsx }) {
  if (!fd || !fd.plan || !['absent', 'out of date'].includes(fd.state)) return;
  const { s, body, undo } = fd.plan;
  const install = fd.state === 'absent';
  // installing it is the owner's choice, as for any missing unit (step 5): asked only when named
  if (install && !(deps.install || []).includes(FRONT_DOOR)) { say('', `  front door (${fd.label}): not offered: installing it is your choice; to be asked, run again with --install ${FRONT_DOOR}`); return; }
  say('', '== front door ==',
    `  front door (${fd.label}): ${install ? 'not installed' : `${s.unit} differs from the text this version writes`}. It is ${s.host}'s one Remote Control server that belongs to no role and takes new sessions from the Claude app, each in its own worktree; it is not counted against budget.role_servers_cap.`,
    `    it will run: ${fd.plan.command}`,
    `    in ${q(s.dir)}, outside every role directory (made a git repository with one empty commit)`,
    ...(fd.hand && fd.hand.length ? [`    left alone: ${fd.hand.join(', ')} (a listener unit the plugin did not write; not edited, stopped or disabled)`] : []),
    `    it will write ${q(s.file)}:`, ...body.trimEnd().split('\n').map((l) => `      ${l}`),
    '    then: systemctl --user daemon-reload; systemctl --user enable --now ' + s.unit,
    `    undo, in order:${install ? '' : ` (the old unit is first kept as ${q(s.file)}.bak-${date})`}`, ...undo.map((c) => `      ${c}`));
  // a record made on another host approves that host's front door, not this one's
  const rec = deps.ownerRecord;
  const elsewhere = rec && rec.host !== s.host ? `the owner record ${rec.id} was made on ${rec.host || 'an unknown host'}, not ${s.host}` : null;
  if (!await confirm(`    ${install ? 'Install' : 'Rewrite'} the front door ${s.unit} on ${s.host}?`, FRONT_DOOR, elsewhere)) { refused(`front door ${install ? 'not installed' : 'left as it was'}`); return; }
  if (PROOF.linkProblem(s.file)) { refused(`front door: ${q(s.file)} is a symlink, so it is left alone and nothing is written`); return; }
  let kept = null;
  if (!install) { try { kept = backup(s.file, date, fsx); } catch (err) { refused(`front door: a backup could not be made (${first(err)}); nothing was changed`); return; } }
  let r;
  try { r = (deps.installFrontDoor || require('../host-manager.js').installFrontDoor)(path.resolve(roots[0] || '.'), rec ? { ownerRecord: rec.id } : {}, { env: deps.env, home: deps.home, hostname: deps.hostname, exec: deps.sd, has: deps.has, sdFetch: deps.sdFetch, git: deps.git }); } catch (err) { r = { code: 1, out: first(err), wrote: [] }; }
  if (r.code !== 0) { refused(`front door: ${String(r.out).split('\n').pop()}`); if (r.attempted) { ok(['it may have changed:', ...undo.map((c) => `undo: ${c}`)]); touched.push('front door'); } return; }
  ok([`changed: front door ${install ? 'installed' : 'rewritten'} (${s.unit})${rec ? ` on the owner's record ${rec.id}` : ''}`, ...(kept ? [`undo: cp ${q(kept)} ${q(s.file)}`] : undo.map((c) => `undo: ${c}`))]);
  done.push('front door');
}

// The terminal side: readline for the typed lines, and the signals. `ask` is the one source of an answer.
// opts: stdin, stdout, exit (process.exit, in a test a recorder), signals (the process, in a test an emitter).
async function runApply(roots, deps, { stdin = process.stdin, stdout = process.stdout, exit = (c) => process.exit(c), proc = process, now, createInterface = require('readline').createInterface } = {}) {
  // on the owner's record nothing is read from a terminal (there may be none): the run says what it does, a
  // signal still releases the locks and ends it with nothing further applied
  if (deps.ownerRecord) {
    const held = new Set();
    const out = (l) => { try { stdout.write(`${l}\n`); } catch (err) { /* the output is gone */ } };
    const release = () => { for (const l of held) { try { l.release(); } catch (err) { /* gone */ } } held.clear(); };
    const sig = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
    const hs = Object.fromEntries(Object.entries(sig).map(([n, c]) => [n, () => { release(); out(`\n${n}; nothing further was applied.`); exit(c); }]));
    for (const [n, h] of Object.entries(hs)) proc.on(n, h);
    proc.on('exit', release);
    try {
      return await applyMigrate(roots, deps, { ask: async () => null, say: out, now, onLock: (l) => held.add(l), offLock: (l) => held.delete(l) });
    } finally {
      for (const [n, h] of Object.entries(hs)) proc.removeListener(n, h);
      proc.removeListener('exit', release);
      release();
    }
  }
  const rl = createInterface({ input: stdin, output: stdout });
  let closed = false;
  let waiting = null;
  rl.on('close', () => { closed = true; if (waiting) { const w = waiting; waiting = null; w(null); } });
  const locks = new Set();
  const say = (l) => { try { stdout.write(`${l}\n`); } catch (err) { /* the terminal is gone */ } };
  const bye = (code, why) => () => {
    for (const l of locks) { try { l.release(); } catch (err) { /* gone */ } }
    locks.clear();
    say(`\n${why}; nothing further was applied.`);
    try { rl.close(); } catch (err) { /* closed */ }
    exit(code);
  };
  const quietSay = (l) => { try { stdout.write(`${l}\n`); } catch (err) { /* the terminal is gone */ } };
  let leaving = false;
  const gone = (why) => () => {
    if (leaving) return;
    leaving = true;
    for (const l of locks) { try { l.release(); } catch (err) { /* gone */ } }
    locks.clear();
    quietSay(`\n${why}; nothing further was applied.`);
    exit(129);
  };
  const handlers = { SIGINT: bye(130, 'Interrupted'), SIGTERM: bye(143, 'Terminated'), SIGHUP: bye(129, 'The terminal closed') };
  for (const [s, h] of Object.entries(handlers)) proc.on(s, h);
  rl.on('SIGINT', handlers.SIGINT);
  // a closed terminal: reading or the raw-mode switch fails with EIO; the lock goes and the run ends without a stack trace
  const closedTerminal = gone('The terminal closed');
  for (const x of [rl, stdin, stdout]) x.on('error', closedTerminal);
  const onUncaught = (err) => { if (err && err.code === 'EIO' && (err.syscall === 'read' || err.syscall === 'setRawMode')) closedTerminal(); else { for (const l of locks) { try { l.release(); } catch (e) { /* gone */ } } throw err; } };
  proc.on('uncaughtException', onUncaught);
  const onExit = () => { for (const l of locks) { try { l.release(); } catch (err) { /* gone */ } } };
  proc.on('exit', onExit);
  const ask = (qn) => new Promise((resolve) => { if (closed) { resolve(null); return; } waiting = resolve; rl.question(qn, (a) => { waiting = null; resolve(a); }); });
  try {
    return await applyMigrate(roots, deps, { ask, say, now, onLock: (l) => locks.add(l), offLock: (l) => locks.delete(l) });
  } finally {
    for (const [s, h] of Object.entries(handlers)) proc.removeListener(s, h);
    proc.removeListener('uncaughtException', onUncaught); proc.removeListener('exit', onExit);
    for (const l of locks) l.release();
    if (!closed) rl.close();
  }
}

module.exports = { FRONT_DOOR, applyMigrate, runApply, ownerRecordFor, backup, backupBytes, lockOf, isApplyRun, yes };
