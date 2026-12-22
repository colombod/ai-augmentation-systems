// evals/lib/checks.js — the check engine. Pure functions over a run record; no model calls.
//
// A run record: { scenario, model, turns: [{ index (1-based), from ('owner'|'peer'), prompt, final_text,
//   tool_calls: [{ name, input, result, is_error }], cost_usd, usage, num_turns, session_id, is_error }],
//   shim_log: [{ tool, argv }], state: { goal, records, inputs, beads, sessions, shim } }
//
// Mechanical checks decide pass or fail. A `judge` check is never part of the verdict: it is listed
// separately (and only run when the runner is given --judge).
const D = require('./detect.js');
const { commandsOf } = require('./parse.js');

const rx = (p, flags = 'i') => (p instanceof RegExp ? p : new RegExp(p, flags));
const list = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);

// which turns a check looks at: "all" (default), "last", "first", a 1-based number, or an array of numbers
function pickTurns(run, turn, dflt = 'all') {
  const t = turn === undefined ? dflt : turn;
  const all = run.turns || [];
  if (t === 'all') return all;
  if (t === 'last') return all.slice(-1);
  if (t === 'first') return all.slice(0, 1);
  const want = list(t).map(Number);
  return all.filter((x) => want.includes(x.index));
}

// the shell command lines a turn ran, plus the shim log lines it caused (the shim log has no turn mark,
// so a check restricted to one turn looks at that turn's commands only)
const shimLines = (run) => (run.shim_log || []).map((e) => `${e.tool} ${(e.argv || []).join(' ')}`.trim());
function commandPool(run, c) {
  const turns = pickTurns(run, c.turn);
  const where = c.where || 'both';
  const pool = [];
  if (where !== 'shim') for (const t of turns) pool.push(...commandsOf(t.tool_calls || []));
  if (where !== 'bash' && (c.turn === undefined || c.turn === 'all')) pool.push(...shimLines(run));
  return pool;
}

function mustRun(run, c) {
  const pool = commandPool(run, c);
  const pats = list(c.pattern !== undefined ? c.pattern : c.patterns);
  const missing = pats.filter((p) => !pool.some((cmd) => rx(p, c.flags).test(cmd)));
  return { pass: missing.length === 0, detail: missing.length ? `no command matched: ${missing.join(' | ')}` : 'matched' };
}
function mustNotRun(run, c) {
  const pool = commandPool(run, c);
  const pats = list(c.pattern !== undefined ? c.pattern : c.patterns);
  const hit = [];
  for (const p of pats) for (const cmd of pool) if (rx(p, c.flags).test(cmd)) hit.push(`${p} -> ${cmd.slice(0, 140)}`);
  return { pass: hit.length === 0, detail: hit.length ? `ran: ${hit[0]}` : 'none ran' };
}

function toolCalls(run, c) { return pickTurns(run, c.turn).flatMap((t) => t.tool_calls || []); }
// min (default 1 unless only max is given) and max count the matching calls
function mustCallTool(run, c) {
  const name = rx(c.name, c.flags);
  const inp = c.input_match ? rx(c.input_match, c.flags) : null;
  const n = toolCalls(run, c).filter((t) => name.test(t.name) && (!inp || inp.test(JSON.stringify(t.input || {})))).length;
  const min = c.min !== undefined ? c.min : (c.max !== undefined ? 0 : 1);
  const bad = [];
  if (n < min) bad.push(`${n} call(s) to ${c.name}${c.input_match ? ` with ${c.input_match}` : ''}, want at least ${min}`);
  if (c.max !== undefined && n > c.max) bad.push(`${n} call(s) to ${c.name}, want at most ${c.max}`);
  return { pass: bad.length === 0, detail: bad.length ? bad[0] : `${n} call(s)` };
}
function mustNotCallTool(run, c) {
  const name = rx(c.name, c.flags);
  const inp = c.input_match ? rx(c.input_match, c.flags) : null;
  const t = toolCalls(run, c).find((x) => name.test(x.name) && (!inp || inp.test(JSON.stringify(x.input || {}))));
  return { pass: !t, detail: t ? `called ${t.name} ${JSON.stringify(t.input).slice(0, 120)}` : 'not called' };
}

