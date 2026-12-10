// scripts/lib/migrate-apply.js — start.js --migrate --apply, first half. It runs the same report as --migrate
// (lib/migrate.js), then offers two steps, each on its own, each only on a typed yes: (3) re-prepare each role
// directory whose settings differ from what prepare-role.js writes now, and (6) restart the idle sessions that
// run an older plugin through the existing idle-only restart (watchdog.js defaultRevive: it starts no missing
// role). A session that is not idle is listed and left; one that never registered is named, with how and by
// whom it is restarted. Launcher, shim, unit and timer rewrites (2, 4, 5) are only reported here: a later
// release applies them. A row the report calls hand-written or unknown is never offered. The only source of an
// answer is the owner's typed line (`ask`): no flag or variable answers for them, and a terminal is required.
// The prompt is asynchronous (readline), so Ctrl-C, SIGTERM and SIGHUP are handled while it waits: the lock is
// released and the run exits 130, 143 or 129; end of input ends the run with nothing further applied.
const fs = require('fs');
const path = require('path');
const M = require('./manifest.js');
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
const isBak = (f) => /\.bak-\d{4}-\d{2}-\d{2}(-\d+)?$/.test(f);

// deps: the report's (env, home, sd, hasSystemctl, live, pluginRoot, installed, userEnabled, pluginRow, systemDirs)
// plus revive (a test's: (root, team) -> lines), migrateReport, applyRun, fsx. io: ask(question) -> Promise of the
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
  const confirm = async (qn) => { const a = await io.ask(`${qn} [y/N] `); if (a === null) throw new Ended(); return yes(a); };
  const refused = (what) => say(`    not done: ${what}`);
  const ok = (lines) => { for (const l of lines) say(`    ${l}`); };

  try {
    for (const p of report.products) {
      const settings = p.rows.filter((r) => r.state === 'out of date' && r.act && r.act.kind === 'settings');
      const sessions = p.rows.filter((r) => r.state === 'older session' && r.act && r.act.kind === 'session');
      const unregistered = p.rows.filter((r) => r.state === 'not registered' && r.act);
      const reportOnly = p.rows.filter((r) => r.fix && (r.state === 'out of date' || r.state === 'not installed') && !(r.act && (r.act.kind === 'settings' || r.act.kind === 'session')));
      say('', `== ${p.name} (${p.root}) ==`);
      for (const r of reportOnly) say(`  ${r.item} (${r.state}): reported only: applying this comes in a later release; the fix command above stays`);
      if (!settings.length && !sessions.length && !unregistered.length) { say('  Nothing here this release applies.'); continue; }
      const root = p.root;
      const lock = lockOf(root, { applyRun: deps.applyRun, fsx });
      if (lock.held) { say(`  another --migrate --apply is running for it (pid ${lock.held}, lock ${lock.file}); skipped. If that process is not an apply run, remove ${q(lock.file)} and run again`); continue; }
      if (io.onLock) io.onLock(lock);
      try {
        let team = null;
        try { team = M.loadManifest(root).team; } catch (err) { team = null; }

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
            const linked = [roleDir, path.join(roleDir, '.claude'), ...files].map((f) => PROOF.linkProblem(f)).find(Boolean);
            if (linked) { refused(`${instance}: ${linked}, so it is left alone`); continue; }
            // a re-prepare also rewrites the project launcher when its text differs: only the plugin's own text
            const lt = readOrNull(launcher);
            const want = L.launcherBody(root, pluginRoot);
            const foreign = lt !== null && lt !== want ? PROOF.bodyProblem(lt, { kind: 'launcher', root, current: want }) : null;
            if (foreign) { refused(`${instance}: ${q(launcher)} is not the plugin's own text (${foreign}) and a re-prepare would replace it, so it is left alone`); continue; }
            say(`    ${instance}: it will call prepareRole({ projectRoot: ${q(root)}, instance: ${q(instance)}, teamDir: ${q(path.dirname(roleDir))} }) (the code behind prepare-role.js --project ${q(root)} --instance ${q(instance)}); no command is run`,
              `      it rewrites ${q(path.join(roleDir, '.claude', 'settings.local.json'))}, CLAUDE.local.md and .delivery-role.json, and where they differ the .delivery-managed-* files, the project launcher ${q(launcher)} and the team directory's .gitignore; each file it changes is first kept as <file>.bak-${date}; in the role's project clone it only resets the origin address to the project's own, and a missing clone is made; the product checkout is not touched`);
            if (!await confirm(`    Re-prepare ${instance}?`)) { refused(`${instance} left as it was`); continue; }
            // the three files it always rewrites are kept first; one copy that fails ends the step with nothing changed
            const before = snapshot(roleDir, root);
            const always = files.slice(0, 3).filter((f) => f in before);
            const kept = {};
            try { for (const f of always) kept[f] = backup(f, date, fsx); } catch (err) {
              for (const b of Object.values(kept)) { try { fs.unlinkSync(b); } catch (e) { /* stays */ } }
              refused(`${instance}: a backup could not be made (${first(err)}); nothing was changed`); continue;
            }
            let failure = null;
            try { prepareRole({ projectRoot: root, instance, teamDir: path.dirname(roleDir), pluginRoot, env }); } catch (err) { failure = err; }
            const after = snapshot(roleDir, root);
            const undo = [];
            const created = [];
            let lost = null;
            for (const f of Object.keys(after)) {
              if (isBak(f)) continue;
              if (!(f in before)) { created.push(f); continue; }
              if (Buffer.compare(before[f], after[f]) === 0) { if (kept[f]) { try { fs.unlinkSync(kept[f]); } catch (err) { /* stays */ } } continue; }
              if (kept[f]) { undo.push(`cp ${q(kept[f])} ${q(f)}`); continue; }
              try { undo.push(`cp ${q(backupBytes(f, before[f], date, fsx))} ${q(f)}`); } catch (err) { lost = `${f} changed and its backup failed (${first(err)})`; }
            }
            const changed = [...undo.map((u) => `undo: ${u}`), ...created.map((c) => `created: ${c} (undo: rm ${q(c)})`), ...(lost ? [`warning: ${lost}`] : [])];
            if (failure) { refused(`${instance}: ${first(failure)}`); if (changed.length) ok(['it had already changed:', ...changed]); continue; }
            ok([`changed: ${instance} re-prepared`, ...changed]);
            done.push(`settings ${instance}`);
          }
        }

        // 6. sessions on an older plugin: the idle ones through the existing idle-only restart; the rest named
        for (const r of sessions.filter((x) => !x.act.idle)) say(`  ${r.item}: left running: it is not idle (${r.act.state || 'status not known'}); restart it later ${r.fix}`);
        for (const r of unregistered) say(`  ${r.item}: left running: it is not on the roster, so no restart rule reaches it; it must be restarted ${r.fix}`);
        const idle = sessions.filter((r) => r.act.idle && plain(r.act.instance));
        for (const r of sessions.filter((x) => x.act.idle && !plain(x.act.instance))) say(`  ${JSON.stringify(String(r.act.instance))} is not a plain instance id, so its session is skipped`);
        if (idle.length) {
          const names = idle.map((r) => r.act.instance);
          say(`  restart the idle session${names.length > 1 ? 's' : ''} of ${names.map(q).join(', ')} onto the installed plugin: it will call the watchdog's idle-only restart for ${q(root)} (defaultRevive with only: [], so no missing role is started); it reads the open sessions again just before each stop and skips one that became busy, and a session a user unit serves is restarted with systemctl --user restart <that unit>; it restarts every idle session of this team on an older plugin`);
          if (!await confirm('  Restart them?')) refused('sessions left as they were');
          else {
            try {
              const lines = await (deps.revive || ((rt, tm) => require('../watchdog.js').defaultRevive(rt, { team: tm, env, dryRun: false, live: deps.live, exec: deps.sd, deps: { only: [], ...(deps.reviveDeps || {}) } })))(root, team);
              ok([...(lines || []), 'undo: none needed; a restarted session resumes from its roster entry and the beads record']);
              done.push('sessions');
            } catch (err) { refused(`restart: ${first(err)}`); }
          }
        }
      } finally { lock.release(); if (io.offLock) io.offLock(lock); }
    }
  } catch (err) {
    if (!(err instanceof Ended)) throw err;
    say('', `Input ended; nothing further was applied.${done.length ? ` Changed so far: ${done.join('; ')}.` : ''}`);
    return { code: 0, done };
  }
  say('', done.length ? `Changed: ${done.join('; ')}. Run start.js --migrate again to read the result.` : 'Nothing was changed.');
  return { code: 0, done };
}

