// scripts/lib/migrate.js — start.js --migrate, the report half: what a new plugin version leaves stale or
// not installed on this host, per product. Read-only: it reads files and asks systemctl `show` (and
// `--version`) and never writes a file, a unit, a timer, a settings entry or a session. Each row's source
// is read once; a source that cannot be read is "unknown", never "fine". The plugin's own units are
// compared with the text this version would write (the builders behind `host-manager.js install-role`,
// `host-manager.js install` and `watchdog.js install`); a unit the plugin did not write is reported and
// never touched; a unit that is not there is "not installed", the owner's choice per product, not a fault.
// The apply half (--migrate --apply) is a later change: each row names the existing command that fixes it.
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
const row = (item, state, detail, fix) => ({ item, state, detail, ...(fix ? { fix } : {}) });
// out of date, older session, not registered, unknown and hand-written ask the owner to look; "not installed"
// is reported but is not out of date
const ATTENTION = new Set(['out of date', 'older session', 'not registered', 'unknown', 'hand-written']);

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
function unitRows(item, files, unit, sd, fix, why) {
  const c = compareFiles(files);
  const now = unit && sd ? unitNow(sd, unit) : null;
  const st = now && !now.unknown && now.loaded ? ` (${now.enabled}, ${now.active})` : '';
  if (c.state === 'not installed') return row(item, 'not installed', `${unit || 'it'} is not installed; installing it is your choice for this product${why ? ` (${why})` : ''}`, fix);
  if (c.state === 'unknown') return row(item, 'unknown', c.detail);
  if (now && now.unknown) return row(item, 'unknown', `${c.state === 'out of date' ? `${c.detail}; ` : ''}systemctl could not be read (${now.unknown})`, c.state === 'out of date' ? fix : undefined);
  if (c.state === 'out of date') return row(item, 'out of date', `${c.detail}${st}`, fix);
  return row(item, 'current', `${unit || 'unit'} matches this version${st}`);
}

function settingsRow(instance, roleDir, wanted) {
  const marker = path.join(roleDir, '.delivery-role.json');
  if (!fs.existsSync(marker)) return null;
  let have;
  try { have = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')); } catch (err) {
    return row(`role settings ${instance}`, err.code === 'ENOENT' ? 'out of date' : 'unknown', err.code === 'ENOENT' ? 'no .claude/settings.local.json' : `settings cannot be read (${first(err)})`, null);
  }
  const diffs = [];
  const allow = Array.isArray(have.permissions && have.permissions.allow) ? have.permissions.allow : [];
  const lacking = wanted.allow.filter((r) => !allow.includes(r));
  if (lacking.length) {
    const names = [...new Set(lacking.map((r) => (/team-join\.js[^)]*register/.test(r) ? 'team-join.js register' : null)).filter(Boolean))];
    diffs.push(`lane rules missing: ${lacking.length}${names.length ? ` (including ${names.join(', ')})` : ''}`);
  }
  const env = have.env || {};
  const envKeys = Object.keys(wanted.env).filter((k) => env[k] !== wanted.env[k]);
  if (envKeys.length) diffs.push(`env keys differ: ${envKeys.join(', ')}`);
  if (!(have.enabledPlugins && have.enabledPlugins['delivery@ai-augmentation-systems'] === true)) diffs.push('enabledPlugins: delivery not enabled');
  if (((have.permissions || {}).defaultMode) !== wanted.defaultMode) diffs.push('permission mode');
  return diffs.length ? row(`role settings ${instance}`, 'out of date', diffs.join('; ')) : row(`role settings ${instance}`, 'current', '');
}