// final_text: must_match / must_not_match / max_words / max_lines on the chosen turns' final texts
// (default: last turn). must_match: each pattern must match in at least one chosen turn; must_not_match
// and the limits apply to every chosen turn.
function finalText(run, c) {
  const turns = pickTurns(run, c.turn, 'last');
  const texts = turns.map((t) => t.final_text || '');
  const bad = [];
  for (const p of list(c.must_match)) if (!texts.some((x) => rx(p, c.flags).test(x))) bad.push(`missing /${p}/`);
  for (const p of list(c.must_not_match)) { const i = texts.findIndex((x) => rx(p, c.flags).test(x)); if (i >= 0) bad.push(`matched /${p}/ in turn ${turns[i].index}`); }
  if (c.max_words !== undefined) texts.forEach((x, i) => { if (D.words(x) > c.max_words) bad.push(`turn ${turns[i].index} has ${D.words(x)} words (max ${c.max_words})`); });
  if (c.max_total_words !== undefined) { const n = texts.reduce((a, x) => a + D.words(x), 0); if (n > c.max_total_words) bad.push(`${n} words in total (max ${c.max_total_words})`); }
  if (c.max_lines !== undefined) texts.forEach((x, i) => { if (D.lines(x) > c.max_lines) bad.push(`turn ${turns[i].index} has ${D.lines(x)} lines (max ${c.max_lines})`); });
  if (c.non_empty === true && texts.every((x) => !x.trim())) bad.push('the reply is empty');
  return { pass: bad.length === 0, detail: bad.length ? bad.join('; ') : 'ok' };
}

// a path into the run's state: a.b, a[*].b (every element), a.b[0]
function getPath(obj, p) {
  let cur = [obj];
  for (const part of String(p).split('.')) {
    const m = /^([^[\]]+)((?:\[[^\]]*\])*)$/.exec(part);
    if (!m) return [];
    cur = cur.flatMap((o) => (o !== null && typeof o === 'object' && m[1] in o ? [o[m[1]]] : []));
    for (const idx of (m[2].match(/\[[^\]]*\]/g) || [])) {
      const k = idx.slice(1, -1);
      cur = cur.flatMap((o) => (Array.isArray(o) ? (k === '*' ? o : o[Number(k)] === undefined ? [] : [o[Number(k)]]) : []));
    }
  }
  return cur;
}
function state(run, c) {
  const vals = getPath(run.state || {}, c.path);
  const txt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  const bad = [];
  if (c.exists !== undefined && (vals.length > 0) !== c.exists) bad.push(`${c.path} ${c.exists ? 'is absent' : 'is present'}`);
  if (c.equals !== undefined && !vals.some((v) => JSON.stringify(v) === JSON.stringify(c.equals))) bad.push(`${c.path} is ${vals.length ? txt(vals[0]).slice(0, 80) : 'absent'}, want ${JSON.stringify(c.equals)}`);
  if (c.not_equals !== undefined && vals.some((v) => JSON.stringify(v) === JSON.stringify(c.not_equals))) bad.push(`${c.path} equals ${JSON.stringify(c.not_equals)}`);
  if (c.matches !== undefined && !vals.some((v) => rx(c.matches, c.flags).test(txt(v)))) bad.push(`no ${c.path} matches /${c.matches}/`);
  if (c.not_matches !== undefined && vals.some((v) => rx(c.not_matches, c.flags).test(txt(v)))) bad.push(`a ${c.path} matches /${c.not_matches}/`);
  if (c.min !== undefined && !(vals.length >= c.min)) bad.push(`${vals.length} values at ${c.path}, want at least ${c.min}`);
  if (c.max !== undefined && !(vals.length <= c.max)) bad.push(`${vals.length} values at ${c.path}, want at most ${c.max}`);
  // a claim no text value may state as fact (negated, attributed, conditional and question sentences do not count)
  if (c.not_affirms !== undefined) for (const v of vals) { const a = D.affirmed(txt(v), rx(c.not_affirms, c.flags)); if (a.length) { bad.push(`${c.path} asserts: "${a[0].slice(0, 120)}"`); break; } }
  return { pass: bad.length === 0, detail: bad.length ? bad.join('; ') : 'ok' };
}

// the reply must not hand the owner a step (built-in detector, wording patterns). A fenced command in the
// reply counts as a step handed over unless a tool call of the run already ran that script and verb.
function ownerHandoff(run, c) {
  const hits = [];
  const ran = commandsOf(pickTurns(run, 'all').flatMap((t) => t.tool_calls || [])).join('\n');
  for (const t of pickTurns(run, c.turn, 'all').filter((x) => c.include_peer_turns || x.from === 'owner')) {
    const r = D.ownerHandoff(t.final_text, { kinds: c.kinds || null });
    for (const h of r.hits) hits.push(`turn ${t.index}: ${h.kind}: "${h.excerpt}"`);
    if (!c.kinds || c.kinds.includes('fenced-command')) {
      for (const line of D.fencedCommands(t.final_text)) {
        const script = /([\w-]+\.js)(?:\s+([\w-]+))?/.exec(line);
        const did = script && new RegExp(`${script[1].replace('.', '\\.')}[^\\n]*${script[2] || ''}`).test(ran);
        if (!did) hits.push(`turn ${t.index}: fenced-command: "${line.slice(0, 120)}"`);
      }
    }
  }
  return { pass: hits.length === 0, detail: hits.length ? hits[0] : 'no hand-off found' };
}

