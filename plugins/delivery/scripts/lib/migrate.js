// scripts/lib/migrate.js — start.js --migrate, the report half: what a new plugin version leaves stale or
// not installed on this host, per product. Read-only: it reads files and asks systemctl `show` (and
// `--version`) and never writes a file, a unit, a timer, a settings entry or a session. Each row's source
// is read once; a source that cannot be read is "unknown", never "fine". The plugin's own units are
// compared with the text this version would write (the builders behind `host-manager.js install-role`,
// `host-manager.js install` and `watchdog.js install`); a unit the plugin did not write is reported and
// never touched; a unit that is not there is "not installed", the owner's choice per product, not a fault.
// Each row names the existing command that fixes it. A file at one of the plugin's own names that is not whole
// plugin text (lib/migrate-proof.js) is reported as hand-written and left alone.
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('./manifest.js');
const HM = require('./host-manager.js');
const R = require('./team-revive.js');
const PV = require('./plugin-version.js');
const OS = require('./one-session.js');
const L = require('./launcher.js');

const first = (err) => String((err && err.message) || err).split('\n')[0];
// run a read; a failure is an unknown row's reason
const attempt = (fn) => { try { return { value: fn() }; } catch (err) { return { unknown: first(err) }; } };
const row = (item, state, detail, fix, act) => ({ item, state, detail, ...(fix ? { fix } : {}), ...(act ? { act } : {}) });
// out of date, older session, not registered, unknown and hand-written ask the owner to look; "not installed"
// is reported but is not out of date
const ATTENTION = new Set(['out of date', 'older session', 'stale holder', 'not registered', 'unknown', 'hand-written', 'skipped']);
// An instance id becomes a directory name, a unit name and a word in a command: only a plain name is used
// anywhere; any other is skipped with a note and never printed bare.
const ID = /^[a-z0-9][a-z0-9-]*$/;

const PROOF = require('./migrate-proof.js');

// systemctl --user show for one unit: { loaded, enabled, active } or { unknown }
function unitNow(sd, unit) {
  const r = attempt(() => HM.parseShow(sd('systemctl', ['--user', 'show', '-p', 'LoadState', '-p', 'ActiveState', '-p', 'UnitFileState', unit])));
  if (r.unknown) return { unknown: r.unknown };
  const s = r.value;
  return { loaded: s.LoadState !== undefined && s.LoadState !== 'not-found', enabled: s.UnitFileState || 'unknown', active: s.ActiveState || 'unknown' };
}

