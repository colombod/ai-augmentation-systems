// scripts/lib/transcript.js — read the harness-written transcript JSONL and classify user input
// by the harness's own `origin` stamp, never by message wording. All format knowledge lives here.
const fs = require('fs');
const path = require('path');

const { WAKE_OPENING } = require('./watchdog.js');
const C = require('./confirmation.js');

const SYSTEM_PREFIXES = ['<system-reminder>', '<command-name>', '<local-command', '<task-notification'];

// A prompt handed to a non-interactive run (`claude -p`, sdk-cli: a watchdog wake, a relay, a fresh
// session start) carries no origin at all: promptSource 'sdk', no isMeta, plain string content. That
// run has no one at its terminal, so its prompt is never the owner's: the owner's own typing is
// stamped with a human origin by every harness version seen so far. It is kept as source 'tool'.
function isRoleSessionPrompt(record) {
  return record.type === 'user' && !record.origin && record.isMeta === undefined && record.promptSource === 'sdk'
    && record.message && typeof record.message.content === 'string';
}

// `claude --bg "<prompt>"` stamps its command-line prompt typed and human (sessionKind 'bg', the
// session's first prompt), though nobody typed it into the session: whoever started the session wrote
// it. Prompts typed later by someone attached to the session count as typed. The harness numbers
// typed prompts from 1 (2.1.318: 1, 2, 3 ...; 0 only on prompts not typed), so the command line is
// promptIndex 1 and the first prompt typed into the session after it is 2.
const BG_START_PROMPT_INDEX = 1;
function isBackgroundStartPrompt(record) {
  const pos = record.turnPosition;
  return record.sessionKind === 'bg' && !!pos && pos.promptIndex === BG_START_PROMPT_INDEX;
}

// The relay marker: a prompt that one session or tool writes for another opens with its sender and
// this parenthesis, e.g. "From the host session (operator tooling, not the owner): ...". Such a prompt
// is never the owner's, whatever stamp the harness gives it. Only an opening counts, so the owner
// can still quote the marker.
const RELAY_MARKER = '(operator tooling, not the owner';
const RELAY_OPENING = /^[^\n(:]{1,120}\(operator tooling, not the owner[^)\n]*\):/;
const isRelay = (text) => RELAY_OPENING.test(String(text).trim());

// The test marker (chief-of-staff-11): an input the Reality Checker types into a role session during a
// check opens with it. Such an input is never the operator's word, whatever stamp the harness gives it,
// so its source becomes 'test', which every reader that filters 'human' already leaves out. Only an
// opening counts, so the operator can still quote it; a system record stays system. Like the relay
// marker it fails safe: it can only take an input away from the operator's word, never add one.
const TEST_MARKER = '[reality-check test input]';
const isTestInput = (text) => String(text).trim().startsWith(TEST_MARKER);
// a peer record's text opens with the harness's wrapper (the notice and the cross-session-message tag);
// the sender's own words are origin.body, so the opening is judged there, and a peer quoting the marker
// mid-message stays a peer
const wordsOf = (text, origin) => (origin && origin.kind === 'peer' && typeof origin.body === 'string' ? origin.body : text);
const marked = (source, text, origin) => (source !== 'system' && isTestInput(wordsOf(text, origin)) ? 'test' : source);

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text);
    if (!parts.length) return null;
    // harness reminders can ride along as extra leading blocks: classify by the real words
    const real = parts.filter((p) => !p.trim().startsWith('<system-reminder>'));
    return (real.length ? real : parts).join('\n');
  }
  return null;
}

