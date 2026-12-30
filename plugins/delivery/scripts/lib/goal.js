// scripts/lib/goal.js — the goal sheet's constraint fields, changed only on the owner's word (R-42).
//
// In the Vault the Chief of Staff set a usage ceiling nobody asked for and paused the team for hours.
// A field that constrains the work (a budget figure or threshold, a pause or stop, the scope list, the
// approval policy, the idle and briefing limits) lives in <project>/.delivery/goal.json and changes only
// on an owner decision made for that change: the record carries the field and value it decides
// (`operator.js record --goal <field>=<value>`), and the owner's quote states that value itself, with its
// unit, and without a negation. A keyword match is not enough: "Do not stop the builders" is no pause.
// The mechanical path is a failed reality-check row (an andon), which lapses when a pass row on the
// deployed version follows and the failure's A3 is closed (lib/andon.js).
// A file rather than a goal bead: it is read without a bd call, and bd
// metadata is already reserved to the Delivery Manager; the goal bead (phase 6) can point here.
//
// Every read re-checks the record: a revoked record, or a value written by hand with no record, falls
// back to unset (or the default) with a warning. A transcript that is gone since, and a pause whose evidence is, are
// read as recordProblem and unchecked say. The plugin ships no budget figure.
const fs = require('fs');
const path = require('path');
const { withLock } = require('./lock.js');

const GOAL_REL = path.join('.delivery', 'goal.json');
const FIELDS = {
  'budget.weekly_units': { kind: 'number', unit: /^units?$/, words: /^(?:weekly|budget|allowance|units?)$/ },
  'budget.usage_envelope': { kind: 'percent', words: /^(?:usage|budget|envelope|allowance|ceiling)$/ },
  'budget.lean_at': { kind: 'percent', words: /^lean$/ },
  // the estimate table (lib/budget.js seeds it): the owner may override any entry, as any budget figure
  'budget.reserve': { kind: 'percent', words: /^reserve$/ },
  // when the weekly allowance resets, for spend counted without the status line (a date and time)
  'budget.period_start': { kind: 'time', words: /\b(?:week|weekly|reset|resets|start)\b/i },
  'budget.unit_tokens': { kind: 'number', unit: /^tokens?$/, words: /^(?:unit|units?|per)$/ },
  'budget.estimate_s': { kind: 'number', unit: /^units?$/, words: /^(?:small|s|estimate)$/ },
  'budget.estimate_m': { kind: 'number', unit: /^units?$/, words: /^(?:medium|m|estimate)$/ },
  'budget.estimate_l': { kind: 'number', unit: /^units?$/, words: /^(?:large|l|estimate)$/ },
  idle_minutes: { kind: 'number', unit: /^(?:minutes?|mins?)$/, words: /^idle$/, default: 30 },
  // how long a bead in progress may sit with no note and no session activity before it is a stall (R-04)
  stall_hours: { kind: 'number', unit: /^hours?$/, words: /^(?:stall|stalled|stuck|quiet|silent)$/, default: 2 },
  briefing_lines: { kind: 'number', unit: /^lines?$/, words: /^(?:briefings?|messages?|updates?)$/, default: 12 },
  answer_window_hours: { kind: 'number', unit: /^hours?$/, words: /^(?:yes|answer|window)$/, default: 24 },
  // the pull request size over which review.js and merge-gate.js warn (R-24); never a block
  pr_size_lines: { kind: 'number', unit: /^lines?$/, words: /^(?:pr|prs|pull|requests?|size|cap|limit|changed|warn|over)$/, default: 600 },
  pause: { kind: 'pause', default: 'off' },
  // whether the team starts work it has not begun (newWork below): off leaves what is under way to finish
  new_work: { kind: 'switch', default: 'on', words: /\bnew work\b/i },
  // whether the open issues of the product's repository are read at all (readIssues below): off until the owner says
  read_issues: { kind: 'switch', default: 'off', words: /\bissues\b/i },
  // the scope is what the team builds toward; it changes by explicit adds and removes, never wholesale
  scope_add: { kind: 'list', op: 'add' },
  scope_remove: { kind: 'list', op: 'remove' },
  // a product area the owner agreed to open (R-41): the recorded reason a new-area start needs
  area_add: { kind: 'list', op: 'add', log: 'areas_log' },
  // the last sprint is not looked back at before the next is declared (lib/look-back.js): for what was declared until then
  look_back: { kind: 'skip', words: /\blook(?:ing)? back\b/i },
  approvals: { kind: 'text', words: /\b(?:approv\w*|permission|allow\w*|sign[- ]off|consent)\b/i },
};
const PAUSE_VALUES = ['paused', 'stopped', 'off'];
const STOPPED = ['paused', 'stopped'];
// a pause or a resume is a verb addressed to the work or the team ("freeze the design" is not one)
const WORK = String.raw`(?:all|everything|the team|the work|work(?:ing)?|the builders?|the sessions?|all sessions|the project)`;
const SAY = {
  paused: new RegExp(String.raw`\b(?:pause|halt|stop) ${WORK}\b`, 'i'),
  stopped: new RegExp(String.raw`\bstop ${WORK}\b`, 'i'),
  off: new RegExp(String.raw`\b(?:resume ${WORK}|unpause|start again|back to work|(?:the team|everyone|the builders|all sessions) (?:can|may|should) (?:continue|resume|carry on))\b`, 'i'),
};
// a resume tied to a time or another task is about something else: refused
const LATER_START = /\b(?:tomorrow|tonight|later|next (?:week|month)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|after|at \d)\b/i;
const LATER = /\b(?:tomorrow|tonight|later|next (?:week|month)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|with the)\b/i;
// a conditional instruction is not a decision to change the goal now
const CONDITIONAL = /\b(?:only if|if|unless|when|whenever|in case|provided|as long as)\b/i;
const SCOPE_ADD = /\b(?:add|include|build|cover|scope is|in scope|into (?:the )?scope|to (?:the )?scope)\b/i;
const SCOPE_REMOVE = /\b(?:remove|drop|cut|exclude|out of (?:the )?scope|from (?:the )?scope|no longer in (?:the )?scope)\b/i;
// the quote must be English for the rule to read it (the typed judge may confirm another language)
const FOREIGN = new Set('pas ne nicht kein keine non nunca jamais nie niemals le la les des du et en une un est die der das und bitte ist el los las por para todo toda hasta que una ein eine mit'.split(' '));
const ENGLISH = new Set('the to of and a an is are for at on all our my your until every each after keep set under with it this that we i be go call can now work team scope approval approvals merges need needs'.split(' '));
// the role that records each field on the owner's word: the Product Manager owns scope changes only
const WRITERS = { scope_add: ['chief-of-staff', 'product-manager'], scope_remove: ['chief-of-staff', 'product-manager'], area_add: ['chief-of-staff', 'product-manager'] };
// a field of the goal sheet; a name every object has (constructor) is not one
const isField = (field) => Object.prototype.hasOwnProperty.call(FIELDS, field);
const writersOf = (field) => (Object.prototype.hasOwnProperty.call(WRITERS, field) ? WRITERS[field] : ['chief-of-staff']);
// a trigger pause needs an open andon (a failed check row), so the Reality Checker that wrote it may raise it too
const TRIGGER_WRITERS = ['chief-of-staff', 'delivery-lead', 'reality-checker'];
const EVIDENCE_WRITERS = ['delivery-lead', 'reality-checker'];
const JUDGE_MIN = 0.8;

const fileOf = (root) => path.join(root, GOAL_REL);

