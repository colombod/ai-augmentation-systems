// scripts/lib/look-back.js — a sprint is looked back at before the next one is declared.
// `ready.js --sprint`, run by the Delivery Manager, writes the time of declaration on each item (declared_at): items with
// one time are one sprint. While LIMIT finished items of declared sprints wait, a new list and the first
// `ready.js --record` of a new item are refused; a claim never is, it is only told. The way on is a look back
// (`review.js look-back`, done by a new subagent, whose own transcript shows what it was given and when it began) or the
// owner's Yes to skip it. The owner's messages are read from this machine's transcripts each time and
// written by this plugin to no project, tracker, record or log (Claude Code's own transcript of the reader holds them).
const fs = require('fs');
const path = require('path');
const G = require('./gates.js');
const R = require('./reviews.js');
const L = require('./lessons.js');

const CHAIN = 'look-back';
const LIMIT = 4;
const LONG = 1000; // characters printed of one of the owner's messages
const time = (x) => Date.parse(x) || 0;
const meta = (b) => b.metadata || {};
const stamp = (b) => meta(b).declared_at || '';
const ids = (items, by = ', ') => items.map((b) => b.id).join(by);
// closed, cut, or set aside after it began; what was dropped before anyone began it taught nothing
const ended = (b) => (['closed', 'deferred'].includes(b.status) || G.stateOf(b) === 'cut') && Boolean(b.started_at || b.assignee || meta(b).merged_at);

// { waiting: finished items nobody looked back at, last: the newest sprint's items, running: whether it still has work,
// left: declared items that are still open, since: the last look back or skip, rows: the look backs, unread: why the records cannot be read, and then nothing is held }
function due(root, beads, { verifyRecord } = {}) {
  const { rows, problem } = R.read(root, CHAIN);
  const Goal = require('./goal.js');
  const entry = Goal.read(root).fields.look_back;
  const skip = entry && Goal.value(root, 'look_back', { verifyRecord, warn: false }) === 'skip' ? time(entry.at) : 0;
  const left = problem ? [] : beads.filter((b) => stamp(b) && time(stamp(b)) >= skip && !rows.some((r) => r.items.includes(b.id) && time(r.at) >= time(stamp(b))));
  const newest = left.map(stamp).sort().pop();
  const last = left.filter((b) => stamp(b) === newest);
  return { waiting: left.filter(ended), left: left.filter((b) => !ended(b) && !['closed', 'deferred'].includes(b.status)), rows, last, running: last.some((b) => !ended(b)), since: Math.max(skip, ...rows.map((r) => time(r.at))), unread: problem };
}
// never held: a bug, urgent work, the repair of a red main or a stopped area, a linked fix, and what has no story file
const free = (b, fixOf) => b.type === 'bug' || b.priority === 0 || Boolean(meta(b).a3) || !meta(b).story_file || fixOf(b).ok;
// What one new item waits for, or []: nothing for an item of a declared sprint, nor for the sake of a sprint still running
function late(d, bead, fixOf) {
  const w = stamp(bead) || free(bead, fixOf) ? [] : d.waiting.filter((b) => !d.running || !d.last.includes(b));
  return w.length >= LIMIT ? w : [];
}
// A list: { held: what it waits for, runs: the sprint it may be }, or { at: the time to write }. One that shares an item
// with the last sprint, and urgent work while that sprint runs, add to it. While enough items wait, new items are held as
// late() holds one, and a list with more of them than it carries over unfinished is a new sprint: else one item left over,
// or one urgent item declared alone, would keep the hold away for good
function declare(d, items, fixOf, now) {
  const carried = items.filter((b) => d.last.some((x) => x.id === b.id));
  const fresh = items.filter((b) => !carried.includes(b) && !free(b, fixOf));
  const older = d.waiting.filter((b) => !d.running || !d.last.includes(b));
  if (fresh.length && older.length >= LIMIT) return { held: d.waiting, runs: [] };
  if (d.waiting.length >= LIMIT && fresh.length > carried.filter((b) => !ended(b)).length) return { held: d.waiting, runs: d.last.filter((b) => !ended(b)) };
  return { at: carried.length || (!fresh.length && d.running) ? stamp(d.last[0]) : now };
}
// For the owner, what became of the lessons since the sprint before this list was declared. The list's own stamps do not count, so the
// same list shown again says it again. at: this list's sprint; one that carries nothing over and only adds to
// the running sprint leaves it to the next. Twice is better than never
const told = (d, beads, items, at) => L.told(d.rows, Math.max(0, ...beads.filter((b) => !items.some((i) => i.id === b.id)).map((b) => time(stamp(b)))), items.some(stamp) ? Infinity : time(at));
// The project whose Chief of Staff answers for this one, or null
const serving = (root) => { try { const M = require('./manifest.js'); return M.servingProject(M.loadManifest(root).team); } catch (err) { return null; } };
// A command of the Chief of Staff, as they type it: one who serves this project from another names this one. who: null
// when that other project is not there
function byChief(script, args, root) {
  const home = serving(root);
  if (home && !fs.existsSync(path.join(home, '.delivery', 'team'))) return { who: null, home, run: R.cmd(script, args, root) };
  return { who: home ? `the Chief of Staff of ${path.basename(home)} (who serves this project)` : 'the Chief of Staff', run: R.cmd(script, `${args}${home ? ` --project ${require('./plugin-root.js').shellPath(root)}` : ''}`, home || root) };
}
function holdText(items, root, runs = []) {
  const skip = byChief('goal.js', 'ask look_back skip', root);
  return [`${items.length} finished items of declared sprints have not been looked back at: ${ids(items)}.`,
    `Run ${R.cmd('review.js', 'look-back', root)} and give what it prints to a new subagent.`,
    skip.who ? `Or the owner skips it: ask ${skip.who} to run ${skip.run}, which prints the question for them.`
      : `The owner cannot skip it now: the Chief of Staff's project that .delivery/team/team.json names in served_by is not there (${skip.home}).`,
    ...(runs.length ? [`Only if this list adds to the sprint that still runs (${ids(runs)}): name what it still has to do, with no more new items than those: ${R.cmd('ready.js', `--sprint ${ids(runs, ' ')} <new item>`, root)}`] : [])].join('\n');
}