// One product. deps: env, home, sd (exec for systemctl: (cmd, args) -> text, throws), hasSystemctl, live
// (the open sessions, or null when they cannot be listed), pluginRoot, installed (the installed version).
function productRows(root, deps) {
  const { env, home, sd, hasSystemctl, live, pluginRoot, installed } = deps;
  const rows = [];
  const launcher = L.launcherPath(root);
  const cmd = (script, args) => `node ${launcher} ${script} ${args}`;
  let team;
  try { team = M.loadManifest(root).team; if (!team || !Array.isArray(team.roles)) throw new Error('team.json has no roles list'); } catch (err) {
    return { name: path.basename(root), rows: [row('team', 'unknown', `the team at ${root} cannot be read (${first(err)}); nothing else was checked`)] };
  }
  const here = R.hostOf(env);
  const mine = M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === here);
  let roster = {};
  const rr = attempt(() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'roster.json'), 'utf8')).instances || {}; } catch (err) { if (err.code === 'ENOENT') return {}; throw err; } });
  if (rr.unknown) rows.push(row('roster', 'unknown', `the roster cannot be read (${rr.unknown}), so sessions are not compared`));
  else roster = rr.value;
  const dirOf = (instance) => (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
  const prepared = mine.filter((i) => fs.existsSync(path.join(dirOf(i.instance), '.delivery-role.json')));
  const { wantedSettings } = require('../prepare-role.js');

  // 1. role settings: what prepare-role.js would write now
  const current = [];
  for (const { instance } of prepared) {
    const roleDir = dirOf(instance);
    const w = attempt(() => wantedSettings({ projectRoot: root, instance, pluginRoot, roleDir }));
    if (w.unknown) { rows.push(row(`role settings ${instance}`, 'unknown', `what this version would write cannot be worked out (${w.unknown})`)); continue; }
    const r = settingsRow(instance, roleDir, w.value);
    if (!r) continue;
    if (r.state === 'current') { current.push(instance); continue; }
    const dflt = path.join(root, '..', `${team.project}-team`);
    rows.push({ ...r, ...(r.state === 'out of date' ? { fix: cmd('prepare-role.js', `--project ${root} --instance ${instance}${path.dirname(roleDir) !== dflt ? ` --team-dir ${path.dirname(roleDir)}` : ''}`) } : {}) });
  }
  if (current.length) rows.push(row(`role settings (${current.length})`, 'current', current.join(', ')));

  // 2. sessions on an older plugin, or never registered
  if (prepared.length) {
    if (live === null || live === undefined) rows.push(row('role sessions', 'unknown', 'the open sessions could not be listed (claude agents --json), so none was compared'));
    else {
      for (const { instance } of prepared) {
        const lives = OS.liveOf(instance, { roleDir: dirOf(instance), live, prefix: team.prefix });
        if (!lives.length) continue;
        const e = roster[instance];
        const served = attempt(() => R.remoteControlUnitFor(dirOf(instance), { home })).value;
        const restart = served ? `systemctl --user restart ${served} (when ${instance} is idle)` : `end the ${instance} session when it is idle; the start pass (start.js --project ${root} --launch) opens a fresh one`;
        const state = lives.map((s) => s.status).filter(Boolean).join(', ');
        if (!e || !e.session_id) rows.push(row(`role session ${instance}`, 'not registered', `it is running${state ? ` (${state})` : ''} but is not on the roster: it started before the plugin registered sessions`, restart));
        else if (installed && PV.compare(e.plugin_version || '0.0.0', installed) === -1) rows.push(row(`role session ${instance}`, 'older session', `it runs plugin ${e.plugin_version || 'unknown'}, installed is ${installed}${state ? ` (${state})` : ''}`, restart));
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
          rows.push(unitRows(`role unit ${cos.instance}`, [{ file: u.value.file, body: u.value.body }], u.value.unit, sd, cmd('host-manager.js', `install-role --project ${root}`), 'the Chief of Staff session is kept up by the start pass without it'));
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
        rows.push(unitRows('watchdog timer', j.value.files, name, sd, cmd('watchdog.js', `install --apply --project ${root}`), 'without it a role session that stopped stays stopped'));
        const shim = compareFiles([{ file: j.value.shim, body: j.value.shimBody }]);
        if (shim.state === 'out of date') rows.push(row('watchdog job shim', 'out of date', `${path.basename(j.value.shim)} differs from the text this version writes`, cmd('watchdog.js', `install --apply --project ${root}`)));
        else if (shim.state === 'unknown') rows.push(row('watchdog job shim', 'unknown', shim.detail));
      }
      // the host manager's own unit and tick timer
      const HS = require('../host-manager.js');
      const t = attempt(() => HS.installTarget(root, {}, { env }));
      if (t.unknown) rows.push(row('host manager units', 'unknown', t.unknown));
      else if (t.value.unreadable) rows.push(row('host manager units', 'unknown', t.value.why));
      else if (t.value.hm) {
        const f = attempt(() => HS.unitFiles(root, t.value.team, t.value.hm.instance, { env, home, host: t.value.host, roleDir: t.value.roleDir }));
        if (f.unknown) rows.push(row('host manager units', 'unknown', `the unit text cannot be worked out (${f.unknown})`));
        else rows.push(unitRows('host manager units', f.value.files, HM.UNIT, sd, cmd('host-manager.js', `install --project ${root}`), 'the host manager is one per machine'));
      }
    }
  }
  return { name: team.project || path.basename(root), rows };
}

// -> { text, products: [{ name, root, rows }] }
function migrateReport(roots, deps) {
  const out = [];
  const products = [];
  out.push(deps.pluginRow
    ? `delivery plugin: ${deps.pluginRow.status === 'pass' ? 'current' : deps.pluginRow.status}: ${deps.pluginRow.detail}${deps.pluginRow.fix ? ` (fix: ${deps.pluginRow.fix})` : ''}`
    : 'delivery plugin: unknown');
  for (const root of roots) {
    const p = productRows(root, deps);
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
  return { text: out.join('\n'), products };
}

module.exports = { migrateReport, productRows, compareFiles, ATTENTION };
