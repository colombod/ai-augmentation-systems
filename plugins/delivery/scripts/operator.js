#!/usr/bin/env node
// scripts/operator.js — the operator CLI: capture, record, verify and carry the operator's decisions.
//
// Exit codes: 0 ok; 1 refused or not verified; 2 usage or environment error.
// Every command accepts --project <root> and --json. Write commands require a valid role marker
// (prepare-role writes it and DELIVERY_ROLE names the instance) and end with a best-effort publish.
const fs = require('fs');
const path = require('path');
const { findProjectRoot, expandInstances, loadManifest, canonicalRoleId } = require('./lib/manifest.js');
const { bdOptionsFor } = require('../hooks/scripts/role-context.js');
const { makeBd } = require('./lib/bd.js');
const { readRoster } = require('./lib/roster.js');
const transcript = require('./lib/transcript.js');
const log = require('./lib/operator-log.js');
const R = require('./lib/operator-records.js');
const OQ = require('./lib/open-questions.js');
const C = require('./lib/confirmation.js');
const OB = require('./lib/outside-box.js');

class UsageError extends Error {}

const BOOLEAN_FLAGS = new Set(['json', 'force', 'all', 'format-check', 'help', 'pending', 'adopt-remote']);
const COMMANDS = ['publish', 'refresh', 'sync', 'record', 'delegate', 'decide', 'revoke', 'ack', 'ask', 'put', 'outside-box', 'withdraw', 'answer', 'ratify',
  'find', 'ledger', 'pending', 'verify', 'show', 'problems', 'quarantine', 'repair', 'rehost'];

const USAGE = `usage: operator.js <command> [options]   (all commands: --project <root> --json)
  sync [--all] [--format-check]   (--transcript <path> and --session <id> are refused in role lanes: capture reads the session's own transcript)
  record --cite in-N --quote "<exact words>" --statement "<what was decided>" [--scope bead:ID,label:L,initiative:I] [--answers q-N] [--supersedes ID] [--goal <field>=<value>]
  delegate --cite in-N --quote "<...>" --statement "<...>" --grant "<one sentence: what is delegated>" --scope ... [--until DATE] [--max-uses N] [--answers q-N]
  decide --under del-N --statement "<...>" --scope ... [--answers q-N]
  revoke --cite in-N --quote "<...>" --target ID
  ack --input in-N --reason "<why this input is not a decision>"
  ack --pending --reason 'conversational'   every pending input of this session that may not answer an open question
  ask --text "<question>" --asker <instance> [--bead ID] [--options "A|B"] [--approves "A"] [--recommendation "<...>"] [--scope ...]
  put --question q-N | --text "<question>" [--options "A|B"] [--approves "A"] [--bead ID]   the question waits for the owner as text: logged once, one message for their phone
  outside-box --question q-N [--from <session id>] [--goal <field>=<value>]   (chief of staff) what a session outside the team puts to the owner; with --from, record the answer tapped there
  withdraw --question q-N --reason "<...>"
  answer --cite dec-N[,del-M,...] --question "<...>" --answer "<...>" --confidence settled|inferred [--rationale "<...>"] [--scope ...] [--answers q-N] [--supersedes ID]
  ratify --cite in-N --quote "<...>" --target ans-N|del-N
  find [--scope ...] [--text "<words>"] [--all]
  ledger [--bead ID] [--status open|answered|withdrawn]
  pending [--since 24h] [--all]
  verify <id>        show <id>
  problems           everything that is excluded, diverged or unpublished (exit 1 when state is affected)
  rehost --instance <i> --reason "<why it moved>" [--to-host H] [--to-machine M]   record that an instance moved host or machine
  quarantine --file records/<i>.ndjson --reason "<...>" [--adopt-remote]   (chief of staff, or the chain's own instance or host) set a failing chain aside as evidence
  repair --instance <i>   repair a torn tail of that instance's own chain (the partial line is kept as evidence)
  publish [--force]  refresh

Trust: roles are trusted cooperatively. The role marker, DELIVERY_ROLE_DIR and .delivery-session are plain
files and variables a session with Bash could spoof; the hash chains, recorded heads and git history make
tampering detectable, they are not an access boundary.`;

// ---- argument parsing ----

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (BOOLEAN_FLAGS.has(key)) { flags[key] = true; continue; }
      let val;
      if (eq > 0) val = a.slice(eq + 1);
      else {
        if (i + 1 >= argv.length) throw new UsageError(`--${key} needs a value`);
        val = argv[++i];
      }
      flags[key] = val;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function need(flags, ...names) {
  for (const n of names) {
    if (typeof flags[n] !== 'string' || flags[n] === '') throw new UsageError(`--${n} is required`);
  }
}

function csv(v) { return typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []; }

function parseScope(v) {
  const out = { beads: [], labels: [], initiatives: [] };
  if (v === undefined || v === '') return out;
  for (const tok of csv(v)) {
    const i = tok.indexOf(':');
    const kind = i > 0 ? tok.slice(0, i) : '';
    const val = i > 0 ? tok.slice(i + 1) : '';
    const key = { bead: 'beads', beads: 'beads', label: 'labels', labels: 'labels', initiative: 'initiatives', initiatives: 'initiatives' }[kind];
    if (!key || !val) throw new UsageError(`scope entry "${tok}" must look like bead:ID, label:NAME or initiative:NAME`);
    out[key].push(val);
  }
  return out;
}

// --goal <field>=<value>: the decision is made for this goal-sheet change (goal.js set accepts only
// such a record, and only when the owner's quote states the value)
function goalLabel(v) {
  const Goal = require('./lib/goal.js');
  const m = /^([a-z_.]+)=(.+)$/s.exec(String(v || ''));
  if (!m || !Goal.FIELDS[m[1]]) throw new UsageError(`--goal must be <field>=<value> with a field of ${Object.keys(Goal.FIELDS).join(', ')}`);
  return `goal:${m[1]}=${m[2].trim()}`;
}

function parseSince(v) {
  if (v === undefined) return undefined;
  const m = /^(\d+)([smhd])$/.exec(String(v));
  if (m) return new Date(Date.now() - Number(m[1]) * { s: 1e3, m: 6e4, h: 3600e3, d: 86400e3 }[m[2]]).toISOString();
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new UsageError(`--since "${v}" must be a duration like 24h or an ISO timestamp`);
  return new Date(t).toISOString();
}

// ---- context ----

