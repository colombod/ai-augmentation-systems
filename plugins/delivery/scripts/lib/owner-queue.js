// scripts/lib/owner-queue.js — the only things the owner is asked to do, each with exact steps (R-07, R-44).
//
// In the Vault the Chief of Staff sent the owner at least 36 asks in six days, 14 of them "open session
// X and type". The queue holds only what no agent can do: sign-in, consent, payment, a secret, an account
// step, or a decision only the owner makes (scope or vision, money, an irreversible action, logged first
// as an operator question). Checking whether something works is never the owner's: the Reality Checker
// or a builder runs it. Append-only rows per instance under .delivery/owner-queue/, like the warnings
// ledger; a done row closes a step.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { withLock } = require('./lock.js');
const W = require('./warnings.js');

const KINDS = ['signin', 'consent', 'payment', 'secret', 'account', 'decision'];
const DECISION_ABOUT = ['scope', 'money', 'irreversible'];
// A check of whether something works is never the owner's (the Reality Checker or a builder runs it);
// retrying a sign-in or testing a connection that is part of an owner-only step is fine.
const A_CHECK = /\b(?:tell me what you see|see (?:if|whether) it works|check (?:if|whether|that)|verify (?:it|that|whether|the (?:fix|import|feature|change|build))|test (?:it|that|whether|the (?!connection\b))|try (?:it|the|dropping|running)|run the (?:test|check|probe)|confirm (?:it|that) works)\b/i;
// A check in other words: an ask to look at, confirm or report what the product does (10-17 phrasings:
// "tell me if the summary appears", "confirm the summary shows 212 cards", "make sure the import works",
// "check the version number")
const A_LOOK = /\b(?:tell me|let me know|confirm|check|make sure|ensure|verify|see|look at|look for|watch)\b[^.;]{0,60}?\b(?:appears?|shows?|shown|displays?|works?|working|loads?|version|summary|results?|count|is there|is correct|succeeds?)\b/i;
// A secret written into the step: the owner is told where it goes, never given it in the queue
const A_SECRET = /\b(?:sk|pk|rk)[-_](?:live|test)[-_]?[A-Za-z0-9]{8,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{12,}|\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S{4,}|=\s*[A-Za-z0-9+/_-]{24,}/i;
// A relay: going into another session to act there, or carrying a word to another role
const A_RELAY = /\b(?:open|go to|switch to)\b[^.;]{0,40}\bsession\b|\bchat\s+["“']?[a-z]+(?:-[a-z0-9]+)*@[\w-]+(?![\w.-])|\b(?:type|paste|enter|reply|approve|click|press)\b[^.;]{0,30}\b(?:in|into|inside)\s+(?:the\s+)?(?:[\w-]+\s+){0,4}(?:session|tab|pane)\b|\btell the [\w-]+|\breply in\b/i;
// Claude Code's own permission check refusing a step in a session, in its words. It goes by what the owner said in that
// session, so this one relay is the owner's step.
const A_REFUSAL = /denied by the Claude Code auto mode classifier/i;
// A deny rule in the settings (usually the role folder's own), in Claude Code's words: no yes lifts it, so it is
// nobody's owner step. The tool is named, so an ordinary sentence that says something was denied is no match
const A_DENY_RULE = /\b[Pp]ermission to use (?:Bash|PowerShell|Edit|Write|Read|NotebookEdit|WebFetch|WebSearch|Skill|Agent|Glob|Grep|AskUserQuestion|PushNotification|SendUserFile|Monitor|mcp__[\w-]+)(?: with command\b[\s\S]*?)? has been denied\b|\bdirectory that is denied by your permission settings\b/;
// either refusal may quote the other's words: the one that comes first is the refusal
const byDenyRule = (text) => {
  const rule = String(text).search(A_DENY_RULE);
  const check = String(text).search(A_REFUSAL);
  return rule >= 0 && (check < 0 || check > rule);
};
const DENY_RULE_PROBLEM = 'that is a deny rule in the settings (usually the role folder\'s own), not a refusal by Claude Code\'s permission check: no yes of the owner lifts it, so ask them nothing. Message the Delivery Manager with the role and the rule that refused it: the step is another role\'s work, or, when the command only stood quoted in a text, the role writes that text with its file tool';

// a step that has the owner use a shell: an agent does that. Web pages named "terminal" or "claude.ai" pass, and so does
// a secret step, whose value only the owner holds. Said (open, in, use a shell), as a command at a line start, or as the place
const A_IN_SHELL = /\b(?:open|in|use)[ \t]+(?:(?:a|an|the|your|new)[ \t]+)*(?:terminal(?![ \t]*\d)|shell|powershell|command prompt)\b/i;
const A_COMMAND = /```|(?:^|\n|`)[ \t]*(?:(?:\$|[-*]|\d+[.)])[ \t]*)?(?:[Rr]un:?[ \t]+)?(?:claude|npm|sudo|ssh|curl|node|bash|systemctl)[ \t]+[\w.\/~-]/;
const A_SHELL_PLACE = /^\s*(?:(?:a|the|your)\s+)?(?:own\s+)?(?:terminal|shell|powershell|command prompt)(?:\s+(?:app|window))?(?:\s+on\s.*)?\s*$/i;
const needsTerminal = (s) => !s.refusal && s.kind !== 'secret'
  && (A_SHELL_PLACE.test(String(s.where || '')) || [s.what, s.where, s.steps].some((t) => A_IN_SHELL.test(String(t || '')) || A_COMMAND.test(String(t || ''))));
