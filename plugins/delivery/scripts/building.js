#!/usr/bin/env node
// scripts/building.js — what is being built right now, from the records AND the sessions. Read only.
//   building.js [--project <root>]... [--json]
//
// The beads alone say "in progress" for a story whose builder session died days ago: asked "what is being
// built", three model tiers answered "two pieces of work are in progress" with nothing running. This reads
// each product's in-progress beads (bd), their holder's session now (`claude agents --json`, matched to the
// holder's role directory as team-revive.js matches it: lib/one-session.js liveOf), the owner's pause, and
// the bead's last activity. The first line says in plain words whether anything is being built; the Chief
// of Staff answers every status question from this output alone. The products are the current project and
// each --project root. Exit codes: 0 read; 1 a source could not be read (said in the output); 2 usage.
const path = require('path');
const OS = require('./lib/one-session.js');

const USAGE = 'usage: building.js [--project <root>]... [--json]';

function parse(argv) {
  const o = { projects: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--project') { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--project needs a root'); o.projects.push(argv[++i]); }
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

// "dev@pc/builder-1" -> "builder-1"; a bare instance stays; null for no holder
const WORKING = new Set(['busy', 'working']);
const holderOf = (assignee) => { const s = String(assignee || '').trim(); return s ? s.slice(s.lastIndexOf('/') + 1) : null; };
const one = (s) => String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
const ago = (iso, now) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'unknown';
  const m = Math.max(0, Math.round((now - t) / 60e3));
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};

// One product: { product, root, paused, beads: [{ id, title, holder, session, last }], unreadable: [] }
// session: 'working' (an open session of the holder that is busy), 'idle' (open, between turns), 'missing',
// 'retired' (missing, and the holder is retired in team.json), 'unknown'
function readProduct(root, live, now, deps) {
  const M = require('./lib/manifest.js');
  const out = { product: path.basename(root), root, paused: false, beads: [], unreadable: [] };
  let team = null;
  try { team = M.loadManifest(root).team; out.product = team.project || out.product; } catch (err) { out.unreadable.push(`team.json (${one(err.message).slice(0, 100)})`); }
  let beads = [];
  try { beads = (deps.bd ? deps.bd(root) : require('./lib/bd.js').makeBd({ cwd: root, timeoutMs: 15000 })).list({ status: 'in_progress' }) || []; } catch (err) { out.unreadable.push(`the in-progress beads (${one(err.message).slice(0, 100)})`); }
  try { out.paused = Boolean((deps.pause || ((r) => require('./lib/goal.js').activePause(r, { warn: false })))(root).paused); } catch (err) { out.unreadable.push("the owner's pause"); }
  let roster = {};
  // a roster file that is not there is an empty one; one that cannot be read is said (it places the holders' directories)
  try { roster = (deps.roster ? deps.roster(root) : require('./lib/roster.js').readRoster(root).instances) || {}; } catch (err) { if (err && err.code === 'ENOENT') roster = {}; else out.unreadable.push(`the roster (${one(err && err.message).slice(0, 100)})`); }
  if (live === null) out.unreadable.push('the open sessions (`claude agents --json` failed)');
  const retired = new Set(team ? M.expandInstances(team).filter((i) => i.role && i.role.retired).map((i) => i.instance) : []);
  for (const b of beads) {
    const holder = holderOf(b.assignee);
    let session = 'unknown';
    if (!holder) session = 'missing';
    else if (Array.isArray(live) && team) {
      const e = roster[holder] || {};
      const roleDir = e.role_dir || path.join(root, '..', `${team.project}-team`, holder);
      const mine = OS.liveOf(holder, { roleDir, live, prefix: team.prefix }) || [];
      // claude agents --json gives "busy" or "idle" (lib/one-session.js reads any other status as busy); here only
      // a status known to mean working counts as working, and one not known is printed as it is
      const states = mine.map((s) => String(s.status || ''));
      session = !mine.length ? 'missing' : states.some((x) => WORKING.has(x)) ? 'working' : states.every((x) => x === 'idle') ? 'idle' : `other: ${states.find((x) => x !== 'idle') || 'no status'}`;
    }
    // no session of a retired holder will ever run, so "none is running" would read as one that may come back
    if (session === 'missing' && holder && retired.has(holder)) session = 'retired';
    out.beads.push({ id: b.id, title: one(b.title), holder, session, last: b.updated_at || b.created_at || null });
  }
  return out;
}

