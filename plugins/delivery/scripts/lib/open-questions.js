// scripts/lib/open-questions.js — a question waits for the owner without holding the session that asked it.
//
// An open question box (AskUserQuestion) ends only when the owner answers, and until then its session reads no message.
// So the Chief of Staff opens one only while the owner is there (lib/transcript.js ownerHere; hooks/scripts/role-gate.js
// question). At any other time operator.js put logs the question and prints the one message for the owner's phone, and
// operator.js pending prints the box for the questions that wait once the owner writes again.
// That a question was put is a row of type "put" in .delivery/owner-queue: how 'push' or 'box', the text's key, and the
// question's id where it is known. The hook knows only the text of the box, so its row has no id. The question and its
// answer stay operator records, as before.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { withLock } = require('./lock.js');

const PUSH_CHARS = 180;
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function productName(root) {
  try { const t = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')); if (typeof t.project === 'string' && t.project.trim()) return t.project.trim(); } catch (err) { /* no manifest */ }
  return path.basename(root);
}
// one question, whether or not its text opens with the product's name; scrubbed, as the records keep it
function keyOf(root, text) {
  const t = flat(require('./pii.js').scrub(String(text || ''))); const p = `${productName(root)}: `;
  return crypto.createHash('sha256').update(t.startsWith(p) ? t.slice(p.length) : t).digest('hex').slice(0, 24);
}
const withProduct = (root, text) => { const t = flat(text); const p = `${productName(root)}: `; return t.startsWith(p) ? t : p + t; };

const dirOf = (root) => path.join(root, '.delivery', 'owner-queue');
function mark(root, text, how, { id, instance, now } = {}) {
  const inst = require('./warnings.js').instanceOf(instance);
  const row = { type: 'put', how, ...(id ? { id } : {}), key: keyOf(root, text), by: inst, at: new Date(now || Date.now()).toISOString() };
  withLock(path.join(dirOf(root), '.lock'), () => {
    fs.mkdirSync(dirOf(root), { recursive: true });
    fs.appendFileSync(path.join(dirOf(root), `${inst}.ndjson`), `${JSON.stringify(row)}\n`);
  });
}
// When each question was put to the owner since it was asked: (q) => { put_at (the first time), pushed_at }, null where it
// was not. A row without an id counts for one question only: the oldest with that text still open at that moment.
// questions: every logged question as { id, text, ts, closed_at }, oldest first.
function putStates(root, questions, rows = require('./owner-queue.js').rows(root, { unreadable: 'skip' })) {
  const puts = rows.filter((r) => r.type === 'put');
  const byKey = new Map();
  if (puts.length) for (const q of questions) { const k = keyOf(root, q.text); byKey.set(k, [...(byKey.get(k) || []), q]); }
  const idOf = (r) => r.id || ((byKey.get(r.key) || []).find((q) => Date.parse(q.ts) <= Date.parse(r.at) && !(Date.parse(q.closed_at) < Date.parse(r.at))) || {}).id;
  const rowsOf = puts.map((r) => ({ id: idOf(r), how: r.how, at: r.at }));
  return (q) => putState(q, rowsOf);
}
function putState(q, rows) {
  const mine = rows.filter((r) => r.id === q.id && Date.parse(r.at) >= Date.parse(q.ts)).map((r) => ({ how: r.how, at: r.at })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { put_at: mine.length ? mine[0].at : null, pushed_at: (mine.find((r) => r.how === 'push') || {}).at || null };
}

const stamp = (iso) => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
function waitText(q, now = Date.now()) {
  const h = Math.max(0, now - Date.parse(q.ts)) / 3600e3;
  return `asked ${stamp(q.ts)}, waits ${h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`}, ${q.put_at ? `put to the owner ${stamp(q.put_at)}, no answer yet` : 'not put to the owner yet'}`;
}

// the phone message: the question and nothing else of the project's
function pushText(root, text) {
  const t = withProduct(root, text); const end = ' Write in this chat to answer.';
  const room = PUSH_CHARS - end.length;
  return (t.length > room ? `${t.slice(0, room - 3).replace(/\s+\S*$/, '')}...` : t) + end;
}

// What a question box takes: four questions, each with two to four choices. The oldest come first; the rest follow in
// the next box, and a question without such choices is asked in words. A Yes/No question keeps its exact text, which
// goal.js compares. Of questions with the same words one goes in: the owner could not tell them apart, nor could a tap.
// -> { input, ids, words: [questions without choices], left: [{ id, why }] }
function boxOf(root, open) {
  const old = [...open].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const labels = (q) => [...new Set((q.options || []).map(flat).filter(Boolean))];
  const fits = (q) => labels(q).length >= 2 && labels(q).length <= 4;
  const first = new Map();
  const left = [];
  const take = [];
  for (const q of old.filter(fits)) {
    const k = keyOf(root, q.text);
    if (first.has(k)) left.push({ id: q.id, why: `the same words as ${first.get(k)}, so after it` });
    else { first.set(k, q.id); if (take.length < 4) take.push(q); else left.push({ id: q.id, why: 'the next box' }); }
  }
  const questions = take.map((q) => ({ question: labels(q).join('|') === 'Yes|No' ? q.text : withProduct(root, q.text), header: productName(root).slice(0, 12), multiSelect: false,
    options: labels(q).map((label) => ({ label, description: q.recommendation && flat(q.recommendation) === label ? 'Recommended' : label })) }));
  return { input: questions.length ? { questions } : null, ids: take.map((q) => q.id), words: old.filter((q) => !fits(q)), left };
}

// The logged questions a box puts: { id: (its question) => the q- id, missing: [those no open logged question has the words of] }. A tap answers
// the question whose words the owner saw, so those are logged before the box opens. The boxes about a stop and of break glass need no log.
// Records that cannot all be read may hold it, so none is missing then.
function loggedOf(root, questions) {
  const p = require('./operator-records.js').pending(root, { noLedger: true });
  const ids = new Map(p.open_questions.map((q) => [keyOf(root, q.text), q.id])); // newest first, so the oldest stays
  const own = (q) => require('./owner-words.js').isStopBox(q.question) || require('./break-glass.js').isBox(q.question);
  const missing = p.problems.length ? [] : questions.filter((q) => !ids.has(keyOf(root, q.question)) && !own(q));
  return { id: (q) => ids.get(keyOf(root, q.question)), missing };
}

// why the box stays shut, and the one command to run
function commands(root, questions, cmd) {
  const sh = (s) => `'${flat(s).replace(/'/g, "'\\''")}'`;
  const p = `${productName(root)}: `;
  const bare = (s) => (flat(s).startsWith(p) ? flat(s).slice(p.length) : s);
  const op = require('./launcher.js').scriptCommand('operator.js', root);
  const one = (q) => `${op} ${cmd} --text ${sh(bare(q.question))}${(q.options || []).length ? ` --options ${sh(q.options.map((o) => String(o && o.label).replace(/\|/g, '/')).join('|'))}` : ''}`;
  return questions.map(one).join(' && ');
}
function refusal(root, questions) {
  return `The owner has not written here in the last 10 minutes, and an open box would hold this session until they answer.\nRun this instead, then go on with your other work: ${commands(root, questions, 'put')}`;
}
function logFirst(root, questions, instance) {
  const n = questions.length;
  return `A tap counts for the question whose words the owner saw, and ${n > 1 ? `${n} questions of this box are` : 'this question is'} not logged in these words.\nRun this (add --bead <id> for the item it is about, and --approves '<the options that say yes>'), then open the same box again: ${commands(root, questions, `ask --asker ${instance}`)}\nIf this command fails, ask in words in the chat.`;
}

module.exports = { keyOf, flat, mark, putStates, waitText, pushText, boxOf, loggedOf, refusal, logFirst, PUSH_CHARS };