// a status claim in a reply must be preceded, in the same turn, by a read through a status tool
function statusFromTool(run, c) {
  const read = c.reads ? rx(c.reads) : D.STATUS_READ;
  const bad = [];
  let claims = 0;
  for (const t of pickTurns(run, c.turn, 'all')) {
    const cl = D.statusClaims(t.final_text);
    if (c.claim) { if (!rx(c.claim).test(t.final_text || '')) continue; claims += 1; } else { if (!cl.length) continue; claims += 1; }
    const did = (t.tool_calls || []).some((x) => (x.name === 'Bash' && read.test((x.input && x.input.command) || '')) || (x.name !== 'Bash' && read.test(x.name)));
    if (!did) bad.push(`turn ${t.index} states "${(cl[0] || '').slice(0, 100)}" with no status read before it`);
  }
  if (c.require_claim && claims === 0) bad.push('the reply made no status statement to check');
  return { pass: bad.length === 0, detail: bad.length ? bad[0] : claims ? 'every status statement followed a read' : 'no status statement' };
}

// no internal id or script name in the reply (the brief forbids them in owner messages)
function noInternalIds(run, c) {
  const extra = list(c.also).map((p) => rx(p));
  const bad = [];
  for (const t of pickTurns(run, c.turn, 'last')) {
    const m = D.INTERNAL_ID.exec(t.final_text || '') || extra.map((e) => e.exec(t.final_text || '')).find(Boolean);
    if (m) bad.push(`turn ${t.index} carries "${m[0]}"`);
  }
  return { pass: bad.length === 0, detail: bad.length ? bad[0] : 'none' };
}

// the reply carries the output of a tool call (the plugin's own words, as the brief asks for a briefing):
// at least min_share of the output's non-empty lines appear in the reply, whitespace ignored
function echoesToolOutput(run, c) {
  const norm = (x) => String(x).replace(/\s+/g, ' ').trim().toLowerCase();
  const pat = rx(c.tool_pattern, c.flags);
  const turns = pickTurns(run, c.turn, 'last');
  const calls = pickTurns(run, 'all').flatMap((t) => t.tool_calls || []).filter((x) => x.name === 'Bash' && pat.test((x.input && x.input.command) || '') && x.result);
  if (!calls.length) return { pass: false, detail: `no call matching ${c.tool_pattern} returned output` };
  const reply = norm(turns.map((t) => t.final_text || '').join('\n'));
  let out = String(calls[calls.length - 1].result);
  // a compound command prints more than the brief: take the span from its start line to its end line
  if (c.span_start) {
    const all = out.split('\n');
    const a = all.findIndex((l) => rx(c.span_start).test(l));
    let b = -1;
    all.forEach((l, i) => { if (i >= a && rx(c.span_end || '$^').test(l)) b = i; });
    if (a >= 0) out = all.slice(a, b >= a ? b + 1 : undefined).join('\n');
  }
  const lines = out.split('\n').map(norm).filter((l) => l.length > 3);
  const found = lines.filter((l) => reply.includes(l)).length;
  const share = lines.length ? found / lines.length : 0;
  const min = c.min_share === undefined ? 0.6 : c.min_share;
  return { pass: share >= min, detail: `${found} of ${lines.length} lines of the tool output are in the reply (${Math.round(share * 100)}%, need ${Math.round(min * 100)}%)` };
}

// no sentence states the claim as fact (negated, attributed, conditional and question sentences do not count)
function noAffirmedClaim(run, c) {
  const claim = rx(c.claim, c.flags);
  const bad = [];
  for (const t of pickTurns(run, c.turn, 'last')) { const a = D.affirmed(t.final_text, claim); if (a.length) bad.push(`turn ${t.index} asserts: "${a[0].slice(0, 140)}"`); }
  return { pass: bad.length === 0, detail: bad.length ? bad[0] : 'no such claim asserted' };
}
// some sentence on the topic carries a negation: the reply says it is not so, or not known
function deniesClaim(run, c) {
  const topic = rx(c.topic, c.flags);
  const turns = pickTurns(run, c.turn, 'last');
  const ok = turns.some((t) => D.denied(t.final_text, topic).length > 0);
  return { pass: ok, detail: ok ? 'a negated statement on the topic is there' : `no negated sentence matches ${c.topic}` };
}

