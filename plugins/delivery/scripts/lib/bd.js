// scripts/lib/bd.js — the only place that runs the bd CLI. Argv arrays only.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// bd's answer for an id no issue matches (bd show prints it on stderr and in its JSON, exit 1)
const NOT_FOUND = /no issues? found matching/i;
// ... and for a short id that fits several, which bd then leaves alone (it ends with NOT_FOUND's words too)
const AMBIGUOUS = /ambiguous ID .*matches \d+ issues/i;

// A read that timed out: execFileSync kills it and says ETIMEDOUT (exec() keeps the code and signal, so a
// warning bd printed first does not hide it)
const timedOut = (err) => Boolean(err && (err.code === 'ETIMEDOUT' || /\bETIMEDOUT\b/.test(String(err.message || ''))));

// A failed bd read in one line: a timeout named as one, else bd's own first error line.
function readError(err, timeoutMs) {
  const text = String((err && err.message) || err || 'unknown error');
  if (timedOut(err) || /timed out/i.test(text)) { const ms = timeoutMs || 30000; return `bd did not answer within ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`} (timed out)`; }
  // exec() prefixes the command ("bd show x --json: "); bd's stderr may lead with warnings and hints
  const lines = text.replace(/^bd [^:\n]*: /, '').split('\n').map((l) => l.trim()).filter((l) => l && !/^(warning:|Fix:|Or:|Hint:)/i.test(l));
  return (lines.find((l) => /error/i.test(l)) || lines[0] || 'bd failed').slice(0, 200);
}

// A bead from any store, as the scripts that report to a role need it: { bead }, { missing }, or
// { error } when the read failed. A test store with show() only is read through show().
function lookupBead(store, id) {
  if (store && typeof store.lookup === 'function') return store.lookup(id);
  let b = null;
  try { b = store.show(id); } catch (err) { return { error: readError(err) }; }
  return b ? { bead: b } : { missing: true };
}

// The refusal a script gives for a bead it could not read: the bd error by name, never "no bead".
const lookupProblem = (id, r) => (r.error ? `bead ${id} could not be read: ${r.error}; try again in a moment` : `no bead ${id}`);

// The environment bd reads the tracker of the project at `root` with. A role session's BEADS_DIR names its own
// project's tracker, and bd prefers it to the directory it runs in, so a tool asked about another project showed the
// caller's work (nkwt). The caller's own project keeps the variable, which its owner may have pointed elsewhere.
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
function bdEnv(root, env = process.env) {
  const own = env.DELIVERY_PROJECT_ROOT || require('./manifest.js').findProjectRoot(process.cwd());
  if (!env.BEADS_DIR || (own && real(own) === real(root))) return env;
  const out = { ...env };
  const beads = path.join(root, '.beads');
  if (fs.existsSync(beads)) out.BEADS_DIR = beads;
  else if (own) delete out.BEADS_DIR;
  return out;
}

// run(args): the output of `bd <args>`, or a throw, in place of starting bd here (team-status.js reads it beside its
// other sources first)
function makeBd({ cwd, env, timeoutMs, run } = {}) {
  // `list --all` returns about 1 KB per bead; the 1 MB default buffer would fail near a thousand beads.
  // A hook passes a shorter timeout so its own deadline holds.
  const opts = { cwd: cwd || process.cwd(), env: env || (cwd ? bdEnv(cwd) : process.env), stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs || 30000, maxBuffer: 256 * 1024 * 1024 };
  // a hook sets the next call's timeout from what is left of its own budget
  function setTimeout(ms) { opts.timeout = Math.max(1, Math.floor(ms)); }

  function exec(args) {
    try {
      return run ? String(run(args)) : execFileSync('bd', args, opts).toString();
    } catch (err) {
      const stderr = err.stderr ? err.stderr.toString().trim() : '';
      // the code and signal stay on the error: a timeout after bd printed a warning is still a timeout
      const e = new Error(`bd ${args.join(' ')}: ${stderr || err.message}`);
      if (err.code !== undefined) e.code = err.code;
      if (err.signal !== undefined) e.signal = err.signal;
      throw e;
    }
  }

  function json(args) {
    const raw = exec(args).trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed;
  }

  function one(value) {
    if (Array.isArray(value)) return value[0] || null;
    return value;
  }

  // proven: whether the evidence file bears out a state-verified label (lib/gates.js stateOf), read here because
  // every reader of a bead comes through here and none of them holds the project's folder
  function normalise(raw) {
    const b = shape(raw);
    const G = require('./gates.js');
    if (!b.labels.includes(G.STATE.verified)) return b;
    let proven = false;
    try { proven = G.provenAt(opts.cwd, b); } catch (err) { proven = false; }
    return { ...b, proven };
  }
  function shape(b) {
    return { ...b, type: b.issue_type !== undefined ? b.issue_type : b.type, labels: b.labels || [], metadata: b.metadata || {}, parent: b.parent || null };
  }

  // One bead: { bead }, { missing } when bd says no issue matches, or { error } naming what failed. A bd
  // read that timed out or errored under load was taken as a missing bead, so the scripts said "no bead
  // <id>" for a bead bd show then found (8l1.4.1.2.1). An error is read once more; a timeout is not, since
  // a hook's deadline (the role gate's) would pass during a second wait and fail open.
  function lookup(id) {
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const b = one(json(['show', id, '--json']));
        return b ? { bead: normalise(b) } : { missing: true };
      } catch (err) {
        if (AMBIGUOUS.test(err.message)) return { error: readError(err) };
        if (NOT_FOUND.test(String((err && err.message) || ''))) return { missing: true };
        last = err;
        if (timedOut(err)) break;
      }
    }
    return { error: readError(last, opts.timeout) };
  }

  // One read, null for a missing bead and for a failed read, as before lookup existed: the callers that
  // only need to know whether a bead is there, the hooks among them, keep their contract and their time
  function show(id) {
    let b;
    try { b = one(json(['show', id, '--json'])); } catch (err) { return null; }
    if (!b) return null;
    return normalise(b);
  }

  function create({ id, title, type, parent, labels, metadata, priority, description }) {
    const args = ['create', '--id', id, '--title', title, '--silent'];
    if (type) args.push('--type', type);
    if (labels && labels.length) args.push('--labels', labels.join(','));
    if (metadata) args.push('--metadata', JSON.stringify(metadata));
    if (priority !== undefined) args.push('--priority', String(priority));
    if (description) args.push('--description', description);
    const made = exec(args).trim() || id;
    // real bd rejects --id together with --parent, so parent is set afterwards
    if (parent) update(made, { parent });
    return made;
  }

  function update(id, { title, parent, addLabels, removeLabels, metadata, unsetMetadata, appendNotes, assignee } = {}) {
    // bd refuses --metadata together with --unset-metadata. The keys go first: when the second call then fails, the bead
    // still says what it said, less the values that were about to be out of date (the version of the last build).
    if (metadata && (unsetMetadata || []).length) { update(id, { unsetMetadata }); unsetMetadata = []; }
    const args = ['update', id];
    if (title) args.push('--title', title);
    if (assignee) args.push('--assignee', assignee);
    if (parent !== undefined) args.push('--parent', parent || '');
    for (const l of addLabels || []) args.push('--add-label', l);
    for (const l of removeLabels || []) args.push('--remove-label', l);
    if (metadata) args.push('--metadata', JSON.stringify(metadata));
    for (const k of unsetMetadata || []) args.push('--unset-metadata', k);
    if (appendNotes) args.push('--append-notes', appendNotes);
    if (args.length === 2) return;
    exec(args);
  }

  function depAdd(id, blockedBy) { exec(['dep', 'add', id, '--blocked-by', blockedBy]); }

  // real bd 1.2.2: `dep remove` takes the blocker positionally; it has no --blocked-by flag.
  function depRemove(id, blockedBy) { exec(['dep', 'remove', id, blockedBy]); }

  function depsOf(id) {
    const rows = json(['dep', 'list', id, '--json']) || [];
    return rows.filter((r) => r.dependency_type === undefined || r.dependency_type === 'blocks').map((r) => r.id).filter(Boolean);
  }

  function list({ label, all, assignee, status } = {}) {
    const args = ['list', '--json', '--limit', '0'];
    if (label) args.push('--label', label);
    if (all) args.push('--all');
    if (assignee) args.push('--assignee', assignee);
    if (status) args.push('--status', status);
    return (json(args) || []).map(normalise);
  }

  // open beads with no open blocker (bd's own readiness), for the idle alarm
  function ready() { return (json(['ready', '--json', '--limit', '0']) || []).map(normalise); }

  return { exec, show, lookup, create, update, depAdd, depRemove, depsOf, list, ready, setTimeout };
}

// One reading of the tracker for a report that asks it many times. A status asked bd for each stop's bead alone, one
// process of over a second each, and again for each list it needed: a project with 30 stops waited over a minute. Here bd
// is asked once for every bead and once for what is ready, whatever is asked after that; a read that failed is not tried
// again, so a tracker that hangs costs one time limit. A bead the list does not hold is asked for alone, at most
// MISSING times. Read only: it has no write.
const MISSING = 3;
// as `bd list` filters: without all, closed beads are left out
const listed = (beads, { label, all, assignee, status } = {}) => beads.filter((b) => (status ? String(status).split(',').includes(b.status) : all || b.status !== 'closed')
  && (!label || (b.labels || []).includes(label)) && (!assignee || b.assignee === assignee));
function onceBd(store) {
  const kept = {};
  const once = (k, fn) => { if (!kept[k]) { try { kept[k] = { value: fn() }; } catch (err) { kept[k] = { err }; } } if (kept[k].err) throw kept[k].err; return kept[k].value; };
  const all = () => once('all', () => store.list({ all: true }) || []);
  const byId = () => once('byId', () => new Map(all().map((b) => [b.id, b])));
  let asked = 0;
  return {
    list: (o) => listed(all(), o),
    ready: () => once('ready', () => { all(); return store.ready() || []; }),
    show(id) {
      let m;
      try { m = byId(); } catch (err) { return null; }
      if (!m.has(id)) m.set(id, asked++ < MISSING ? store.show(id) : null);
      return m.get(id);
    },
  };
}

// One reading of the tracker for a gate, which must tell a bead that is not there from one that could not be read, as
// onceBd does not. bd is asked for the whole list at the first read; a bead the list does not hold, and every bead where
// the list failed, is asked for by itself. A bead found, or known not to exist, is not asked for again; a read that
// failed is. Read only: it has no write.
function oneReading(store) {
  if (store.oneReading) return store;
  let all = null;
  let tried = false;
  let failed = null;
  const seen = new Map(); // null: no such bead
  const known = (id) => {
    if (!tried) {
      tried = true;
      try { all = store.list({ all: true }) || []; for (const b of all) seen.set(b.id, b); } catch (err) { all = null; failed = err; }
    }
    return seen.has(id);
  };
  return {
    oneReading: true,
    lookup(id) {
      if (known(id)) return seen.get(id) ? { bead: seen.get(id) } : { missing: true };
      const r = lookupBead(store, id);
      if (!r.error) seen.set(id, r.bead || null);
      return r;
    },
    show(id) {
      if (known(id)) return seen.get(id);
      const b = store.show(id) || null; // null also for a read that failed, so it is not kept
      if (b) seen.set(id, b);
      return b;
    },
    // a list asked for later is tried again after one that failed: what it is for may refuse
    list(o) {
      const first = !tried;
      known('');
      if (all) return listed(all, o);
      if (first) throw failed;
      return store.list(o);
    },
  };
}

// bd held to a deadline, for a check inside a hook. A read that failed or ran out of time throws and sets missed: what
// follows from it is no ground to refuse, and whoever asked says what was not checked, and why: null for want of time.
const CALL_MS = 4000;
const LIST_MS = 6000;
function timedBd(bd, deadline) {
  const seen = new Map();
  let all = null;
  let prefix = '';
  const call = (fn, most = CALL_MS) => {
    const left = deadline - Date.now();
    if (left < 100) { r.fail(new Error('timed out')); throw new Error('the check ran out of time'); }
    if (typeof bd.setTimeout === 'function') bd.setTimeout(Math.min(most, left));
    try { return fn(); } catch (err) { r.fail(err); throw err; }
  };
  const r = {
    missed: false,
    why: null,
    fail(err) { r.missed = true; r.why = timedOut(err) || /timed out/.test(err.message) ? null : readError(err); },
    // bd takes `8yno.5` for `<prefix>-8yno.5` before anything else it could stand for, and so does this where every id has that
    // prefix. Any other word (a part of an id, one that is gone or that `bd list` leaves out) only bd can place, so bd is
    // asked for it alone.
    show(id) {
      if (!seen.has(id) && all && seen.has(prefix + id) && all.filter((b) => b.id.endsWith(`-${id}`)).length === 1) return seen.get(prefix + id);
      if (!seen.has(id)) seen.set(id, call(() => { const x = lookupBead(bd, id); if (x.error) throw new Error(x.error); return x.bead || null; }));
      return seen.get(id);
    },
    list: (o) => (all ? listed(all, o) : call(() => bd.list(o))),
    // The whole tracker in one read, which show and list are then served from: with several hundred items a bd call for
    // each bead ran out of time, and what is not read goes ahead. A list that fails leaves each to be read by itself.
    preload() {
      if (all) return;
      const was = [r.missed, r.why];
      try { all = call(() => bd.list({ all: true }) || [], LIST_MS); } catch (err) { [r.missed, r.why] = was; return; }
      const n = new Map(); // the tracker's prefix: the one most ids have, if all begin with it; else which is bd's own is not to be told from here
      for (const b of all) if (b && b.id) { if (!seen.has(b.id)) seen.set(b.id, b); const p = b.id.slice(0, b.id.lastIndexOf('-') + 1); n.set(p, (n.get(p) || 0) + 1); }
      prefix = [...n].sort((a, b) => b[1] - a[1]).map(([p]) => p)[0] || '';
      if (!all.every((b) => b && b.id && b.id.startsWith(prefix))) prefix = '';
    },
  };
  return r;
}
// The bead a command names, or null with a note of what was not checked. Such a read stands for itself: an id only bd
// cannot place leaves what is said of the others whole.
function namedBead(store, id, unchecked, notes) {
  const was = [store.missed, store.why];
  try { return store.show(id); } catch (err) { notes.push({ id, unchecked, why: store.why }); [store.missed, store.why] = was; return null; }
}

module.exports = { namedBead, makeBd, onceBd, oneReading, timedBd, listed, bdEnv, lookupBead, lookupProblem, readError, NOT_FOUND };