const TERMINAL_MARK = ' [needs a terminal: withdraw or have an agent do it]';

// in a refused step's --what: anything that could close the quoted words and add a second instruction (an
// apostrophe inside a word is not a quote)
const A_QUOTE = /["`“”«»„\n\r\u2028\u2029]|(?<!\p{L})['‘’]|['‘’](?!\p{L})/u;

// what the owner said yes to, from the record: the question, their words and the date
function saidYes({ head, inputs, quote }) {
  const flat = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const asked = ((head.answers_questions || [])[0] || {}).text || ((inputs.find((h) => h.asked) || {}).asked || {}).question;
  const words = flat(inputs.map((h) => h.text).filter(Boolean).join(' / ') || quote);
  const day = String((inputs[0] || head).ts || head.ts || '').slice(0, 10);
  return `${asked ? `You were asked "${flat(asked)}" and answered` : 'You said'} "${words}" on ${day}.`;
}

function dirOf(root) { return path.join(root, '.delivery', 'owner-queue'); }
const newId = (inst) => `o-${inst}-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;

// a file that cannot be read stops the reader, or is left out with { unreadable: 'skip' }
function rows(root, { unreadable } = {}) {
  let files = [];
  try { files = fs.readdirSync(dirOf(root)).filter((f) => f.endsWith('.ndjson')).sort(); } catch (err) { return []; }
  const out = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(dirOf(root), f), 'utf8'); } catch (err) { if (unreadable !== 'skip') throw err; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      try { const r = JSON.parse(l); if (r && typeof r === 'object') out.push(r); } catch (err) { /* a torn line is skipped */ }
    }
  }
  return out;
}

// every step with done folded in, oldest first
function list(root) {
  const all = rows(root);
  const done = new Map(all.filter((r) => r.type === 'done').map((r) => [r.id, r]));
  const gone = new Map(all.filter((r) => r.type === 'withdraw').map((r) => [r.id, { withdrawn_at: r.at, withdrawn_by: r.by, withdrawn_why: r.reason }]));
  return all.filter((r) => r.type === 'step').map((s) => ({ ...s, ...(done.has(s.id) ? { done_at: done.get(s.id).at, done_by: done.get(s.id).by } : {}), ...gone.get(s.id) }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
const open = (root) => list(root).filter((s) => !s.done_at && !s.withdrawn_at);

// { problem } or {} for a candidate step
function stepProblem(s, { questionExists } = {}) {
  if (!KINDS.includes(s.kind)) return { problem: `kind ${s.kind || '(none)'} is not an owner step (kinds: ${KINDS.join(', ')}); checks go to the Reality Checker`, team: s.kind === 'verification' ? 'check' : false };
  for (const k of ['what', 'where', 'steps']) if (!s[k] || !String(s[k]).trim()) return { problem: `--${k} is required: the owner gets the exact steps, not a summary` };
  // the destination counts too: "Approve the edit" in "the builder session" is a relay (Copilot round 5)
  const text = `${s.what} ${s.where} ${s.steps}`;
  if (byDenyRule(text)) return { problem: DENY_RULE_PROBLEM, team: 'refused' };
  if (A_RELAY.test(text) || /\b(?:in|inside|into|on) (?:the )?(?:[\w-]+ ){0,4}(?:session|tab|pane)\b/i.test(String(s.where)) || /^\s*(?:the )?(?:[\w-]+ ){0,4}session\b/i.test(String(s.where))) return { problem: 'that is a relay into another session, not an owner step: that session does it itself. Only a step Claude Code\'s permission check refused there is listed: --kind consent with --role, --refusal "<its exact text>" and --bead', team: true };
  if (needsTerminal({ kind: s.kind, what: s.what, where: s.where, steps: s.steps })) return { problem: 'that has the owner run a command in a terminal: an agent runs it. What only they can do, say for a phone: the app or web page to open and what to tap or fill in there', team: 'refused' };
  if (A_SECRET.test(text)) return { problem: 'a step names where a secret goes, never the secret itself: take it out of the step (and rotate it if it was real)' };
  if (A_CHECK.test(text) || A_LOOK.test(text)) return { problem: 'that is a check of whether something works, not an owner step: the Reality Checker or a builder runs it', team: 'check' };
  if (s.kind === 'decision') {
    if (!DECISION_ABOUT.includes(s.about)) return { problem: `a decision step names --about ${DECISION_ABOUT.join('|')}; other decisions are the team's` };
    if (!/^q-/.test(String(s.question || '')) || (questionExists && !questionExists(s.question))) return { problem: 'a decision step cites the logged question (--question q-...): log it with operator.js ask first' };
  }
  return {};
}