// The sheet as it stands: { fields, history }, both empty where the project has none. damaged: why it cannot be read; the pause holds then (activePause).
function read(root) {
  const none = { fields: {}, history: [] };
  let text;
  try { text = fs.readFileSync(fileOf(root), 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? none : { ...none, damaged: err.code || firstLine(err) };
  }
  let g;
  try { g = JSON.parse(text); } catch (err) { return { ...none, damaged: `${GOAL_REL} is not JSON` }; }
  const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
  if (!isObject(g) || !isObject(g.fields || {}) || !Array.isArray(g.history || []) || !(g.history || []).every(isObject)) return { ...none, damaged: `${GOAL_REL} is not a goal sheet` };
  return { fields: g.fields || {}, history: g.history || [] };
}
const firstLine = (x) => String((x && x.message) || x || '').split('\n')[0].slice(0, 200);
// what a reader is told about a damaged sheet, on one line
const REPAIR = `look.js names the way to put it back; an order to stop still works and starts a new sheet beside a copy of the damaged one`;

// Before a write: a damaged sheet is never written over. Only a pause starts a new one, and the damaged file is kept.
function writable(root, pausing) {
  const g = read(root);
  if (!g.damaged) return { g };
  if (!pausing) return { error: `the goal sheet cannot be read (${g.damaged}), so nothing is written over it: ${REPAIR}` };
  fs.renameSync(fileOf(root), `${fileOf(root)}.damaged-${Date.now()}`);
  return { g: { fields: {}, history: [] } };
}

function write(root, g) {
  fs.mkdirSync(path.dirname(fileOf(root)), { recursive: true });
  const tmp = `${fileOf(root)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 2, fields: g.fields, history: g.history }, null, 2)}\n`);
  fs.renameSync(tmp, fileOf(root));
}

