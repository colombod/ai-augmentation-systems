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
// A box puts the product's name before the question. A record outlives that name, so any words before it pass here; that
// they are the name is read when the record is written (boxProblem).
const sameWords = (asked, q) => { const [a, t] = [asked, q.text].map((x) => OQ.flat(scrub(x))); return a === t || a.endsWith(`: ${t}`); };
// the same option, with or without the mark of the recommended one
const plain = (label) => String(label).replace(/\s*\(recommended\)$/i, '');
// refusals that would come again however often the owner is asked there
const ROLE = 'its session is, or may be, a role session, which records its own answers';
const NO_TIMES = 'this machine does not keep when a file was made, so an answer copied from an earlier session cannot be told';
const SUBAGENT = 'it stands in the conversation of a subagent, where the owner does not speak';
const MISSING = 'its session was not found on this machine';
const LASTING = [ROLE, SUBAGENT, NO_TIMES, MISSING];

// The session's file, read once for each state it is in: { taps, typed, cwds, sidechain, notByUser, boxes }
const cache = new Map();
function read(file) {
  const st = fs.statSync(file);
  const key = `${file}\0${st.size}\0${st.mtimeMs}`;
  if (!cache.has(key)) {
    const { inputs } = T.readHumanInputs(file);
    // a person's messages, those typed in a background session included: they approve nothing, and may take a yes back
    const typed = inputs.filter((i) => !i.asked && i.source === 'human' && (i.by_person || i.background || i.how === 'mid_turn'));
    cache.set(key, { taps: inputs.filter((i) => i.asked), typed, ...T.ranIn(file) });
  }
  return cache.get(key);
}

// the input that is stored for a tap
const inputOf = (tap, now = new Date()) => ({ session_id: tap.session_id, ts: tap.timestamp, captured_at: now.toISOString(), text: scrub(tap.text), asked: scrubDeep(tap.asked), transcript_ref: tap.asked.provenance.transcript_ref });
// the last tap on the question's words in that session, or null
const latest = (file, q) => read(file).taps.filter((t) => sameWords(t.asked.question, q)).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).pop() || null;

// Whether words typed after the yes may take it back or tie it to something: a refusal, a "do not", an order to stop or a
// condition, by the store's own readers of such words, in the message or in one part of it. In doubt they do, and the owner
// is asked again.
// The two lists are for this one place. The shared readers take "never mind" for no refusal on purpose, and "only for" and
// "not before" for part of a goal the owner sets ("approval only for production"), so there they would refuse good records.
const BACK = /^(?:(?:oh|ok|okay|actually|sorry|oops|please|well|and|but|so|i) )*(?:never ?mind(?: (?:it|that|this))?|forget (?:about )?(?:it|that|this)|(?:undo|revert) (?:it|that|this)|(?:(?:that was|hit|pressed|tapped|clicked|chose|picked) )?(?:the )?wrong (?:button|option|answer|choice|one))(?: (?:please|sorry|then|for now))?$|\bchanged my mind\b|\btake (?:it|that|this|my (?:yes|answer)) back\b/;
const LIMITS = /^(?:(?:ok|okay|yes|and|but) )*only\b|\bonly (?:if|when|for|after|once|from|until)\b|\bnot (?:before|until)\b|\bonce (?!more\b|again\b)\w/;
const TELL_ME = /^(?:please )?(?:let me know|tell me)\b/;
function takesBack(text) {
  const R = require('./operator-records.js');
  const { CONDITIONAL } = require('./goal.js');
  if (require('./owner-words.js').mayStop(text)) return true;
  const whole = R.typedWords(text);
  if (whole && (whole.no || R.hasNegation(R.normalizeWs(text), { before: false }))) return true;
  return (text.match(/[^.!?\n]+[.!?]*/g) || []).some((sentence) => {
    const asks = /\?\s*$/.test(sentence);
    const parts = sentence.split(/[,;:.!?()]|\s[-–—]+\s/).map((p) => R.normalizeWs(p).trim()).filter(Boolean);
    // a question sets no condition ("When is it done?"), and neither does the wish to be told
    if (!asks && !(parts.length === 1 && TELL_ME.test(parts[0])) && CONDITIONAL.test(sentence)) return true;
    return parts.some((part) => {
      const w = R.typedWords(part);
      // read as what follows the yes: "yes, after the tests are green"
      return (w && (w.no || w.order)) || (!asks && R.typedWords(`yes, ${part}`, { answered: true })) || BACK.test(part) || LIMITS.test(part);
    });
  });
}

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

// The box the owner saw against the one operator.js outside-box prints, both word for word. named: with the product's name, before
// the question and as the heading.
function boxProblem(root, shown, q, options, named) {
  const box = OQ.boxOf(root, [{ ...q, options }]).input;
  if (!box) return 'the logged question does not fit a question box';
  if (!Array.isArray(shown) || shown.length !== 1) return 'the box held more than the logged question';
  const [want] = box.questions;
  const [x] = shown;
  if (named ? x.question !== want.question : !sameWords(x.question, q)) return scrub(x.question) === want.question ? 'the box showed a home folder, an address or a key that the logged question leaves out' : 'the box had other words than the logged question';
  if (named && x.header !== want.header) return 'the box had another heading than the printed one';
  // each option whole, so nothing beside its label and its description goes unread
  return isDeepStrictEqual(x.options, want.options) ? null : 'the box had other options, or other words beside them, than the logged question';
}

