// scripts/lib/inbox.js — messages for a role whose session is not running.
// A role session that sends to another one gets "No agent named '<x>' is reachable" when that session
// is not running (measured 2026-10-25: a launched team's sessions run one turn at a time, so between
// turns every send failed and the message was lost; the sender then had nobody to tell). What the plugin's
// own scripts queue here (the watchdog, the Delivery Manager's pass, team-revive.js) reaches its target: the watchdog
// wakes it with the message (lib/watchdog.js, kind 'message'). A session's own failed SendMessage is not kept: no hook
// has done that since 0.44.0. Host-local, under the watchdog's git-ignored directory: messages are between sessions on
// this host, and the bead stays the record (team rule 5).
const fs = require('fs');
const path = require('path');

const REL = path.join('.delivery', 'watchdog', 'inbox');
// The file is where a message stays whole: a wake that must shorten one names its line here. It kept
// only 1200 characters, so the full text was lost before any wake (5q3). The bound now only stops a
// runaway send; a message past it records its real length, and the wake says the file holds its start.
const MAX_TEXT = 65536;
const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '_');
const file = (root, to) => path.join(root, REL, `${safe(to)}.ndjson`);
const mark = (root, to) => path.join(root, REL, `${safe(to)}.delivered`);

// quiet: news that nobody has to act on now. It goes with the role's next wake, and is no reason to wake a role or to
// start a team (toActOn, lib/watchdog.js stalls).
function queue(root, { to, from, summary, message, at, quiet = false }) {
  if (!to) return false;
  const dir = path.join(root, REL);
  fs.mkdirSync(dir, { recursive: true });
  const ig = path.join(root, '.delivery', 'watchdog', '.gitignore');
  if (!fs.existsSync(ig)) fs.writeFileSync(ig, '*\n');
  const text = String(message || '');
  // the stored start never splits a surrogate pair (one character in two code units): it steps back one
  const start = text.slice(0, MAX_TEXT);
  const stored = /[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start;
  fs.appendFileSync(file(root, to), `${JSON.stringify({ at: at || new Date().toISOString(), from: from || null, summary: summary ? String(summary).slice(0, 200) : null, message: stored, ...(text.length > stored.length ? { length: text.length } : {}), ...(quiet ? { quiet: true } : {}) })}\n`);
  // the host job starts a run now, not at its next pass (lib/kick.js)
  if (!quiet) require('./kick.js').kick(root, 'a message');
  return true;
}

function delivered(root, to) {
  try { return Number(fs.readFileSync(mark(root, to), 'utf8').trim()) || 0; } catch (err) { return 0; }
}

// [{ to, entries, upTo }] for every role with messages not yet handed over; upTo is the count to mark
function pending(root) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, REL)).filter((f) => f.endsWith('.ndjson')); } catch (err) { return []; }
  const out = [];
  for (const f of names) {
    const to = f.replace(/\.ndjson$/, '');
    let rows = [];
    try { rows = fs.readFileSync(path.join(root, REL, f), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (err) { return null; } }).filter(Boolean); } catch (err) { continue; }
    const from = delivered(root, to);
    // file is where every message stays whole: a wake that must shorten one names it, with the line
    if (rows.length > from) out.push({ to, entries: rows.slice(from), upTo: rows.length, file: path.join(root, REL, f) });
  }
  return out;
}

// of what pending() gives, the messages somebody has to act on
const toActOn = (list) => list.map((m) => ({ ...m, entries: m.entries.filter((e) => !e.quiet) })).filter((m) => m.entries.length);

function markDelivered(root, to, upTo) {
  fs.mkdirSync(path.join(root, REL), { recursive: true });
  fs.writeFileSync(mark(root, to), `${Math.max(upTo, delivered(root, to))}\n`);
}

// Who a message sent to `name` is for. A role session once sent to "steward" (a duty some roles have,
// team.json `steward: true`, not a session name) and to a misspelt role: the message was kept under that
// name, the watchdog found no session for it at every run, and nobody ever read it.
// -> { to, via } for a role instance on the team ("steward" is this host's steward role), or
//    { unknown: true, names } when no instance on the team answers to it
// Sessions are named <instance>@<team> (lib/session-name.js): a qualified name with this team's prefix
// is its instance; one with another team's prefix is no session of this team (unknown).
function resolveTarget(team, name, host) {
  const M = require('./manifest.js');
  const SN = require('./session-name.js');
  const active = M.expandInstances(team || {}).filter((i) => !(i.role && i.role.retired));
  const names = active.map((i) => i.instance);
  const parsed = SN.parseSessionName(name);
  if (parsed.prefix !== null && !SN.samePrefix(parsed.prefix, team && team.prefix)) return { unknown: true, names };
  const want = M.canonicalRoleId(parsed.instance);
  if (want === 'steward') {
    const s = active.find((i) => i.role && i.role.steward === true && (!host || i.role.host === host));
    return s ? { to: s.instance, via: 'steward' } : { unknown: true, names };
  }
  return names.includes(want) ? { to: want, via: null } : { unknown: true, names };
}