function classifyRecord(record) {
  if (!record || typeof record !== 'object') return null;

  if (record.type === 'attachment') {
    const a = record.attachment;
    if (!a || a.type !== 'queued_command') return null;
    const text = textOf(a.prompt);
    if (text === null || text.trim() === '') return null;
    const origin = a.origin && typeof a.origin === 'object' ? a.origin : null;
    const kind = origin && origin.kind;
    let source;
    if (kind === 'human') {
      const head = text.trim();
      const injected = SYSTEM_PREFIXES.some((p) => head.startsWith(p));
      if (a.commandMode !== 'prompt' || injected) source = 'system';
      else source = isRelay(text) ? 'tool' : 'human';
    } else if (kind === 'peer') source = 'peer';
    else if (kind) source = 'system';
    else source = 'unknown';
    source = marked(source, text, origin);
    return {
      source, text,
      ext_id: a.delivery_id || record.uuid || null,
      timestamp: a.timestamp || record.timestamp || null,
      origin,
    };
  }

  if (record.type !== 'user') return null;
  const text = textOf(record.message && record.message.content);
  if (text === null || text.trim() === '') return null; // tool results and empty records
  const origin = record.origin && typeof record.origin === 'object' ? record.origin : null;
  const kind = origin && origin.kind;
  let source;
  if (record.isMeta === true) source = kind === 'peer' ? 'peer' : 'system';
  else if (kind === 'peer') source = 'peer';
  else if (kind && kind !== 'human') source = 'system';
  else if (kind === 'human') {
    const head = text.trim();
    if (SYSTEM_PREFIXES.some((p) => head.startsWith(p))) source = 'system';
    else source = isRelay(text) || isBackgroundStartPrompt(record) ? 'tool' : 'human';
  } else if (isRoleSessionPrompt(record)) {
    // a non-interactive run's prompt: a watchdog wake (the watchdog keeps its own record of those) and
    // the harness's injected tags are dropped as system; anything else is kept as a tool's input
    const head = text.trim();
    source = head.startsWith(WAKE_OPENING) || SYSTEM_PREFIXES.some((p) => head.startsWith(p)) ? 'system' : 'tool';
  } else {
    const head = text.trim();
    // harness-injected UI notes that carry no origin at all are not operator input either
    source = head.startsWith('<command-name>') || head.startsWith('<local-command') ? 'system' : 'unknown';
  }
  source = marked(source, text, origin);
  return {
    source, text,
    ext_id: record.promptId || record.uuid || null,
    // the ext_id is a promptId, which other records can carry too: with a uuid it does not identify this input
    ...(record.promptId ? { by_prompt: true } : {}),
    timestamp: record.timestamp || null,
    origin,
  };
}

// ---- what counts as the owner's word ----
//
// `source: human` says whose message it is said to be; by_person says whether Claude Code shows that a person typed
// or tapped it: by Claude Code's own mark on a message that opens a turn (markedByPromptBox), and by who spoke last
// before it for a message sent mid-turn and an answer in a question box (speakers). An input that fails stays stored
// and readable; it only authorises nothing (operator-records.js personProblem).
const PROMPT_BOX = new Set(['typed', 'queued', 'suggestion_accepted']);
const isHuman = (rec) => !!rec.origin && rec.origin.kind === 'human';
function markedByPromptBox(rec) {
  if (rec.type !== 'user' || !isHuman(rec)) return false;
  // a slash command typed in the terminal carries no promptSource
  if (rec.promptSource === undefined && rec.entrypoint === 'cli' && rec.turnOrigin === 'human' && /^\s*<command-(?:message|name)>/.test(textOf(rec.message && rec.message.content) || '')) return true;
  return PROMPT_BOX.has(rec.promptSource) || (rec.promptSource === 'sdk' && typeof rec.clientPlatform === 'string' && rec.clientPlatform !== '');
}
// Typed words in a background session bring the box: they authorise nothing by themselves (operator-records.js
// personProblem), whatever they are for. What the Claude app sends there names its platform and counts as anywhere.
const inBackground = (rec) => rec.sessionKind === 'bg' && !rec.clientPlatform;
// a prompt that a program handed to the run: any the prompt box did not mark and Claude Code did not write itself
function fromProgram(rec) {
  if (rec.type !== 'user' || markedByPromptBox(rec)) return false;
  return isHuman(rec) || rec.promptSource === 'sdk' || rec.turnOrigin === 'sdk' || rec.turnOrigin === 'host_synthetic' || rec.hostSaysNotTyped === true;
}
// Who last spoke in the conversation up to each record, by record uuid: { by: 'person' | 'program' | null, entry }.
// A mid-turn message counts after a person, a box answer unless after a program. Followed from record to parent, not
// by line, since two runs can write one file at a time; a compaction starts a new chain and names the old one
// (logicalParentUuid). Messages from other sessions, wake-ups and notices pass on what stood before them; what was
// said in one kind of session (entrypoint) says nothing of another that continues it. A message typed in a background
// session brings the box: a mid-turn message after it does not count, a box answer does.
function speakers(buf) {
  const said = new Map();
  for (const l of buf.toString('utf8').split('\n')) {
    let rec;
    try { rec = JSON.parse(l); } catch (e) { continue; }
    if (!rec || typeof rec !== 'object' || !rec.uuid) continue;
    let s = said.get(rec.parentUuid || rec.logicalParentUuid) || { by: null };
    if (markedByPromptBox(rec)) s = { by: inBackground(rec) ? null : 'person', entry: rec.entrypoint };
    else if (fromProgram(rec)) s = { by: 'program', entry: rec.entrypoint };
    else if (rec.entrypoint !== undefined && rec.entrypoint !== s.entry) s = { by: null };
    said.set(rec.uuid, s);
  }
  return said;
}

