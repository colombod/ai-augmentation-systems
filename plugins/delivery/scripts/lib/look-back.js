// scripts/lib/look-back.js — a sprint is looked back at before the next one is declared.
// `ready.js --sprint`, run by the Delivery Manager, writes the time of declaration on each item (declared_at): items with
// one time are one sprint. While LIMIT finished items of declared sprints wait, a new list and the first
// `ready.js --record` of a new item are refused; a claim never is, it is only told. The way on is a look back
// (`review.js look-back`, done by a new subagent, whose own transcript shows what it was given and when it began) or the
// owner's Yes to skip it. The owner's messages are read from this machine's transcripts each time and written nowhere.
const fs = require('fs');
const path = require('path');
const G = require('./gates.js');
const R = require('./reviews.js');

const CHAIN = 'look-back';
const LIMIT = 4;
const PAGE = 20000; // characters of the owner's messages printed at once
const time = (x) => Date.parse(x) || 0;
const meta = (b) => b.metadata || {};
const stamp = (b) => meta(b).declared_at || '';
const ids = (items, by = ', ') => items.map((b) => b.id).join(by);
// closed, cut, or set aside after it began; what was dropped before anyone began it taught nothing
const ended = (b) => (['closed', 'deferred'].includes(b.status) || G.stateOf(b) === 'cut') && Boolean(b.started_at || b.assignee || meta(b).merged_at);

// { waiting: finished items nobody looked back at, last: the newest sprint's items, running: whether it still has work,
// since: the last look back or skip, unread: why the records cannot be read, and then nothing is held }
function due(root, beads, { verifyRecord } = {}) {
  const { rows, problem } = R.read(root, CHAIN);
  const Goal = require('./goal.js');
  const entry = Goal.read(root).fields.look_back;
  const skip = entry && Goal.value(root, 'look_back', { verifyRecord, warn: false }) === 'skip' ? time(entry.at) : 0;
  const left = problem ? [] : beads.filter((b) => stamp(b) && time(stamp(b)) >= skip && !rows.some((r) => r.items.includes(b.id) && time(r.at) >= time(stamp(b))));
  const newest = left.map(stamp).sort().pop();
  const last = left.filter((b) => stamp(b) === newest);
  return { waiting: left.filter(ended), last, running: last.some((b) => !ended(b)), since: Math.max(skip, ...rows.map((r) => time(r.at))), unread: problem };
}
// never held: urgent work, the repair of a red main or a stopped area, a linked fix, and what has no story file
const free = (b, fixOf) => b.priority === 0 || Boolean(meta(b).a3) || !meta(b).story_file || fixOf(b).ok;
// What one new item waits for, or []: nothing for an item of a declared sprint, nor for the sake of a sprint still running
function late(d, bead, fixOf) {
  const w = stamp(bead) || bead.type === 'bug' || free(bead, fixOf) ? [] : d.waiting.filter((b) => !d.running || !d.last.includes(b));
  return w.length >= LIMIT ? w : [];
}
// A list: { held: what it waits for }, or { at: the time to write }. One that shares an item with the last sprint, and
// urgent work while that sprint runs, add to it
function declare(d, items, fixOf, now) {
  const urgent = items.every((b) => free(b, fixOf));
  if (items.some((b) => d.last.some((x) => x.id === b.id)) || (urgent && d.running)) return { at: stamp(d.last[0]) };
  return !urgent && d.waiting.length >= LIMIT ? { held: d.waiting } : { at: now };
}
const holdText = (items, root) => `${items.length} finished items of declared sprints have not been looked back at: ${ids(items)}.\nRun ${R.cmd('review.js', 'look-back', root)} and give what it prints to a new subagent.\nOr the owner skips it: ask the Chief of Staff to run ${R.cmd('goal.js', 'ask look_back skip', root)}, which prints the question for them.`;

// ---- who looks back ----
const step = (name, items, root, more = '') => R.cmd('review.js', `look-back ${name} ${ids(items, ' ')}${more}`, root);
const brief = (items, root) => `Look back at a finished sprint that you did not write, build, check or manage.\nRun this first and do what it prints: ${step('facts', items, root)}`;
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// The newest subagent of this session given exactly this text: { id, at, asked: it ran the facts itself }, or null
function critic(text) {
  const own = require('./transcript.js').ownTranscript();
  const dir = own && path.join(own.slice(0, -'.jsonl'.length), 'subagents');
  const found = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (err) { return null; }
  for (const f of names) {
    try {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
      const first = JSON.parse(lines[0]);
      const said = first.message.content;
      if (flat(typeof said === 'string' ? said : said.map((c) => c.text || '').join('\n')) === flat(text)) found.push({ id: first.agentId, at: first.timestamp, asked: lines.some((l) => l.includes('"tool_use"') && l.includes('look-back facts')) });
    } catch (err) { /* another one's, or not written yet */ }
  }
  return found.sort((a, b) => time(b.at) - time(a.at))[0] || null;
}
// Without subagents, a role that did none of it. The tracker loses authors, so the roles that do the work are left out whole
const didIt = (who, items) => ['product-manager', 'delivery-lead', 'builder', 'reality-checker'].includes(who.roleId) || items.some((b) => R.isAuthor(G.authorsOf(b).actors, who.instance));