// ---- who looks back ----
const step = (name, items, root, more = '') => R.cmd('review.js', `look-back ${name} ${ids(items, ' ')}${more}`, root);
const aloneStep = (name, items, root, more = '') => byChief('review.js', `look-back ${name} ${ids(items, ' ')}${more} --alone`, root);
const brief = (items, root) => `Look back at a finished sprint that you did not write, build, check or manage.\nRun this first and do what it prints: ${step('facts', items, root)}`;
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// The subagent of this session given exactly this text after `ended`: { id, did: it ran look-back <what> itself }, the one
// that did before a newer one that did not; { early: true } when all began before that; null when there is none
function critic(text, what, last) {
  const own = require('./transcript.js').ownTranscript();
  const dir = own && path.join(own.slice(0, -'.jsonl'.length), 'subagents');
  const found = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (err) { return null; }
  for (const f of names) {
    try {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
      // Claude Code may write what it adds to the prompt (an attachment) before the prompt itself
      const first = JSON.parse(lines.find((l) => l.includes('"type":"user"') && JSON.parse(l).type === 'user'));
      const said = first.message.content;
      if (flat(typeof said === 'string' ? said : said.map((c) => c.text || '').join('\n')) === flat(text)) found.push({ id: first.agentId, at: time(first.timestamp), did: lines.some((l) => l.includes('"tool_use"') && l.includes(`look-back ${what} `)) });
    } catch (err) { /* another one's, or not written yet */ }
  }
  const late = found.filter((x) => x.at + 10 * 60e3 >= last).sort((a, b) => b.did - a.did || b.at - a.at);
  return late[0] || (found.length ? { early: true } : null);
}
// Without subagents, a role that did none of it. The tracker loses authors, so the roles that do the work are left out whole
const didIt = (who, items) => ['product-manager', 'delivery-lead', 'builder', 'reality-checker'].includes(who.roleId) || items.some((b) => R.isAuthor(G.authorsOf(b).actors, who.instance));