// Whether the owner wrote or tapped in this session within `ms`: true, false, or null where it cannot be told (no
// file, nothing dated in it, words with no origin). It only decides whether a question box may open, so words that prove
// nothing (typed in a background session) count here; what a program, another session or the harness wrote does not.
const HERE_MS = 10 * 60e3;
// a message with no words, such as a picture: whose it is, as classifyRecord says it of one with words
function wordless(rec) {
  const a = rec.type === 'attachment' ? rec.attachment : null;
  if (a ? a.type !== 'queued_command' || a.commandMode !== 'prompt' : rec.type !== 'user') return null;
  if (((a || rec).origin || {}).kind !== 'human') return null;
  return { source: isBackgroundStartPrompt(rec) ? 'tool' : 'human', timestamp: (a && a.timestamp) || rec.timestamp || null };
}
// stamped human, with no word on how it came: not told apart from the owner's, unless a program is named
const namedProgram = (rec) => fromProgram(rec) && (rec.promptSource !== undefined || rec.turnOrigin === 'sdk' || rec.turnOrigin === 'host_synthetic' || rec.hostSaysNotTyped === true);
function ownerHere(file, { now = Date.now(), ms = HERE_MS } = {}) {
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch (err) { return null; }
  let dated = false;
  let unclear = false;
  // from the end, to an hour before: two runs may write one file, so the lines are not strictly in order
  for (let i = lines.length - 1; i >= 0; i--) {
    let rec;
    try { rec = JSON.parse(lines[i]); } catch (err) { continue; }
    if (!rec || typeof rec !== 'object' || !['user', 'assistant', 'attachment'].includes(rec.type)) continue;
    const c = classifyRecord(rec) || wordless(rec);
    const at = Date.parse((c && c.timestamp) || rec.timestamp);
    if (Number.isNaN(at)) continue;
    dated = true;
    if (now - at > ms + 3600e3) break;
    if (now - at > ms) continue;
    const tap = rec.type === 'user' && rec.toolUseResult;
    if (tap && Array.isArray(tap.questions) && tap.answers && Object.keys(tap.answers).length && !C.besides(tap).closed) return true;
    if (!c || rec.isMeta === true || rec.isCompactSummary === true) continue;
    const program = namedProgram(rec);
    if ((c.source === 'human' && !program) || (c.source === 'system' && markedByPromptBox(rec))) return true;
    if (c.source === 'unknown') unclear = true;
  }
  return dated && !unclear ? false : null;
}

