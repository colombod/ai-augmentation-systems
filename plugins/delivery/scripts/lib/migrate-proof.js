// scripts/lib/migrate-proof.js — what makes a file at one of the plugin's own filenames the plugin's, for
// start.js --migrate. A file the owner edited, or wrote at that name, is reported as hand-written and left
// alone, so the proof is a whitelist, not a search for a bad sign:
//   units: parsed into sections and keys; only the sections, keys and value shapes the plugin's builders
//     write (host-manager.js unitFiles and roleUnitFiles, watchdog.js jobFiles and kickWatchUnit, and the
//     same keys older versions wrote) are accepted, each section once, every key once (Environment once per
//     name), every path the one this version writes for this project (or this machine's own plugin and
//     project roots), no % specifier, no drop-in override and no unit of the same name elsewhere, and every
//     ExecStart exactly the plugin's argv with no shell word;
//   shims and launchers: the text, with only the recorded paths masked (a strict string or null, and
//     nothing after it), must be one the plugin has written: this version's, or the hash of one an earlier
//     version wrote (lib/migrate-bodies.json);
//   a symlink is never replaced.
// Each check returns a reason the file is not the plugin's, or null.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DUR = '\\d+(?:min|s|m)?';
const NUM = '\\d+';
// section -> key -> value shape; keys whose value is a path are also pinned below
const SHAPES = {
  Unit: { Description: /^delivery [^\n]*$/, After: /^network-online\.target$/, Wants: /^network-online\.target$/, StartLimitIntervalSec: new RegExp(`^${DUR}$`), StartLimitBurst: new RegExp(`^${NUM}$`) },
  Service: {
    Type: /^(simple|oneshot)$/, WorkingDirectory: /^\/[^\n]*$/, Environment: /^"(?:PATH|DELIVERY_ROLE|DELIVERY_HOST|CLAUDE_CONFIG_DIR|XDG_STATE_HOME|XDG_CONFIG_HOME)=(?:[^"\\\n]|\\.)*"$/, ExecStart: /^\/usr\/bin\/env [^\n]*$/,
    KillMode: /^process$/, Restart: /^always$/, SuccessExitStatus: new RegExp(`^${NUM}$`), RestartPreventExitStatus: new RegExp(`^${NUM}$`), RestartSec: new RegExp(`^${DUR}$`),
    RestartSteps: new RegExp(`^${NUM}$`), RestartMaxDelaySec: new RegExp(`^${DUR}$`), TasksMax: new RegExp(`^(?:${NUM}|infinity)$`), StandardOutput: /^append:\/[^\n]*$/, StandardError: /^append:\/[^\n]*$/,
  },
  Timer: { OnBootSec: new RegExp(`^${DUR}$`), OnUnitActiveSec: new RegExp(`^${DUR}$`), Persistent: /^true$/ },
  Path: { DirectoryNotEmpty: /^\/[^\n]*$/, MakeDirectory: /^(yes|true)$/, Unit: /^delivery-watchdog-[0-9a-f]+\.service$/ },
  Install: { WantedBy: /^(default|timers|paths)\.target$/ },
};
// keys whose value is a place: it must be the one this version writes for this unit (the expected text)
const PINNED = ['Service.WorkingDirectory', 'Service.StandardOutput', 'Service.StandardError', 'Path.DirectoryNotEmpty'];
const PINNED_ENV = new Set(['DELIVERY_ROLE', 'DELIVERY_HOST', 'CLAUDE_CONFIG_DIR', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME']);
const ID = /^[a-z0-9][a-z0-9-]*$/;
// a program on the unit's PATH may come from an absolute directory, never one a user shares
const SHARED = /^\/(tmp|var\/tmp|dev\/shm)(\/|$)/;

// the words of an ExecStart as systemd reads them: double quotes group a word, \\ and \" escape inside one;
// words are split on a space or a tab only (no other white space splits one)
function words(text) {
  const out = [];
  const re = /[ \t]*(?:"((?:[^"\\]|\\.)*)"|([^ \t"]+))/gy;
  let m;
  let at = 0;
  while ((m = re.exec(text))) { out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]); at = re.lastIndex; }
  return at === text.length ? out : null;
}
const BAD = /[;&|<>`$\n\\%]|[^\x20-\x7e]/;
const clean = (w) => typeof w === 'string' && w.startsWith('/') && !w.split('/').includes('..') && !w.split('/').includes('.') && !BAD.test(w);

// parse a unit into { Section: { Key: [values] } }, or a reason
function parseUnit(text) {
  const lines = String(text).split('\n');
  if (lines[lines.length - 1] !== '') return { why: 'it does not end in a newline, as the plugin\'s do' };
  lines.pop();
  const out = {};
  let section = null;
  for (const l of lines) {
    if (l === '') continue;
    const h = /^\[([A-Za-z]+)\]$/.exec(l);
    if (h) {
      if (!SHAPES[h[1]]) return { why: `it has a [${h[1]}] section, which the plugin never writes` };
      if (out[h[1]]) return { why: `it has two [${h[1]}] sections` };
      out[h[1]] = {}; section = h[1];
      continue;
    }
    if (!section) return { why: 'it has a line before any section' };
    const kv = /^([A-Za-z]+)=(.*)$/.exec(l);
    if (!kv) return { why: 'it holds a line that is not a key, as a comment is' };
    const [, k, v] = kv;
    if (!SHAPES[section][k]) return { why: `it sets ${k} in [${section}], which the plugin never writes` };
    if (!SHAPES[section][k].test(v)) return { why: `its ${k} is not a value the plugin writes` };
    if (v.replace(/%%/g, '').includes('%')) return { why: `its ${k} holds a % specifier` };
    (out[section][k] = out[section][k] || []).push(v);
  }
  return { units: out };
}
const envName = (v) => v.slice(1, -1).split('=')[0];
const envValue = (v) => v.slice(1, -1).slice(envName(v).length + 1);

// The argv the plugin's builders write after /usr/bin/env: [node, <script>, ...], every path one of this
// machine's own: the launcher or job shim of a project in ctx.roots, or a scripts/host-manager.js under one
// of ctx.pluginDirs.
function execProblem(value, ctx) {
  const w = words(value);
  if (!w || w[0] !== '/usr/bin/env' || w[1] !== 'node') return 'its ExecStart is not the plugin\'s command';
  const rest = w.slice(2);
  if (rest.some((x) => !x || /[;&|<>`$\n%]/.test(x))) return 'its ExecStart holds a shell word';
  const roots = (ctx.roots || []).map((r) => path.resolve(r));
  const launcher = (x) => clean(x) && roots.some((r) => x === path.join(r, '.delivery', 'bin', 'delivery.js'));
  const shim = (x) => clean(x) && roots.some((r) => x === path.join(r, '.delivery', 'watchdog', 'job.js'));
  const hm = (x) => clean(x) && x.endsWith('/scripts/host-manager.js') && (ctx.pluginDirs || []).some((d) => x.startsWith(`${path.resolve(d)}/`));
  if (rest.length === 1 && shim(rest[0])) return null;
  const launched = launcher(rest[0]);
  if (!launched && !hm(rest[0])) return 'its ExecStart does not run the plugin\'s own script';
  if (launched && rest[1] !== 'host-manager.js') return 'its ExecStart does not run the plugin\'s own script';
  const args = launched ? rest.slice(2) : rest.slice(1);
  if (args.length === 1 && args[0] === 'tick') return null;
  if (args.length === 5 && args[0] === 'run-session' && args[1] === '--project' && roots.includes(args[2]) && args[3] === '--instance' && ID.test(args[4])) return null;
  return 'its ExecStart does not run the plugin\'s own script with the plugin\'s arguments';
}