// Who answers for a role that is retired in team.json. Its session never runs again, so a message kept for it, work it
// still holds and a review sent back to it would reach nobody.
// -> null when `name` is not a retired role of the team; else { instance, to } (a live role of this team),
//    { instance, served: root } (a Chief of Staff served by another project's: served_by) or { instance, none: true }
// The Delivery Manager answers for every role but its own and the Chief of Staff's: it hands work out.
function standIn(team, name) {
  const M = require('./manifest.js');
  const SN = require('./session-name.js');
  if (!team || !Array.isArray(team.roles)) return null; // a team that cannot be read names nobody
  const all = M.expandInstances(team);
  const parsed = SN.parseSessionName(name);
  if (parsed.prefix !== null && !SN.samePrefix(parsed.prefix, team && team.prefix)) return null;
  const want = M.canonicalRoleId(parsed.instance);
  const mine = all.find((i) => i.instance === want);
  if (!mine || !(mine.role && mine.role.retired)) return null;
  const idOf = (i) => M.canonicalRoleId(i.role.id);
  const live = (id) => (all.find((i) => idOf(i) === id && !i.role.retired) || {}).instance;
  const cos = all.find((i) => idOf(i) === 'chief-of-staff');
  const served = cos && cos.role.retired && cos.role.served_by ? cos.role.served_by : null;
  const base = { instance: mine.instance };
  if (mine === cos && served) return { ...base, served };
  const to = ['delivery-lead', 'chief-of-staff'].filter((id) => id !== idOf(mine)).map(live).find(Boolean);
  return to ? { ...base, to } : served ? { ...base, served } : { ...base, none: true };
}

// the one sentence said about a retired role by whatever tells a sender where its message goes; null when nobody answers
const retiredWord = (s) => (s && s.to ? `${s.instance} is retired; ${s.to} answers for it` : s && s.served ? `${s.instance} is retired; the Chief of Staff of ${s.served}, the project that serves this one, answers for it` : null);

// Hand the messages kept for a retired role to the project that answers for it: a product whose Chief of Staff is
// another project's (served_by) has no session of its own to wake with them, so they go into that project's inbox, and
// its own host job wakes its Chief of Staff. Only where the committed team.json names that project
// (lib/owner-stop.js servedBy), and only to a project with a live Chief of Staff. Messages a role of this same team
// answers for are not moved: the watchdog wakes that role with them (lib/watchdog.js stalls).
// dryRun: nothing is moved, the lines say what would be. -> [line]
function forwardServed(root, team, { dryRun = false, now, deps = {} } = {}) {
  const lines = [];
  for (const m of pending(root)) {
    const s = standIn(team, m.to);
    if (!s || s.to) continue;
    const n = `${m.entries.length} message${m.entries.length === 1 ? '' : 's'} for ${s.instance}, which is retired`;
    if (s.none) { lines.push(`Nobody reads: ${n}, and no live role answers for it (${m.file}).`); continue; }
    try {
      const ok = require('./owner-stop.js').servedBy(root, s.served, deps);
      if (!ok.ok) throw new Error(ok.why);
      const M = require('./manifest.js');
      const there = M.expandInstances(M.loadManifest(s.served).team).find((i) => M.canonicalRoleId(i.role.id) === 'chief-of-staff' && !i.role.retired);
      if (!there) throw new Error(`${s.served} has no live Chief of Staff`);
      if (dryRun) { lines.push(`Would hand on: ${n}, to the Chief of Staff that serves this project (${s.served}).`); continue; }
      const name = (team && team.project) || path.basename(root);
      m.entries.forEach((e, i) => {
        const cut = Number(e.length) > String(e.message || '').length ? ` (the first ${String(e.message || '').length} characters of ${e.length})` : '';
        queue(s.served, { to: there.instance, from: `${e.from || 'unknown'} (${name})`, summary: e.summary, quiet: e.quiet, at: now || new Date().toISOString(),
          message: `Sent on ${e.at} to ${s.instance} of ${name} (${root}), a project you serve${cut}: ${e.message || ''}` });
        // marked one by one: a run that stops half way hands none on twice but the one it was at
        markDelivered(root, m.to, m.upTo - m.entries.length + i + 1);
      });
      lines.push(`Handed on: ${n}, to the Chief of Staff that serves this project (${s.served}).`);
    } catch (err) { lines.push(`Nobody reads: ${n}; they could not be handed to the project that serves this one (${String(err.message).split('\n')[0]}). They are kept in ${m.file}.`); }
  }
  return lines;
}

module.exports = { standIn, retiredWord, forwardServed, MAX_TEXT, REL, queue, pending, toActOn, markDelivered, delivered, resolveTarget };