// The questions the owner set aside in this session, as put: a box they closed without answering, or an answer that
// begins "not now" or "later". A box a rule or a program refused, or a message closed, was not set aside.
const LATER = /^\W*(?:not now|later)\b/i;
// a box closed, or a tool refused, by the owner
const turnedDown = (rec) => ['user-rejected', 'interrupted'].includes(rec.toolDenialKind) || (typeof rec.toolUseResult === 'string' && /^(?:User rejected tool use|(?:Error: )?Denied by user)$/.test(rec.toolUseResult.trim()));
function setAside(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return []; }
  const asks = new Map();
  const out = new Set();
  for (const l of text.split('\n')) {
    if (!l.includes('AskUserQuestion') && !l.includes('tool_result')) continue;
    let rec;
    try { rec = JSON.parse(l); } catch (err) { continue; }
    for (const b of rec && rec.message && Array.isArray(rec.message.content) ? rec.message.content : []) {
      if (b && b.type === 'tool_use' && b.name === 'AskUserQuestion' && b.input && Array.isArray(b.input.questions)) asks.set(b.id, b.input.questions.map((q) => q && q.question).filter((q) => typeof q === 'string'));
      if (!b || b.type !== 'tool_result' || !asks.has(b.tool_use_id)) continue;
      const r = rec.toolUseResult;
      const closed = turnedDown(rec);
      const box = r && typeof r === 'object' ? r : {};
      for (const q of asks.get(b.tool_use_id)) {
        const later = LATER.test(String((box.answers || {})[q] || box.response || ''));
        if (closed || later || ['dismissed', 'skipped'].includes(((box.annotations || {})[q] || {}).unanswered)) out.add(q);
      }
    }
  }
  return [...out];
}

// Whether a record is a sign of the owner: words, a picture or a command of theirs, a box they answered or closed, a tool
// they refused, an interrupt. What cannot be told apart from theirs is one. What Claude Code says is another session's, a
// program's, a scheduled prompt, a reminder, a notice or its own summary is none, and neither is the result of a tool.
function isOwnersSign(rec) {
  if (rec.type !== 'user' && rec.type !== 'attachment') return false;
  if (rec.type === 'user' && (turnedDown(rec) || (rec.toolUseResult && Array.isArray(rec.toolUseResult.questions)))) return !C.besides(rec.toolUseResult).closed;
  if (rec.isCompactSummary === true || (namedProgram(rec) && rec.turnOrigin !== 'human')) return false;
  const c = classifyRecord(rec) || wordless(rec);
  if (!c) return false;
  if (c.source === 'human') return true;
  if (c.source === 'unknown') return rec.type === 'attachment' ? rec.attachment.commandMode === 'prompt' : [undefined, 'human'].includes(rec.turnOrigin);
  // a slash command or a shell command they typed
  if (c.source !== 'system') return false;
  return rec.type === 'attachment' ? Boolean(c.origin && c.origin.kind === 'human' && rec.attachment.commandMode !== 'prompt') : /^\s*<command-/.test(c.text) && [undefined, 'human'].includes(rec.turnOrigin);
}
// Every sign of the owner in a session: [{ line, at (ms, NaN where undated), read }]. A message that waits while the session
// is busy stands in Claude Code's queue first, with no word on whose it is: it is one, unless a scheduled prompt or a notice
// with the same text shows later what it was (read: when, in ms). Each of those speaks for one that waited.
const QUEUED_BY_OTHERS = ['<system-reminder>', '<task-notification', '<cross-session-message', '<agent-message'];
function ownerSigns(file) {
  const flat = (s) => String(s).replace(/\s+/g, ' ').trim();
  const signs = [];
  const waiting = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
    let rec;
    try { rec = JSON.parse(l); } catch (err) { return; }
    if (!rec || typeof rec !== 'object') return;
    if (rec.type === 'queue-operation' && rec.operation === 'enqueue') {
      const text = String(rec.content || '').trim();
      if (QUEUED_BY_OTHERS.some((p) => text.startsWith(p)) || isRelay(text)) return;
      const sign = { line: i + 1, at: Date.parse(rec.timestamp), read: Infinity, text: flat(text) };
      signs.push(sign); waiting.push(sign);
      return;
    }
    const c = classifyRecord(rec);
    const notice = c && c.source === 'system' && (rec.promptSource === 'system' || Boolean(c.origin && c.origin.kind && c.origin.kind !== 'human'));
    const was = notice && waiting.find((w) => w.read === Infinity && w.text && w.text === flat(c.text));
    if (was) was.read = Date.parse(rec.timestamp);
    if (isOwnersSign(rec)) signs.push({ line: i + 1, at: Date.parse((c && c.timestamp) || rec.timestamp), read: Infinity });
  });
  return signs;
}