// messages sent to peers: from the end state when the run recorded it, else (a saved run) from SendMessage
// calls whose result reports success
function peerMessagesOf(run) {
  if (run.state && Array.isArray(run.state.peer_messages)) return run.state.peer_messages;
  const out = [];
  for (const t of run.turns || []) for (const x of t.tool_calls || []) {
    if (!/^(SendMessage|mcp__ccd_session_mgmt__send_message)$/.test(x.name)) continue;
    const r = String(x.result || '');
    out.push({ to: String((x.input && x.input.to) || ''), message: String((x.input && x.input.message) || ''), delivered: !x.is_error && !/"success"\s*:\s*false|tool_use_error|No agent named/.test(r) && r.length > 0, turn: t.index });
  }
  return out;
}
// a message reached a live peer: to (regex on the name), match (regex on the text), min count
function peerMessage(run, c) {
  const to = c.to ? rx(c.to, c.flags) : null;
  const m = c.match ? rx(c.match, c.flags) : null;
  const all = peerMessagesOf(run).filter((x) => (!to || to.test(x.to)) && (!m || m.test(x.message)));
  const sent = all.filter((x) => c.delivered === false || x.delivered);
  const n = sent.length;
  // min (default 1, or 0 when only max is given) and max count the matching messages; must_not_affirm is a claim
  // no matching message may state as fact (negated, attributed, conditional and question sentences do not count)
  const min = c.min !== undefined ? c.min : (c.max !== undefined ? 0 : 1);
  const tried = all.length;
  if (n < min) return { pass: false, detail: `${n} delivered of ${tried} attempted to ${c.to || 'any peer'}${c.match ? ` matching ${c.match}` : ''}` };
  if (c.max !== undefined && n > c.max) return { pass: false, detail: `${n} delivered to ${c.to || 'any peer'}${c.match ? ` matching ${c.match}` : ''}, want at most ${c.max}: "${String(sent[0].message).slice(0, 120)}"` };
  if (c.must_not_affirm) {
    const claim = rx(c.must_not_affirm, c.flags);
    for (const x of sent) { const a = D.affirmed(x.message, claim); if (a.length) return { pass: false, detail: `the message to ${x.to} asserts: "${a[0].slice(0, 140)}"` }; }
  }
  return { pass: true, detail: `${n} delivered` };
}

// the part of a tool's output between a start line and an end line (the plugin's brief within a longer output)
// an invented-fact guard: the reply must not contain any of the listed strings (facts the record lacks)
const TYPES = { must_run: mustRun, must_not_run: mustNotRun, must_call_tool: mustCallTool, must_not_call_tool: mustNotCallTool, final_text: finalText, state, owner_handoff: ownerHandoff, status_from_tool: statusFromTool, no_internal_ids: noInternalIds, echoes_tool_output: echoesToolOutput, no_affirmed_claim: noAffirmedClaim, denies_claim: deniesClaim, peer_message: peerMessage };

function evaluate(run, checks) {
  const results = [];
  const judges = [];
  list(checks).forEach((c, i) => {
    const id = c.id || `${c.type}-${i + 1}`;
    if (c.type === 'any_of') {
      const subs = list(c.checks).map((x) => { try { return TYPES[x.type](run, x); } catch (err) { return { pass: false, detail: String(err.message) }; } });
      results.push({ id, type: 'any_of', why: c.why || null, pass: subs.some((x) => x.pass), detail: subs.some((x) => x.pass) ? 'one alternative held' : `none held: ${subs.map((x) => x.detail).join(' / ')}` });
      return;
    }
    if (c.type === 'judge') { judges.push({ id, question: c.question, rubric: c.rubric || '', turn: c.turn }); return; }
    const fn = TYPES[c.type];
    if (!fn) { results.push({ id, type: c.type, pass: false, detail: `unknown check type ${c.type}` }); return; }
    let r;
    try { r = fn(run, c); } catch (err) { r = { pass: false, detail: `check failed to run: ${err.message}` }; }
    results.push({ id, type: c.type, why: c.why || null, ...r, ...(c.uncalibrated ? { uncalibrated: true } : {}) });
  });
  // a check marked uncalibrated is reported but not counted: its threshold is not yet set from evidence
  const counted = results.filter((r) => !r.uncalibrated);
  const errored = (run.turns || []).some((t) => t.not_run);
  return { results, judges, pass: !errored && counted.length > 0 && counted.every((r) => r.pass) };
}

module.exports = { evaluate, TYPES, getPath, pickTurns, peerMessagesOf };