// The role session that runs this command is read from the processes above it (lib/session-identity.js), never
// from the command's environment or working directory: `cd <the Chief of Staff's folder> && DELIVERY_ROLE=
// chief-of-staff operator.js decide ...` from a builder's session records nothing as the Chief of Staff. Reading
// works anywhere; a writer needs that role session (requireWriter). procs (tests): the processes above.
function buildContext(flags, { procs } = {}) {
  const cwd = process.cwd();
  const SI = require('./lib/session-identity.js');
  const id = SI.identify(procs ? { procs } : {});
  const j = SI.judge(id, cwd, process.env);
  let valid = null;
  let markerError = null;
  if (j.role) {
    try {
      const { team, hosts } = loadManifest(id.projectRoot);
      const entry = expandInstances(team).find((i) => i.instance === id.instance);
      valid = entry ? { marker: id.marker, team, hosts, role: entry.role, roleDir: id.roleDir } : null;
    } catch (e) { valid = null; markerError = e; }
  }
  let projectRoot = flags.project ? path.resolve(flags.project) : null;
  if (!projectRoot) projectRoot = (valid && valid.marker.project_root) || findProjectRoot(cwd);
  if (!projectRoot) throw new UsageError('no delivery project found: run from a role session or pass --project <root>');
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) throw new UsageError(`project root ${projectRoot} does not exist`);
  let sessionId = (valid && transcript.ownSessionId()) || 'unknown';
  if (valid && sessionId === 'unknown') {
    try { sessionId = fs.readFileSync(require('./lib/roster.js').sessionLocator(valid.roleDir).session, 'utf8').trim() || 'unknown'; } catch (e) { /* none yet */ }
  }
  const ctx = {
    projectRoot,
    json: !!flags.json,
    valid,
    roleDir: valid ? valid.roleDir : null,
    by: valid ? { instance: valid.marker.instance, role: valid.role.id, session_id: sessionId } : null,
    host: valid ? valid.role.host : (process.env.DELIVERY_HOST || undefined),
    projectFlag: flags.project ? path.resolve(flags.project) : null,
    refreshed: false,
    warnings: [],
    markerError,
    // why the session's role could not be established: writers refuse with it
    identityRefused: j.refused || null,
  };
  // a role session whose project manifest does not load (or no longer lists it, or retired it): say what to restore
  if (id.kind === 'unclear' && id.misplaced && id.marker && typeof id.marker.project_root === 'string' && path.isAbsolute(id.marker.project_root)) {
    let team = null;
    try { team = loadManifest(id.marker.project_root).team; } catch (e) { team = null; }
    let instances = [];
    try { instances = team ? expandInstances(team) : []; } catch (e) { instances = []; }
    const entry = instances.find((i) => i.instance === id.marker.instance);
    if (!instances.length) ctx.manifestUnavailable = true;
    else if (!entry) ctx.unknownInstance = id.marker.instance;
    else if (entry.role.retired) ctx.retiredInstance = id.marker.instance;
  }
  if (ctx.by) {
    if (ctx.host) ctx.by.host = ctx.host;
    ctx.by.machine = R.machineId();
  }
  ctx.instance = ctx.by ? ctx.by.instance : undefined;
  // every instance the manifest places on this host: their records chains are written only here
  ctx.hostInstances = [];
  if (valid && ctx.host) {
    try { ctx.hostInstances = expandInstances(valid.team).filter((i) => log.safeHost(i.role.host) === log.safeHost(ctx.host)).map((i) => i.instance); } catch (e) { ctx.hostInstances = []; }
  }
  // once per command: the first call fetches and brings other writers' files; later calls do nothing
  ctx.refreshOnce = () => {
    if (ctx.refreshed) return ctx.refreshResult;
    ctx.refreshed = true;
    ctx.refreshResult = log.refresh(projectRoot, { host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
    return ctx.refreshResult;
  };
  ctx.onWarning = (w) => ctx.warnings.push(w);
  return ctx;
}

function requireWriter(ctx) {
  if (ctx.by && ctx.projectFlag && real(ctx.projectFlag) !== real(ctx.valid.marker.project_root)) {
    throw new R.OperatorError('project_mismatch', `--project ${ctx.projectFlag} is not the project of this role (${ctx.valid.marker.project_root}); records are written to the role's own project only. Drop --project`);
  }
  if (!ctx.by && ctx.manifestUnavailable) {
    throw new R.OperatorError('manifest_unavailable', '.delivery/team/team.json cannot be loaded or lists no instances, so this session cannot be attributed to a role and nothing is recorded; restore .delivery/team/team.json (for example git checkout -- .delivery/team/team.json)');
  }
  if (!ctx.by && ctx.unknownInstance) {
    throw new R.OperatorError('unknown_instance', `instance ${ctx.unknownInstance} is not in .delivery/team/team.json, so nothing is recorded from this session; restore .delivery/team/team.json or ask the chief of staff to add the instance`);
  }
  if ((ctx.valid && ctx.valid.role && ctx.valid.role.retired) || ctx.retiredInstance) {
    throw new R.OperatorError('retired_instance', `instance ${ctx.by ? ctx.by.instance : ctx.retiredInstance} is retired in .delivery/team/team.json; its records stay verifiable but it records nothing new. Record from a live instance, or ask the chief of staff`);
  }
  if (!ctx.by && ctx.identityRefused) {
    throw new R.OperatorError('not_allowed', `which role session runs this command cannot be established (${ctx.identityRefused}), so nothing is recorded. Reading (verify, show, pending, find, ledger) works anywhere`);
  }
  if (!ctx.by) {
    throw new R.OperatorError('not_allowed', 'no role session runs this command (a role session is a Claude Code session started in its prepared role folder; the command\'s own directory and DELIVERY_ROLE do not make one), so nothing can be recorded here; run operator.js from a delivery role session. Reading (verify, show, pending, find, ledger) works anywhere');
  }
}

const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };

// Writing on stale state could ignore a revocation made on another host: refuse unless the
// refresh worked (or there is no remote to be stale against).
function divergedOwn(ctx) {
  const r = ctx.refreshResult;
  if (!r || !r.diverged || !r.diverged.length) return [];
  const own = [];
  if (ctx.instance) own.push(`records/${ctx.instance}.ndjson`);
  const inputs = ctx.host ? `inputs/${log.safeHost(ctx.host)}/` : null;
  return r.diverged.filter((p) => own.includes(p) || (inputs && p.startsWith(inputs)));
}

// The problem entry for a diverged own chain, with what the store found (an unauthorised rehost, the
// lines not written here) when it said.
function divergedProblem(ctx, d) {
  const det = ((ctx.refreshResult && ctx.refreshResult.diverged_detail) || []).find((x) => x.path === d);
  return { file: d, code: 'chain_diverged', ...(det && det.rehost ? { id: det.rehost } : {}),
    error: `${d} differs from the remote copy (another writer appended to it)${det && det.note ? `: ${det.note}` : ''}` };
}

// every writer: a diverged own chain refuses before anything is appended (a failed fetch does not)
function needNotDiverged(ctx) {
  ctx.refreshOnce();
  const dv = divergedOwn(ctx);
  if (dv.length) {
    throw new R.OperatorError('chain_diverged', `${dv.join(', ')} differs from the remote copy: another writer appended to a chain only this instance should (a forked instance or a second clone). Nothing more is written to it. operator.js problems shows what the remote added (and any rehost it relies on). The chief of staff, or this instance for its own chain (this host for its inputs chain), runs operator.js quarantine --file records/<instance>.ndjson (or inputs/<host>/<YYYY-MM>.ndjson): it keeps this copy as evidence and takes the remote copy, and when the remote copy only adds lines it names them and needs --adopt-remote after they are reviewed. One working copy per host label and instance is assumed: two clones writing as the same instance or host fork its chain`);
  }
}

function needFresh(ctx) {
  const r = ctx.refreshOnce();
  const dv = divergedOwn(ctx);
  if (dv.length) {
    throw new R.OperatorError('chain_diverged', `${dv.join(', ')} differs from the remote copy: another writer appended to a chain only this instance should (a forked instance or a second clone). Nothing more is written to it. operator.js problems shows what the remote added (and any rehost it relies on). The chief of staff, or this instance for its own chain (this host for its inputs chain), runs operator.js quarantine --file records/<instance>.ndjson (or inputs/<host>/<YYYY-MM>.ndjson): it keeps this copy as evidence and takes the remote copy, and when the remote copy only adds lines it names them and needs --adopt-remote after they are reviewed. One working copy per host label and instance is assumed: two clones writing as the same instance or host fork its chain`);
  }
  if (r && !r.ok && !r.no_remote) {
    throw new R.OperatorError('refresh_failed', `could not refresh from the project remote: ${String(r.reason || 'unknown').split('\n')[0]}; a revocation or decision made on another host may be missing, so nothing is recorded. Retry when the remote is reachable (operator.js refresh)`);
  }
}

// What a read should say about the refresh it attempted and about chains that failed verification.
function readWarnings(ctx, problems) {
  const w = [];
  const r = ctx.refreshResult;
  if (r && !r.ok && !r.no_remote) w.push(`could not refresh from the project remote: ${String(r.reason || 'unknown').split('\n')[0]}; records on other hosts may be missing`);
  if (r && r.diverged && r.diverged.length) w.push(`diverged: ${r.diverged.join(', ')} differ from the remote copy; another writer appended to a file only one writer should (a forked instance), or the remote copy was rewritten (operator.js problems)`);
  for (const p of problems || []) w.push(p.code === 'manifest_unavailable' ? `manifest_unavailable: ${p.error}` : p.id ? `${p.id} (${p.file}${p.line ? ':' + p.line : ''}) is excluded: ${p.error}` : `${p.file} fails verification: ${p.error}`);
  return w;
}