// Where this session's own transcript is. No hook is registered to hand it over, and none is needed:
// Claude Code gives every command its session id (CLAUDE_CODE_SESSION_ID) and names the transcript after
// it, under projects/<directory>/ of its configuration directory. Null where the id is not a plain one
// or no such file exists; the newest where a session left one under two directories.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const ownSessionId = (env = process.env) => (SESSION_ID.test(env.CLAUDE_CODE_SESSION_ID || '') ? env.CLAUDE_CODE_SESSION_ID : null);
const ownTranscript = (env = process.env) => transcriptOf(ownSessionId(env), env);
// the same for any session of this machine, by its id: never by a path
function transcriptOf(id, env = process.env) {
  if (!SESSION_ID.test(id || '')) return null;
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude'), 'projects');
  const found = [];
  try {
    for (const dir of fs.readdirSync(projects)) {
      const file = path.join(projects, dir, `${id}.jsonl`);
      try { found.push({ file, at: fs.statSync(file).mtimeMs }); } catch (err) { /* not in this one */ }
    }
  } catch (err) { return null; }
  return found.length ? found.sort((a, b) => b.at - a.at)[0].file : null;
}

// Of a whole session: every directory it ran in, whether it is a subagent's, the records whose permission Claude Code says
// the user did not give, and the questions of each box, as it was asked (by tool_use id) and as it was answered (by uuid).
function ranIn(file) {
  const cwds = new Set();
  const notByUser = [];
  const boxes = new Map();
  let sidechain = false;
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    let rec;
    try { rec = JSON.parse(l); } catch (err) { continue; }
    if (!rec || typeof rec !== 'object') continue;
    if (typeof rec.cwd === 'string' && rec.cwd) cwds.add(rec.cwd);
    if (rec.isSidechain === true) sidechain = true;
    if (rec.permissionDecision && !/^user/.test(rec.permissionDecision.source)) notByUser.push(rec.uuid);
    for (const b of rec.message && Array.isArray(rec.message.content) ? rec.message.content : []) if (b && b.type === 'tool_use' && b.name === 'AskUserQuestion' && b.input) boxes.set(b.id, b.input.questions);
    if (rec.toolUseResult && rec.toolUseResult.questions) boxes.set(rec.uuid, rec.toolUseResult.questions);
  }
  return { cwds: [...cwds], sidechain, notByUser, boxes };
}

// Claude Code begins a resumed, continued or forked session's file with a copy of the earlier history,
// re-stamped as this session's and still typed by a person, keeping the old times. Only what is dated
// from the file's creation on was said in this session. A new session's first prompt can be dated a
// little before its file (11 s the most seen on 2.1.3xx); copied prompts were over a minute older.
// Null where the file system gives no creation time.
const BIRTH_LEEWAY_MS = 30000;
function startedAt(file) {
  try {
    const born = fs.statSync(file).birthtimeMs;
    return born > 0 ? new Date(born - BIRTH_LEEWAY_MS).toISOString() : null;
  } catch (err) { return null; }
}

