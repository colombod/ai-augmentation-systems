// scripts/lib/outside-box.js — an answer the owner tapped in the question box of a session outside the team counts as
// their decision, so that they are not asked again. Typed words from there do not.
//
// The Chief of Staff logs the question, that session puts it in its own box word for word, and operator.js outside-box
// records the answer for that question id. The answer is an operator input with the source SOURCE, which no reader that
// asks for the owner's own messages takes. problem() holds the rules, and operator-records.js asks it when a record is
// written and each time it is read. What Claude Code wrote of the session decides; what the session reports never does.
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const T = require('./transcript.js');
const C = require('./confirmation.js');
const OQ = require('./open-questions.js');
const { scrub, scrubDeep } = require('./pii.js');

const SOURCE = 'outside-box';
const MAX_AGE_MS = 24 * 3600e3;
const sameWords = (root, tap, q) => OQ.keyOf(root, tap.asked.question) === OQ.keyOf(root, q.text);

// The session's file, read once for each state it is in: { taps, cwds, sidechain, notByUser }
const cache = new Map();
function read(file) {
  const st = fs.statSync(file);
  const key = `${file}\0${st.size}\0${st.mtimeMs}`;
  if (!cache.has(key)) cache.set(key, { taps: T.readHumanInputs(file).inputs.filter((i) => i.asked), ...T.ranIn(file) });
  return cache.get(key);
}

// the input that is stored for a tap
const inputOf = (tap, now = new Date()) => ({ session_id: tap.session_id, ts: tap.timestamp, captured_at: now.toISOString(), text: scrub(tap.text), asked: scrubDeep(tap.asked), transcript_ref: tap.asked.provenance.transcript_ref });
// the last tap on the question's words in that session, or null
const latest = (root, file, q) => read(file).taps.filter((t) => sameWords(root, t, q)).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).pop() || null;

// Whether the session is a role's: by the marker in a folder it ran in, by the roster, or by the name of a team's folder
function ofARole(root, id, cwds) {
  const RO = require('./roster.js');
  const all = Object.entries(RO.readRoster(root).instances || {});
  if (all.some(([, e]) => e && e.session_id === id)) return true;
  const dirs = all.flatMap(([inst, e]) => [e && e.role_dir, RO.preparedDir(root, inst)]).filter(Boolean);
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  const inside = (cwd) => dirs.some((d) => `${real(cwd)}${path.sep}`.startsWith(`${real(d)}${path.sep}`));
  return cwds.some((cwd) => require('./session-identity.js').markerAt(cwd) || inside(cwd) || /[^\\/]-team[\\/][^\\/]/.test(cwd));
}

// Why the stored answer is not the owner's to this logged question, or null: a clause the owner can read. options: the
// question's, as the owner reads them. at: when it is, or was, recorded. inputs: every stored input. transcript: false
// where the session's file was read before, or is another machine's.
function problem(root, input, q, { options, at, inputs = [], transcript = true }) {
  const a = input.asked;
  const file = `${input.session_id}.jsonl`;
  if (C.majorOf(a) !== 1 || input.text !== a.answer || [input.transcript_ref, a.provenance.transcript_ref].some((r) => !r || r.file !== file)) return 'it is not an answer tapped in a question box of a session that can be named';
  if (!sameWords(root, input, q)) return 'the box had other words than the logged question';
  // as in every box, the option that is recommended may say so
  const flat = (s) => String(s).replace(/\s*\(recommended\)\s*$/i, '').replace(/\s+/g, ' ').trim();
  const labels = options.map(flat);
  if (a.multi_select || !isDeepStrictEqual((a.choices || []).map(flat), labels)) return 'the box had other options than the logged question';
  if (C.unread(a)) return C.unread(a);
  if (!labels.includes(flat(a.answer))) return 'words were typed in place of an option, and only an option counts there';
  const said = Date.parse(input.ts);
  if (a.answered_at !== input.ts || !(Date.parse(a.asked_at) >= Date.parse(q.ts)) || !(said <= at)) return 'the box was not opened after the question was logged';
  if (at - said > MAX_AGE_MS) return 'the answer is more than 24 hours old';
  const s = transcript ? T.transcriptOf(input.session_id) : null;
  if (transcript && !s) return 'its session is not on this machine';
  const { taps, cwds, sidechain, notByUser } = s ? read(s) : { taps: [] };
  if (s) {
    if (sidechain) return 'it stands in the conversation of a subagent, where the owner does not speak';
    if (!cwds.length || ofARole(root, input.session_id, cwds)) return 'its session is, or may be, a role session, which records its own answers';
    const mine = taps.find((t) => t.asked.event_id === a.event_id);
    if (!mine || !isDeepStrictEqual(scrubDeep(mine.asked), a)) return 'its session does not hold this answer';
    if (!(said >= Date.parse(T.startedAt(s)))) return 'it was copied from an earlier session';
    if (mine.source !== 'human' || !mine.by_person || notByUser.includes(mine.uuid.split('#')[0])) return 'nothing shows that a person tapped it';
  }
  // every answer to these words since the question was logged, there and in the team's own sessions
  const known = inputs.filter((i) => i.asked && i.by_person !== false && ['human', SOURCE].includes(i.source) && Date.parse(i.captured_at) <= at);
  const others = [...taps.filter((t) => t.by_person), ...known].filter((t) => !t.asked.closed && typeof t.asked.question === 'string' && sameWords(root, t, q)
    && Date.parse(t.asked.asked_at) >= Date.parse(q.ts) && Date.parse(t.asked.answered_at) <= at);
  if (others.some((t) => t.asked.note || flat(t.asked.answer) !== flat(a.answer))) return 'the question was answered more than once, and the answers differ';
  return null;
}

// That the session's file was read for a stored answer when it was recorded: local state beside the capture cursors, in
// their form, so that the record still counts when Claude Code has removed the file.
const noteFile = (root, id) => path.join(require('./operator-log.js').opDir(root), 'cursors', `outside-${id}.json`);
const noteOf = (root, id) => { try { return JSON.parse(fs.readFileSync(noteFile(root, id), 'utf8')); } catch (err) { return {}; } };
const wasRead = (root, input) => T.SESSION_ID.test(input.session_id) && (noteOf(root, input.session_id).read || []).includes(input.hash);
function noteRead(root, input) {
  const f = noteFile(root, input.session_id);
  const read0 = noteOf(root, input.session_id).read || [];
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify({ transcript: T.transcriptOf(input.session_id), read: [...read0, input.hash] }));
  fs.renameSync(`${f}.${process.pid}.tmp`, f);
}

module.exports = { SOURCE, inputOf, latest, problem, wasRead, noteRead };
