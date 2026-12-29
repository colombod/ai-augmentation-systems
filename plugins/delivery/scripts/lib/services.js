// scripts/lib/services.js — the services a compose file declares, and those a script starts again. For
// lib/capabilities.js: a change there touches whatever runs in them, though no code names it.
// A service is known by the program its command runs. What cannot be read (another image, a unit file, a command
// put together at run time) is null, and the caller says so.
const path = require('path');

const isCompose = (p) => /(^|\/)(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml$/.test(p);

// Map(service -> { start, end (lines), program: a path as written, or null }) of a compose file
function servicesOf(text) {
  const out = new Map(); let top = null; let step = 0; let cur = null;
  text.split('\n').forEach((l, i) => {
    if (!l.trim() || /^\s*#/.test(l)) return;
    const pad = /^ */.exec(l)[0].length;
    if (pad === 0) { top = l.split(':')[0].trim(); cur = null; return; }
    if (top !== 'services') return;
    if (!step) step = pad;
    const name = pad === step && /^\s*['"]?([\w.-]+)['"]?\s*:/.exec(l);
    if (name) { cur = { start: i + 1, end: i + 1, program: null, key: null }; out.set(name[1], cur); return; }
    if (!cur) return;
    cur.end = i + 1;
    const key = /^\s*([\w-]+)\s*:/.exec(l);
    if (key && pad <= step * 2) cur.key = key[1];
    if (/^(?:command|entrypoint)$/.test(cur.key || '') && !cur.program) cur.program = (/[\w@./-]+\.(?:[cm]?js|ts|py|sh|rb)\b/.exec(l.replace(/\s#.*/, '')) || [null])[0];
  });
  return out;
}

// Whose setting each line of a compose file is: Map(line -> { service, name }) for the lines of an `environment` block,
// name null for the one that opens it, and null in place of both for an empty line or a remark. A line that is in no such
// block, or that cannot be told, is not in the map
function settingsOf(text) {
  const out = new Map(); let top = null; let step = 0; let keys = 0; let service = null; let env = null;
  text.split('\n').forEach((l, i) => {
    if (!l.trim() || /^\s*#/.test(l)) { out.set(i + 1, null); return; }
    const pad = /^ */.exec(l)[0].length;
    if (pad === 0) { top = l.split(':')[0].trim(); service = null; env = null; return; }
    if (top !== 'services') return;
    if (!step) step = pad;
    if (pad === step) { service = (/^\s*['"]?([\w.-]+)['"]?\s*:/.exec(l) || [])[1] || null; keys = 0; env = null; return; }
    if (!service) return;
    if (!keys) keys = pad;
    if (env && (pad > keys || /^\s*-/.test(l))) {
      if (!env.pad) env.pad = pad;
      if (pad === env.pad) env.name = (/^\s*(?:-\s*)?['"]?([A-Za-z_]\w*)['"]?\s*(?:[:=]|$)/.exec(l) || [])[1] || null;
      if (env.name) out.set(i + 1, { service, name: env.name });
      return;
    }
    env = pad === keys && /^\s*environment\s*:\s*(?:#.*)?$/.test(l) ? { pad: 0, name: null } : null;
    if (env) out.set(i + 1, { service, name: null });
  });
  return out;
}

// Whether a block of a compose file may stand in another one: extends, an anchor or its alias, a merge, an x- block, or
// settings kept in a file of their own. A line of it may then reach other services than the one it stands in
const standsIn = (text) => text.split('\n').some((l) => !/^\s*#/.test(l) && (/^\s*(?:-\s*)?['"]?(?:x-[\w.-]+|extends|env_file|include|<<)['"]?\s*:/.test(l) || /(?:^|[\s:[{,-])[&*][A-Za-z_][\w.-]*(?=\s|$|[,\]}])/.test(l)));

// the files a program path may stand for: itself, or the source it was built from (dist/x.js, build/x.js -> src/x.ts)
const sourcesOf = (program) => {
  const p = path.posix.normalize(program).replace(/^(?:\.?\/)?(?:app\/)?/, '');
  const src = p.replace(/^(?:dist|build|out|lib)\//, 'src/');
  return [p, src, src.replace(/\.([cm]?)js$/, '.$1ts')];
};

const STARTS = /\b(?:docker[ -]compose|podman[ -]compose|compose)\b[^\n;|&]*?\b(up|restart|start|stop|down)\b([^\n;|&)]*)/g;
// the services a script starts again: { names: Set, all: true when it names none }, or null when it starts nothing
function startedBy(text, known) {
  const names = new Set(); let all = false; let any = false;
  for (const m of text.replace(/\\\n/g, ' ').replace(/^\s*#.*$/gm, '').matchAll(STARTS)) {
    any = true;
    const said = (m[2].match(/(?<![\w./-])[\w.-]+/g) || []).filter((w) => known.includes(w));
    if (said.length) said.forEach((w) => names.add(w)); else all = true;
  }
  return any ? { names, all } : null;
}

module.exports = { isCompose, servicesOf, settingsOf, standsIn, sourcesOf, startedBy };