// Why the stored answer is not the owner's to this logged question, or null: a clause the owner can read. options: the
// question's, as the owner reads them. at: when it is, or was, recorded. inputs: every stored input. writing:
// the record is being made, so the session's file has to be here and the box is the printed one with today's name of the
// product; else transcript says whether the file is read. What cannot be read refuses this answer and nothing else.
function problem(root, input, q, o) {
  try { return judge(root, input, q, o); } catch (err) { return UNREAD; }
}
const UNREAD = "the answer or the session's file could not be read";
function judge(root, input, q, { options, at, inputs = [], writing = false, transcript = writing }) {
  const a = input.asked;
  const file = `${input.session_id}.jsonl`;
  if (C.majorOf(a) !== 1 || input.text !== a.answer || [input.transcript_ref, a.provenance.transcript_ref].some((r) => !r || r.file !== file)) return 'it is not an answer tapped in a question box of a session that can be named';
  if (!sameWords(a.question, q)) return 'the box had other words than the logged question';
  const flat = (s) => plain(OQ.flat(s));
  const labels = [...new Set(options.map(OQ.flat))];
  if (a.multi_select || !isDeepStrictEqual((a.choices || []).map(OQ.flat), labels)) return 'the box had other options than the logged question';
  if (C.unread(a)) return C.unread(a);
  if (!labels.includes(OQ.flat(a.answer))) return 'words were typed in place of an option, and only an option counts there';
  const said = Date.parse(input.ts);
  if (a.answered_at !== input.ts || !(Date.parse(a.asked_at) >= Date.parse(q.ts)) || !(said <= at)) return 'the box was not opened after the question was logged';
  if (at - said > MAX_AGE_MS) return 'the answer is more than 24 hours old';
  const s = transcript ? T.transcriptOf(input.session_id) : null;
  if (transcript && !s) return writing ? MISSING : "its session's file is not here any more and this copy never checked it";
  const { taps, typed, cwds, sidechain, notByUser, boxes } = s ? read(s) : { taps: [] };
  if (s) {
    if (sidechain) return SUBAGENT;
    if (!cwds.length || ofARole(root, input.session_id, cwds)) return ROLE;
    const mine = taps.find((t) => t.asked.event_id === a.event_id);
    if (!mine || !isDeepStrictEqual(scrubDeep(mine.asked), a)) return 'its session does not hold this answer';
    const uuid = mine.uuid.split('#')[0];
    const other = [boxes.get(a.provenance.native_ref.tool_use_id), boxes.get(uuid)].map((x) => boxProblem(root, x, q, options, writing)).find(Boolean);
    if (other) return other;
    const born = T.startedAt(s);
    if (!born) return NO_TIMES;
    if (!(said >= Date.parse(born))) return 'it was copied from an earlier session';
    if (mine.source !== 'human' || !mine.by_person || notByUser.includes(uuid)) return 'nothing shows that a person tapped it';
    if (T.setAside(s, { after: uuid, until: at }).some((x) => sameWords(x, q))) return 'the owner closed the same box afterwards without an answer';
    // by the file's order and by the time; a message without a time counts as later
    const after = typed.filter((m) => m.line > mine.line && !(Date.parse(m.timestamp) < said) && !(Date.parse(m.timestamp) > at));
    if (after.some((m) => takesBack(m.text))) return 'the owner wrote something there afterwards that may take the answer back or set a condition';
  }
  // every answer to these words since the question was logged, there and in the team's own sessions
  const known = inputs.filter((i) => i.asked && i.by_person !== false && ['human', SOURCE].includes(i.source) && Date.parse(i.captured_at) <= at);
  const others = [...taps.filter((t) => t.by_person), ...known].filter((t) => !t.asked.closed && typeof t.asked.question === 'string' && sameWords(t.asked.question, q)
    && Date.parse(t.asked.asked_at) >= Date.parse(q.ts) && Date.parse(t.asked.answered_at) <= at);
  if (others.some((t) => t.asked.note || flat(t.asked.answer) !== flat(a.answer))) return 'the question was answered more than once, and the answers differ';
  return null;
}

// That the session's file was read for a stored answer when it was recorded: local state beside the capture cursors, in
// their form, so that the record still counts when Claude Code has removed the file.
const noteFile = (root, id) => path.join(require('./operator-log.js').opDir(root), 'cursors', `outside-${id}.json`);
const noteOf = (root, id) => { try { return JSON.parse(fs.readFileSync(noteFile(root, id), 'utf8')) || {}; } catch (err) { return {}; } };
function wasRead(root, input) {
  const { read: hashes } = T.SESSION_ID.test(input.session_id) ? noteOf(root, input.session_id) : {};
  return Array.isArray(hashes) && hashes.includes(input.hash);
}
function noteRead(root, input) {
  const f = noteFile(root, input.session_id);
  const read0 = noteOf(root, input.session_id).read || [];
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify({ transcript: T.transcriptOf(input.session_id), read: [...read0, input.hash] }));
  fs.renameSync(`${f}.${process.pid}.tmp`, f);
}

module.exports = { SOURCE, LASTING, MISSING, UNREAD, inputOf, latest, problem, wasRead, noteRead };