// with no usable manifest nothing is trusted: an empty answer is not "nothing found"
function manifestUnavailable(problems) { return (problems || []).some((p) => p.code === 'manifest_unavailable'); }

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function cursorStatus(projectRoot, sessionId) {
  try {
    const f = path.join(log.opDir(projectRoot), 'cursors', `${String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    return transcript.formatStatus(JSON.parse(fs.readFileSync(f, 'utf8')));
  } catch (e) { return 'ok'; }
}

// This session's own transcript: found by its session id; without one, the one a capture hook
// registered in <roleDir>/.delivery-transcript, else the roster entry of this instance. A registration is
// never used beside a session id: it may be an earlier session's.
function registeredTranscript(ctx) {
  if (!ctx.roleDir) return null;
  if (transcript.ownSessionId()) return transcript.ownTranscript();
  const loc = require('./lib/roster.js').sessionLocator(ctx.roleDir);
  try {
    const t = fs.readFileSync(loc.transcript, 'utf8').trim();
    if (t) return t;
  } catch (e) { /* fall back to the roster */ }
  // the roster names the owner's session: a fork never reads it as its own
  if (loc.fork) return null;
  try {
    const e = (readRoster(ctx.projectRoot).instances || {})[ctx.instance];
    return e && typeof e.transcript_path === 'string' && e.transcript_path ? e.transcript_path : null;
  } catch (e) { return null; }
}

// Inputs are captured from the calling session's own transcript only (spec 8.6): --transcript must be
// the transcript registered for this session, and --session this session's own id.
function checkOwnSyncFlags(ctx, flags) {
  const how = 'run operator.js sync without --transcript or --session: it finds this session\'s own transcript';
  if (flags.transcript !== undefined) {
    const mine = registeredTranscript(ctx);
    if (!mine || real(path.resolve(String(flags.transcript))) !== real(mine)) {
      throw new R.OperatorError('transcript_not_own', `--transcript ${flags.transcript} is not this session's own transcript${mine ? '' : ' (none is registered yet)'}; operator inputs are captured from the calling session's own transcript only. ${how}`);
    }
  }
  if (flags.session !== undefined && ctx.by) {
    if (ctx.by.session_id === 'unknown' || String(flags.session) !== ctx.by.session_id) {
      throw new R.OperatorError('transcript_not_own', `--session ${flags.session} is not this session's own id; operator inputs are captured from the calling session's own transcript only. ${how}`);
    }
  }
}

function transcriptPathFor(ctx, flags) {
  checkOwnSyncFlags(ctx, flags);
  if (flags.transcript) return path.resolve(flags.transcript);
  return registeredTranscript(ctx);
}

function syncOne(ctx, { transcriptPath, sessionId, instance, role, roleSince }) {
  return log.syncTranscript({ projectRoot: ctx.projectRoot, transcriptPath, sessionId, instance, role, host: ctx.host, roleSince });
}

// Sync this session's transcript; when `cite` is not found yet, retry for up to 2 s (the transcript
// can lag the hook), and for another host's input refresh once instead.
function syncCurrent(ctx, flags, cite) {
  const tr = transcriptPathFor(ctx, flags);
  let res = { added: 0, status: 'ok' };
  const sid = flags.session || (ctx.by.session_id !== 'unknown' ? ctx.by.session_id : (tr ? path.basename(tr).replace(/\.jsonl$/, '') : 'unknown'));
  const doSync = () => {
    if (!tr || !fs.existsSync(tr)) return;
    const r = syncOne(ctx, { transcriptPath: tr, sessionId: sid, instance: ctx.by.instance, role: ctx.by.role, roleSince: (() => {
      const b = log.roleBoundary(ctx.roleDir, sid, { projectRoot: ctx.projectRoot, instance: ctx.by.instance });
      // the session's own transcript, found without a hook: earlier history copied into it is left out;
      // with no creation time to tell by, only what is said after the first read counts
      if (tr === transcript.ownTranscript()) return transcript.startedAt(tr) || b.since;
      return b.created ? null : b.since;
    })() });
    res = { added: res.added + r.added, status: r.status };
  };
  doSync();
  if (cite && !log.getInput(ctx.projectRoot, cite)) {
    const p = log.parseId(cite);
    if (p && log.safeHost(p.host) !== log.safeHost(ctx.host)) {
      ctx.refreshOnce();
    } else {
      const deadline = Date.now() + 2000;
      while (!log.getInput(ctx.projectRoot, cite) && Date.now() < deadline) { sleep(200); doSync(); }
    }
  }
  return res;
}

function refuseIfFormatUnrecognised(ctx, syncRes, cite) {
  const bad = (syncRes && syncRes.status === 'format_unrecognised')
    || (cite && (() => {
      const e = log.getInput(ctx.projectRoot, cite);
      return e && e.session_id && cursorStatus(ctx.projectRoot, e.session_id) === 'format_unrecognised';
    })());
  if (bad) {
    throw new R.OperatorError('format_unrecognised', 'the transcript format was not recognised, so operator inputs cannot be trusted and nothing is recorded; tell the chief of staff (the transcript reader needs an update)');
  }
}

// ---- output ----

function out(ctx, jsonObj, lines) {
  if (ctx.quiet) return;
  if (ctx.json) process.stdout.write(JSON.stringify(jsonObj) + '\n');
  else process.stdout.write(lines.join('\n') + '\n');
}

function quoted(s) { return `"${s}"`; }

// the product a question belongs to, so the owner can tell which team asks (team.json "project")
function productName(projectRoot) {
  try { const t = loadManifest(projectRoot).team; if (t && typeof t.project === 'string' && t.project.trim()) return t.project.trim(); } catch (e) { /* no manifest */ }
  return path.basename(projectRoot);
}

function afterWrite(ctx, rec, extra = {}, lines = []) {
  // LEDGER.md is derived: regenerate it only on current state (a refresh in this command worked) and clean chains
  const ledgerNotes = [];
  try {
    const fr = ctx.refreshOnce();
    if (fr && !fr.ok && !fr.no_remote) ledgerNotes.push('LEDGER.md was not regenerated: this command could not refresh from the remote');
    else if (R.viewProblems(ctx.projectRoot).length) ledgerNotes.push('LEDGER.md was not regenerated: a chain or record fails validation (operator.js problems)');
    else R.writeLedger(ctx.projectRoot);
  } catch (e) { /* best effort */ }
  extra = { ...extra, warnings: [...(extra.warnings || []), ...ledgerNotes] };
  const pub = log.publish(ctx.projectRoot, { force: true, host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
  const published = !!pub.published;
  const warnings = [...(extra.warnings || []), ...ctx.warnings];
  const r = ctx.refreshResult;
  if (r && r.diverged && r.diverged.length) warnings.push(`diverged: ${r.diverged.join(', ')} differ from the remote copy; another writer appended to a file only one writer should (a forked instance), or the remote copy was rewritten (operator.js problems)`);
  const human = [rec.id, ...lines, ...warnings.map((w) => `warning: ${w}`),
    published ? 'published' : `unpublished (${pub.reason || 'not pushed'})`];
  out(ctx, { ok: true, id: rec.id, record: rec, ...(extra.product ? { product: extra.product } : {}), published, unpublished_reason: published ? undefined : (pub.reason || 'not pushed'), warnings }, human);
  return 0;
}

function bdNotes(ctx, beads, text) {
  const warnings = [];
  if (!beads.length) return warnings;
  let bd;
  try { bd = makeBd(bdOptionsFor(ctx.valid ? ctx.valid.marker : null, process.cwd())); } catch (e) { bd = null; }
  for (const b of beads) {
    try {
      if (!bd) throw new Error('bd is not available');
      bd.update(b, { appendNotes: text });
    } catch (e) {
      warnings.push(`could not append the decision note to bead ${b} (${String(e.message).split('\n')[0]}); the record itself is written`);
    }
  }
  return warnings;
}

// the owner is there and questions already put to them wait: the box to offer once their own message is answered
function boxLines(ctx, p) {
  // a tap that is not recorded yet has answered its question
  const tapped = new Set(p.inputs.filter((i) => i.asked && typeof i.asked.question === 'string').map((i) => OQ.keyOf(ctx.projectRoot, i.asked.question)));
  const waiting = p.open_questions.filter((q) => q.put_at).reverse();
  if (!waiting.length || !ctx.by || ctx.by.role !== 'chief-of-staff') return [];
  const file = transcript.ownTranscript();
  if (transcript.ownerHere(file) !== true) return [];
  const aside = new Set(transcript.setAside(file).map((t) => OQ.keyOf(ctx.projectRoot, t)));
  const left = [];
  const open = waiting.filter((q) => {
    const key = OQ.keyOf(ctx.projectRoot, q.text);
    const why = tapped.has(key) ? 'a tap on it is not recorded yet' : aside.has(key) ? 'the owner set it aside in this conversation: again in the next briefing, or when they ask' : null;
    if (why) left.push({ id: q.id, why });
    return !why;
  });
  const b = OQ.boxOf(ctx.projectRoot, open);
  left.push(...b.left, ...p.open_questions.filter((q) => !q.put_at).reverse().map((q) => ({ id: q.id, why: 'for the briefing, not put to the owner yet' })));
  const lines = open.length ? [`The owner is here and questions wait for them. Answer their own message first. Then withdraw what is no longer needed (operator.js withdraw --question <id> --reason '<why>'), record what their message already answers, and offer the rest.`] : [];
  if (b.input) lines.push(`Ask with AskUserQuestion, exactly this input less those (${b.ids.join(', ')}, in this order; record each answer with its own --answers):`, JSON.stringify(b.input));
  if (b.words.length) lines.push(`Ask in words, a box takes two to four choices: ${b.words.map((q) => q.id).join(', ')}`);
  if (left.length) lines.push(`Not in ${b.input ? 'this' : 'a'} box: ${left.map((l) => `${l.id} (${l.why})`).join('; ')}`);
  return lines;
}
// a team whose Chief of Staff is another project's: its questions are logged there. Read only
function servingQuestions(root) {
  let home = null;
  try { home = require('./lib/manifest.js').servingProject(require('./lib/owner-stop.js').committedTeam(root)); } catch (e) { return null; }
  if (!home || real(home) === real(root)) return null;
  try {
    if (!fs.existsSync(home)) throw new Error('it is not there');
    const p = R.pending(home, { noLedger: true });
    const lines = [`Open questions with the Chief of Staff of ${productName(home)} (${p.open_questions.length}):`, ...p.open_questions.map((q) => `  ${q.id}  ${q.text}${q.asker && q.asker.bead ? ` (bead ${q.asker.bead})` : ''}; ${OQ.waitText(q)}`)];
    if (p.problems.length) lines.push(`  this list may lack some: ${p.problems.length} of that project's records could not be read`);
    return { home, questions: p.open_questions, lines };
  } catch (e) { return { home, questions: null, lines: [`warning: the questions with the Chief of Staff of ${home} could not be read: ${String(e.message).split('\n')[0]}`] }; }
}
// A tap on one question's box is not taken as the answer to another. Where the box had words that were never logged, a
// decision is kept with OTHER_WORDS in its scope: both texts can be read (verify), and no gate takes it for the owner's yes
// (gate-context.js ownersWords). A standing permission is refused. -> what to print, null where the words are the same
function otherWords(ctx, input, ids, { strict = false } = {}) {
  const root = ctx.projectRoot;
  const cite = input.id;
  const key = OQ.keyOf(root, input.asked.question);
  for (const id of ids) {
    const q = R.getRecord(root, id) || (ctx.refreshOnce() && R.getRecord(root, id));
    if (!q || q.kind !== 'question' || OQ.keyOf(root, q.text) === key) continue; // one that is not there is refused as such
    const same = R.ledger(root, {}).map((r) => ({ ...r.question, status: r.status })).filter((x) => OQ.keyOf(root, x.text) === key);
    const own = same.filter((x) => x.status === 'open').pop() || same[0];
    if (!own && !strict) return `the owner saw other words than ${id}: "${OQ.flat(input.asked.question)}"; logged: "${OQ.flat(q.text)}". If the answer is not about ${id}, take this record back. No gate counts it as the owner's yes for an item: for that, put the question in its logged words`;
    throw new R.OperatorError('other_question', `${cite} is a tap on a box with other words than ${id}, so it does not answer ${id}. ${own && own.status !== 'withdrawn' ? `Record it with --answers ${own.id}` : `Put ${id} to the owner in its own words, then record that answer`}`);
  }
  return null;
}

// What to note on a record that cites a tap: { label, warning }, {} where there is nothing. A question that was never logged
// says neither what was asked nor which options approve; and the owner's typed words in place of an option are told to
// be no yes when they are recorded, not when the work is at a gate. An order to stop needs none of this.
function boxNote(ctx, flags, scope, { strict = false } = {}) {
  if (!strict && String(flags.statement).trim().toLowerCase() === R.STOP_STATEMENT) return {};
  const input = log.listInputs(ctx.projectRoot, {}).find((e) => e.id === flags.cite);
  const ids = csv(flags.answers);
  if (input && !input.asked) return chatNote(ctx, flags, scope, input, ids, strict);
  if (!input || typeof input.asked.question !== 'string') return {};
  const other = otherWords(ctx, input, ids, { strict });
  if (other) return { label: R.OTHER_WORDS, warning: other };
  const refuse = (code, why) => { throw new R.OperatorError(code, `${why}. Put it to the owner in a box with the logged words, then record that answer`); };
  const q = ids.length ? R.askedIn(ctx.projectRoot, input, scope, ids[0]) : R.askedIn(ctx.projectRoot, input, scope) || (ctx.refreshOnce() && R.askedIn(ctx.projectRoot, input, scope));
  if (!q) {
    if (ids.length) return {}; // the store says what is wrong with it
    const why = `${input.id} answers a box whose question is not logged: "${OQ.flat(input.asked.question)}"`;
    if (strict) refuse('question_not_logged', why);
    return { label: R.OTHER_WORDS, warning: `${why}. No gate counts it as the owner's yes for an item: for that, the Chief of Staff logs the question (operator.js ask) and puts it to the owner in those words` };
  }
  if (!q.approves) return needsApproves(q.options, q.scope) ? { warning: `${q.id} was logged without --approves, so nothing here says whether "${OQ.flat(input.text)}" is a yes: act on it only if it says yes to what was asked` } : {};
  if (R.saysYes(q.approves, input)) return {};
  if (strict) refuse('answer_not_yes', `"${OQ.flat(input.text)}" is not an option of ${q.id} that approves (${q.approves.join(', ')})`);
  if (!R.isTyped(input) || R.plainNo(input.text)) return {};
  return { label: R.NOT_YET, warning: `the owner wrote "${OQ.flat(input.text)}" in place of an option, and that does not count as the yes to ${q.id} yet, so ${q.id} stays open. Ask again now, with what they wrote in the question (operator.js ask --approves ...), and withdraw ${q.id}; where they decided against it, only withdraw it` };
}
// the same for words typed in the chat, by the record's quote; where they cannot be told they count, and the role reads them
function chatNote(ctx, flags, scope, input, ids, strict) {
  const said = R.typedWords(flags.quote, { answered: ids.length > 0, approves: ids.flatMap((id) => (R.askedIn(ctx.projectRoot, input, scope, id) || {}).approves || []) });
  if (!said || !Object.values(scope).some((v) => v.length)) return {};
  if ((said.no || said.order) && strict) throw new R.OperatorError('answer_not_yes', `"${OQ.flat(flags.quote)}" is ${said.no || 'a no'}, so it delegates nothing`);
  if (said.no) return { ...(said.no === 'a question' ? { label: R.NOT_YET } : {}), warning: `"${OQ.flat(flags.quote)}" is ${said.no}: the record keeps it, and no gate counts it as the owner's yes` };
  return { warning: `the owner's words ${said.unsure}: act on this record as a yes only if they say yes to what is recorded` };
}
// for an item, a tap authorises work, so the question says which options do; Yes and No say it themselves
const needsApproves = (options, scope) => (options || []).length > 0 && !R.yesNo(options) && Object.values(scope || {}).some((v) => v.length);

// ack --pending: one command for the conversational inputs of this session. An input captured after
// the oldest open question may be the operator's answer to it, so it is left for a record (or an
// explicit ack by id) and named in the output.
function ackPending(ctx, flags) {
  need(flags, 'reason');
  if (flags.input) throw new UsageError('--pending acks every pending input of this session; drop --input, or drop --pending to ack one');
  requireWriter(ctx);
  needNotDiverged(ctx);
  syncCurrent(ctx, flags, null);
  const sid = ctx.by.session_id;
  const p = R.pending(ctx.projectRoot, { sessionId: sid !== 'unknown' ? sid : undefined, refresh: ctx.refreshOnce, noLedger: true });
  const mine = (p.inputs || []).filter((e) => e.session_id === sid && e.instance === ctx.by.instance);
  const openTs = (p.open_questions || []).map((q) => Date.parse(q.ts)).filter((t) => !Number.isNaN(t));
  const firstOpen = openTs.length ? Math.min(...openTs) : null;
  const acked = [];
  const kept = [];
  for (const e of mine) {
    if (firstOpen !== null && Date.parse(e.ts) > firstOpen) { kept.push(e.id); continue; }
    acked.push(R.ack({ projectRoot: ctx.projectRoot, input: e.id, reason: flags.reason, by: ctx.by, refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning }).id);
  }
  if (acked.length) { try { R.writeLedger(ctx.projectRoot); } catch (e) { /* best effort */ } }
  const pub = acked.length ? log.publish(ctx.projectRoot, { force: true, host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances }) : { published: false, reason: 'nothing written' };
  const lines = [acked.length ? `acked ${acked.length}: ${acked.join(', ')}` : 'nothing to ack'];
  if (kept.length) lines.push(`left pending (said after an open question was asked, so it may be its answer): ${kept.join(', ')}; record it with --answers q-..., or ack it by id`);
  if (acked.length) lines.push(pub.published ? 'published' : `unpublished (${pub.reason || 'not pushed'})`);
  out(ctx, { ok: true, acked, kept, published: !!pub.published, warnings: ctx.warnings }, lines);
  return 0;
}

// ---- commands ----

const handlers = {
  publish(ctx, flags) {
    const r = log.publish(ctx.projectRoot, { force: !!flags.force, host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
    const what = r.nothing_new ? 'nothing new to push' : `${r.entries || 0} ${r.entries === 1 ? 'entry' : 'entries'} pushed`;
    out(ctx, r, [r.published ? `published (${what})` : `unpublished (${r.reason || 'nothing pushed'})`]);
    // exit 1 when an error kept the entries from the remote; not for a store without a remote, a
    // project outside git, or a throttled call
    return r.published || ['no remote', 'not a git repository', 'throttled'].includes(r.reason) ? 0 : 1;
  },

  refresh(ctx) {
    const r = log.refresh(ctx.projectRoot, { host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
    const lines = [r.ok ? `refreshed (${(r.updated || []).length} files)` : (r.no_remote ? `nothing to refresh (${r.reason}; single-host project)` : `not refreshed (${r.reason})`)];
    if (r.diverged && r.diverged.length) lines.push(`warning: diverged: ${r.diverged.join(', ')} differ from the remote copy; another writer appended to a file only one writer should (a forked instance), or the remote copy was rewritten (operator.js problems)`);
    if (r.refused && r.refused.reason) lines.push(`warning: not committed in the private store: ${r.refused.reason}`);
    out(ctx, r, lines);
    return r.ok || r.no_remote ? 0 : 1;
  },

  sync(ctx, flags) {
    requireWriter(ctx);
    checkOwnSyncFlags(ctx, flags);
    const res = syncCurrent(ctx, flags, null);
    let added = res.added;
    let status = res.status;
    if (flags.all) {
      let roles = {};
      try { for (const i of expandInstances(ctx.valid.team)) roles[i.instance] = i.role.id; } catch (e) { roles = {}; }
      const roster = readRoster(ctx.projectRoot).instances || {};
      const mine = flags.transcript || (ctx.roleDir ? transcriptPathFor(ctx, {}) : null);
      for (const [inst, e] of Object.entries(roster)) {
        if (!e || !e.transcript_path || log.safeHost(e.host) !== log.safeHost(ctx.host)) continue;
        if (!fs.existsSync(e.transcript_path) || (mine && path.resolve(e.transcript_path) === path.resolve(mine))) continue;
        try {
          const r = syncOne(ctx, { transcriptPath: e.transcript_path, sessionId: e.session_id || inst, instance: inst, role: roles[inst] || null });
          added += r.added;
          if (r.status === 'format_unrecognised') status = r.status;
        } catch (err) { /* one unreadable transcript must not stop the rest */ }
      }
    }
    if (flags['format-check'] && status === 'format_unrecognised') {
      out(ctx, { ok: false, code: 'format_unrecognised', added, status }, [`format_unrecognised: the transcript format was not recognised; tell the chief of staff`]);
      return 1;
    }
    out(ctx, { added, status }, [`added ${added} (${status})`]);
    return 0;
  },

  record(ctx, flags) {
    need(flags, 'cite', 'quote', 'statement');
    const scope = parseScope(flags.scope);
    if (flags.goal !== undefined) scope.labels.push(goalLabel(flags.goal));
    requireWriter(ctx);
    needNotDiverged(ctx);
    const s = syncCurrent(ctx, flags, flags.cite);
    refuseIfFormatUnrecognised(ctx, s, flags.cite);
    if (flags.supersedes) needFresh(ctx);
    const note = boxNote(ctx, flags, scope);
    if (note.label) scope.labels.push(note.label);
    const rec = R.recordDecision({ projectRoot: ctx.projectRoot, cite: flags.cite, quote: flags.quote, statement: flags.statement, scope,
      by: ctx.by, answers: csv(flags.answers), supersedes: flags.supersedes || null, refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning });
    // a record that only orders a stop decides nothing for a bead
    const stopOnly = 'stop_quote' in R.verifyRecord(ctx.projectRoot, rec.id, { noLedger: true });
    const warnings = stopOnly ? [] : bdNotes(ctx, rec.scope.beads, `DECISION ${rec.id} (operator ${flags.cite}): ${rec.statement}`);
    return afterWrite(ctx, rec, { warnings: note.warning ? [note.warning, ...warnings] : warnings });
  },

  delegate(ctx, flags) {
    need(flags, 'cite', 'quote', 'statement', 'grant');
    const scope = parseScope(flags.scope);
    let maxUses = null;
    if (flags['max-uses'] !== undefined) {
      maxUses = Number(flags['max-uses']);
      if (!Number.isInteger(maxUses) || maxUses < 1) throw new UsageError('--max-uses must be a positive integer');
    }
    requireWriter(ctx);
    needNotDiverged(ctx);
    const s = syncCurrent(ctx, flags, flags.cite);
    refuseIfFormatUnrecognised(ctx, s, flags.cite);
    boxNote(ctx, flags, scope, { strict: true });
    const rec = R.recordDelegation({ projectRoot: ctx.projectRoot, cite: flags.cite, quote: flags.quote, statement: flags.statement, scope,
      grant: flags.grant, limits: { until: flags.until || null, max_uses: maxUses }, by: ctx.by, answers: csv(flags.answers), refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning });
    return afterWrite(ctx, rec);
  },

  decide(ctx, flags) {
    need(flags, 'under', 'statement');
    const scope = parseScope(flags.scope);
    requireWriter(ctx);
    needNotDiverged(ctx);
    needFresh(ctx);
    const under = R.getRecord(ctx.projectRoot, flags.under) || (ctx.refreshOnce() && R.getRecord(ctx.projectRoot, flags.under));
    if (under) refuseIfFormatUnrecognised(ctx, null, (under.cites || [])[0]);
    const rec = R.decideUnder({ projectRoot: ctx.projectRoot, under: flags.under, statement: flags.statement, scope, by: ctx.by,
      answers: csv(flags.answers), refresh: ctx.refreshOnce, noLedger: true });
    const warnings = bdNotes(ctx, rec.scope.beads, `DECISION ${rec.id} (under ${rec.under}): ${rec.statement}`);
    return afterWrite(ctx, rec, { warnings });
  },

  revoke(ctx, flags) {
    need(flags, 'cite', 'quote', 'target');
    requireWriter(ctx);
    needNotDiverged(ctx);
    const s = syncCurrent(ctx, flags, flags.cite);
    refuseIfFormatUnrecognised(ctx, s, flags.cite);
    needFresh(ctx);
    const rec = R.revoke({ projectRoot: ctx.projectRoot, cite: flags.cite, quote: flags.quote, target: flags.target, by: ctx.by, refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning });
    return afterWrite(ctx, rec);
  },

  ack(ctx, flags) {
    if (flags.pending) return ackPending(ctx, flags);
    need(flags, 'input', 'reason');
    requireWriter(ctx);
    needNotDiverged(ctx);
    syncCurrent(ctx, flags, flags.input);
    const rec = R.ack({ projectRoot: ctx.projectRoot, input: flags.input, reason: flags.reason, by: ctx.by, refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning });
    return afterWrite(ctx, rec);
  },

  ask(ctx, flags) {
    need(flags, 'text', 'asker');
    flags.asker = canonicalRoleId(flags.asker); // delivery-manager is the display name of delivery-lead
    const scope = parseScope(flags.scope);
    if (flags.bead && !scope.beads.includes(flags.bead)) scope.beads.push(flags.bead);
    const options = (flags.options || '').split('|').map((s) => s.trim()).filter(Boolean);
    if (flags.approves === undefined && needsApproves(options, scope)) throw new UsageError("--approves is needed for a question about an item: name the options that say yes to what is asked, each as in --options, '<option>|<option>' (all of them where each lets the work go on)");
    requireWriter(ctx);
    needNotDiverged(ctx);
    let role = null;
    try { const f = expandInstances(ctx.valid.team).find((i) => i.instance === flags.asker); role = f ? f.role.id : null; } catch (e) { role = null; }
    const rec = R.recordQuestion({ projectRoot: ctx.projectRoot, text: flags.text, asker: { instance: flags.asker, role, bead: flags.bead || null },
      scope, options,
      ...(flags.approves !== undefined ? { approves: flags.approves.split('|') } : {}),
      recommendation: flags.recommendation || null, by: ctx.by, noLedger: true });
    return afterWrite(ctx, rec, { product: productName(ctx.projectRoot) }, [`put it to the owner as: ${productName(ctx.projectRoot)}: ${rec.text}`]);
  },

  // the question waits as text: logged where it is not yet, and one message for the owner's phone, once
  put(ctx, flags) {
    if (!flags.question) need(flags, 'text');
    requireWriter(ctx);
    if (ctx.by.role !== 'chief-of-staff') throw new R.OperatorError('not_allowed', 'only the chief of staff puts questions to the operator; message the chief of staff with the one question (SendMessage)');
    const root = ctx.projectRoot;
    // the same words for another item are another question
    const item = parseScope(flags.scope);
    if (flags.bead) item.beads.push(flags.bead);
    const covers = (x) => ['beads', 'labels', 'initiatives'].every((k) => (item[k] || []).every((v) => ((x.scope || {})[k] || []).includes(v)));
    const find = () => {
      const open = R.pending(root, { refresh: ctx.refreshOnce, noLedger: true }).open_questions;
      if (flags.question) return open.find((x) => x.id === flags.question);
      const same = open.filter((x) => OQ.keyOf(root, x.text) === OQ.keyOf(root, flags.text) && covers(x));
      if (same.length > 1) throw new R.OperatorError('which_question', `${same.length} open questions have these words: ${same.map((x) => `${x.id}${x.asker && x.asker.bead ? ` (bead ${x.asker.bead})` : ''}`).join(', ')}; name one with --question`);
      return same[0];
    };
    let q = find();
    if (!q && !flags.question) {
      ctx.quiet = true;
      try { handlers.ask(ctx, { ...flags, asker: flags.asker || ctx.by.instance }); } finally { ctx.quiet = false; }
      q = find();
    }
    if (!q) throw new R.OperatorError('not_open', `${flags.question || 'the question'} is not open, so nothing is put to the owner (operator.js ledger shows its status)`);
    if (q.pushed_at) return out(ctx, { ok: true, id: q.id, put_at: q.put_at, push: null }, [`${q.id} is with the owner: ${OQ.waitText(q)}. Send no second push. Go on with your other work.`]);
    let warnings = [];
    try { OQ.mark(root, q.text, 'push', { id: q.id, instance: ctx.instance }); } catch (err) { warnings = [`that it was put could not be noted (${String(err.message).split('\n')[0]}), so pending will not say it: send no second push for ${q.id}`]; }
    const push = OQ.pushText(root, q.text);
    return out(ctx, { ok: true, id: q.id, push, warnings }, [`${q.id} waits for the owner. Send exactly this with PushNotification, once, then go on with your other work:`, push,
      'If it cannot be sent, or nothing confirms it, name the question in the next briefing.', ...warnings.map((w) => `warning: ${w}`)]);
  },

  // a question a session outside the team asks the owner in its own box, and the answer tapped there (lib/outside-box.js)
  'outside-box'(ctx, flags) {
    need(flags, 'question');
    requireWriter(ctx);
    if (ctx.by.role !== 'chief-of-staff') throw new R.OperatorError('not_allowed', 'only the chief of staff records an answer given outside the team; send it the question id and the session id');
    needNotDiverged(ctx);
    syncCurrent(ctx, {}, null); // a tap on the same question in this session is known then
    const root = ctx.projectRoot;
    const q = R.pending(root, { refresh: ctx.refreshOnce, noLedger: true }).open_questions.find((x) => x.id === flags.question);
    if (!q) {
      const { status } = R.ledger(root, {}).find((x) => x.question.id === flags.question) || {};
      if (!status) throw new R.OperatorError('not_found', `${flags.question} is not a logged question, so nothing is asked or recorded (operator.js ledger lists them)`);
      throw new R.OperatorError('not_open', `${flags.question} is ${status}, so nothing is asked or recorded. A session that waits for it tells the owner there that ${status === 'answered' ? 'it is settled already' : 'the question was withdrawn and no answer is needed'}`);
    }
    if (!q.approves && needsApproves(q.options, q.scope)) throw new R.OperatorError('no_approves', `${q.id} does not say which options approve, so no gate could read its answer: withdraw it and log it with --approves`);
    const box = OQ.boxOf(root, [q]).input;
    if (!box) throw new R.OperatorError('no_box', `${q.id} has no two to four different options, so it does not fit a question box: withdraw it and log it with --options`);
    if (flags.from === undefined) {
      const message = [`Ask the owner now with AskUserQuestion, exactly this input and nothing beside it: ${JSON.stringify(box)}`,
        `In the same turn as the answer, before anything else, send "${q.id}" and your session id (echo $CLAUDE_CODE_SESSION_ID), whatever they chose, to the Chief of Staff of ${productName(root)} with SendMessage, at the address that ${require('./lib/launcher.js').scriptCommand('session-address.js', root)} ${ctx.by.instance} --project ${require('./lib/plugin-root.js').shellPath(root)} prints.`,
        'Only a tap on an option counts, for 24 hours, and only while nothing else is said here before it is on record. Act on it when the Chief of Staff sends you the record id. If they say it cannot be taken, tell the owner so there, plainly.'].join('\n');
      return out(ctx, { ok: true, id: q.id, message }, ['Send this to the session that asks:', message]);
    }
    const refuse = (why, more = '') => {
      const lasts = OB.LASTING.includes(why);
      const next = `${more}${lasts ? `. ${why === OB.MISSING ? 'If the id is right, it' : 'It'} would be the same each time, so put ${q.id} to the owner yourself` : ''}`;
      throw new R.OperatorError('outside_box', `${why}${next}\nSend this to that session: Tell the owner here: "Your answer to '${OQ.flat(q.text)}' is not on record: ${why}. ${lasts ? 'The Chief of Staff will ask you' : 'You will be asked once more'}."`);
    };
    const file = transcript.transcriptOf(flags.from);
    if (!file) refuse(OB.MISSING, '. --from takes the id of a session, never a path: if the id was wrong, run this again with the right one and send nothing yet');
    let tap;
    try { tap = OB.latest(file, q); } catch (err) { refuse(OB.UNREAD); }
    if (!tap) refuse('no answer in a box with exactly these words was found there');
    const input = OB.inputOf(tap);
    const why = OB.problem(root, input, q, { options: q.options, at: Date.now(), inputs: log.listInputs(root), writing: true });
    const anew = (w) => refuse(w, OB.LASTING.includes(w) ? '' : `. To ask again, withdraw ${q.id} and log the question anew`);
    if (why) anew(why);
    log.recordInputs({ projectRoot: root, host: ctx.host, source: OB.SOURCE, inputs: [{ ...input, timestamp: input.ts, uuid: tap.uuid }] });
    const cited = log.listInputs(root, { source: OB.SOURCE }).find((e) => e.asked.event_id === input.asked.event_id);
    if (!cited) refuse('it is stored already as an answer given to a role');
    const scope = { ...q.scope, labels: [...q.scope.labels, ...(flags.goal === undefined ? [] : [goalLabel(flags.goal)])] };
    const said = { cite: cited.id, quote: cited.text, statement: `Asked "${OQ.flat(q.text)}" in the question box of a session outside the team, the owner chose "${OQ.flat(cited.text)}"` };
    let rec;
    try { rec = R.recordDecision({ projectRoot: root, ...said, scope, by: ctx.by, answers: [q.id], refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning }); } catch (err) { if (err.why) anew(err.why); throw err; }
    OB.noteRead(root, cited);
    const warnings = bdNotes(ctx, rec.scope.beads, `DECISION ${rec.id} (operator ${cited.id}): ${rec.statement}`);
    return afterWrite(ctx, rec, { warnings }, [`Send this id to the session that asked. In your next message to the owner: On record from your other session: "${OQ.flat(q.text)}" - "${OQ.flat(cited.text)}".`]);
  },

  withdraw(ctx, flags) {
    need(flags, 'question', 'reason');
    requireWriter(ctx);
    needNotDiverged(ctx);
    const rec = R.withdraw({ projectRoot: ctx.projectRoot, question: flags.question, reason: flags.reason, by: ctx.by, refresh: ctx.refreshOnce, noLedger: true });
    return afterWrite(ctx, rec);
  },

  answer(ctx, flags) {
    need(flags, 'cite', 'question', 'answer', 'confidence');
    const scope = parseScope(flags.scope);
    requireWriter(ctx);
    needNotDiverged(ctx);
    needFresh(ctx);
    const rec = R.recordAnswer({ projectRoot: ctx.projectRoot, cites: csv(flags.cite), question: flags.question, answer: flags.answer,
      confidence: flags.confidence, rationale: flags.rationale, scope, by: ctx.by, answers: csv(flags.answers),
      supersedes: flags.supersedes || null, refresh: ctx.refreshOnce, noLedger: true });
    return afterWrite(ctx, rec);
  },

  ratify(ctx, flags) {
    need(flags, 'cite', 'quote', 'target');
    requireWriter(ctx);
    needNotDiverged(ctx);
    const s = syncCurrent(ctx, flags, flags.cite);
    refuseIfFormatUnrecognised(ctx, s, flags.cite);
    needFresh(ctx);
    const rec = R.ratify({ projectRoot: ctx.projectRoot, cite: flags.cite, quote: flags.quote, target: flags.target, by: ctx.by, refresh: ctx.refreshOnce, noLedger: true, onWarning: ctx.onWarning });
    // show the answer ratified beside the operator's words
    const target = R.getRecord(ctx.projectRoot, rec.target);
    const inp = log.getInput(ctx.projectRoot, flags.cite);
    const side = [];
    if (target) side.push(`ratified ${target.id}: ${quoted(target.answer || target.grant || target.statement || '')}`);
    if (inp) side.push(`operator said (${inp.id}): ${quoted(R.excerptFor(inp.text, flags.quote) || flags.quote)}`);
    return afterWrite(ctx, rec, {}, side);
  },

  find(ctx, flags) {
    ctx.refreshOnce();
    const res = R.find(ctx.projectRoot, { scope: parseScope(flags.scope), text: flags.text, all: !!flags.all, refresh: ctx.refreshOnce, noLedger: true });
    const warnings = readWarnings(ctx, res.problems);
    const lines = res.length ? res.map((r) => {
      const sc = Object.entries(r.scope || {}).flatMap(([k, v]) => v.map((x) => `${k.slice(0, -1)}:${x}`)).join(',');
      const extra = [r.confidence ? `[${r.confidence}${r.ratified === true ? ', ratified' : ''}]` : '', sc ? `scope ${sc}` : '', r.superseded_by ? `superseded by ${r.superseded_by}` : ''].filter(Boolean).join(' ');
      return `${r.id} ${r.kind}${r.test === true ? ' [test]' : ''}${extra ? ' ' + extra : ''}: ${r.statement}${r.quote ? ` (${r.test === true ? 'test input' : 'operator'}: ${quoted(r.quote)})` : ''}${r.grant ? ` GRANT: ${r.grant}` : ''}`;
    }) : ['nothing found'];
    out(ctx, { results: [...res], problems: res.problems, warnings }, [...lines, ...warnings.map((w) => `warning: ${w}`)]);
    return manifestUnavailable(res.problems) ? 1 : 0;
  },

  ledger(ctx, flags) {
    if (flags.status && !['open', 'answered', 'withdrawn'].includes(flags.status)) throw new UsageError('--status must be open, answered or withdrawn');
    ctx.refreshOnce();
    const o = { bead: flags.bead, status: flags.status, since: parseSince(flags.since), refresh: ctx.refreshOnce, noLedger: true };
    const rows = R.ledger(ctx.projectRoot, o);
    const warnings = readWarnings(ctx, rows.problems);
    const code = manifestUnavailable(rows.problems) ? 1 : 0;
    if (ctx.json) { process.stdout.write(JSON.stringify({ rows: [...rows], problems: rows.problems, warnings }) + '\n'); return code; }
    process.stdout.write(R.renderLedger(ctx.projectRoot, o) + warnings.map((w) => `warning: ${w}\n`).join(''));
    return code;
  },

  pending(ctx, flags) {
    const since = parseSince(flags.since);
    ctx.refreshOnce();
    // nothing else reads this session's words, so reading them comes first
    let unread = null;
    if (ctx.by) {
      try {
        const read = syncCurrent(ctx, flags, null);
        if (read.status === 'format_unrecognised') unread = 'the transcript format was not recognised';
        else if (transcript.ownSessionId() && !transcript.ownTranscript()) unread = "this session's transcript was not found";
      } catch (e) { unread = String(e.message).split('\n')[0]; }
    }
    const p = R.pending(ctx.projectRoot, { since, all: !!flags.all, refresh: ctx.refreshOnce, noLedger: true });
    const dv = divergedOwn(ctx);
    for (const d of dv) p.problems.push(divergedProblem(ctx, d));
    const warnings = readWarnings(ctx, p.problems);
    const lines = unread ? [`warning: this session's latest words are not read: ${unread}`] : [];
    // ids handed out must be visible to other hosts: say so when this host cannot push
    let unpub = { count: 0 };
    if (ctx.by) {
      const pub = log.publish(ctx.projectRoot, { host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
      unpub = log.unpublished(ctx.projectRoot, { host: ctx.host, instance: ctx.instance, instances: ctx.hostInstances });
      const why = pub.published ? 'push in progress' : (pub.reason === 'throttled' ? (log.lastPublishReason(ctx.projectRoot) || 'not pushed yet') : (pub.reason || unpub.reason));
      if (unpub.count > 0) lines.push(`unpublished local records: ${unpub.count} (${why})`);
    }
    if (p.open_questions.length) {
      lines.push(`Open questions (${p.open_questions.length}):`);
      const product = productName(ctx.projectRoot);
      for (const q of p.open_questions) lines.push(`  ${q.id}  ${product}: ${q.text}${q.asker && q.asker.bead ? ` (bead ${q.asker.bead})` : ''}${q.recommendation ? ` [recommended: ${q.recommendation}]` : ''}; ${OQ.waitText(q)}`);
    }
    lines.push(...boxLines(ctx, p));
    const served = servingQuestions(ctx.projectRoot);
    if (served) lines.push(...served.lines);
    if (p.unratified_answers.length) {
      lines.push(`Inferred answers awaiting ratification (${p.unratified_answers.length}):`);
      for (const a of p.unratified_answers) lines.push(`  ${a.id}  ${a.answer} (rationale: ${a.rationale})`);
    }
    if (p.delegations_awaiting_glance.length) {
      lines.push(`Delegations awaiting a glance (${p.delegations_awaiting_glance.length}):`);
      for (const d of p.delegations_awaiting_glance) lines.push(`  ${d.id}  GRANT: ${d.grant}  (operator: ${quoted(d.quote)})`);
    }
    if (p.tests && p.tests.length) {
      lines.push(`Test inputs (Reality Checker, never the operator's word) (${p.tests.length}):`);
      for (const i of p.tests) lines.push(`  ${i.id}  ${i.ts}  [test] ${quoted(i.text.length > 100 ? i.text.slice(0, 100) + '...' : i.text)}`);
    }
    if (p.test_records && p.test_records.length) {
      lines.push(`Test records (made from test inputs, never the operator's word) (${p.test_records.length}):`);
      for (const r of p.test_records) lines.push(`  ${r.id}  [test] ${r.kind}: ${r.kind === 'answer' ? r.answer : r.grant}`);
    }
    if (p.inputs.length) {
      lines.push(`Operator inputs with no record or ack (${p.inputs.length}):`);
      for (const i of p.inputs) lines.push(`  ${i.id}  ${i.ts}  ${quoted(i.text.length > 100 ? i.text.slice(0, 100) + '...' : i.text)}${C.unread(i.asked) ? `  does not count by itself: ${C.unread(i.asked)}. ${C.ASK_AGAIN}` : ''}`);
    }
    if (p.acked) {
      lines.push(`Acknowledged inputs (${p.acked.length}):`);
      for (const a of p.acked) lines.push(`  ${a.input}${a.test === true ? '  [test]' : ''}  ${a.reason}  (${a.id})`);
    }
    if (!lines.length) lines.push('nothing pending');
    out(ctx, { ...p, ...(served ? { serving: { project: served.home, open_questions: served.questions } } : {}), unpublished: unpub.count, warnings }, [...lines, ...warnings.map((w) => `warning: ${w}`)]);
    return p.problems.length ? 1 : 0;
  },

  verify(ctx, flags, pos) {
    if (pos.length < 1) throw new UsageError('verify takes one record or input id');
    const id = pos[0];
    const v = R.verifyRecord(ctx.projectRoot, id, { refresh: ctx.refreshOnce, noLedger: true });
    const dvp = divergedOwn(ctx).map((d) => divergedProblem(ctx, d));
    const rw = readWarnings(ctx, dvp);
    v.warnings = rw;
    if (ctx.json) { process.stdout.write(JSON.stringify(v) + '\n'); return v.ok ? 0 : 1; }
    const lines = [v.ok ? `VERIFIED ${id}` : `NOT VERIFIED ${id}: ${v.code}: ${v.error}`];
    for (const h of v.chain) {
      if (h.kind === 'input') {
        lines.push(`  ${h.id}  input (${h.source}, host ${h.host}, session ${h.session_id || 'unknown'}, ${h.ts})`);
        if (h.excerpt) lines.push(`    cited in context: ${quoted(h.excerpt)}`);
      } else {
        const body = h.kind === 'answer' ? `${h.answer} [${h.confidence}]` : (h.statement || h.text || h.reason || '');
        const via = h.under ? ` under ${h.under}` : '';
        const b = h.by || {};
        lines.push(`  ${h.id}  ${h.kind}${via}${body ? `: ${body}` : ''} (by ${b.instance} [${b.role}] host ${b.host || '?'} machine ${b.machine || '?'} session ${b.session_id || 'unknown'}, ${h.ts})`);
        if (h.kind === 'answer' && h.confidence === 'inferred') {
          lines.push(h.ratified_by ? `    ratified by ${h.ratified_by.id} (operator said ${quoted(h.ratified_by.said || '')})` : '    unratified');
        }
        if (h.grant) lines.push(`    GRANT: ${h.grant}`);
        if (h.kind === 'answer' && h.question) lines.push(`    question: ${quoted(h.question)}`);
        for (const q of h.answers_questions || []) {
          const when = q.ts ? ` (asked ${q.ts}${q.minutes_before_answer !== undefined ? `, ${q.minutes_before_answer} minutes before the answer` : ''})` : '';
          lines.push(`    answers ${q.id}: ${q.text ? quoted(q.text) : '(question not found)'}${when}`);
          if (q.shown) lines.push(`    the owner saw: ${quoted(q.shown)}`);
        }
      }
    }
    for (const n of v.notes) lines.push(`  note: ${n}`);
    for (const c of v.chains) lines.push(`  ${c.chain}: heads: ${c.heads}${c.count !== undefined ? ` (${c.count} entries)` : ''}`);
    for (const c of v.chains.filter((x) => x.heads === 'absent')) {
      lines.push(`warning: no head was recorded for ${c.chain} on this host (trusted on first use); a deleted tail would not have been detected before now`);
    }
    for (const w of rw) lines.push(`warning: ${w}`);
    if (v.ok) {
      const seen = new Set();
      for (const h of v.chain.filter((x) => x.kind === 'input' && x.source === 'human')) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        const cite = v.chain.find((x) => x.quote && v.chain.indexOf(x) < v.chain.indexOf(h));
        if (h.text.length > 600 && cite) lines.push(`operator said (excerpt of ${h.id}, ${h.text.length} characters): ${quoted(h.excerpt || cite.quote)}`);
        else lines.push(`operator said: ${quoted(h.text)}`);
      }
    }
    process.stdout.write(lines.join('\n') + '\n');
    return v.ok ? 0 : 1;
  },

  problems(ctx) {
    ctx.refreshOnce();
    const p = R.viewProblems(ctx.projectRoot);
    for (const d of divergedOwn(ctx)) p.push(divergedProblem(ctx, d));
    const lines = p.length ? p.map((x) => `${x.id ? x.id + ' ' : ''}${x.file}${x.line ? ':' + x.line : ''}  ${x.code}  ${x.error}`) : ['no problems'];
    const extra = readWarnings(ctx, []);
    // entries the remote does not hold yet: a warning, not a problem (the exit code stays 0 for them)
    const u = log.unpublished(ctx.projectRoot, { all: true });
    if (u.count > 0) {
      extra.push(u.no_remote ? `unpublished: ${u.count} entries are local only (no remote; they are lost if this checkout is deleted)`
        : `unpublished: ${u.count} entries are not on the remote yet${u.oldest ? ` (oldest from ${u.oldest})` : ''}; run operator.js publish${log.lastPublishReason(ctx.projectRoot) ? ` (last attempt: ${log.lastPublishReason(ctx.projectRoot)})` : ''}`);
    }
    out(ctx, { problems: p, warnings: extra, unpublished: u.count || 0 }, [...lines, ...extra.map((w) => `warning: ${w}`)]);
    return p.length ? 1 : 0;
  },

  quarantine(ctx, flags) {
    need(flags, 'file', 'reason');
    requireWriter(ctx);
    const r = R.quarantine({ projectRoot: ctx.projectRoot, file: flags.file, reason: flags.reason, by: ctx.by, adoptRemote: !!flags['adopt-remote'] });
    const lines = [`quarantined: ${r.moved_to}`];
    if (r.adopted && r.adopted.length) {
      lines.push(`took the remote copy; these lines were not written by this store: ${r.adopted.map((e) => `${e.id} (by ${e.instance || '?'} from ${e.host || '?'})`).join(', ')}`);
      lines.push(`review them (operator.js show <id>) before relying on them; the evidence note is ${r.evidence}`);
    }
    if (r.warning) lines.push(`warning: ${r.warning}`);
    out(ctx, { ok: true, ...r }, lines);
    return 0;
  },

  repair(ctx, flags) {
    need(flags, 'instance');
    requireWriter(ctx);
    const r = R.repairChain({ projectRoot: ctx.projectRoot, instance: flags.instance, by: ctx.by });
    out(ctx, { ok: true, ...r }, [r.repaired ? `repaired records/${flags.instance}.ndjson (${r.entries} entries kept; the partial tail is saved as .partial-*)` : `records/${flags.instance}.ndjson needs no repair`]);
    return 0;
  },

  rehost(ctx, flags) {
    need(flags, 'instance', 'reason');
    requireWriter(ctx);
    needNotDiverged(ctx);
    const rec = R.recordRehost({ projectRoot: ctx.projectRoot, instance: flags.instance, reason: flags.reason, by: ctx.by,
      to: flags['to-host'] ? { host: flags['to-host'], machine: flags['to-machine'] || null } : null, noLedger: true });
    return afterWrite(ctx, rec);
  },

  show(ctx, flags, pos) {
    if (pos.length < 1) throw new UsageError('show takes one record or input id');
    const id = pos[0];
    let obj;
    if (id.startsWith('in-')) {
      obj = log.getInput(ctx.projectRoot, id) || (ctx.refreshOnce() && log.getInput(ctx.projectRoot, id)) || null;
      if (!obj) throw new R.OperatorError('not_found', `input ${id} was not found (operator.js refresh pulls other hosts; operator.js pending lists inputs)`);
      out(ctx, obj, [`${obj.id}  input (${obj.source})${obj.source === 'test' ? ' [test]' : ''}`, `host: ${obj.host}`, `session: ${obj.session_id}`, `instance: ${obj.instance} (${obj.role})`,
        `at: ${obj.ts} (captured ${obj.captured_at})`, `transcript: ${obj.transcript_ref && obj.transcript_ref.file}:${obj.transcript_ref && obj.transcript_ref.line}`,
        `text: ${quoted(obj.text)}`]);
      return 0;
    }
    obj = R.getRecord(ctx.projectRoot, id) || (ctx.refreshOnce() && R.getRecord(ctx.projectRoot, id)) || null;
    if (!obj) throw new R.OperatorError('not_found', `record ${id} was not found (operator.js refresh pulls other hosts; operator.js find lists records)`);
    // the record is displayed as stored; its words count as the operator's only if it validates
    const v = R.verifyRecord(ctx.projectRoot, id, { refresh: ctx.refreshOnce, noLedger: true });
    // valid as a record is not the same as the operator's word: an ack or a test record is valid and does not verify
    const validity = v.ok || v.valid ? { ok: true } : { ok: false, code: v.code, error: v.error };
    const lines = [`${obj.id}  ${obj.kind}${obj.test === true ? ' [test]' : ''}`, validity.ok ? 'validity: valid' : `validity: invalid (${v.code}): ${v.error}`,
      `by: ${obj.by && obj.by.instance} (${obj.by && obj.by.role}) at ${obj.ts}`];
    for (const k of ['statement', 'question', 'text', 'answer', 'confidence', 'rationale', 'reason']) if (obj[k]) lines.push(`${k}: ${obj[k]}`);
    if (obj.quote && !validity.ok) lines.push("quote: withheld, the record does not validate (the raw record is in --json)");
    if (obj.quote && validity.ok) {
      const cid = (obj.cites || []).find((c) => String(c).startsWith('in-'));
      const inp = cid ? log.getInput(ctx.projectRoot, cid) : null;
      lines.push(`operator quote: ${quoted((inp && R.excerptFor(inp.text, obj.quote)) || obj.quote)}`);
    }
    if (obj.grant) lines.push(`GRANT: ${obj.grant}`);
    if (obj.cites && obj.cites.length) lines.push(`cites: ${obj.cites.join(', ')}`);
    if (obj.under) lines.push(`under: ${obj.under}`);
    if (obj.target) lines.push(`target: ${obj.target}`);
    if (obj.limits) lines.push(`limits: until ${obj.limits.until || 'none'}, max uses ${obj.limits.max_uses || 'none'}`);
    const sc = Object.entries(obj.scope || {}).flatMap(([k, v]) => v.map((x) => `${k.slice(0, -1)}:${x}`));
    if (sc.length) lines.push(`scope: ${sc.join(', ')}`);
    if (obj.supersedes) lines.push(`supersedes: ${obj.supersedes}`);
    out(ctx, { ...obj, validity }, lines);
    return 0;
  },
};

function main(argv, { procs } = {}) {
  if (!argv.length) { process.stderr.write(USAGE + '\n'); return 2; }
  const cmd = argv[0];
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(USAGE + '\n'); return 0; }
  if (!COMMANDS.includes(cmd)) { process.stderr.write(`operator.js: unknown command "${cmd}"\n${USAGE}\n`); return 2; }
  let ctx = { json: argv.includes('--json') };
  try {
    const { flags, pos } = parseArgs(argv.slice(1));
    // free text goes into records that are pushed: it names no person or key, as the captured words do not
    for (const k of ['quote', 'statement', 'question', 'answer', 'rationale', 'reason', 'grant', 'text', 'recommendation', 'options', 'approves']) if (typeof flags[k] === 'string') {
      const kept = require('./lib/pii.js').scrub(flags[k]);
      if (kept !== flags[k] && cmd === 'put') throw new R.OperatorError('not_kept', `the records leave out part of --${k} (a home folder, an email address or an access key), so the owner would not read the question as written; ask it without that part`);
      flags[k] = kept;
    }
    ctx.json = !!flags.json;
    ctx = buildContext(flags, { procs });
    return handlers[cmd](ctx, flags, pos);
  } catch (err) {
    if (err instanceof UsageError) {
      if (ctx.json) process.stdout.write(JSON.stringify({ ok: false, code: 'usage', message: err.message }) + '\n');
      else process.stderr.write(`operator.js ${cmd}: ${err.message}\n`);
      return 2;
    }
    if (err instanceof R.OperatorError) {
      if (ctx.json) process.stdout.write(JSON.stringify({ ok: false, code: err.code, error: err.message }) + '\n');
      else process.stderr.write(`refused (${err.code}): ${err.message}\n`);
      return 1;
    }
    if (ctx.json) process.stdout.write(JSON.stringify({ ok: false, code: 'environment', message: String(err && err.message || err) }) + '\n');
    else process.stderr.write(`operator.js ${cmd}: ${err && err.message ? err.message : err}\n`);
    return 2;
  }
}

module.exports = { main, parseArgs, parseScope };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