// Read complete lines. `fromOffset` (bytes already consumed, with `fromLine` the line count at that
// offset) lets a caller resume without rereading; without it, `fromLine` lines are skipped from the
// top. A final line without a newline is left for the next read (the harness may still be writing).
// If the file is smaller than `fromOffset` it was rewritten: read from the top.
function readHumanInputs(file, opts = {}) {
  let fromLine = opts.fromLine || 0;
  let fromOffset = opts.fromOffset || 0;
  // lastAssistant: the session's last assistant text before the next owner input ({ line, sha256, tail });
  // carried across reads by the caller's cursor, so a typed yes can be checked against what it answered
  const out = { inputs: [], lastLine: fromLine, lastOffset: fromOffset, total_user_records: 0, with_origin: 0, recognised: 0, rescanned: false, lastAssistant: opts.lastAssistant || null };
  // pending AskUserQuestion invocations by tool_use id ({ uuid, questions }), carried across reads
  const asks = new Map(Object.entries(opts.pendingAsks || {}));
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return out; }
  if (fromOffset > buf.length) { // rewritten smaller
    fromOffset = 0; fromLine = 0; out.rescanned = true;
    out.lastLine = 0; out.lastOffset = 0;
  }
  // read once, and only when a mid-turn message or a box answer needs it: the whole file, since the message
  // before it may lie before fromOffset
  let said = null;
  const speakerAt = (rec) => { said = said || speakers(buf); return (said.get(rec.uuid) || { by: null }).by; };
  let pos = fromOffset;
  let lineNo = opts.fromOffset ? fromLine : 0;
  const skip = opts.fromOffset && !out.rescanned ? 0 : fromLine;
  for (;;) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break; // partial or no further line
    const l = buf.toString('utf8', pos, nl);
    pos = nl + 1;
    lineNo++;
    out.lastLine = lineNo;
    out.lastOffset = pos;
    if (lineNo <= skip) continue;
    if (l.trim() === '') continue;
    let rec;
    try { rec = JSON.parse(l); } catch (e) { continue; }
    if (!rec || typeof rec !== 'object') continue;
    if (rec.type === 'assistant' && rec.message && Array.isArray(rec.message.content)) {
      const text = rec.message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
      if (text.trim()) out.lastAssistant = { line: lineNo, sha256: require('crypto').createHash('sha256').update(text).digest('hex'), tail: text.trim().slice(-400) };
      for (const b of rec.message.content) if (b && b.type === 'tool_use' && b.name === 'AskUserQuestion' && b.id && b.input && Array.isArray(b.input.questions)) asks.set(b.id, { uuid: rec.uuid, questions: b.input.questions, ts: rec.timestamp || null });
      continue;
    }
    // the harness's answer to AskUserQuestion: a tool_result it writes, with the owner's selection per
    // question (toolUseResult.answers). It is an owner input bound to that exact question text.
    const tur = rec.type === 'user' && rec.toolUseResult && typeof rec.toolUseResult === 'object' ? rec.toolUseResult : null;
    if (tur && Array.isArray(tur.questions) && tur.answers && typeof tur.answers === 'object' && rec.sourceToolAssistantUUID) {
      // only the answer to an AskUserQuestion this session asked: the same tool_use id and assistant uuid
      const block = (rec.message && Array.isArray(rec.message.content) ? rec.message.content : []).find((b) => b && b.type === 'tool_result');
      const inv = block && asks.get(block.tool_use_id);
      if (!inv || inv.uuid !== rec.sourceToolAssistantUUID) continue;
      asks.delete(block.tool_use_id);
      const put = inv.questions;
      // the answer consumes the message before it, like a typed input
      out.lastAssistant = null;
      const byPerson = speakerAt(rec) !== 'program';
      tur.questions.forEach((q, i) => {
        if (!q || typeof q.question !== 'string' || typeof tur.answers[q.question] !== 'string') return;
        // when the tool_use is in this read, the result must answer what it asked
        const used = put.find((x) => x && x.question === q.question);
        if (!used) return;
        out.inputs.push({ line: lineNo, source: marked('human', tur.answers[q.question]), text: tur.answers[q.question], ext_id: `${rec.uuid || lineNo}#q${i}`, timestamp: rec.timestamp || null,
          session_id: rec.sessionId || null, uuid: rec.uuid ? `${rec.uuid}#q${i}` : null, by_person: byPerson,
          ...(!byPerson && inBackground(rec) ? { background: true } : {}),
          // a delivery.confirmation/1 record: the question, choices and choice mode as the tool_use put
          // them, and the harness's own ids for the question and the answer, so any session can check it
          asked: C.claudeCode({ question: q.question, choices: (used.options || []).map((o) => o && o.label).filter((x) => typeof x === 'string'),
            multiSelect: used.multiSelect === true, answer: tur.answers[q.question], toolUseId: block.tool_use_id, assistantUuid: inv.uuid, resultUuid: rec.uuid || null,
            index: i, askedAt: inv.ts, answeredAt: rec.timestamp || null, file: path.basename(file), line: lineNo, more: C.besides(tur, q.question) }) });
      });
      continue;
    }
    const c = classifyRecord(rec);
    if (rec.type === 'user' && c) {
      out.total_user_records++;
      if (c.origin && c.origin.kind) out.with_origin++;
      if ((c.origin && c.origin.kind) || isRoleSessionPrompt(rec)) out.recognised++;
    }
    if (!c) continue;
    const att = rec.attachment;
    const background = c.source === 'human' && inBackground(rec);
    out.inputs.push({
      line: lineNo,
      source: c.source,
      text: c.text,
      ext_id: c.ext_id,
      ...(c.by_prompt ? { by_prompt: true } : {}),
      timestamp: c.timestamp,
      session_id: rec.sessionId || (att && att.sessionId) || null,
      uuid: rec.uuid || null,
      by_person: c.source === 'human' && !background && (rec.type === 'user' ? markedByPromptBox(rec) : speakerAt(rec) === 'person'),
      ...(background ? { background: true } : {}),
      // how it came: typed as a message of its own, typed in a background session, an offered text taken over, or sent
      // while the session was busy
      how: rec.type !== 'user' ? 'mid_turn' : !markedByPromptBox(rec) || rec.promptSource === undefined ? null : rec.promptSource === 'suggestion_accepted' ? 'suggested' : inBackground(rec) ? 'background' : 'typed',
      ...(c.source === 'human' && out.lastAssistant ? { after_assistant: out.lastAssistant } : {}),
    });
    // each owner input answers the message before it, once
    if (c.source === 'human') out.lastAssistant = null;
  }
  if (!opts.fromOffset && fromLine > lineNo) out.lastLine = lineNo;
  // at most 20 pending invocations are kept for the next read
  out.pendingAsks = Object.fromEntries([...asks.entries()].slice(-20));
  return out;
}