// ---- what they read ----
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} (${s.length - n} more characters)` : s);
// The owner's own messages after `since`: the role sessions, and the plain sessions inside the project's folder
function ownerWords(root, since) {
  const T = require('./transcript.js');
  const out = { said: [], sessions: 0, unread: 0 };
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude'), 'projects');
  const roles = new Set(require('./usage.js').transcriptFiles(root).map((f) => path.dirname(f)).filter((d) => path.basename(d) !== 'subagents'));
  const files = (dir) => { try { return fs.readdirSync(dir).map((f) => path.join(dir, f)); } catch (err) { return []; } };
  const seen = new Set();
  for (const dir of new Set([...roles, ...files(projects).filter((d) => path.basename(d).startsWith(root.replace(/[^A-Za-z0-9]/g, '-')))])) {
    for (const f of files(dir).filter((x) => x.endsWith('.jsonl'))) {
      try {
        if (fs.statSync(f).mtimeMs < since) continue;
        // the folder's name is a path with its signs lost, so the session's own directory decides
        const cwd = roles.has(dir) ? root : JSON.parse(`"${/"cwd":"((?:[^"\\]|\\.)*)"/.exec(fs.readFileSync(f, 'utf8'))[1]}"`);
        if (cwd !== root && !cwd.startsWith(root + path.sep)) continue;
        const read = T.readHumanInputs(f);
        if (T.formatStatus(read) !== 'ok') throw new Error('unknown format');
        out.sessions++;
        for (const i of read.inputs.filter((x) => x.source === 'human' && time(x.timestamp) > Math.max(since, time(T.startedAt(f))))) {
          if (!seen.has(i.timestamp + i.text)) out.said.push({ at: i.timestamp, to: roles.has(dir) ? path.basename(dir).split('-team-').pop() : 'a plain session', text: flat(i.text) });
          seen.add(i.timestamp + i.text);
        }
      } catch (err) { out.unread++; }
    }
  }
  out.said.sort((a, b) => time(a.at) - time(b.at));
  return out;
}
// { lines, ids }: the times, reviews, checks and warnings on record for these items
function records(root, items) {
  const printed = new Set(items.map((b) => b.id));
  const lines = [];
  const prs = R.listPrs(root).map((pr) => ({ pr, ...R.read(root, pr) }));
  const warned = require('./warnings.js').list(root);
  const say = (id, text) => { printed.add(id); lines.push(`  ${id}: ${clip(flat(text), 200)}`); };
  for (const b of items) {
    const m = meta(b);
    const times = Object.entries({ declared: stamp(b), ready: m.ready_at, started: b.started_at, merged: m.merged_at, deployed: m.deployed_at, [b.status]: b.closed_at }).filter(([, t]) => t).map(([k, t]) => `${k} ${t.slice(0, 16)}`);
    lines.push(`- ${b.id} "${b.title}" (${b.type}, by ${G.authorsOf(b).actors.map(R.norm).join(', ') || 'nobody on record'}): ${times.join(', ')}${m.merged_pr ? `; PR ${m.merged_pr}` : ''}`);
    for (const p of prs.filter((x) => String(m.merged_pr) === x.pr || x.rows.some((q) => (q.beads || []).includes(b.id)))) for (const r of p.rows) if (r.type === 'review' || r.type === 'sent-back') say(r.id, r.type === 'review' ? `${r.result} by ${r.reviewer}: ${r.summary}` : `sent back for ${r.reason}: ${r.note || 'no note'}`);
    for (const r of G.readEvidenceChecked(root, b.id).rows) if (r.type === 'row') say(r.id, `criterion ${r.criterion} ${r.result}, by ${r.by}`);
    for (const w of warned) if (w.bead === b.id) say(w.id, `${w.kind}: ${w.detail}`);
  }
  const broken = prs.filter((p) => p.problem).map((p) => p.pr);
  if (broken.length) lines.push(`Not read, their review records are damaged: PR ${broken.join(', ')}.`);
  return { lines, ids: printed };
}
// the habits, from the one place they are written
function habits() {
  const file = path.join(__dirname, '..', '..', 'skills', 'sprint-review', 'SKILL.md');
  try { return /^## Look back\n([\s\S]*?)(?=^## )/m.exec(fs.readFileSync(file, 'utf8'))[1].trim(); } catch (err) { return `Not read: ${file}`; }
}

// ---- what they hand in ----
const TEXTS = ['cause', 'change', 'role', 'area', 'sign'];
const FORM = '{"read": ["<each id you read>"], "owner": [{"teaches": "<one sentence, in your words>", "became": "<item or decision id, or not done: why>"}], "lessons": [{"evidence": ["<ids>"], "cause": "", "change": "", "role": "<who it is for>", "area": "", "sign": "<what will happen less or more if it helps>", "item": "<the open item that carries the change>"}]}';
// the owner's words are not stored: six of them in a row, or a whole message of four or five
function quotes(text, said) {
  const words = (t) => String(t).toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  const t = ` ${words(text).join(' ')} `;
  return said.some((s) => { const w = words(s.text); return w.length > 3 && w.some((_, i) => (i === 0 || i + 6 <= w.length) && t.includes(` ${w.slice(i, i + 6).join(' ')} `)); });
}
// Everything wrong with it at once
function problems(x, { printed, itemOf, decided, items, said }) {
  if (!x || ![x.read, x.owner, x.lessons].every(Array.isArray)) return ['it needs the lists "read", "owner" and "lessons"'];
  const says = (t) => typeof t === 'string' && require('./compounding.js').says(t);
  const out = [];
  const real = (list, what) => { const bad = list.filter((i) => !printed.has(i)); if (bad.length) out.push(`${what} names what the facts did not print: ${bad.join(', ')}`); };
  real(x.read, 'read');
  const unread = items.filter((b) => !x.read.includes(b.id));
  if (unread.length) out.push(`read lacks ${ids(unread)}: look at every item`);
  if (x.lessons.length > 3) out.push(`${x.lessons.length} lessons: keep the three that matter most`);
  x.owner.map((o) => o || {}).forEach(({ teaches, became }, n) => {
    if (!says(teaches)) out.push(`owner ${n + 1}: "teaches" says in one sentence what it teaches`);
    const not = /^not done:(.*)$/is.exec(became || '');
    if (!(not ? says(not[1]) : became && (/^dec-/.test(became) ? decided(became) : itemOf(became)))) out.push(`owner ${n + 1}: "became" is an item or decision that exists, or 'not done: <why>'`);
  });
  x.lessons.map((l) => l || {}).forEach((l, n) => {
    const empty = TEXTS.filter((f) => !says(l[f]));
    if (empty.length) out.push(`lesson ${n + 1} lacks ${empty.join(', ')}`);
    if (Array.isArray(l.evidence) && l.evidence.length) real(l.evidence, `the evidence of lesson ${n + 1}`); else out.push(`lesson ${n + 1} names no evidence`);
    const b = l.item && itemOf(l.item);
    if (!b || ['closed', 'deferred'].includes(b.status)) out.push(`lesson ${n + 1}: "item" is the open item that carries the change (bd create makes one)`);
  });
  if ([...x.owner, ...x.lessons].some((o) => o && [...TEXTS, 'teaches', 'became'].some((f) => o[f] && quotes(o[f], said)))) out.push('it repeats the owner\'s own words: say what they teach in yours');
  return out;
}

// review.js look-back [facts|record <items>]; a: its parsed arguments
function main(a, who, { bd, now = new Date().toISOString(), verifyRecord, publish = R.publish, waitMs = 5000 } = {}) {
  const refuse = (why, fix) => ({ code: 1, out: `review.js: ${why}.\n${fix}` });
  const { root } = who;
  if (!who.roleId) return refuse('a look back runs in a role session of the team, and none is active here', 'Run it from one');
  const store = require('./bd.js').timedBd(bd || require('./bd.js').makeBd({ cwd: root }), Date.now() + 30000);
  store.preload();
  const itemOf = (id) => { try { return store.show(id); } catch (err) { return null; } };
  const d = due(root, store.list({ all: true }), { verifyRecord });
  if (d.unread) return refuse(`earlier look backs cannot be read: ${d.unread}`, `Nothing is held meanwhile. Restore them from git: \`git log -p -- ${R.REL}/${CHAIN}/\``);
  const [, what, ...named] = a._;
  if (!d.waiting.length) return { code: 0, out: 'No finished item of a declared sprint waits for a look back.' };
  if (!what) return { code: 0, out: `Give a new subagent this text, unchanged and with nothing added:\n\n${brief(d.waiting, root)}\n\nIf this session has no subagents, ask a role that did not write, build, check or manage the work, such as the Chief of Staff, to run ${step('facts', d.waiting, root, ' --alone')}. The record then says that it was not independent.` };
  if (!['facts', 'record'].includes(what) || !named.length || (what === 'record' && !a.findings)) return { code: 2, out: 'usage: review.js look-back | look-back facts <item>... [--alone] | look-back record <item>... --findings <file, or - for stdin> [--alone]' };
  const found = new Set(named.map((id) => (itemOf(id) || {}).id));
  const items = d.waiting.filter((b) => found.has(b.id));
  if (items.length !== (what === 'facts' ? d.waiting.length : found.size)) return refuse(`${named.join(', ')}: not the items that wait now (${ids(d.waiting)})`, `Tell whoever started you to run ${R.cmd('review.js', 'look-back', root)} again`);
  const text = brief(items, root);
  const alone = a.alone ? ' --alone' : '';
  if (alone && didIt(who, items)) return refuse(`${who.instance} may have written, built, checked or managed this work`, `Ask a role that did not, such as the Chief of Staff, to run ${step('facts', items, root, alone)}`);
  let by = alone ? { id: who.instance, at: now, asked: true } : critic(text);
  // Claude Code writes a call into the transcript a moment after it starts
  for (const end = Date.now() + waitMs; by && !by.asked && Date.now() < end; by = critic(text)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  if (!by || time(by.at) + 10 * 60e3 < Math.max(...items.map((b) => time(b.closed_at)))) return refuse(by ? 'the subagent began before the last item was finished' : 'no subagent of this session was given exactly this text', `Start a new one with it and nothing else:\n\n${text}`);
  if (!by.asked) return refuse('the owner\'s messages are printed to the subagent only, and it has not run this yet', 'If you are the subagent, run it once more');
  const rec = records(root, items);
  const since = d.since || Math.min(...items.map((b) => time(stamp(b)))) - 24 * 3600e3;
  const own = ownerWords(root, since);
  if (what === 'facts') {
    const each = Math.max(80, Math.floor(PAGE / (own.said.length || 1)));
    return { code: 0, out: ['1. THE OWNER FIRST',
      `${own.said.length} message(s) since ${new Date(since).toISOString().slice(0, 16)}, from ${own.sessions} session(s) on this machine. They are for you alone: do not copy, quote or send them.`,
      ...own.said.map((s) => `- ${s.at.slice(0, 16)} to ${s.to}: ${clip(s.text, each)}`),
      `Not read: sessions on other machines${own.unread ? `, and ${own.unread} here that could not be read` : ''}.`,
      '', '2. WHAT IS ON RECORD (bd show <item> and the pull request hold more)', ...rec.lines, '', '3. HOW TO LOOK', habits(), '', '4. HAND IT IN',
      `Give this JSON on stdin (--findings - and a heredoc) or in a file: ${step('record', items, root, ` --findings <file>${alone}`)}`, FORM, 'No lesson is a valid result: leave "lessons" empty.'].join('\n') };
  }
  let given;
  try { given = JSON.parse(fs.readFileSync(a.findings === '-' ? 0 : a.findings, 'utf8')); } catch (err) { return refuse(`the findings are not JSON that can be read (${err.message.split('\n')[0]})`, FORM); }
  const decided = (id) => { try { return (verifyRecord || require('./operator-records.js').verifyRecord)(root, id).ok; } catch (err) { return false; } };
  const wrong = problems(given, { printed: rec.ids, itemOf, decided, items, said: own.said });
  if (wrong.length) return refuse(`not recorded:\n- ${wrong.join('\n- ')}`, 'Correct these and run the same command again');
  const row = R.append(root, CHAIN, { type: CHAIN, items: items.map((b) => b.id), independent: !alone, reviewer: by.id, read: given.read, owner_messages: own.said.length, owner: given.owner.map(({ teaches, became }) => ({ teaches, became })),
    lessons: given.lessons.map((l) => ({ evidence: l.evidence, ...Object.fromEntries(TEXTS.map((f) => [f, l[f]])), item: itemOf(l.item).id, state: 'open' })), by: who.roleId, actor: who.actor || who.instance, at: now }, who.instance);
  const unpublished = publish(root, CHAIN, who.instance, 'recorded');
  return { code: 0, row, out: `${row.id}: recorded${alone ? ', not independent' : ''}, ${row.lessons.length} lesson(s). These items hold the next sprint no longer.${unpublished ? `\n${unpublished}` : ''}` };
}

module.exports = { due, late, declare, stamp, holdText, main };