// ctx: { home, expected } the text this version writes for this file (the path keys must hold its values), roots,
// pluginDirs. With no expected the path keys cannot be pinned, and a unit that has one is not accepted.
function unitProblem(text, ctx = {}) {
  const p = parseUnit(text);
  if (p.why) return p.why;
  const u = p.units;
  for (const [sec, keys] of Object.entries(u)) for (const [k, vs] of Object.entries(keys)) if (vs.length > 1 && !(sec === 'Service' && k === 'Environment')) return `it sets ${k} twice`;
  if (!u.Unit || !u.Unit.Description) return 'it has no [Unit] Description, as the plugin writes';
  if (u.Service && !u.Service.ExecStart) return 'its [Service] runs nothing the plugin wrote';
  const parsedExp = ctx.expected ? parseUnit(ctx.expected) : null;
  const exp = parsedExp && parsedExp.units ? parsedExp.units : null;
  for (const key of PINNED) {
    const [sec, k] = key.split('.');
    for (const v of (u[sec] && u[sec][k]) || []) {
      const want = exp && exp[sec] && exp[sec][k] && exp[sec][k][0];
      if (want !== v) return `its ${k} is not the one this version writes for this project`;
    }
  }
  const seen = new Set();
  for (const v of (u.Service && u.Service.Environment) || []) {
    const name = envName(v);
    if (seen.has(name)) return `it sets ${name} twice`;
    seen.add(name);
    const val = envValue(v);
    if (name === 'PATH') {
      for (const d of val.split(':')) if (!clean(d) || (SHARED.test(d) && !(ctx.home && (d === ctx.home || d.startsWith(`${ctx.home}/`))))) return 'its PATH names a directory the plugin does not put there';
    } else if (PINNED_ENV.has(name)) {
      const want = exp && ((exp.Service && exp.Service.Environment) || []).find((e) => envName(e) === name);
      if (!want || envValue(want) !== val) return `its ${name} is not the one this version writes for this project`;
    }
  }
  for (const v of (u.Service && u.Service.ExecStart) || []) { const why = execProblem(v, ctx); if (why) return why; }
  return null;
}

