// scripts/lib/stop-ask.js — the owner's words that ask for a stop, or may, are never passed over in silence.
//
// Capture marks such an input (operator-log.js, `stop`: 'stop' or 'ask', read by lib/stop-words.js). From then on
// nothing new starts in the project: lib/goal.js activePause and mergePause read unsettled() as they read a pause, so
// starts, wakes, claims and merges hold. At the end of a turn the role gate gives the turn back while it is unsettled
// (hooks/scripts/role-gate.js stop), with the command or the question box to put. Settled is: the stop carried
// out, a change of the pause after the words, or a person's answer in the box. An acknowledgement settles nothing.
const fs = require('fs');
const path = require('path');
const { readStop } = require('./stop-words.js');

const ASKS = 'Do you want the team to stop now?';
const HOUR = 3600e3;

function boxFor(text) {
  const words = String(text).replace(/\s+/g, ' ').trim();
  return { questions: [{ question: `You wrote: "${words.length > 200 ? `${words.slice(0, 200)}...` : words}". ${ASKS}`, header: 'Stop', multiSelect: false,
    options: [{ label: 'Stop the team now', description: 'Every role stops, and stays down until you say Yes to resume' }, { label: 'No, go on', description: 'Nothing is stopped' }] }] };
}
const isBox = (a) => Boolean(a && typeof a === 'object' && typeof a.question === 'string' && a.question.endsWith(ASKS));

// 'stop' | 'ask' | null for an input about to be stored. A tap on a choice of another question is that question's
// answer. Words read late are asked: an order over an hour old stops nothing by itself, and after a day it is past.
function markOf(inp, now) {
  if (inp.source !== 'human') return null;
  const a = inp.asked;
  if (a && !isBox(a) && Array.isArray(a.choices) && (a.choices.includes(a.answer) || String(a.answer).split(', ').every((x) => a.choices.includes(x)))) return null;
  const { is } = readStop(inp.text);
  const age = now - Date.parse(inp.timestamp || now.toISOString());
  if (!is || age > 24 * HOUR) return null;
  return age > HOUR ? 'ask' : is;
}

// The inputs whose stop goal.js stop carried out, where it paused a product this project serves and not this one: local
// state beside the cursors. Without it the stop is asked for again, never forgotten.
const doneFile = (root) => path.join(require('./operator-log.js').opDir(root), 'cursors', 'stops-done.json');
function readDone(root) { try { const v = JSON.parse(fs.readFileSync(doneFile(root), 'utf8')); return Array.isArray(v) ? v : []; } catch (err) { return []; } }
function carriedOut(root, ids) {
  try {
    fs.mkdirSync(path.dirname(doneFile(root)), { recursive: true });
    fs.writeFileSync(doneFile(root), JSON.stringify([...new Set([...readDone(root), ...ids])].slice(-200)));
  } catch (err) { /* asked for again */ }
}

// the inputs that ask for a stop, or may, and wait: newest first
function unsettled(root, { g } = {}) {
  const log = require('./operator-log.js');
  let all;
  try { all = log.listInputs(root, { source: 'human' }); } catch (err) { return []; }
  if (!all.some((e) => e.stop)) return [];
  const byPerson = log.personCheck(log.listInputs(root));
  const sheet = g || require('./goal.js').read(root);
  const changed = Math.max(0, ...sheet.history.filter((h) => h.field === 'pause').map((h) => Date.parse(h.at) || 0));
  const box = all.map((e) => isBox(e.asked) && byPerson(e)).lastIndexOf(true);
  const done = new Set(readDone(root));
  // the answer in the box is itself words: "stop" there waits for its stop, as any order does
  return all.filter((e, i) => e.stop && i >= box && !done.has(e.id) && Date.parse(e.captured_at) > changed).reverse();
}

// Reads this session's own transcript into the store, so that words said in this turn count now. Never throws.
function catchUp(who, { transcript, sessionId }) {
  try {
    const T = require('./transcript.js');
    if (!who.root || !who.instance || !transcript || !sessionId) return;
    if (!T.readHumanInputs(transcript).inputs.slice(-20).some((i) => markOf(i, new Date()))) return;
    const mine = require('./manifest.js').expandInstances(who.team).find((i) => i.instance === who.instance);
    const host = (mine && mine.role.host) || process.env.DELIVERY_HOST;
    require('./operator-log.js').syncTranscript({ projectRoot: who.root, transcriptPath: transcript, sessionId, instance: who.instance, role: who.roleId, host, roleSince: T.startedAt(transcript) });
  } catch (err) { /* read again at the end of the next turn */ }
}

// What the role does now about the words this session heard, or null.
function due(who) {
  const e = unsettled(who.root).find((x) => x.instance === who.instance);
  if (!e) return null;
  const { cmd } = require('./reviews.js');
  if (e.stop === 'ask') return `The owner's words in ${e.id} may ask for a stop, and nothing new starts until they are settled.\nAsk now, alone, with AskUserQuestion and exactly this input: ${JSON.stringify(boxFor(e.text))}`;
  if (!require('./goal.js').STOP_WRITERS.includes(who.roleId)) return `The owner asked for a stop in ${e.id}. Send that id to the Chief of Staff now with SendMessage, start nothing new, and end the turn.`;
  const quote = `'${e.text.replace(/'/g, `'\\''`)}'`;
  return `The owner asked for a stop in ${e.id}, and it is not carried out. Run now:\n${cmd('operator.js', `record --cite ${e.id} --quote ${quote} --statement stop`, null)}\n${cmd('goal.js', 'stop --owner-record <the dec- id it prints>', null)}`;
}

module.exports = { boxFor, isBox, markOf, unsettled, catchUp, due, carriedOut };