// The terminal side: readline for the typed lines, and the signals. `ask` is the one source of an answer.
// opts: stdin, stdout, exit (process.exit, in a test a recorder), signals (the process, in a test an emitter).
async function runApply(roots, deps, { stdin = process.stdin, stdout = process.stdout, exit = (c) => process.exit(c), proc = process, now } = {}) {
  const readline = require('readline');
  const rl = readline.createInterface({ input: stdin, output: stdout });
  let closed = false;
  let waiting = null;
  rl.on('close', () => { closed = true; if (waiting) { const w = waiting; waiting = null; w(null); } });
  const locks = new Set();
  const say = (l) => stdout.write(`${l}\n`);
  const bye = (code, why) => () => {
    for (const l of locks) { try { l.release(); } catch (err) { /* gone */ } }
    locks.clear();
    say(`\n${why}; nothing further was applied.`);
    try { rl.close(); } catch (err) { /* closed */ }
    exit(code);
  };
  const handlers = { SIGINT: bye(130, 'Interrupted'), SIGTERM: bye(143, 'Terminated'), SIGHUP: bye(129, 'The terminal closed') };
  for (const [s, h] of Object.entries(handlers)) proc.on(s, h);
  rl.on('SIGINT', handlers.SIGINT);
  const ask = (qn) => new Promise((resolve) => { if (closed) { resolve(null); return; } waiting = resolve; rl.question(qn, (a) => { waiting = null; resolve(a); }); });
  try {
    return await applyMigrate(roots, deps, { ask, say, now, onLock: (l) => locks.add(l), offLock: (l) => locks.delete(l) });
  } finally {
    for (const [s, h] of Object.entries(handlers)) proc.removeListener(s, h);
    for (const l of locks) l.release();
    if (!closed) rl.close();
  }
}

module.exports = { applyMigrate, runApply, backup, backupBytes, lockOf, isApplyRun, yes };