// A shim or launcher: the text with this machine's paths masked, against the bodies the plugin has written.
// Only a strict value is masked: a quoted string with no escape, or null, then the end of the line. Code
// after it on the line leaves the line as it is, and the text then matches nothing.
const MASKED = /^const (AT_INSTALL|AT_CONFIG) = ("[^"\\\n]*"|null);$/gm;
function mask(text, root) {
  let t = String(text);
  if (root) t = t.split(root).join('<ROOT>').split(JSON.stringify(root).slice(1, -1)).join('<ROOT>');
  return t.replace(MASKED, 'const $1 = <MASKED>;');
}
const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');
function known(kind) {
  try { return new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'migrate-bodies.json'), 'utf8'))[kind] || []); } catch (err) { return new Set(); }
}
// kind: 'shim' or 'launcher'; current: the body this version writes for this project
function bodyProblem(text, { kind, root, current }) {
  const m = mask(text, root);
  if (m === mask(current, root)) return null;
  if (known(kind).has(hashOf(m))) return null;
  return 'it is not a text the plugin has written (it was edited, or written by hand)';
}
// the text is a plugin text in every line but the recorded-path ones, whose value is not a plain string
function pathLineOnly(text, current, root) {
  const loose = (t) => mask(t, root).replace(/^const (AT_INSTALL|AT_CONFIG) = (<MASKED>|"[^"\n]*"|null);$/gm, 'const $1 = <ANY>;');
  return loose(text) === loose(current);
}
function linkProblem(file) {
  try { return fs.lstatSync(file).isSymbolicLink() ? 'it is a symlink' : null; } catch (err) { return null; }
}
// A drop-in override beside a unit (<unit>.d/), or a unit of the same name in a directory systemd also
// reads, changes what the unit does: the unit is then not the whole of it.
const SYSTEM_DIRS = ['/etc/systemd/user', '/usr/lib/systemd/user', '/usr/local/lib/systemd/user', '/lib/systemd/user'];
function dropinProblem(file, { systemDirs = SYSTEM_DIRS, env = process.env } = {}) {
  const name = path.basename(file);
  const own = path.dirname(file);
  const dirs = [own, ...systemDirs, ...(env.XDG_RUNTIME_DIR ? [path.join(env.XDG_RUNTIME_DIR, 'systemd', 'user')] : [])];
  for (const d of dirs) {
    if (fs.existsSync(path.join(d, `${name}.d`))) return 'it has a drop-in override';
    if (d !== own && fs.existsSync(path.join(d, name))) return `a unit of the same name is also in ${d}`;
  }
  return null;
}

module.exports = { unitProblem, bodyProblem, linkProblem, dropinProblem, pathLineOnly, mask, hashOf, execProblem, words };