// The chat of a role, with the link that opens it as it is now: { name, link ('' when none is known), current, ids,
// away, host, seen, bridge }, or null when the role is not a live one of this project. The session as it runs now
// (session-address.js's own reading), and the link: that session's Remote Control id (current: true), else the one claude
// last recorded for the role's directory, else the roster's (current: false: it may be of a session that is gone). ids:
// every id known for the chat. A role of another host is not read here.
// live: the open sessions, null when they cannot be read, or a function that lists them
function chatOf(root, role, { env = process.env, live, team = require('./manifest.js').loadManifest(root).team } = {}) {
  const t = require('./inbox.js').resolveTarget(team, role);
  if (t.unknown) return null;
  const R = require('./team-revive.js');
  const roster = require('./roster.js').readRoster(root).instances || {};
  const e = roster[t.to] || {};
  const host = require('./manifest.js').expandInstances(team).find((i) => i.instance === t.to).role.host;
  const away = Boolean(host) && host !== R.hostOf(env);
  const sessions = () => (typeof live === 'function' ? live() : live !== undefined ? live : require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  const seen = away ? {} : require('../session-address.js').resolve(root, team, t.to, { roster, live: sessions() });
  const x = seen.chosen;
  const files = x ? R.bridgeSessions(R.configDirOf(env)) : [];
  // by session id; by pid only where one side names no session, so a leftover file of that pid is not taken
  const bridge = x && (files.find((b) => x.sessionId && b.sessionId === x.sessionId) || files.find((b) => x.pid && b.pid === x.pid && !(b.sessionId && x.sessionId)));
  const pointer = away ? null : R.pointerOf(R.configDirOf(env), e.role_dir || path.join(root, '..', `${team.project}-team`, t.to));
  const ids = [bridge && bridge.bridgeSessionId, pointer && pointer.sessionId, e.remote_session_id].filter(Boolean).map(String);
  const id = ids[0] || '';
  const link = /^session_[A-Za-z0-9]+$/.test(id) ? `https://claude.ai/code/${id}` : '';
  return { name: require('./session-name.js').sessionName(t.to, team.prefix), link, current: Boolean(bridge && link), ids, away, host, seen, bridge };
}
// a chat as the owner reads it: the link to tap, said when it is not the running session's, or that none is known
const chatText = (c) => (c.link ? `[${c.name}](${c.link})${c.current ? '' : ', last known link, not checked'}` : `the chat "${c.name}" in the Claude app, no link to it is known now`);

// The steps, each open one that waits in a role's chat with `chat`, that chat as it is now. The sessions are listed once,
// and only when there is such a step; a chat that cannot be read leaves the step as it was stored.
function withChats(root, steps, { env = process.env, live } = {}) {
  let listed;
  const once = () => (listed !== undefined ? listed : (listed = live !== undefined ? live : require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env)));
  return steps.map((s) => {
    if (!s.role || s.done_at || s.withdrawn_at) return s;
    try { const c = chatOf(root, s.role, { env, live: once }); return c ? { ...s, chat: chatText(c) } : s; } catch (err) { return s; }
  });
}