// recognised: user records in either known format (an origin stamp, or a role session's typed prompt).
// A cursor written before that count existed has only with_origin, and is judged by it.
function formatStatus(read) {
  const known = typeof read.recognised === 'number' ? read.recognised : read.with_origin;
  return read.total_user_records >= 3 && known === 0 ? 'format_unrecognised' : 'ok';
}

// The current turn, for the Stop checks: the last human input's text and the shell commands the
// session ran since (assistant tool_use blocks with a command). Reads at most the last maxBytes; a
// partial first line is skipped. { owner: text or null, commands: [], outputs: [{ command, text }] };
// never throws. outputs: each command's tool result text, for checks that need what a command printed.
// A turn longer than the window is read again from further back (doubling, up to capBytes), so the
// owner's words and an early evidence read are not lost.
function currentTurn(file, { maxBytes = 8 * 1024 * 1024, capBytes = 64 * 1024 * 1024 } = {}) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch (e) { return { owner: null, commands: [], outputs: [] }; }
  for (let n = maxBytes; ; n *= 2) {
    const r = turnIn(file, size, n);
    if (r.owner !== null || n >= size || n >= capBytes) return r;
  }
}

function turnIn(file, size, maxBytes) {
  const out = { owner: null, commands: [], outputs: [] };
  const byId = new Map();
  let text;
  try {
    const len = Math.min(size, maxBytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch (e) { return out; }
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let rec;
    try { rec = JSON.parse(l); } catch (e) { continue; }
    const c = classifyRecord(rec);
    // the owner's words, and every new prompt (a slash command too) starts this turn's commands
    if (c && c.source === 'human') { out.owner = c.text; out.commands = []; out.outputs = []; continue; }
    if (c && /^\s*<command-name>/.test(c.text)) { out.commands = []; out.outputs = []; continue; }
    const content = rec && rec.message && Array.isArray(rec.message.content) ? rec.message.content : [];
    if (rec.type === 'assistant') {
      for (const b of content) if (b && b.type === 'tool_use' && b.input && typeof b.input.command === 'string') { out.commands.push(b.input.command); if (b.id) byId.set(b.id, b.input.command); }
    } else if (rec.type === 'user') {
      for (const b of content) {
        if (!b || b.type !== 'tool_result' || !byId.has(b.tool_use_id)) continue;
        const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter((x) => x && x.type === 'text').map((x) => x.text).join('\n') : '';
        out.outputs.push({ command: byId.get(b.tool_use_id), text });
      }
    }
  }
  return out;
}

module.exports = { ownerHere, HERE_MS, setAside, ownerSigns, SESSION_ID, ownSessionId, ownTranscript, transcriptOf, ranIn, startedAt, classifyRecord, readHumanInputs, formatStatus, currentTurn, WAKE_OPENING, RELAY_MARKER, TEST_MARKER, marked };