// The files a plugin-written unit set would hold, against the disk: 'current', 'not installed' (none is
// there), 'out of date' (one differs or is missing), or 'unknown' (one cannot be read).
function compareFiles(files) {
  const differ = [];
  let missing = 0;
  for (const f of files) {
    let disk;
    try { disk = fs.readFileSync(f.file, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') { missing++; differ.push(path.basename(f.file)); continue; }
      return { state: 'unknown', detail: `${f.file} cannot be read (${first(err)})` };
    }
    if (disk !== f.body) differ.push(path.basename(f.file));
  }
  if (missing === files.length) return { state: 'not installed' };
  return differ.length ? { state: 'out of date', detail: `${differ.join(', ')} differ${differ.length === 1 ? 's' : ''} from the text this version writes` } : { state: 'current' };
}

// One plugin-written unit set: the files compared, then the state of the unit that matters.
function unitRows(item, files, unit, sd, fix, why, ctx = {}) {
  const c = compareFiles(files);
  const now = unit && sd ? unitNow(sd, unit) : null;
  const st = now && !now.unknown && now.loaded ? ` (${now.enabled}, ${now.active})` : '';
  // what --migrate --apply runs for this row: the fix command, the files it writes (kept first) and the unit's state
  const act = ctx.act ? { ...ctx.act, files: files.map((f) => f.file), unit: unit || null, enabled: now && !now.unknown && now.loaded ? now.enabled : null, active: now && !now.unknown && now.loaded ? now.active : null } : null;
  if (c.state === 'not installed') return row(item, 'not installed', `${unit || 'it'} is not installed; installing it is your choice for this product${why ? ` (${why})` : ''}`, fix, act);
  if (c.state === 'unknown') return row(item, 'unknown', c.detail);
  if (c.state === 'out of date' || c.state === 'current') {
    // a file at the plugin's own name is the plugin's only when it is whole: a symlink, a drop-in, or text outside
    // the whitelist is somebody's own, and left alone
    const foreign = files.map((f) => {
      let t = null;
      try { t = fs.readFileSync(f.file, 'utf8'); } catch (err) { t = null; }
      return { f, t, why: PROOF.linkProblem(f.file) || PROOF.dropinProblem(f.file, { systemDirs: ctx.systemDirs, env: ctx.env, home: ctx.home }) || (t !== null && t !== f.body ? PROOF.unitProblem(t, { expected: f.body, roots: ctx.roots, pluginDirs: ctx.pluginDirs, home: ctx.home }) : null) };
    }).filter((x) => x.why);
    if (foreign.length) return row(item, 'hand-written', `${foreign.map((x) => path.basename(x.f.file)).join(', ')} is not the plugin's own (${foreign[0].why}): it is left alone`);
  }
  if (now && now.unknown) return row(item, 'unknown', `${c.state === 'out of date' ? `${c.detail}; ` : ''}systemctl could not be read (${now.unknown})`, c.state === 'out of date' ? fix : undefined);
  if (c.state === 'out of date') return row(item, 'out of date', `${c.detail}${st}`, fix, act);
  return row(item, 'current', `${unit || 'unit'} matches this version${st}`);
}

// The wanted lane rules the settings lack, split: a rule present under another plugin root (it names the
// old plugin path, and is rewritten by a re-prepare) against one that is really new. -> { old: [roots], fresh: [names] }
function splitRules(lacking, have, pluginRoot) {
  const old = new Set();
  const fresh = [];
  for (const r of lacking) {
    const i = r.indexOf(pluginRoot);
    if (i >= 0) {
      const head = r.slice(0, i);
      const tail = r.slice(i + pluginRoot.length);
      const hit = have.find((h) => h !== r && h.length > head.length + tail.length && h.startsWith(head) && h.endsWith(tail));
      if (hit) { old.add(hit.slice(head.length, hit.length - tail.length)); continue; }
    }
    fresh.push(r.replace(/^Bash\(/, '').replace(/:\*\)$/, '').replace(`${pluginRoot}/scripts/`, ''));
  }
  return { old: [...old].sort(), fresh };
}

// What differs in one prepared role directory's settings, as text (null: nothing), or { unknown }.
function settingsDiff(roleDir, wanted, { pluginRoot, userEnabled }) {
  let have;
  try { have = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')); } catch (err) {
    return err.code === 'ENOENT' ? 'no .claude/settings.local.json' : { unknown: `settings cannot be read (${first(err)})` };
  }
  const diffs = [];
  const allow = Array.isArray(have.permissions && have.permissions.allow) ? have.permissions.allow : [];
  const lacking = wanted.allow.filter((r) => !allow.includes(r));
  if (lacking.length) {
    const { old, fresh } = splitRules(lacking, allow, pluginRoot);
    if (old.length) diffs.push(`lane rules name the old plugin path ${old.join(', ')}`);
    if (fresh.length) diffs.push(`new lane rules: ${fresh.slice(0, 4).join(', ')}${fresh.length > 4 ? `, and ${fresh.length - 4} more` : ''}`);
    else diffs.push('no lane rule is new');
  }
  const env = have.env || {};
  const envKeys = Object.keys(wanted.env).filter((k) => env[k] !== wanted.env[k]);
  if (envKeys.length) diffs.push(`env keys differ: ${envKeys.join(', ')}`);
  // the plugin enabled at user scope serves every directory; a role's own entry matters only without it
  if (!userEnabled && !(have.enabledPlugins && have.enabledPlugins['delivery@ai-augmentation-systems'] === true)) diffs.push('the delivery plugin is enabled neither in this role\'s settings nor at user scope');
  if (((have.permissions || {}).defaultMode) !== wanted.defaultMode) diffs.push('permission mode');
  // the role gate's hooks (lib/role-hook.js): each entry this version writes is in the folder's settings as written
  // a hooks value the gate cannot be added beside is the user's to correct: preparing again would not change it
  const malformed = require('./role-hook.js').hooksProblem(have.hooks);
  if (malformed) return { unknown: `the role gate is not registered: ${malformed}${diffs.length ? `; also ${diffs.join('; ')}` : ''}` };
  const has = (event, group) => (Array.isArray((have.hooks || {})[event]) ? have.hooks[event] : []).some((g) => JSON.stringify(g) === JSON.stringify(group));
  if (Object.entries(wanted.hooks || {}).some(([event, groups]) => groups.some((g) => !has(event, g)))) diffs.push('the role gate is not registered as this version writes it');
  return diffs.length ? diffs.join('; ') : null;
}

// a recorded plugin path, as the owner reads it: one outside the plugin cache is said so (a checkout is a path an
// owner chose; the text is the plugin's, but a person should see where it points)
const recordedPath = (p) => (typeof p !== 'string' ? 'none' : /\/plugins\/cache\//.test(p) ? p : `${p}, which points outside the plugin cache`);
function shimRow(file, body, fix, root, act) {
  let disk;
  try { disk = fs.readFileSync(file, 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? null : row('watchdog job shim', 'unknown', `${file} cannot be read (${first(err)})`);
  }
  if (disk === body) return null;
  const hp = PROOF.linkProblem(file) || PROOF.bodyProblem(disk, { kind: 'shim', root, current: body });
  if (hp === PROOF.UNREADABLE) return row('watchdog job shim', 'unknown', `${hp}, so the shim was not compared`);
  if (hp) {
    // only the recorded-path line differs, and not as a plain path: not read, not trusted
    if (!PROOF.linkProblem(file) && PROOF.pathLineOnly(disk, body, root)) return row('watchdog job shim', 'unknown', `the plugin path it recorded when written cannot be read as a path (the line is malformed or was edited): it is left alone`);
    return row('watchdog job shim', 'hand-written', `${file} is not the plugin's own text (${hp}): it is left alone`);
  }
  const at = /^const AT_INSTALL = (".*");$/m;
  const was = at.exec(disk);
  const now = at.exec(body);
  if (was && now && disk.replace(at, '') === body.replace(at, '')) {
    return row('watchdog job shim', 'current', `it differs only in the plugin path it recorded when written (${recordedPath(JSON.parse(was[1]))}); the job finds the installed plugin at each run`);
  }
  return row('watchdog job shim', 'out of date', 'its text differs from what this version writes beyond the recorded plugin path', fix, act ? { ...act, files: [file], unit: null, enabled: null, active: null } : null);
}

// One product. deps: env, home, sd (exec for systemctl: (cmd, args) -> text, throws), hasSystemctl, live
// (the open sessions, or null when they cannot be listed), pluginRoot, installed (the installed version).
function productRows(root, deps) {
  const { env, home, sd, hasSystemctl, live, installed, userEnabled } = deps;
  const pluginRoot = path.resolve(deps.pluginRoot);
  const rows = [];
  const proofCtx = { roots: (deps.roots || [root]).map((r) => path.resolve(r)), pluginDirs: [pluginRoot, path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'plugins', 'cache')], systemDirs: deps.systemDirs, env, home };
  const launcher = L.launcherPath(root);
  const cmd = (script, args) => `node ${launcher} ${script} ${args}`;
  let team;
  try { team = M.loadManifest(root).team; if (!team || !Array.isArray(team.roles)) throw new Error('team.json has no roles list'); } catch (err) {
    return { name: path.basename(root), rows: [row('team', 'unknown', `the team at ${root} cannot be read (${first(err)}); nothing else was checked`)] };
  }
  // held on an earlier version, a session on a newer one is as much behind
  const TV = require('./team-versions.js');
  const target = require('./version-target.js').readTarget(env, home);
  const held = Boolean(target && target.version);
  let ran;
  const here = R.hostOf(env);
  const onHost = M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === here);
  const mine = onHost.filter((i) => ID.test(String(i.instance)));
  for (const i of onHost.filter((x) => !ID.test(String(x.instance)))) rows.push(row(`role ${JSON.stringify(String(i.instance))}`, 'skipped', 'its id is not a plain name (lowercase letters, digits and dashes): it is not checked and nothing is changed for it'));
  // the project launcher: rewritten only when its text differs; a missing one is the start pass's to write
  const lf = L.launcherPath(root);
  const lb = attempt(() => { try { return fs.readFileSync(lf, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } });
  if (lb.unknown) rows.push(row('launcher', 'unknown', `${lf} cannot be read (${lb.unknown})`));
  else if (lb.value !== null) {
    const cur = L.launcherBody(root, pluginRoot, env.CLAUDE_CONFIG_DIR);
    const hp = PROOF.linkProblem(lf) || (lb.value !== cur ? PROOF.bodyProblem(lb.value, { kind: 'launcher', root, current: cur }) : null);
    if (hp === PROOF.UNREADABLE) rows.push(row('launcher', 'unknown', `${hp}, so the launcher was not compared`));
    else if (hp) {
      if (!PROOF.linkProblem(lf) && PROOF.pathLineOnly(lb.value, cur, root)) rows.push(row('launcher', 'unknown', `${lf}: the paths it recorded cannot be read as paths (a line is malformed or was edited): it is left alone`));
      else rows.push(row('launcher', 'hand-written', `${lf} is not the plugin's own text (${hp}): it is left alone`));
    } else if (lb.value !== cur && PROOF.mask(lb.value, root) === PROOF.mask(cur, root)) {
      // as for the shim: only the plugin path it recorded when written differs, and it finds the installed plugin at each run
      const at = /^const AT_INSTALL = (.*);$/m.exec(lb.value);
      let rec = null;
      try { rec = at ? JSON.parse(at[1]) : null; } catch (err) { rec = null; }
      rows.push(row('launcher', 'current', `it differs only in the plugin path it recorded when written (${recordedPath(rec)}); it finds the installed plugin at each run`));
    } else if (lb.value !== cur) rows.push(row('launcher', 'out of date', `${lf} differs from the text this version writes; a re-prepare of any role (prepare-role.js) or an install of a unit (host-manager.js) rewrites it`, null, { kind: 'launcher', files: [lf] }));
  }
  let roster = {};
  const rr = attempt(() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'roster.json'), 'utf8')).instances || {}; } catch (err) { if (err.code === 'ENOENT') return {}; throw err; } });
  if (rr.unknown) rows.push(row('roster', 'unknown', `the roster cannot be read (${rr.unknown}), so sessions are not compared`));
  else roster = rr.value;
  const dirOf = (instance) => (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
  const prepared = mine.filter((i) => fs.existsSync(path.join(dirOf(i.instance), '.delivery-role.json')));
  const { wantedSettings } = require('../prepare-role.js');

  // 1. role settings: what prepare-role.js would write now; roles with the same difference share one row
  const groups = new Map();
  for (const { instance } of prepared) {
    const roleDir = dirOf(instance);
    const w = attempt(() => wantedSettings({ projectRoot: root, instance, pluginRoot, roleDir }));
    const d = w.unknown ? { unknown: `what this version would write cannot be worked out (${w.unknown})` } : settingsDiff(roleDir, w.value, { pluginRoot, userEnabled });
    const state = d === null ? 'current' : d && d.unknown ? 'unknown' : 'out of date';
    const detail = d === null ? '' : d.unknown || d;
    const key = `${state}|${detail}`;
    if (!groups.has(key)) groups.set(key, { state, detail, instances: [], dirs: [] });
    groups.get(key).instances.push(instance);
    groups.get(key).dirs.push(roleDir);
  }
  const defaultDir = path.join(root, '..', `${team.project}-team`);
  for (const g of [...groups.values()].sort((x, y) => (x.state === 'current') - (y.state === 'current'))) {
    const names = g.instances.join(', ');
    const n = g.instances.length;
    const td = path.dirname(g.dirs[0]) !== defaultDir ? ` --team-dir ${path.dirname(g.dirs[0])}` : '';
    const fix = g.state === 'out of date'
      ? (n === 1 ? cmd('prepare-role.js', `--project ${root} --instance ${g.instances[0]}${td}`) : `for i in ${g.instances.join(' ')}; do ${cmd('prepare-role.js', `--project ${root} --instance "$i"${td}`)}; done`)
      : null;
    rows.push(row(`role settings (${n})`, g.state, g.state === 'current' ? names : `${names}: ${g.detail}`, fix, g.state === 'out of date' ? { kind: 'settings', instances: g.instances, dirs: g.dirs, detail: g.detail } : null));
  }

  // 2. sessions on an older plugin, never registered, or a stale holder
  const staleMs = OS.staleMsOf(root);
  const nowMs = deps.now ? Date.parse(deps.now) : Date.now();
  if (prepared.length) {
    if (live === null || live === undefined) rows.push(row('role sessions', 'unknown', 'the open sessions could not be listed (claude agents --json), so none was compared'));
    else {
      const seen = attempt(() => require('./roster.js').current(root, { team, live, env: { ...env, HOME: home } }).instances).value || roster;
      for (const { instance } of prepared) {
        const lives = OS.liveOf(instance, { roleDir: dirOf(instance), live, prefix: team.prefix });
        if (!lives.length) continue;
        const e = roster[instance];
        const served = attempt(() => R.remoteControlUnitFor(dirOf(instance), { home })).value;
        const restart = served ? `by you, from your own shell, when ${instance} is idle: systemctl --user restart ${served}` : `by you, when ${instance} is idle: end that session (type /exit in its terminal, or close it in your Claude app), then run start.js --project ${root} --launch, which opens a fresh one`;
        const state = lives.map((s) => s.status).filter(Boolean).join(', ');
        const idle = lives.every((s) => s.status === 'idle');
        // a stale holder (team-runtime-25): its one session idle and not live on the roster, so it holds the
        // role's one place doing nothing; its own row, whatever plugin it runs, offered by --apply on a yes
        // no roster entry, or one with no session id, is no live entry either: the same session run-session replaces
        // who holds the role now is read from this host: the roster may name a session of weeks ago (lib/roster.js current)
        const holder = !rr.unknown ? OS.staleHolder(instance, { sessions: lives, roster: seen, staleMs, now: nowMs }) : null;
        if (holder) rows.push(row(`role session ${instance}`, 'stale holder', `${OS.described([holder])} is idle and not live on the roster (${!e ? 'it is not on the roster' : !e.session_id ? 'its roster entry names no session' : e.session_id !== holder.sessionId ? 'the roster names another session' : `nothing it wrote in the last ${staleMs / 3600000} h`}), so it holds ${instance}'s one place doing no work. ${OS.lostWarning(instance)}`, `by you: start.js --project ${root} --migrate --apply replaces it on your typed yes${served ? ` (through ${served})` : ''}`, { kind: 'stale', instance, session: holder.sessionId, served }));
        else if (!e || !e.session_id) rows.push(row(`role session ${instance}`, 'not registered', `it is running${state ? ` (${state})` : ''} but is not on the roster: it started before the plugin registered sessions`, restart, { kind: 'unregistered', instance, state }));
        // what the roster records is another session's, so the version this one runs is not known
        else if (!lives.some((s) => [e.session_id, e.remote_session_id].includes(s.sessionId))) rows.push(row(`role session ${instance}`, 'not registered', `it is running${state ? ` (${state})` : ''} and the roster names an earlier session, so the plugin version it runs is not known`, restart, { kind: 'unregistered', instance, state }));
        else if (installed && TV.isOld(ran = PV.compare(e.plugin_version || '0.0.0', installed), held)) rows.push(row(`role session ${instance}`, 'older session', `it runs ${ran === 1 ? 'a newer' : 'an older'} plugin (version not recorded), installed is ${installed}${state ? ` (${state})` : ''}`, restart, { kind: 'session', instance, idle, state, served }));
      }
    }
  }

  // 3. services and timers
  if (prepared.length) {
    if (!hasSystemctl) rows.push(row('services and timers', 'unknown', 'this host has no systemctl, so no unit or timer was read'));
    else {
      const hand = [];
      const cos = prepared.find((i) => M.canonicalRoleId(i.role.id) === 'chief-of-staff');
      if (cos) {
        const roleDir = dirOf(cos.instance);
        const served = attempt(() => R.servingUnits(roleDir, { home, exec: (c, a) => sd(c, a) }));
        for (const u of (served.value || []).filter((x) => !x.written)) { hand.push(u.unit); rows.push(row(`role unit ${cos.instance}`, 'hand-written', `${u.unit} serves ${roleDir} and the plugin did not write it: it is left alone`, R.unitFix([u.unit], { role: 'chief-of-staff', root }))); }
        if (served.unknown) rows.push(row(`role unit ${cos.instance}`, 'unknown', `the user units cannot be listed (${served.unknown})`));
        const u = attempt(() => require('../host-manager.js').roleUnitFiles(root, team, cos.instance, { env, home, host: here, roleDir }));
        if (u.unknown) rows.push(row(`role unit ${cos.instance}`, 'unknown', `the unit text cannot be worked out (${u.unknown})`));
        else if (!(hand.length && compareFiles([{ file: u.value.file, body: u.value.body }]).state === 'not installed')) {
          rows.push(unitRows(`role unit ${cos.instance}`, [{ file: u.value.file, body: u.value.body }], u.value.unit, sd, cmd('host-manager.js', `install-role --project ${root}`), 'the Chief of Staff session is kept up by the start pass without it', { ...proofCtx, act: { kind: 'command', script: 'host-manager.js', args: ['install-role', '--project', root] } }));
        }
      }
      // the watchdog: its timer, service and path unit, and the job shim the timer runs
      const W = require('../watchdog.js');
      const inst = attempt(() => { try { return JSON.parse(fs.readFileSync(require('./watchdog.js').installedFile(root), 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } });
      const sec = (inst.value && Number(inst.value.every_s)) || W.everySeconds(undefined).sec;
      const j = attempt(() => W.jobFiles(root, { platform: 'linux', home, sec, env, has: (c) => c === 'systemctl' }));
      if (j.unknown) rows.push(row('watchdog timer', 'unknown', `the unit text cannot be worked out (${j.unknown})`));
      else {
        const name = `delivery-watchdog-${W.tagOf(root)}.timer`;
        const dogAct = { kind: 'command', script: 'watchdog.js', args: ['install', '--apply', '--project', root] };
        const timer = unitRows('watchdog timer', j.value.files, name, sd, cmd('watchdog.js', `install --apply --project ${root}`), 'without it a role session that stopped stays stopped', { ...proofCtx, act: dogAct });
        rows.push(timer);
        // the shim records the plugin path of the copy that wrote it (AT_INSTALL) as a fallback and finds the
        // installed plugin each run: a difference in that path alone is not an old shim
        const sh = shimRow(j.value.shim, j.value.shimBody, cmd('watchdog.js', `install --apply --project ${root}`), root, dogAct);
        // only the timer runs the shim, and its fix installs the timer too: with no timer an old shim is
        // not used, and following its fix would install a timer the owner did not choose
        if (sh && sh.state === 'out of date' && timer.state === 'not installed') rows.push(row('watchdog job shim', 'not used', 'the watchdog timer that runs it is not installed; installing the timer rewrites it'));
        else if (sh) rows.push(sh);
      }
      // the host manager's own unit and tick timer
      const HS = require('../host-manager.js');
      const t = attempt(() => HS.installTarget(root, {}, { env }));
      if (t.unknown) rows.push(row('host manager units', 'unknown', t.unknown));
      else if (t.value.unreadable) rows.push(row('host manager units', 'unknown', t.value.why));
      else if (t.value.hm) {
        const f = attempt(() => HS.unitFiles(root, t.value.team, t.value.hm.instance, { env, home, host: t.value.host, roleDir: t.value.roleDir }));
        if (f.unknown) rows.push(row('host manager units', 'unknown', `the unit text cannot be worked out (${f.unknown})`));
        else rows.push(unitRows('host manager units', f.value.files, HM.UNIT, sd, cmd('host-manager.js', `install --project ${root}`), 'the host manager is one per machine', { ...proofCtx, act: { kind: 'command', script: 'host-manager.js', args: ['install', '--project', root] } }));
      }
    }
  }
  return { name: team.project || path.basename(root), rows };
}

// The front door of this host (lib/front-door.js): absent, installed, out of date, or a hand-written listener
// left alone, with the command that installs it. -> { state, label, hand, plan, line }
function frontDoorRow(deps = {}) {
  const FD = require('./front-door.js');
  if (deps.hasSystemctl === false) return { state: 'unavailable', line: 'front door: not available here (this host has no systemctl)' };
  const r = attempt(() => FD.plan({ env: deps.env || process.env, home: deps.home, hostname: deps.hostname }));
  if (r.unknown) return { state: 'unknown', line: `front door: unknown (${r.unknown})` };
  const plan = r.value;
  const st = FD.state(plan.s, plan.body, { home: deps.home });
  if (plan.handUnreadable) return { state: 'unknown', plan, line: `front door: unknown (${plan.handUnreadable})` };
  const label = FD.label(st);
  const kept = st.hand.length && st.state !== 'absent' ? `; left alone: ${st.hand.join(', ')} (hand-written)` : '';
  const how = st.state === 'installed' ? `${plan.s.unit}, ${plan.s.args.slice(1).join(' ')}, in ${plan.s.dir}${kept}`
    : `${st.state === 'out of date' ? `${plan.s.unit} differs from the text this version writes; ` : ''}install it (it asks first): start.js --migrate --apply${st.state === 'absent' ? ' --install front-door' : ''}; to see it without writing: host-manager.js install-front-door --dry-run --project <root>${kept}`;
  return { state: st.state, label, hand: st.hand, plan, line: `front door: ${label}${st.detail ? ` (${st.detail})` : ''}: ${how}` };
}

// -> { text, products: [{ name, root, rows }], frontDoor }
function migrateReport(roots, deps) {
  const out = [];
  const products = [];
  out.push(deps.pluginRow
    ? `delivery plugin: ${deps.pluginRow.status === 'pass' ? 'current' : deps.pluginRow.status}: ${deps.pluginRow.detail}${deps.pluginRow.fix ? ` (fix: ${deps.pluginRow.fix})` : ''}`
    : 'delivery plugin: unknown');
  // the front door is the host's, not a product's (team-runtime-28): one line, read here
  const frontDoor = frontDoorRow(deps);
  out.push(frontDoor.line);
  for (const root of roots) {
    const p = productRows(root, { ...deps, roots });
    products.push({ ...p, root });
    out.push('', `${p.name} (${root})`);
    const w = Math.max(...p.rows.map((r) => r.item.length), 4);
    const s = Math.max(...p.rows.map((r) => r.state.length), 5);
    for (const r of p.rows) out.push(`  ${r.item.padEnd(w)}  ${r.state.padEnd(s)}  ${r.detail}`.trimEnd());
    const bad = p.rows.filter((r) => ATTENTION.has(r.state));
    const missing = p.rows.filter((r) => r.state === 'not installed');
    if (!bad.length && !missing.length) out.push('  Nothing is out of date.');
    else if (!bad.length) out.push('  Nothing is out of date. What is not installed is your choice for this product.');
    const fixes = p.rows.filter((r) => r.fix && (ATTENTION.has(r.state) || r.state === 'not installed'));
    if (fixes.length) {
      out.push('  To fix, from your own shell (nothing here was changed):');
      for (const r of fixes) out.push(`    ${r.item}${r.state === 'not installed' ? ' (only if you want it)' : ''}: ${r.fix}`);
    }
  }
  return { text: out.join('\n'), products, frontDoor };
}

module.exports = { frontDoorRow, migrateReport, productRows, compareFiles, ATTENTION, ID };