// The plain first line, across every product
function headline(products) {
  const all = products.flatMap((p) => p.beads);
  if (products.some((p) => p.unreadable.length)) {
    const what = [...new Set(products.flatMap((p) => p.unreadable))].join('; ');
    return `Not known what is being built: could not read ${what}.`;
  }
  const paused = products.filter((p) => p.paused);
  const pre = paused.length ? `The team is paused by the owner${products.length > 1 ? ` (${paused.map((p) => p.product).join(', ')})` : ''}. ` : '';
  if (!all.length) return `${pre}Nothing is being built right now: no work is marked in progress.`;
  const n = (k) => all.filter((b) => b.session === k).length;
  const others = all.filter((b) => b.session.startsWith('other') || b.session === 'unknown').length;
  const plural = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
  if (!n('working')) {
    const why = !n('idle') && !others ? 'no builder session is running' : `no session is working on ${all.length === 1 ? 'it' : 'them'} (${[n('idle') ? `${n('idle')} idle` : '', n('missing') + n('retired') ? `${n('missing') + n('retired')} with no session` : '', others ? `${others} in a state not known to be working` : ''].filter(Boolean).join(', ')})`;
    return `${pre}Nothing is being built right now: ${plural(all.length, 'piece')} of work ${all.length === 1 ? 'is' : 'are'} marked in progress but ${why}.`;
  }
  return `${pre}${n('working')} of ${plural(all.length, 'piece')} of work in progress ${n('working') === 1 ? 'has' : 'have'} a session working on it now${all.length - n('working') ? `; ${all.length - n('working')} ${all.length - n('working') === 1 ? 'has' : 'have'} none working` : ''}.`;
}

const SESSION_WORDS = { working: 'its session is working', idle: 'its session is idle', missing: 'no session of it is running', retired: 'it is retired, so nobody works on this until it is reassigned', unknown: 'whether its session runs is not known' };
const sessionWords = (k) => SESSION_WORDS[k] || `its session is in the state "${k.replace(/^other: /, '')}", not known to be working`;

function lines(products, now) {
  const out = [headline(products)];
  for (const p of products) {
    for (const u of p.unreadable) out.push(`${p.product}: could not read ${u}.`);
    for (const b of p.beads) out.push(`${p.product}: ${b.title || 'untitled work'} (${b.id}): held by ${b.holder || 'nobody'}, ${sessionWords(b.session)}${p.paused ? ', the team is paused' : ''}, last activity ${ago(b.last, now)}.`);
  }
  return out;
}

function main(argv, { cwd = process.cwd(), env = process.env, findRoot, live, now = Date.now(), ...deps } = {}) {
  let a;
  try { a = parse(argv); } catch (err) { return { code: 2, out: `building.js: ${err.message}\n${USAGE}` }; }
  const here = (findRoot || require('./lib/manifest.js').findProjectRoot)(cwd);
  const real = (p) => { try { return require('fs').realpathSync(p); } catch (err) { return path.resolve(p); } };
  const roots = [...new Set([...(here ? [here] : []), ...a.projects.map((r) => path.resolve(cwd, r))].map(real))];
  if (!roots.length) return { code: 2, out: `building.js: no project here; pass --project <root>\n${USAGE}` };
  const list = live !== undefined ? live : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  const products = roots.map((r) => readProduct(r, list, now, deps));
  const bad = products.some((p) => p.unreadable.length);
  if (a.json) return { code: bad ? 1 : 0, out: JSON.stringify({ headline: headline(products), products }, null, 2) };
  return { code: bad ? 1 : 0, out: lines(products, now).join('\n') };
}

module.exports = { main, readProduct, headline, lines, holderOf };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `building.js: ${err.message}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