// { value } or { error }
function parseValue(field, raw) {
  const f = FIELDS[field];
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { error: `${field} needs a value` };
  if (f.kind === 'number' || f.kind === 'percent') {
    const n = Number(s.replace(/%$/, ''));
    if (!Number.isFinite(n) || n <= 0 || (f.kind === 'percent' && n > 100)) return { error: `${field} must be a positive number${f.kind === 'percent' ? ' up to 100 (a percentage)' : ''}` };
    return { value: n };
  }
  if (f.kind === 'time') { const t = Date.parse(s); return Number.isFinite(t) ? { value: new Date(t).toISOString() } : { error: `${field} must be a date and time (2026-10-13T12:00:00Z)` }; }
  if (f.kind === 'pause') return PAUSE_VALUES.includes(s) ? { value: s } : { error: `pause is one of ${PAUSE_VALUES.join(', ')}` };
  if (f.kind === 'switch') return ['on', 'off'].includes(s) ? { value: s } : { error: `${field} is on or off` };
  if (f.kind === 'skip') return s === 'skip' ? { value: s } : { error: `${field} takes only skip` };
  if (f.kind === 'list') {
    const items = s.split(',').map((x) => x.trim()).filter(Boolean);
    return items.length ? { value: items } : { error: 'scope needs at least one item' };
  }
  return { value: s };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// a whole word or phrase, in any script, ignoring case ("UI" is not inside "build")
const wholeWord = (text, w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').test(text);

// The figure is the object of the field word in the same clause: the field word up to four words
// before it ("budget of 30%", "set the weekly units to 5") or right after its unit ("30 minutes idle").
// The figure matches in full: 30 is not 300, 30.5 or 130.
function figureTied(field, value, q) {
  const f = FIELDS[field];
  // a period between digits is a decimal point, not a clause end (Copilot round 3)
  for (const clause of q.toLowerCase().split(/(?<!\d)\.|\.(?!\d)|[;!?]|,\s*(?:but|and|so|yet)\b|\bbut\b/)) {
    const t = clause.match(/\d+(?:[.,]\d+)?%?|[\p{L}'-]+|%/gu) || [];
    for (let i = 0; i < t.length; i++) {
      if (t[i].replace(/%$/, '') !== String(value)) continue;
      const before = t.slice(Math.max(0, i - 4), i);
      let after = i + 1;
      let unit;
      if (f.kind === 'percent') {
        unit = t[i].endsWith('%') || t[i + 1] === '%' || t[i + 1] === 'percent' || (t[i + 1] === 'per' && t[i + 2] === 'cent');
        after += t[i].endsWith('%') ? 0 : (t[i + 1] === 'per' ? 2 : 1);
      } else {
        unit = f.unit.test(t[i + 1] || '') || before.some((w) => f.unit.test(w));
        if (f.unit.test(t[i + 1] || '')) after += 1;
      }
      if (unit && (before.some((w) => f.words.test(w)) || f.words.test(t[after] || ''))) return true;
    }
  }
  return false;
}

function isEnglish(q) {
  const w = q.toLowerCase().match(/[\p{L}']+/gu) || [];
  return !w.some((x) => FOREIGN.has(x)) && w.some((x) => ENGLISH.has(x));
}

// null when the owner's quote states the value; else the reason, with language: true when only the
// language check failed (the typed judge may then confirm it). A negation or a conditional refuses it.
function quoteProblem(field, value, quote) {
  // typographic apostrophes as operator-records reads them: Don’t is Don't (Copilot)
  const q = String(quote || '').normalize('NFKC').replace(/[\u2018\u2019\u02BC]/g, "'");
  if (!q.trim()) return { why: 'there is no quote' };
  const f = FIELDS[field];
  let hasNegation = null;
  try { ({ hasNegation } = require('./operator-records.js')); } catch (err) { hasNegation = null; }
  // the rule reads English only: another language needs the typed judge's confirmation instead
  if (!isEnglish(q)) return { why: 'the owner\'s words are not in English; the typed judge must confirm them', language: true };
  if (CONDITIONAL.test(q)) return { why: 'the owner\'s words are conditional, not a decision to change it now' };
  // the pause and removal words are themselves in the negation lexicon (stop, no longer): judge the rest
  const rest = q.replace(SAY.paused, ' ').replace(SAY.stopped, ' ').replace(f.op === 'remove' ? SCOPE_REMOVE : /$^/, ' ');
  if (!hasNegation || hasNegation(rest.toLowerCase(), { before: false })) return { why: 'the owner\'s words carry a negation' };
  let ok;
  if (f.kind === 'number' || f.kind === 'percent') ok = figureTied(field, value, q);
  // a pause starting later is not a pause now; "until tomorrow" only ends it (Copilot round 3)
  else if (f.kind === 'pause') ok = SAY[value].test(q) && !(value === 'off' ? LATER.test(q) : LATER_START.test(q.replace(/\buntil\b.*$/is, ' ')));
  else if (f.kind === 'list') ok = value.length > 0 && value.every((item) => wholeWord(q, item)) && (f.op === 'add' ? SCOPE_ADD.test(q) && !SCOPE_REMOVE.test(q) : SCOPE_REMOVE.test(q) && !SCOPE_ADD.test(q) && !/\bkeep\b/i.test(q));
  else ok = f.words.test(q) && wholeWord(q, value);
  if (!ok) return { why: `the owner's words do not state ${field} = ${shown(value)}` };
  return null;
}
const covers = (field, value, quote) => !quoteProblem(field, value, quote);

// The structured decision the record carries: a scope label goal:<field>=<value>.
const GOAL_LABEL = /^goal:([a-z_.]+)=(.*)$/s;
function recordedGoal(rec) {
  for (const l of ((rec && rec.scope && rec.scope.labels) || [])) {
    const m = GOAL_LABEL.exec(String(l));
    if (m) return { field: m[1], raw: m[2] };
  }
  return null;
}

// null when the record is an owner decision made for this change (its goal label names this field and
// value), it verifies, was not taken back or replaced, and its quote states the value; else the reason.
// judge: the typed judge's goal_instruction answer kept with the entry ({ p, model }) or null.
// product: the root of a product this store's project serves, when the change is made there (resumeServed): then only
// the Yes to the question that names that product counts, so no yes given for one project ever changes another.
// taken: an object when an entry already in the goal sheet is read again (null when a change is made). The transcript
// was checked when the change was made; once one captured here is gone, the entry counts on the question and the answer
// the operator store keeps, every other check as before, and taken.gone is set.
function recordProblem(root, field, value, record, verifyRecord, judge, windowHours, product = null, taken = null) {
  if (!/^dec-/.test(String(record || ''))) return 'it needs an owner decision record (dec-...)';
  let v;
  try { v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, record); } catch (err) { v = null; }
  if (!v || !v.ok) return `${record} does not verify (${v ? v.code || v.error : 'no result'})`;
  const back = require('./gate-context.js').takenBack(record, v);
  if (back) return back;
  const head = (v.chain || [])[0] || {};
  if (head.kind !== 'decision') return `${record} is not an owner decision`;
  // only a decision citing the owner's own words: one taken under a delegation is not the owner's yes (Copilot round 4)
  if (head.under) return `${record} was decided under a delegation, not by the owner; ask the owner goal.js's question`;
  const g = recordedGoal(head);
  const want = parseValue(field, g && g.raw);
  if (!g || g.field !== field || want.error || !same(want.value, value)) return `${record} was not recorded for ${field} = ${shown(value)} (operator.js record --goal ${field}=<value>)`;
  // the primary path: a yes to the question goal.js worded for exactly this change, which the owner saw
  const asked = Array.isArray(head.answers_questions) ? head.answers_questions : [];
  if (asked.length) {
    const text = questionText(field, value, { product, name: projectName(root) });
    // operator.js stores the question without home folders, addresses or keys (pii.js), so the two are compared that
    // way; which product the owner was asked about is read below, from the question as the box showed it
    const { scrub } = require('./pii.js');
    if (text === null || asked.length !== 1 || scrub(asked[0].text) !== scrub(text)) return `${record} answers a question that is not goal.js's question for ${field} = ${shown(value)} (goal.js ask ${field} <value>)`;
    const input = (v.chain || []).find((h) => h.kind === 'input') || {};
    // the only proof the owner was shown it: a question box answer to that exact text, with exactly the
    // options Yes and No, single choice, and Yes chosen. A typed yes never counts: the question in a
    // message can sit in a code block or a quote while the owner answers something else. The record is a
    // delivery.confirmation: /0 (a capture from before the contract) is read as stored; /1 must first be
    // verified by its provider's adapter, and refused or unresolved decides nothing.
    const C = require('./confirmation.js');
    if (!input.asked || (input.asked.contract === undefined && C.majorOf(input.asked) !== 0)) return `the owner did not answer goal.js's question in a Yes/No question box (AskUserQuestion with the input goal.js ask prints) in ${record}`;
    let c = C.check(root, input);
    if (taken && c.gone && scrub(input.asked.question) === scrub(text)) {
      c = { verdict: 'verified', major: c.major, question: text };
      taken.gone = true;
    }
    if (c.verdict === 'unresolved') return `confirmation ${input.id} unresolved: ${c.reason}`;
    if (c.verdict !== 'verified') return `confirmation ${input.id} refused: ${c.reason}`;
    const L = require('./operator-log.js');
    if (c.major === 0 && !taken) return `confirmation ${input.id} unresolved: a capture with no contract makes no change`;
    if (c.major === 0 && !L.beforeContract(L.listInputs(root))(input)) return `confirmation ${input.id} unresolved: a capture with no contract counts where it was stored before the store's first one under the contract`;
    const a = C.fieldsOf(input.asked);
    // the owner's Yes counts for the question they were shown, whole: a /1 confirmation gives it from this machine's own
    // transcript, where nothing was taken out of a path; a capture from before the contract, only as it was stored
    if (c.major !== 0 && scrub(a.question) === scrub(text) && c.question !== text) return `the question the owner answered in ${record} is not goal.js's question for ${field} = ${shown(value)}${product ? ` for ${product}` : ''}: ask that one (goal.js ask ${field} <value>${product ? ` --project ${product}` : ''})`;
    const box = (c.major === 0 ? a.question : c.question) === text && same(a.choices, ['Yes', 'No']) && a.multiSelect === false;
    if (!box) return `the owner did not answer goal.js's question in a Yes/No question box (AskUserQuestion with the input goal.js ask prints) in ${record}`;
    if (input.text !== 'Yes' || (c.major !== 0 && a.answer !== 'Yes')) return `the owner's answer in ${record} is not Yes`;
    // a /1 record that names what it may decide decides only that
    const sc = c.major !== 0 && input.asked.scope ? GOAL_LABEL.exec(String(input.asked.scope)) : null;
    if (c.major !== 0 && input.asked.scope && (!sc || sc[1] !== field || parseValue(field, sc[2]).error || !same(parseValue(field, sc[2]).value, value))) return `confirmation ${input.id} refused: it is scoped to ${input.asked.scope}, not ${field} = ${shown(value)}`;
    const minutes = asked[0].minutes_before_answer;
    // the window for changing the window itself is the default, so it cannot widen its own yes
    // the window a change was accepted under stays its window: a later window change never undoes it
    const hours = Number.isFinite(windowHours) ? windowHours : (field === 'answer_window_hours' ? 24 : answerWindowHours(root, verifyRecord));
    if (!(typeof minutes === 'number' && minutes >= 0 && minutes <= hours * 60)) return `the owner's yes in ${record} came more than ${hours} h after the question; ask again`;
    return null;
  }
  if (product) return `${record} is not the owner's Yes to goal.js's question for ${product} (goal.js ask ${field} <value> --project ${product})`;
  // the secondary path, free text: off until goal_instruction is measured (team.json goal.free_text);
  // when on, the word rule as pre-filter and the typed judge's yes
  if (!freeTextOn(root)) return `${record} is free text, which sets nothing for now: ask the owner goal.js's question (goal.js ask ${field} <value>)`;
  if (!judge) return `${record} is free text: with the typed judge off, only a yes to goal.js's question sets ${field} (goal.js ask ${field} <value>)`;
  const qp = quoteProblem(field, value, head.quote);
  if (qp) return `${record}: ${qp.why}`;
  if (!(typeof judge.p === 'number' && judge.p >= JUDGE_MIN)) return `the typed judge does not read the owner's words in ${record} as this instruction (p ${Number(judge.p).toFixed(2)})`;
  return null;
}

// The yes must come within this many hours of its question (an owner-set field; 24 by default).
const answerWindowHours = (root, verifyRecord) => Number(resolve(root, 'answer_window_hours', { warn: false, verifyRecord }).value) || 24;
// free text authorises nothing until goal_instruction is measured: team.json "goal": { "free_text": true }
function freeTextOn(root) {
  try { const t = require('./manifest.js').loadManifest(root).team; return Boolean(t && t.goal && t.goal.free_text === true); } catch (err) { return false; }
}

// The proof's identity: the question and the input a record binds; one change per pair.
function bindingOf(root, record, verifyRecord) {
  try {
    const v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, record);
    const head = (v && v.chain || [])[0] || {};
    const input = (v && v.chain || []).find((h) => h.kind === 'input') || {};
    // a /1 confirmation's event_id is the provider's own event: one event sets at most one decision,
    // whichever writer or host captured it
    const a = input.asked;
    const event = a && typeof a === 'object' && a.contract !== undefined && typeof a.event_id === 'string' && a.event_id ? a.event_id : null;
    return { question: ((head.answers_questions || [])[0] || {}).id || null, input: input.id || null, ...(input.ts ? { said: input.ts } : {}), ...(event ? { event } : {}) };
  } catch (err) { return { question: null, input: null }; }
}

// What the Chief of Staff of a project may change in a product it serves, on the owner's Yes to a question naming it
const SERVED = { pause: ['off'], look_back: ['skip'], new_work: ['on', 'off'], read_issues: ['on', 'off'] };
const isServed = (field, value) => Object.prototype.hasOwnProperty.call(SERVED, field) && SERVED[field].includes(value);
// the project's name as its team.json gives it, for a question that says which product it is about: the same from
// every path the project is read by
const projectName = (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')).project || null; } catch (err) { return null; } };
// The canonical question for a change, in plain words. The owner's whole answer must be a yes.
// product: the root of a product the asking project serves; a change made there this way is one of SERVED, and its
// question names the product by name and path (two products may share a name). name: the asking project's own, for a
// question that says which product it is about.
function questionText(field, value, { product = null, name = null } = {}) {
  const p = isField(field) ? parseValue(field, value) : { error: 'unknown field' };
  if (p.error) return null;
  if (product && !isServed(field, p.value)) return null;
  if (field === 'read_issues') {
    const who = product ? ` for ${path.basename(product)} (${product})` : name ? ` for ${name}` : '';
    return p.value === 'off' ? `Stop reading the open issues of the product's repository${who}?` : `Read the open issues of the product's repository${who}, and tell the Product Manager of each? Nothing is written there.`;
  }
  if (field === 'new_work') {
    const who = product ? ` for ${path.basename(product)} (${product})` : name ? ` for ${name}` : '';
    return p.value === 'off' ? `Stop starting new work${who}? What is under way is still finished, checked and released, and linked fixes, urgent (P0) bugs and security items still start.` : `Start new work again${who}?`;
  }
  if (product) return field === 'pause' ? `Resume the work of ${path.basename(product)} (${product}) now?` : `Start the next sprint of ${path.basename(product)} (${product}) without looking back at the last one?`;
  const v = p.value;
  const items = Array.isArray(v) ? (v.length > 1 ? `${v.slice(0, -1).join(', ')} and ${v[v.length - 1]}` : v[0]) : v;
  return {
    'budget.weekly_units': `Set the weekly budget to ${v} units?`,
    'budget.usage_envelope': `Set the usage envelope to ${v}% of the weekly allowance?`,
    'budget.lean_at': `Switch to lean mode at ${v}% of the weekly allowance?`,
    'budget.reserve': `Keep ${v}% of each wave's estimate in reserve for review, reality check and merge?`,
    'budget.unit_tokens': `Count one budget unit as ${v} weighted tokens?`,
    'budget.period_start': `Count the budget week from ${v}, resetting every seven days?`,
    'budget.estimate_s': `Estimate a small story at ${v} units?`,
    'budget.estimate_m': `Estimate a medium story at ${v} units?`,
    'budget.estimate_l': `Estimate a large story at ${v} units?`,
    idle_minutes: `Call the team idle after ${v} minutes with ready work and nothing in progress?`,
    stall_hours: `Call a started item stalled after ${v} hours with no bead update and no activity in its holder's session?`,
    briefing_lines: `Keep routine briefings to ${v} lines?`,
    answer_window_hours: `Allow up to ${v} hours for your yes to a goal question?`,
    pr_size_lines: `Warn when a pull request changes more than ${v} lines?`,
    pause: { paused: "Pause the team's work now?", stopped: "Stop the team's work now?", off: "Resume the team's work now?" }[v],
    scope_add: `Add ${items} to the scope?`,
    scope_remove: `Remove ${items} from the scope?`,
    area_add: `Open ${items} as a new product area?`,
    look_back: 'Start the next sprint without looking back at the last one?',
    approvals: `Set the approval policy to: ${v}?`,
  }[field];
}
const YES = ['yes', 'yep', 'y', 'okay', 'ok', 'do it', 'go ahead', 'go for it', 'go', 'confirmed', 'agreed', 'approved', 'approve'];
// the first word of each yes in an answer that holds nothing else ("Yes, go ahead."), whatever its case and punctuation; else []
const affirmative = (text) => {
  const t = String(text || '').normalize('NFKC').toLowerCase().replace(/[\s.,!]+/g, ' ').trim();
  return new RegExp(`^(?:(?:${YES.join('|')})(?: |$))+$`).test(t) ? t.match(new RegExp(`\\b(?:${YES.join('|')})\\b`, 'g')).map((p) => p.split(' ')[0]) : [];
};

// the quote of a record, for the CLI to ask the judge before set
function recordQuote(root, record, verifyRecord) {
  try { const v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, record); return v && v.ok ? ((v.chain || [])[0] || {}).quote || null : null; } catch (err) { return null; }
}
const shown = (v) => (Array.isArray(v) ? v.join(', ') : String(v));

// ---- the mechanical trigger: an andon is a failed check row written by evidence.js ----
// andon:<ev-row-id>. The row must be a fail, written by the Delivery Manager or a Reality Checker, in an
// evidence chain that is intact (and, when the bead is at hand, matches the head recorded in it); it
// closes when a pass row for the same criterion follows. A hand-written file is not an andon.
// At pause time (atPause) the file must match the head recorded in the bead exactly. At read time,
// with the bead at hand, only the rows up to its recorded head count: a pass appended by hand does not
// lift the andon, and an edited chain keeps it open. Without the bead, the chain alone is checked.
function andonState(root, rowId, { bead, atPause } = {}) {
  const m = /^ev-(.+)-(\d+)$/.exec(String(rowId || ''));
  if (!m) return { open: false, why: `andon:${rowId} is not an evidence row id (ev-<bead>-<n>)` };
  const G = require('./gates.js');
  const ev = G.readEvidenceChecked(root, m[1]);
  let rows = ev.rows;
  if (atPause || !bead) {
    const problem = bead ? G.headProblem(ev, bead) : ev.problem;
    if (problem) return { open: false, why: `the evidence of ${m[1]} does not verify: ${problem}` };
  } else {
    const { evidence_head: recorded, evidence_pending: pending } = bead.metadata || {};
    const at = Number(m[2]);
    const hashAt = (k) => (k === ev.rows.length ? ev.head && ev.head.hash : ev.rows[k] && ev.rows[k].prev);
    const changed = { open: true, bead: m[1], held: 'the evidence no longer matches its recorded head' };
    let n = recorded ? recorded.seq : 0;
    if (recorded ? !Number.isInteger(n) || hashAt(n) !== recorded.hash : !pending) return changed;
    // a row a script announced counts although its head was not recorded, whatever was written after it (gates.js
    // headBehind asks for more: nothing after it); while the announcement is ahead and does not match, a row up to it stays
    if (pending && pending.seq > n) {
      if (hashAt(pending.seq) === pending.hash) n = pending.seq;
      else if (at > n && at <= pending.seq) return changed;
    }
    rows = ev.rows.slice(0, n);
  }
  const row = rows.find((r) => r.id === rowId);
  if (!row || row.type !== 'row' || row.result !== 'fail') return { open: false, why: `${rowId} is not a failed check row` };
  if (!EVIDENCE_WRITERS.includes(row.by)) return { open: false, why: `${rowId} was not recorded by the Delivery Manager or a Reality Checker` };
  // it lifts when the failure's A3 closes (R-22): a3.js close proves the fix first (a counting pass on a
  // later deploy), so the lift is final; a later regression is a new fail row and a new stop
  const a3 = require('./andon.js').closedA3For(root, `andon:${rowId}`);
  if (a3) return { open: false, why: `${a3.id} closed it, proved by ${a3.closed.proof}` };
  const passed = rows.some((r) => r.seq > row.seq && r.type === 'row' && r.criterion === row.criterion && r.result === 'pass' && r.arm !== 'side' && EVIDENCE_WRITERS.includes(r.by));
  return { open: true, bead: m[1], missing: passed ? 'a closed A3' : 'a fix deployed and passing its check, then a closed A3' };
}

function triggerState(root, trigger, opts = {}) {
  const m = /^([a-z]+):(.+)$/.exec(String(trigger || ''));
  if (m && m[1] === 'andon') return andonState(root, m[2], opts);
  if (m && m[1] === 'ci') return { open: false, why: 'the red-CI trigger is not readable yet' };
  return { open: false, why: `unknown trigger ${trigger}; use andon:<failed evidence row id>` };
}
const beadOfTrigger = (trigger) => { const m = /^andon:ev-(.+)-\d+$/.exec(String(trigger || '')); return m ? m[1] : null; };

// What an entry used up, each once: its record, question and owner input, whose ids are unique only within the store
// that holds them (an entry with a store other than this project's names it: the owner's stop and resume taken by the
// Chief of Staff that serves this project), and the provider's event, unique everywhere.
// A store that was begun again gives the ids anew (begunAgain), so there only the event of an older entry stays used.
function usedKeys(root, h) {
  const from = h.store && real(h.store) !== real(root) ? `${real(h.store)}#` : '';
  return [...(begunAgain(root, h) ? [] : [h.record, h.question, h.input]).filter(Boolean).map((x) => `${from}${x}`), ...(h.event ? [`event#${h.event}`] : [])];
}
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };

// a resume lifts only what the owner had said by its Yes: a stop since the last resume whose words came after it, or null
// (said: when the owner said it; an entry written before 0.65.45 has only the time it was carried out)
function newerStop(g, entry, field = 'pause', lift = 'off') {
  const changes = g.history.filter((h) => h.field === field);
  return changes.slice(changes.map((h) => h.value).lastIndexOf(lift) + 1).find((h) => Date.parse(h.said || h.at) > Date.parse(entry.said)) || null;
}

// The same rule when the sheet is read again: a stop written before the resume h, on words said after its Yes, that
// still stands; or null. When the Yes was said is read from its record.
function newerStopThan(root, g, h, verifyRecord) {
  const said = Date.parse(bindingOf(h.store || root, h.record, verifyRecord).said || h.said);
  const at = g.history.lastIndexOf(h);
  return g.history.slice(0, at < 0 ? undefined : at).reverse().find((s) => s.field === 'pause' && s.record && STOPPED.includes(s.value) && Date.parse(s.said || s.at) > said && !entryProblem(root, 'pause', s, verifyRecord)) || null;
}

// one change per question and per owner input: the yes is checked unused and consumed under the same
// lock as the write, so two setters can never both apply it (B1, Copilot round 5)
function commitOnce(root, key, entry, { append = false } = {}) {
  return withLock(path.join(root, '.delivery', '.goal.lock'), () => {
    const { g, error } = writable(root, key === 'pause' && STOPPED.includes(entry.value));
    if (error) return { ok: false, error };
    const mine = usedKeys(root, entry);
    const used = g.history.find((h) => usedKeys(root, h).some((k) => mine.includes(k)));
    if (used) return { ok: false, error: `the owner's yes in ${entry.record} was already used for ${used.field} at ${used.at}` };
    const newer = key === 'pause' && entry.value === 'off' ? newerStop(g, entry) : null;
    if (newer) return { ok: false, error: `the owner stopped the team in ${newer.record} after the Yes in ${entry.record}, and the newer word holds` };
    const off = (key === 'new_work' || key === 'read_issues') && entry.value === 'on' ? newerStop(g, entry, key, 'on') : null;
    if (off) return { ok: false, error: `the owner switched ${key === 'new_work' ? 'new work' : 'the reading of issues'} off in ${off.record} after the Yes in ${entry.record}, and the newer word holds` };
    if (append) g.fields[key] = [...(Array.isArray(g.fields[key]) ? g.fields[key] : []), entry];
    else g.fields[key] = entry;
    g.history.push({ field: key, ...entry });
    write(root, g);
    return { ok: true, entry };
  }, { strict: true });
}

function commit(root, key, entry, { append = false } = {}) {
  return withLock(path.join(root, '.delivery', '.goal.lock'), () => {
    const { g, error } = writable(root, false);
    if (error) return { ok: false, error };
    if (append) g.fields[key] = [...(Array.isArray(g.fields[key]) ? g.fields[key] : []), entry];
    else g.fields[key] = entry;
    g.history.push({ field: key, ...entry });
    write(root, g);
    return { ok: true, entry };
  }, { strict: true });
}

// { ok, entry } or { ok: false, error }. who: { root, roleId, instance }. judged: the typed judge's
// goal_instruction answer ({ p, model }) when the judge is on, else undefined: then the rule alone decides.
function set({ root, who, field, value: raw, record, verifyRecord, judged, now }) {
  if (!isField(field)) return { ok: false, error: `unknown field ${field}; fields: ${Object.keys(FIELDS).join(', ')}` };
  if (!who || !writersOf(field).includes(who.roleId)) return { ok: false, error: `${field} is recorded by the ${writersOf(field).length > 1 ? 'Chief of Staff or Product Manager' : 'Chief of Staff'}`, notWriter: true };
  const p = parseValue(field, raw);
  if (p.error) return { ok: false, error: p.error };
  const judge = judged && typeof judged.p === 'number' ? { p: judged.p, model: judged.model || null } : null;
  const why = recordProblem(root, field, p.value, record, verifyRecord, judge);
  if (why) return { ok: false, error: why };
  const bind = bindingOf(root, record, verifyRecord);
  const windowHours = field === 'answer_window_hours' ? 24 : answerWindowHours(root, verifyRecord);
  const entry = { value: p.value, record, ...bind, window_hours: windowHours, by: who.instance, at: now || new Date().toISOString(), ...(judge ? { judge } : {}) };
  const r = FIELDS[field].op ? commitOnce(root, FIELDS[field].log || 'scope_log', { op: FIELDS[field].op, ...entry }, { append: true }) : commitOnce(root, field, entry);
  if (!r.ok) return { ok: false, error: read(root).damaged ? r.error : `${r.error}; ask the owner again (goal.js ask ${field} <value>)` };
  return { ok: true, entry: r.entry };
}

// A trigger pause is kept apart from the owner's pause: closing the andon never lifts an owner pause.
function pauseOnTrigger({ root, who, trigger, bead, now }) {
  if (!who || !TRIGGER_WRITERS.includes(who.roleId)) return { ok: false, error: 'a trigger pause is recorded by the Delivery Manager, Chief of Staff or Reality Checker', notWriter: true };
  const t = triggerState(root, trigger, { bead, atPause: true });
  if (!t.open) return { ok: false, error: t.why };
  // every open andon is kept: passing one never lifts another (Copilot)
  return commit(root, 'pause_triggers', { value: 'paused', trigger, by: who.instance, at: now || new Date().toISOString() }, { append: true });
}

// Unverified entries: a record that no longer holds, or a value written with no record. Each is
// reported once in the warnings ledger (the detail names the field and why).
function warnUnverified(root, field, why) {
  try { require('./warnings.js').record(root, { kind: 'goal-unverified', rule: 'R-42', detail: `${field} is ignored: ${why}` }); } catch (err) { /* best effort */ }
}

// The scope (or the opened areas): the adds and removes whose records still hold, in order.
function resolveScope(root, { g, verifyRecord, warn, logKey = 'scope_log', addField = 'scope_add' }) {
  // folded from the ordered history, so restoring an old projection never undoes a later change
  const log = g.history.filter((h) => h.field === logKey);
  const items = [];
  const ignored = [];
  const seen = new Set();
  const taken = {};
  for (const e of log) {
    const field = e.op === 'remove' ? 'scope_remove' : addField;
    // a yes applies once: a second entry on the same question or input is ignored
    const keys = [e.record, e.question, e.input, e.event].filter(Boolean);
    const dup = keys.some((x) => seen.has(x));
    keys.forEach((x) => seen.add(x));
    const why = dup ? `${e.record} was already applied` : e.record ? recordProblem(root, field, e.value, e.record, verifyRecord, e.judge || null, e.window_hours, null, taken) : 'no owner record';
    if (why) { ignored.push(why); if (warn) warnUnverified(root, field, why); continue; }
    for (const it of e.value || []) {
      const at = items.findIndex((x) => x.toLowerCase() === String(it).toLowerCase());
      if (e.op === 'remove') { if (at >= 0) items.splice(at, 1); } else if (at < 0) items.push(it);
    }
  }
  return { value: log.length ? items : null, from: log.length ? `${logKey === 'scope_log' ? 'scope' : 'area'} changes` : 'default', ...(ignored.length ? { ignored: ignored.join('; ') } : {}), ...(taken.gone ? { gone: true } : {}) };
}

// { value, from, ignored? } — the owner-set value only while its record holds; else the default or null.
function resolve(root, field, { g = read(root), verifyRecord, warn = true } = {}) {
  if (field === 'scope') return resolveScope(root, { g, verifyRecord, warn });
  if (field === 'areas') return resolveScope(root, { g, verifyRecord, warn, logKey: 'areas_log', addField: 'area_add' });
  if (field === 'new_work') {
    const n = newWork(root, { g, verifyRecord });
    return { value: n.off ? 'off' : 'on', from: n.by || 'default', ...(n.unchecked ? { unchecked: n.unchecked } : {}) };
  }
  if (field === 'read_issues') {
    const r = readIssues(root, { g, verifyRecord });
    return { value: r.on ? 'on' : 'off', from: r.by || 'default', ...(r.why ? { ignored: r.why } : {}) };
  }
  // the newest pause in the history stands in for one missing from the fields
  const e = g.fields[field] || (field === 'pause' ? [...g.history].reverse().find((h) => h.field === 'pause') : undefined);
  const fallback = FIELDS[field] && FIELDS[field].default !== undefined ? FIELDS[field].default : null;
  if (!e || e.value === undefined) return { value: fallback, from: 'default' };
  // only the latest change to a field counts: an older entry put back by hand never re-applies
  const latest = [...g.history].reverse().find((h) => h.field === field);
  let why = e.record ? null : 'no owner record';
  if (!why && (!latest || latest.record !== e.record || latest.at !== e.at)) why = `${e.record} is not the latest change to ${field}`;
  const genuine = !why;
  const taken = {};
  if (!why) why = changeProblem(root, g, field, latest, verifyRecord, taken);
  if (!why) return { value: e.value, from: e.record, ...taken };
  if (warn) warnUnverified(root, field, why);
  // A latest change whose confirmation this session cannot accept leaves the field where the newest
  // verified change put it, never at the default: a pause the owner set is not lifted by an unresolved
  // change. The value comes from the history, the record of changes, never from g.fields, so a hand-put
  // entry (not genuine above) still falls to the default. A revoked record fails recordProblem like any
  // other, so revocation steps back to the verified value before it, or to the default.
  // A pause in the history is not lifted by a hand-put entry either. A resume whose evidence is only missing or damaged
  // keeps the team at work, unless a stop before it verifies now.
  let held = genuine ? heldEntry(root, g, field, g.history.lastIndexOf(latest), verifyRecord) : null;
  if (!genuine && field === 'pause') { held = heldEntry(root, g, field, g.history.length, verifyRecord); if (held && !STOPPED.includes(held.value)) held = null; }
  if (held) return { value: held.value, from: held.record, held: true, ignored: why, input: e.input || e.record };
  if (genuine && evidenceLost(root, field, latest, verifyRecord)) return { value: e.value, from: e.record, unchecked: why };
  return { value: fallback, from: 'default', ignored: why };
}

// Whether entry h is a resume whose record is missing or damaged, not one that is there and does not count, and not one
// that a whole chain of records does not hold, or that names a role whose records this store never had.
const MISSING = ['not_found', 'cited_entry_missing', 'refresh_failed', 'manifest_unavailable', 'unknown_instance', 'chain_invalid', 'truncated', 'history_rewritten'];
// Whether the store was begun again after entry h was written: the first record it holds of that role is newer than the
// entry, so what it holds under the entry's id now is another record. A record on the same words of the owner's as the
// entry (said) is still its own, whatever the clocks of two hosts say.
function begunAgain(root, h, verifyRecord) {
  const id = require('./operator-records.js').parseRecordId(h.record);
  if (!id) return false;
  const store = h.owner_stop || h.owner_resume ? h.store : root;
  let first;
  try { first = JSON.parse(fs.readFileSync(path.join(require('./operator-log.js').opDir(store), 'records', `${id.instance}.ndjson`), 'utf8').split('\n')[0]); } catch (err) { return false; }
  if (!first || !(Date.parse(first.ts) > Date.parse(h.at))) return false;
  return !h.said || bindingOf(store, h.record, verifyRecord).said !== h.said;
}
function evidenceLost(root, field, h, verifyRecord) {
  if (field !== 'pause' || h.value !== 'off' || !h.record) return false;
  // one written for another product is not this project's resume, whatever became of its record
  if (h.owner_resume && (!h.store || !h.product || real(h.product) !== real(root))) return false;
  if (begunAgain(root, h, verifyRecord)) return true;
  const OR = require('./operator-records.js');
  const store = h.owner_resume ? h.store : root;
  let v;
  try { v = (verifyRecord || OR.verifyRecord)(store, h.record); } catch (err) { return true; }
  if (!v) return true;
  if (v.ok || !MISSING.includes(v.code)) return false;
  if (v.code !== 'not_found') return true;
  const id = OR.parseRecordId(h.record);
  if (!id) return false;
  const heads = require('./operator-log.js').readHeads(store);
  if (Object.keys(heads).length && !heads[`records/${id.instance}`]) return false;
  try { return !OR.verifyRecordsFile(store, id.instance, { setHead: false }).ok; } catch (err) { return true; }
}

// The newest history entry for `field` before position `at` that still verifies, or null. A yes applies
// once: an entry sharing its record, question or input with an earlier history entry is skipped. Before a resume whose
// evidence is lost, only a stop that verifies now counts, not one that cannot be checked.
function heldEntry(root, g, field, at, verifyRecord) {
  const keysOf = (h) => usedKeys(root, h);
  let proven = Boolean(g.history[at]) && evidenceLost(root, field, g.history[at], verifyRecord);
  for (let i = at - 1; i >= 0; i--) {
    const h = g.history[i];
    if (h.field !== field || !h.record || h.value === undefined) continue;
    const keys = keysOf(h);
    if (g.history.slice(0, i).some((o) => keysOf(o).some((k) => keys.includes(k)))) continue;
    const taken = {};
    if (!changeProblem(root, g, field, h, verifyRecord, taken) && !(proven && taken.unchecked)) return h;
    proven = proven || evidenceLost(root, field, h, verifyRecord);
  }
  return null;
}
const value = (root, field, opts = {}) => resolve(root, field, opts).value;

// Whether the owner switched new work off: { off, by, since, unchecked? }. Read from the history, newest first, and doubt
// keeps it off: an off counts whatever became of its record, an on only while its record holds. A sheet that cannot be
// read is off.
function newWork(root, { g = read(root), verifyRecord } = {}) {
  if (g.damaged) return { off: true, by: `the goal sheet cannot be read: ${g.damaged}; ${REPAIR}`, damaged: g.damaged };
  const changes = g.history.filter((h) => h.field === 'new_work');
  const written = g.fields.new_work;
  if (written && written.value === 'off' && !changes.some((h) => h.record === written.record && h.at === written.at)) return { off: true, by: written.record || 'no owner record', since: written.at, said: written.said, unchecked: 'it is not in the history of changes' };
  for (let i = changes.length - 1; i >= 0; i--) {
    const h = changes[i];
    if (h.value !== 'on' && h.value !== 'off') continue;
    const why = changeProblem(root, g, 'new_work', h, verifyRecord, {});
    if (h.value === 'off') return { off: true, by: h.record || 'no owner record', since: h.at, said: h.said, ...(why ? { unchecked: why } : {}) };
    if (!why) return { off: false, by: h.record, since: h.at };
  }
  return { off: false };
}
// Whether the owner switched the reading of issues on: { on, by?, why? }, by being the record of an on. Only the latest change counts, and only while
// its record holds: an off, a record that does not verify, a sheet that cannot be read or one edited by hand all read
// nothing. why says so where the sheet asks for reading that does not happen.
function readIssues(root, { g = read(root), verifyRecord } = {}) {
  if (g.damaged) return { on: false, why: `the goal sheet cannot be read: ${g.damaged}; ${REPAIR}` };
  const h = [...g.history].reverse().find((x) => x.field === 'read_issues');
  const written = g.fields.read_issues;
  const asks = h || written;
  if (!asks || asks.value !== 'on') return { on: false };
  if (!h || !written || written.value !== 'on' || written.record !== h.record || written.at !== h.at) return { on: false, why: `${asks.record || 'an entry'} is not the latest change to read_issues` };
  const why = changeProblem(root, g, 'read_issues', h, verifyRecord, {});
  return why ? { on: false, why } : { on: true, by: h.record };
}
// the one wording of the switch, for goal.js show, a refusal and the plan
const newWorkOffLine = (n) => (n.damaged ? `new work is off: ${n.by}` : `the owner switched new work off${n.since ? ` on ${n.since}` : ''} (${n.by})`);

// ---- the owner's stop order ----
// Stopping is the safe direction, so the owner's recorded words (a human input the role reads as an order to stop or
// pause, lib/owner-words.js stopRecordFor) set the pause without a click; resuming is not an order and still needs
// goal.js's Yes/No box. The entry names the store that holds the record (a product's own store need not hold it),
// and is read again from that record each time, so a record that stops verifying lifts nothing it did not set.
const STOP_WRITERS = ['chief-of-staff', 'host-manager'];
function stopProblem(e, verifyRecord) {
  if (!e.record || !e.store) return 'no record or store';
  if (!['paused', 'stopped'].includes(e.value)) return `${e.record} is an owner stop order, which only pauses or stops`;
  const r = require('./owner-words.js').stopRecordFor(e.record, e.store, { verifyRecord });
  return r.ok ? null : r.why;
}
// a resume made by the Chief of Staff that serves this project: read again from the store that holds the owner's Yes
function resumeProblem(root, field, e, verifyRecord, taken = null) {
  if (!e.record || !e.store || !e.product) return 'no record, store or product';
  if (!isServed(field, e.value)) return `${e.record} is the owner's Yes to ${field === 'pause' ? 'a resume, which only lifts a pause' : field === 'new_work' ? 'the new work switch, on or off' : field === 'read_issues' ? 'the reading of issues, on or off' : 'skipping a look back, and nothing else'}`;
  if (real(e.product) !== real(root)) return `${e.record} is for ${e.product}, not this project`;
  return recordProblem(e.store, field, e.value, e.record, verifyRecord, null, e.window_hours, e.product, taken);
}
// A stop of the owner's is not lost because its evidence is missing or cannot be checked: a pause in the sheet holds
// unless its own record speaks against it. That is a record that is there and was revoked or superseded, is no order
// of the owner's, or decides something else (a No, another value, another question). Words that ask for a stop also
// make one (stopOnOwnerWords); lifting one needs the proof, and so does every other field (set, resumeServed).
// -> why it cannot be checked now, or null when it can be: it counts (no why), or its record speaks against it
const AGAINST = ['revoked', 'superseded', 'test_input', 'not_human', 'not_operator_word', 'quote_mismatch', 'quote_is_question'];
function unchecked(root, e, why, verifyRecord) {
  if (!STOPPED.includes(e.value) || !e.record) return null;
  if (begunAgain(root, e, verifyRecord)) return `the records were begun again after ${e.record}`;
  if (!why) return null;
  let v;
  try { v = (verifyRecord || require('./operator-records.js').verifyRecord)(e.owner_stop ? e.store : root, e.record); } catch (err) { return firstLine(err) || why; }
  if (!v) return why;
  if (!v.ok) return AGAINST.includes(v.code) ? null : why;
  return /^confirmation \S+ unresolved: /.test(why) ? why : null;
}
// why an entry of the sheet does not count, or null. taken (recordProblem): what a reader may be told about one that does
const entryProblem = (root, field, e, verifyRecord, taken = {}) => {
  const why = recordOf(root, field, e, verifyRecord, taken);
  const doubt = field === 'pause' ? unchecked(root, e, why, verifyRecord) : null;
  if (doubt) taken.unchecked = doubt;
  return doubt ? null : why;
};
const recordOf = (root, field, e, verifyRecord, taken) => (e.owner_stop && field === 'pause' ? stopProblem(e, verifyRecord) : e.owner_resume && isServed(field, e.value) ? resumeProblem(root, field, e, verifyRecord, taken) : recordProblem(root, field, e.value, e.record, verifyRecord, e.judge || null, e.window_hours, null, taken));
// the same for an entry h of the history of g: a resume does not count against a newer stop either
function changeProblem(root, g, field, h, verifyRecord, taken) {
  const why = entryProblem(root, field, h, verifyRecord, taken);
  const newer = !why && field === 'pause' && h.value === 'off' ? newerStopThan(root, g, h, verifyRecord) : null;
  return newer ? `the owner stopped the team in ${newer.record} after the Yes in ${h.record}, and the newer word holds` : why;
}

// { ok, entry, already?, words } or { ok: false, error }. store: the project whose operator records hold `record`.
function stopOnOwnerWords({ root, who, record, store, verifyRecord, now, includeSelf = false }) {
  if (!who || !STOP_WRITERS.includes(who.roleId)) return { ok: false, error: 'an owner stop order is carried out by the Chief of Staff or the host manager', notWriter: true };
  const w = require('./owner-words.js').stopRecordFor(record, store, { verifyRecord });
  if (!w.ok) return { ok: false, error: w.why };
  const prior = read(root).history.find((h) => h.field === 'pause' && h.owner_stop && h.record === record && h.store === w.store && !begunAgain(root, h));
  if (prior) {
    const cur = resolve(root, 'pause', { verifyRecord, warn: false });
    return cur.from === record && ['paused', 'stopped'].includes(cur.value) ? { ok: true, already: true, entry: prior, words: w } : { ok: false, error: `${record} already stopped this product, and the pause was lifted since; the owner's new words need a new record` };
  }
  // a new order must rest on words said lately; one already taken is read again without that (it holds until the Yes)
  const f = require('./owner-words.js').stopRecordFor(record, store, { verifyRecord, fresh: { now } });
  if (!f.ok) return { ok: false, error: f.why };
  const entry = { value: w.value, record, ...bindingOf(w.store, record, verifyRecord), owner_stop: true, ...(includeSelf ? { include_self: true } : {}), store: w.store, by: who.instance, at: now || new Date().toISOString() };
  const r = commitOnce(root, 'pause', entry);
  return r.ok ? { ok: true, entry: r.entry, words: w } : { ok: false, error: r.error };
}

// The owner's resume (or skipped look back, SERVED) of a product another project serves: his Yes to the question goal.js worded for that product,
// recorded by the serving Chief of Staff in its own store. The caller has checked that store's project serves root
// (lib/owner-stop.js servedBy). Only root's goal sheet is written. -> { ok, entry } or { ok: false, error }
function resumeServed({ root, who, record, store, verifyRecord, now, field = 'pause', value: to = SERVED[field][0] }) {
  if (!who || !writersOf(field).includes(who.roleId)) return { ok: false, error: 'it is recorded by the Chief of Staff', notWriter: true };
  const product = path.resolve(root);
  const hours = answerWindowHours(root, verifyRecord);
  const entry = { value: to, record, ...bindingOf(store, record, verifyRecord), window_hours: hours, owner_resume: true, store: path.resolve(store), product, by: who.instance, at: now || new Date().toISOString() };
  const why = resumeProblem(root, field, entry, verifyRecord);
  if (why) return { ok: false, error: why };
  return commitOnce(root, field, entry);
}

// { paused, by, stops } — an owner pause while its record holds. An open andon stops only its area (R-22),
// never the whole team: it is listed in stops ({ trigger, area }) and does not pause.
// beadOf(id) gives the bead (from bd) so the andon is read against its recorded evidence head.
function activePause(root, { verifyRecord, g = read(root), warn = true, beadOf, maxLookups = Infinity } = {}) {
  if (g.damaged) return { paused: true, by: `the goal sheet cannot be read: ${g.damaged}; ${REPAIR}`, damaged: g.damaged };
  const owner = resolve(root, 'pause', { g, verifyRecord, warn });
  if (['paused', 'stopped'].includes(owner.value)) return { paused: true, by: owner.from, ...(owner.held ? { held: owner.ignored } : {}) };
  const triggers = [...(Array.isArray(g.fields.pause_triggers) ? g.fields.pause_triggers : []), ...(g.fields.pause_trigger ? [g.fields.pause_trigger] : [])].filter((t) => t && t.trigger);
  // each distinct trigger once, each bead looked up once, and at most maxLookups bd calls, so the Stop
  // hook's time budget holds (Copilot round 3); past the cap the chain alone is read
  const beads = new Map();
  const stops = [];
  for (const trigger of [...new Set(triggers.map((t) => t.trigger))]) {
    const id = beadOfTrigger(trigger);
    if (beadOf && id && !beads.has(id) && beads.size < maxLookups) { let b = null; try { b = beadOf(id); } catch (err) { b = null; } beads.set(id, b); }
    const bead = beads.get(id) || null;
    if (triggerState(root, trigger, { bead }).open) stops.push({ trigger, area: bead ? require('./gates.js').areaOf(bead) : null });
  }
  const closed = triggers.filter((t) => !stops.some((s) => s.trigger === t.trigger));
  return { paused: false, stops, ...(owner.ignored ? { lapsed: owner.ignored } : {}), ...(closed.length ? { lapsed: `${[...new Set(closed.map((t) => t.trigger))].join(', ')} closed` } : {}) };
}

// Whether the owner's pause holds a merge: the reason, or null. The one reading for both places that refuse a merge
// (hooks/scripts/role-gate.js, scripts/merge-gate.js check). As activePause reads it, and stricter in one thing: a pause
// written last whose own record speaks against it holds merges until the owner's next word. An entry with no record at all was never the owner's and pauses nothing.
function mergePause(root, { verifyRecord } = {}) {
  const g = read(root);
  if (g.damaged) return `the owner's pause cannot be read (${g.damaged})`;
  const p = activePause(root, { g, verifyRecord, warn: false, maxLookups: 0 });
  if (p.paused) return `the owner's pause is in force (${p.by})`;
  const e = g.fields.pause;
  if (e && e.record && ['paused', 'stopped'].includes(e.value)) return `a pause of the owner's is written and cannot be verified (${firstLine(resolve(root, 'pause', { g, verifyRecord, warn: false }).ignored || e.record)})`;
  return null;
}

// a confirmation its adapter refused or could not check names itself; any other failed change is shown
// as unresolved under its input, the form story -01 fixed
const HELD_RE = /^confirmation \S+ (unresolved|refused): /;
const SHOWN = [...Object.keys(FIELDS).filter((f) => !FIELDS[f].op), 'scope', 'areas'];
function showLines(root, opts = {}) {
  const g = read(root);
  const lines = g.damaged ? [`the goal sheet cannot be read: ${g.damaged}; ${REPAIR}`] : [];
  for (const field of SHOWN) {
    if (field === 'new_work') {
      const n = newWork(root, { ...opts, g });
      lines.push(`new_work: ${n.off ? `off: ${newWorkOffLine(n)}${n.unchecked ? `; it holds, its record cannot be checked now: ${n.unchecked}` : ''}; what is under way is finished` : n.by ? `on (${n.by}, ${n.since})` : 'on (default)'}`);
      continue;
    }
    const r = resolve(root, field, { ...opts, g });
    const e = field === 'scope' || field === 'areas' ? null : g.fields[field];
    let s;
    if (r.held) s = `held: ${shown(r.value)} (${HELD_RE.test(r.ignored) ? r.ignored : `confirmation ${r.input} unresolved: ${r.ignored}`})`;
    else if (r.ignored) s = `${r.value === null ? 'not set' : `${shown(r.value)}${field === 'scope' || field === 'areas' ? '' : ' (default)'}`}; the written value is ignored: ${r.ignored}`;
    else if (e) s = `${shown(r.value)} (${r.from}, ${e.at})`;
    else if (r.value === null) s = field.startsWith('budget.') ? 'not set by the owner (budget checks only warn)' : 'not set';
    else s = `${shown(r.value)} (${r.from === 'default' ? 'default' : r.from})`;
    // the change was checked against the owner's session when it was made
    if (r.gone) s += ' (checked when it was set; its transcript has since been removed)';
    if (r.unchecked) s += ` (it holds; its record cannot be checked now: ${r.unchecked})`;
    lines.push(`${field}: ${s}`);
  }
  const p = activePause(root, { ...opts, g, warn: false });
  const stopped = (p.stops || []).map((s) => `${s.area ? `area ${s.area}` : 'an area'} stopped (${s.trigger})`);
  lines.push(`work: ${p.paused ? `paused (${p.by})` : 'not paused'}${stopped.length ? `; ${stopped.join('; ')}` : ''}`);
  return lines;
}

// whether a history entry that sets the pause to off verifies, as it must to lift anything
const offHolds = (root, h) => { try { const g = read(root); return Boolean(h.record) && h.value === 'off' && !changeProblem(root, g, 'pause', g.history.find((x) => x.field === 'pause' && x.record === h.record && x.at === h.at) || h); } catch (err) { return false; } };
// whether the stop h of the history still stands, whatever came after it: as heldEntry reads it
const stopStands = (root, h) => {
  const taken = {};
  if (entryProblem(root, 'pause', h, undefined, taken)) return false;
  const { history } = read(root);
  const at = history.findIndex((x) => x.field === 'pause' && x.record === h.record && x.at === h.at);
  return !(taken.unchecked && history.slice(at + 1).some((x) => x.field === 'pause' && evidenceLost(root, 'pause', x)));
};
module.exports = { projectName, readIssues, newWork, newWorkOffLine, isServed, freeTextOn, offHolds, stopStands, stopEntryProblem: (e, verifyRecord) => entryProblem(null, 'pause', e, verifyRecord), stopOnOwnerWords, resumeServed, STOP_WRITERS, commitOnce, bindingOf, questionText, SERVED, affirmative, FIELDS, GOAL_REL, read, set, pauseOnTrigger, value, resolve, activePause, mergePause, covers, isField, quoteProblem, showLines, triggerState, recordedGoal, recordQuote, writersOf, TRIGGER_WRITERS, JUDGE_MIN };