// A step refused in a role's session: { problem } or the step with the where and steps the plugin writes itself
function refusedStep(root, s, { env = process.env, verifyRecord, live } = {}) {
  const no = (problem) => ({ problem, team: 'refused' });
  // first: nothing added to the command would make a deny rule's refusal a step
  if (byDenyRule(s.refusal || '')) return no(DENY_RULE_PROBLEM);
  const missing = ['role', 'refusal', 'bead'].filter((k) => !String(s[k] || '').trim());
  if (missing.length) return no(`a step refused in a role's session needs ${missing.map((k) => `--${k}`).join(', ')}`);
  if (s.kind !== 'consent') return no('a step refused in a role\'s session is --kind consent');
  if (s.where || s.steps) return no('leave out --where and --steps: the plugin writes them');
  if (!A_REFUSAL.test(s.refusal)) return no('--refusal is not a refusal by Claude Code\'s permission check ("... denied by the Claude Code auto mode classifier ..."): give its exact text');
  if (A_QUOTE.test(String(s.what))) return no('--what is one plain sentence about the change: no quote marks, backticks or line breaks');
  if (s.expect) return no('leave out --expect: the step says only what the record and the plugin say');
  // the caller's own words pass every other check of a step
  const p = stepProblem({ ...s, where: '-', steps: '-' });
  if (p.problem) return p;
  if (A_SECRET.test(s.refusal)) return no('take the secret out of --refusal: a step never holds the secret itself');
  const { team } = require('./manifest.js').loadManifest(root);
  const t = require('./inbox.js').resolveTarget(team, s.role);
  if (t.unknown) return no(`--role ${s.role} is not a live role of this project (${t.names.join(', ')})`);
  // without a record of a yes, the step itself is the question, asked once in the chat that does the step
  const G = require('./gate-context.js');
  const yes = s.record ? G.ownerRecord(root, s.record, verifyRecord, { about: { items: [s.bead] } }) : null;
  if (yes && (!yes.ok || require('./operator-records.js').plainNo(yes.quote))) {
    // a scope the gate would have relabelled is not offered here: the yes may have been about something else
    const why = String(yes.why || `${s.record} is a no`).replace(/\s*\(record the owner's words again[^)]*\)/, ': ask the owner about this change');
    return no(`--record is not the owner's yes: ${why}`);
  }
  if (yes && G.unnamed(yes.head.scope, [s.bead]).length) return no(`--record is not the owner's yes to this change: ${s.record} is not about ${s.bead}, its scope does not name it: ask the owner about this change`);
  const said = yes && saidYes(yes);
  if (said && A_SECRET.test(said)) return no(`the words of ${s.record} hold a secret, which a step never does: ask the owner about this change`);
  const { name, link, away, host, seen, bridge } = chatOf(root, t.to, { env, live, team });
  const x = seen.chosen;
  const chat = `the chat "${name}" in the Claude app`;
  // the phone holds 200 characters, and what is on it is never cut. With a record, the words to write name the whole
  // change, the same in the step and on the phone; without one it asks about the change, naming the step's own product
  const change = String(s.what).trim().replace(/[.!]+$/, '');
  const words = `Yes, go ahead with this: ${change}`;
  const asks = `${team.project}: ${change.replace(/\?+$/, '')}?`;
  if (require('./pii.js').scrub(asks) !== asks) return no('--what holds personal data or a secret, which never goes to the phone: say the change without it');
  const phone = said ? `Chat ${name}: write "${words}"${link ? ` ${link}` : ''}`
    : `${asks} Answer Yes or No in the chat ${link ? `at this link: ${link}` : name}`;
  if (phone.length > 200) return no(`--what is too long for the phone: at most ${Math.max(0, change.length - (phone.length - 200))} characters fit, so say the change shorter`);
  const unsure = link ? '; the link is the last one recorded, not checked' : '';
  const checked = away ? `Not checked: ${t.to} runs on ${host}.` : x ? `Checked now: ${t.to} has a running session${bridge && link ? ', and the link is that session\'s' : unsure}.`
    : seen.ambiguous ? `Not checked: ${t.to} runs ${seen.sessions.length} sessions and none is the roster's own${unsure}.`
      : seen.error ? 'Not checked: the open sessions cannot be read now.' : `No session of ${t.to} runs now: start it (team-revive.js start) before the owner writes there.`;
  return { ...s, role: t.to, where: link ? `${chat}, ${link}` : chat, phone,
    checked: `${checked} Another name in session-address.js output is an address for agents, not what the phone shows.`,
    steps: said ? `${said} Open ${chat} and write there: "${words}".`
      : `Claude Code holds this until you say yes in that chat. Open ${chat} and answer the question at the end of its last message with Yes or No.` };
}

function add(root, given, { instance, now, questionExists, env, verifyRecord, live } = {}) {
  const refused = Boolean(given.role || given.refusal || given.record);
  const step = refused ? refusedStep(root, given, { env, verifyRecord, live }) : given;
  const p = refused ? step : stepProblem(step, { questionExists });
  if (p.problem) return { ok: false, error: p.problem, team: p.team || false };
  const inst = W.instanceOf(instance);
  const row = { type: 'step', id: newId(inst), kind: step.kind, what: step.what, where: step.where, steps: step.steps,
    ...(step.expect ? { expect: step.expect } : {}), ...(step.check ? { check: step.check } : {}), ...(step.bead ? { bead: step.bead } : {}),
    ...(step.about ? { about: step.about } : {}), ...(step.question ? { question: step.question } : {}),
    ...(refused ? { role: step.role, refusal: step.refusal, record: step.record, phone: step.phone } : {}), by: inst, at: now || new Date().toISOString() };
  return withLock(path.join(dirOf(root), '.lock'), () => {
    // one open refused step per role, so one Yes never means two things
    const twin = refused && open(root).find((s) => s.refusal && s.role === row.role);
    if (twin) return { ok: false, team: 'refused', error: `${twin.id} is already open for ${row.role} (${twin.bead}): close it with done or withdraw before adding another` };
    fs.mkdirSync(dirOf(root), { recursive: true });
    fs.appendFileSync(path.join(dirOf(root), `${inst}.ndjson`), `${JSON.stringify(row)}\n`);
    return { ok: true, row, checked: step.checked };
  });
}

function done(root, id, opts) { return close(root, id, 'done', opts); }

// a step that is no longer right leaves the queue with its reason, by whoever added it or the Chief of Staff
function withdraw(root, id, reason, opts) {
  if (!String(reason || '').trim()) return { ok: false, error: '--reason is required: say why the step is withdrawn' };
  if (A_SECRET.test(reason)) return { ok: false, error: 'take the secret out of --reason' };
  return close(root, id, 'withdraw', opts, { reason: String(reason).trim() });
}

function close(root, id, type, { instance, now, chief = true } = {}, extra = {}) {
  // under the lock: two sessions closing the same step write one done row
  return withLock(path.join(dirOf(root), '.lock'), () => {
    const s = list(root).find((x) => x.id === id);
    if (!s) return { ok: false, error: `no owner step ${id}` };
    if (s.done_at) return { ok: false, error: `${id} was done at ${s.done_at}` };
    if (s.withdrawn_at) return { ok: false, error: `${id} was withdrawn at ${s.withdrawn_at}` };
    const inst = W.instanceOf(instance);
    if (!chief && s.by !== inst) return { ok: false, error: `${id} is withdrawn by ${s.by}, who added it, or by the Chief of Staff` };
    const row = { type, id, by: inst, at: now || new Date().toISOString(), ...extra };
    fs.mkdirSync(dirOf(root), { recursive: true });
    fs.appendFileSync(path.join(dirOf(root), `${inst}.ndjson`), `${JSON.stringify(row)}\n`);
    return { ok: true, row, step: s };
  });
}

// how long a step has been open, in the largest unit that says something
function age(at, now) {
  const min = Math.max(0, Math.floor((Date.parse(now || new Date().toISOString()) - Date.parse(at)) / 60000)) || 0;
  return min < 60 ? `${min} min` : min < 2880 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} days`;
}

// The daily batch: every open step, numbered, in plain words, with its exact steps.
function batchLines(steps, now) {
  if (!steps.length) return ['Nothing needs you today.'];
  const order = (s) => KINDS.indexOf(s.kind);
  const lines = [`${steps.length} thing${steps.length > 1 ? 's' : ''} only you can do today:`];
  [...steps].sort((a, b) => order(a) - order(b)).forEach((s, i) => {
    lines.push(`${i + 1}. ${s.what} (${s.chat || s.where}), open ${age(s.at, now)}${needsTerminal(s) ? TERMINAL_MARK : ''}`);
    lines.push(`   Steps: ${s.steps}`);
    if (s.expect) lines.push(`   You should see: ${s.expect}`);
  });
  lines.push('Tell me when each is done; I check it from here.');
  return lines;
}

// Content words of a step's what, for matching a message's ask to a queue entry.
const STOP = new Set('the and for with that this from into your you our its a an to of in on at by it is be or as'.split(' '));
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));

// true when the clause asks for the same action an open step holds: the clause's first action verb is
// the step's own verb, and they share at least two more words (or all, when the step has fewer).
// Shared place names alone ("Vault", "Edge") do not make "run the Vault import in Edge" the queued
// "Sign in to Vault in Edge" (Copilot 743).
const VERBS = new Set(('open type paste click run go sign log approve press enter copy restart reboot install set add create configure grant accept '
  + 'update delete push merge review test try unlock switch send tell forward check drop upload download change turn enable disable remove '
  + 'rotate generate visit start stop kill pay buy renew verify confirm connect authorize authorise link choose decide pick reply').split(' '));
const allWords = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function inQueue(clause, steps) {
  const cw = allWords(clause);
  const verb = cw.find((w) => VERBS.has(w));
  const c = new Set(words(clause));
  return steps.some((s) => {
    const sv = allWords(s.what).find((w) => VERBS.has(w));
    if (!verb || verb !== sv) return false;
    const w = [...new Set(words(s.what))].filter((x) => x !== sv);
    const hit = w.filter((x) => c.has(x)).length;
    return hit >= Math.min(2, w.length);
  });
}

// true when every action in the clause ("sign in ... and then run the import") is an open step's
// action; a queued first action does not exempt the others (Copilot round 3)
function allQueued(clause, steps) {
  const parts = String(clause || '').split(/\b(?:and then|then|and|also)\b|[,;]/i).filter((p) => allWords(p).some((w) => VERBS.has(w)));
  return parts.length > 0 && parts.every((p) => inQueue(p, steps));
}

module.exports = { chatOf, chatText, withChats, words, allQueued, KINDS, DECISION_ABOUT, list, open, add, done, withdraw, needsTerminal, TERMINAL_MARK, age, batchLines, inQueue, stepProblem, dirOf, rows };