// ---- what they read ----
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} (${s.length - n} more characters)` : s);
// The owner's own messages after `since`: the role sessions, the plain sessions inside the project's folder, and what the
// project whose Chief of Staff serves this one captured of what was said to them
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
          if (!seen.has(i.timestamp + i.text)) out.said.push({ at: i.timestamp, to: roles.has(dir) ? path.basename(dir).split('-team-').pop() : 'a plain session', q: i.asked && i.asked.question, text: flat(i.text) });
          seen.add(i.timestamp + i.text);
        }
      } catch (err) { out.unread++; }
    }
  }
  const home = serving(root);
  if (home) {
    const L = require('./operator-log.js');
    try {
      const all = L.listInputs(home);
      const person = L.personCheck(all);
      if (!L.listHosts(home).length || !L.verifyInputs(home).ok) out.chief = home;
      for (const i of all.filter((x) => person(x) && (x.role || x.instance) === 'chief-of-staff' && time(x.ts) > since)) { out.shared = true; out.said.push({ at: i.ts, to: 'the Chief of Staff, who also serves other products', q: i.asked && i.asked.question, text: flat(i.text) }); }
    } catch (err) { out.chief = home; }
  }
  out.said.sort((a, b) => time(a.at) - time(b.at));
  return out;
}
// { lines, ids: each id printed -> its item }: the times, reviews, checks and warnings on record for these items
function records(root, items) {
  const printed = new Map(items.map((b) => [b.id, b.id]));
  const lines = [];
  const prs = R.listPrs(root).map((pr) => ({ pr, ...R.read(root, pr) }));
  const warned = require('./warnings.js').list(root);
  const say = (id, text, item) => { if (!printed.has(id)) printed.set(id, item); lines.push(`  ${id}: ${clip(flat(text), 200)}`); };
  for (const b of items) {
    const m = meta(b);
    const times = Object.entries({ declared: stamp(b), ready: m.ready_at, started: b.started_at, merged: m.merged_at, deployed: m.deployed_at, [b.status]: b.closed_at }).filter(([, t]) => t).map(([k, t]) => `${k} ${t.slice(0, 16)}`);
    lines.push(`- ${b.id} "${b.title}" (${b.type}, by ${G.authorsOf(b).actors.map(R.norm).join(', ') || 'nobody on record'}): ${times.join(', ')}${m.merged_pr ? `; PR ${m.merged_pr}` : ''}${b.closed_at && time(stamp(b)) > time(b.closed_at) ? '. Declared after it was closed: only written down late, nothing to look into' : ''}`);
    for (const p of prs.filter((x) => String(m.merged_pr) === x.pr || x.rows.some((q) => (q.beads || []).includes(b.id)))) for (const r of p.rows) if (r.type === 'review' || r.type === 'sent-back') say(r.id, r.type === 'review' ? `${r.result} by ${r.reviewer}: ${r.summary}` : `sent back for ${r.reason}: ${r.note || 'no note'}`, b.id);
    for (const r of G.readEvidenceChecked(root, b.id).rows) if (r.type === 'row') say(r.id, `criterion ${r.criterion} ${r.result}, by ${r.by}`, b.id);
    for (const w of warned) if (w.bead === b.id) say(w.id, `${w.kind}: ${w.detail}`, b.id);
  }
  const broken = prs.filter((p) => p.problem).map((p) => p.pr);
  if (broken.length) lines.push(`Not read, their review records are damaged: PR ${broken.join(', ')}.`);
  return { lines, ids: printed };
}
// the habits, from the one place they are written, without how a look back is started
function habits() {
  const file = path.join(__dirname, '..', '..', 'skills', 'sprint-review', 'SKILL.md');
  try { return /^## Look back\n([\s\S]*?)(?=^## )/m.exec(fs.readFileSync(file, 'utf8'))[1].replace(/^[\s\S]*?(?=^- )/m, '').trim(); } catch (err) { return `Not read: ${file}`; }
}

// ---- what they hand in ----
const TEXTS = ['cause', 'change', 'role', 'area', 'sign'];
const FORM = '{"read": ["<each id you read>"], "owner": [{"teaches": "<one sentence, in your words>", "became": "<item or decision id, or not done: why>"}], "lessons": [{"evidence": ["<ids>"], "cause": "", "change": "", "role": "<who it is for, such as Delivery Manager>", "area": "", "sign": "<what will happen less or more if it helps>", "item": "<the open item that carries the change>"}]}';
// the owner's words are not stored: six of them in a row, or a whole message of four or five
function quotes(text, said) {
  const words = (t) => String(t).toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  const t = ` ${words(text).join(' ')} `;
  return said.some((s) => { const w = words(s.text); return w.length > 3 && w.some((_, i) => (i === 0 || i + 6 <= w.length) && t.includes(` ${w.slice(i, i + 6).join(' ')} `)); });
}
// Everything wrong with it at once
function problems(x, { printed, itemOf, decided, items, said, lessons }) {
  if (!x || ![x.read, x.owner, x.lessons].every(Array.isArray)) return ['it needs the lists "read", "owner" and "lessons"'];
  const says = (t) => typeof t === 'string' && require('./compounding.js').says(t);
  const out = [];
  const real = (list, what) => { const bad = list.filter((i) => !printed.has(i)); if (bad.length) out.push(`${what} names what the facts did not print: ${bad.join(', ')}`); };
  real(x.read, 'read');
  const unread = items.filter((b) => !x.read.includes(b.id));
  if (unread.length) out.push(`read lacks ${ids(unread)}: look at every item`);
  if (x.owner.length && !said.length) out.push('"owner" must be empty: no message of the owner was read');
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
  out.push(...L.problems(x.judged, lessons, { itemOf, known: (id) => printed.has(id) || Boolean(itemOf(id)) }));
  if ([...x.owner, ...x.lessons, ...(Array.isArray(x.judged) ? x.judged : [])].some((o) => o && [...TEXTS, 'teaches', 'became', 'why', 'missing', 'owner'].some((f) => o[f] && quotes(o[f], said)))) out.push('it repeats the owner\'s own words: say what they teach in yours');
  return out;
}

// review.js look-back [facts|record <items>]; a: its parsed arguments; who.root: the project looked back at
function main(a, who, { bd, now = new Date().toISOString(), verifyRecord, publish = R.publish } = {}) {
  const refuse = (why, fix) => ({ code: 1, out: `review.js: ${why}.\n${fix}` });
  const { root } = who;
  if (!who.roleId) return refuse('a look back runs in a role session of the team, and none is active here', 'Run it from one');
  const B = require('./bd.js');
  const base = bd || B.makeBd({ cwd: root, timeoutMs: 60000 });
  let beads;
  try { beads = base.list({ all: true }); } catch (err) { return refuse(`the tracker is slow or cannot be read: ${B.readError(err, 60000)}`, 'Nothing was recorded. Run the same command again'); }
  const store = B.timedBd({ ...base, list: () => beads }, Date.now() + 30000);
  store.preload();
  const itemOf = (id) => { try { return store.show(id); } catch (err) { return null; } };
  const d = due(root, beads, { verifyRecord });
  if (d.unread) return refuse(`earlier look backs cannot be read: ${d.unread}`, `Nothing is held meanwhile. Restore them from git: \`git log -p -- ${R.REL}/${CHAIN}/\``);
  const [, what, ...named] = a._;
  if (!d.waiting.length) return { code: 0, out: 'No finished item of a declared sprint waits for a look back.' };
  const other = aloneStep('facts', d.waiting, root);
  const someone = `a role that did not write, build, check or manage the work${other.who ? `, such as ${other.who},` : ''}`;
  if (!what) return { code: 0, out: `If this session has no subagents, ask ${someone} to run ${other.run}. The record then says that it was not independent.\nElse give a new subagent the two lines between the marks, unchanged and with nothing added:\n\n----- the text for the subagent begins -----\n${brief(d.waiting, root)}\n----- the text for the subagent ends -----` };
  if (!['facts', 'record'].includes(what) || !named.length || (what === 'record' && !a.findings)) return { code: 2, out: 'usage: review.js look-back | look-back facts <item>... [--alone] | look-back record <item>... --findings <file, or - for stdin> [--alone]' };
  const found = new Set(named.map((id) => (itemOf(id) || {}).id));
  const items = d.waiting.filter((b) => found.has(b.id));
  // read by a subagent too, which must not start another one
  const again = `If you were started for this look back, stop here and report this line. Whoever started it runs ${R.cmd('review.js', 'look-back', root)} and gives what it prints to a new subagent`;
  if (items.length !== (what === 'facts' ? d.waiting.length : found.size)) return refuse(`${named.join(', ')}: not the items that wait now (${ids(d.waiting)})`, again);
  if (a.alone && didIt(who, items)) return refuse(`${who.instance} may have written, built, checked or managed this work`, `Ask ${someone} to run ${other.run}`);
  const by = a.alone ? { id: who.instance, did: true } : critic(brief(items, root), what, Math.max(...items.map((b) => time(b.closed_at))));
  if (!by || by.early) return refuse(by ? 'the subagent began before the last item was finished' : 'no subagent of this session was given exactly the text for these items', again);
  if (!by.did) return refuse(what === 'facts' ? 'the owner\'s messages are printed to the subagent only, and it has not run this yet' : 'the subagent records what it found itself, and it has not run this yet', 'If you are the subagent, run it once more');
  const rec = records(root, items);
  const lessons = L.open(d.rows);
  for (const id of [...lessons.map((l) => l.item), ...d.left.map((b) => b.id)]) if (!rec.ids.has(id)) rec.ids.set(id, id); // printed too
  const since = d.since || Math.min(...items.map((b) => time(stamp(b)))) - 24 * 3600e3;
  const own = ownerWords(root, since);
  const unfinished = d.left.map((b) => `${b.id} (${[b.status, G.viewState(b)].filter(Boolean).join(', ')})`).join(', ');
  if (what === 'facts') {
    let n = 2;
    const part = (title) => ['', `${++n}. ${title}`];
    const hand = ' --findings <file>';
    return { code: 0, out: ['1. THE OWNER FIRST',
      `${own.said.length} message(s) since ${new Date(since).toISOString().slice(0, 16)}, from ${own.sessions} session(s) on this machine${own.shared ? ' and from the Chief of Staff who serves this project' : ''}. They are for you alone: do not copy, quote or send them.`,
      ...(own.shared ? [`That Chief of Staff also serves other products: leave out what is not about ${path.basename(root)}.`] : []),
      ...own.said.map((s) => `- ${s.at.slice(0, 16)} to ${s.to}${s.q ? `, asked "${clip(flat(s.q), 600)}"` : ''}: ${clip(s.text, LONG)}`),
      `Not read: sessions on other machines${own.unread ? `, and ${own.unread} here that could not be read` : ''}.`,
      ...(own.chief ? [`Not read, or not whole: what the owner wrote to the Chief of Staff who serves this project (${own.chief}).`] : []),
      '', '2. WHAT IS ON RECORD (bd show <item> and the pull request hold more)', ...rec.lines,
      ...(unfinished ? [`Declared too, and left out because they are not finished: ${unfinished}. They are looked back at once they are.`] : []),
      ...(lessons.length ? [...part('LESSONS OF EARLIER LOOK BACKS, STILL OPEN'), ...L.lines(lessons, beads, itemOf), ...L.HOW] : []),
      ...part('HOW TO LOOK'), habits(), ...part('HAND IT IN'),
      `Run this yourself, with this JSON on stdin (--findings - and a heredoc) or in a file: ${a.alone ? aloneStep('record', items, root, hand).run : step('record', items, root, hand)}`, lessons.length ? FORM.replace(/\}$/, ', "judged": [<one answer for each open lesson above>]}') : FORM,
      `${own.said.length ? '' : 'Leave "owner" empty: no message was read. '}No lesson is a valid result: leave "lessons" empty.`].join('\n') };
  }
  let given;
  try { given = JSON.parse(fs.readFileSync(a.findings === '-' ? 0 : a.findings, 'utf8')); } catch (err) { return refuse(`the findings are not JSON that can be read (${err.message.split('\n')[0]})`, FORM); }
  const decided = (id) => {
    const C = require('./gate-context.js');
    try { const v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, id); if (v.ok) return !C.takenBack(id, v); } catch (err) { /* not here */ }
    return Boolean((C.servingRecord(root, id, verifyRecord) || {}).ok);
  };
  const wrong = problems(given, { printed: rec.ids, itemOf, decided, items, said: own.said, lessons });
  // the plugin may have been updated since the facts were printed
  const silent = lessons.some((l) => ![].concat((given && given.judged) || []).some((j) => j && j.lesson === l.id));
  if (wrong.length) return refuse(`not recorded:\n- ${wrong.join('\n- ')}`, `${silent ? `${L.HOW.join('\n')}\n` : ''}Correct these and run the same command again`);
  const row = R.append(root, CHAIN, { type: CHAIN, items: items.map((b) => b.id), independent: !a.alone, reviewer: by.id, read: given.read, owner_messages: own.said.length, owner: given.owner.map(({ teaches, became }) => ({ teaches, became })),
    unfinished: d.left.map((b) => b.id), judged: L.stored(given.judged, itemOf),
    lessons: given.lessons.map((l) => ({ evidence: l.evidence, cases: new Set(l.evidence.map((e) => rec.ids.get(e))).size, ...Object.fromEntries(TEXTS.map((f) => [f, f === 'role' ? L.plain(l[f]) : l[f]])), item: itemOf(l.item).id, state: 'open' })), by: who.roleId, actor: who.actor || who.instance, at: now }, who.instance);
  const unpublished = publish(root, CHAIN, who.instance, 'recorded'); // before the notes: a bd that hangs keeps no record back
  if (base.setTimeout) base.setTimeout(L.NOTE_MS);
  const noted = L.note(row, [...d.rows, row], base.update);
  return { code: 0, row, out: `${row.id}: recorded${a.alone ? ', not independent' : ''}, ${row.lessons.length} lesson(s)${row.judged.length ? `, ${row.judged.length} earlier one(s) judged` : ''}. These items hold the next sprint no longer.${unfinished ? `\nLeft out, not finished: ${unfinished}.` : ''}${noted.map((x) => `\n${x}`).join('')}${unpublished ? `\n${unpublished}` : ''}` };
}

module.exports = { told, due, late, declare, stamp, holdText, main };
