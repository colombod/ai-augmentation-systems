// scripts/lib/usage.js — what the team has spent, from what a script can actually read (R-31 probe, R-34).
//
// The probe (phase 2): the Claude Code CLI has no usage subcommand, and hooks receive no usage
// figures. Two readings exist:
//   1. Session transcripts: every assistant message carries usage (input, cache creation, cache read,
//      output tokens) and its model. The format is undocumented, so the reader fails open and says so.
//      Streamed messages repeat one message id on several lines with the same usage: counted once.
//   2. The status line: Claude Code passes the statusLine command a JSON document whose rate_limits
//      field (subscribers only, after the first reply, while the API reports it) holds
//      seven_day.used_percentage and resets_at. Only a statusLine command sees it, so usage.js
//      statusline writes a snapshot a role session's status line can feed; nothing else reads it live.
// Tokens become cost-weighted "Sonnet 5.6 input equivalents": each kind of token a reply records, at
// its model's published price (RATES and the tables below); units are those divided by unit_tokens.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// The published price list, https://platform.claude.com/docs/en/about-claude/pricing, read 2026-12-24.
// A change to any figure here needs a new CACHE_VERSION below: the cache keeps weighted figures.
// Every model's output is 5 times its input price, a five-minute cache write 1.25 and a one-hour one 2.
const WEIGHT = { input: 1, cache_write_5m: 1.25, cache_write_1h: 2, output: 5 };
// Each model's input price as a ratio to Sonnet 5.6's (USD 2 per million input tokens).
const RATES = {
  'fable-5-2': 4, 'fable-5-1': 5, 'fable-5': 5, // USD 8, 10, 10
  'mythos-5-2': 4, 'mythos-5-1': 5, 'mythos-5': 5, // USD 8, 10, 10
  'opus-5-6': 2, 'opus-5-5': 2, // USD 4
  'opus-5': 2.5, 'opus-4-8': 2.5, 'opus-4-7': 2.5, 'opus-4-6': 2.5, 'opus-4-5': 2.5, // USD 5
  'opus-4-1': 7.5, 'opus-4': 7.5, // USD 15
  'sonnet-5-6': 1, 'sonnet-5-5': 1, 'sonnet-5': 1, // USD 2
  'sonnet-4-6': 1.5, 'sonnet-4-5': 1.5, 'sonnet-4': 1.5, // USD 3
  'haiku-5-5': 0.05, 'haiku-4-5': 0.5, // USD 0.10, 1
};
// A cache read, as a share of the model's input price: 0.1 unless named here (and for an unknown model).
const CACHE_READ = 0.1;
const CHEAPER_READ = {
  'fable-5-2': 0.025, 'fable-5-1': 0.025, 'mythos-5-2': 0.025, 'mythos-5-1': 0.025,
  'opus-5-6': 0.05, 'opus-5-5': 0.05, 'sonnet-5-6': 0.05, 'sonnet-5-5': 0.05,
};
// Haiku 5.5 alone costs more for a long prompt: USD 0.50 over 100,000 input tokens, cached included.
const LONG_PROMPT = { 'haiku-5-5': { over: 100000, rate: 0.25 } };
// Fast mode doubles every price, on these models only. US-only inference adds a tenth to every kind of
// token on Claude 4.6 and later, which is every model here but the older ones.
const FAST = ['fable-5-2', 'mythos-5-2', 'opus-5-6', 'opus-5-5', 'opus-5'];
const FAST_TIMES = 2;
const NO_US_PRICE = ['opus-4-5', 'opus-4-1', 'opus-4', 'sonnet-4-5', 'sonnet-4', 'haiku-4-5'];
const US_TIMES = 1.1;
// A family named without a version (a manifest's "opus") is the one Claude Code runs under that name.
const CURRENT = { fable: 'fable-5-2', mythos: 'mythos-5-2', opus: 'opus-5-6', sonnet: 'sonnet-5-6', haiku: 'haiku-5-5' };
const MODEL = Object.fromEntries(Object.entries(CURRENT).map(([family, id]) => [family, RATES[id]]));
const SNAPSHOT_MAX_AGE_MS = 6 * 3600e3;
const WEEK_MS = 7 * 24 * 3600e3;

const modelKind = (m) => (/fable|mythos|opus|haiku/i.exec(String(m || '')) || ['sonnet'])[0].toLowerCase();

// The table's name for a model as written by the API, Bedrock or Vertex ids, or a bare family; null
// when the table does not know it, never a guess from the family.
function versionOf(model) {
  const name = String(model || '').toLowerCase();
  const family = /^(fable|mythos|opus|sonnet|haiku)(\[1m\])?$/.exec(name);
  if (family) return CURRENT[family[1]];
  const id = /claude-((?:fable|mythos|opus|sonnet|haiku)-\d(?:-\d{1,2})?)(?=$|-\d{8}|-v\d|[@:[])/.exec(name);
  return id && Object.hasOwn(RATES, id[1]) ? id[1] : null;
}

const printable = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');
// a model's name as told to people: a cloud resource name is cut to its last part, and no account number stays
const shortName = (s) => printable(s).split('/').pop().replace(/\d{12}/g, '(number)');
// a cloud name that can stand for one region, whose price this table does not hold
const regionalName = (s) => /@|anthropic\./i.test(s) && !/(^|\/)global\.anthropic\./i.test(s);
// a field of a reply that changes its price, holding a value the table does not know; absent is the default
const strange = (value, ...known) => value !== undefined && value !== null && value !== '' && !known.includes(value);

// A reply's weighted tokens, and what had to be assumed to weigh it: whatever is not in the tables is
// counted at the nearest known price and named. A reply that lists its parts is the sum of them.
function priced(u, model) {
  const assumed = new Set();
  if (!u || typeof u !== 'object') return { w: 0, assumed: [] };
  let total = 0;
  for (const part of Array.isArray(u.iterations) && u.iterations.length ? u.iterations : [u]) {
    const n = (k, of = part) => (of && Number.isFinite(of[k]) ? of[k] : 0);
    const input = n('input_tokens');
    const output = n('output_tokens');
    const read = n('cache_read_input_tokens');
    const short = n('ephemeral_5m_input_tokens', part && part.cache_creation);
    const long = n('ephemeral_1h_input_tokens', part && part.cache_creation);
    const unrecorded = Math.max(0, n('cache_creation_input_tokens') - short - long);
    const prompt = input + short + long + unrecorded + read;
    if (!(prompt + output)) continue; // a part that used nothing costs nothing and names nothing
    const raw = String(part.model || model || '(no model name)');
    const name = shortName(raw);
    const id = versionOf(part.model || model);
    if (!id) assumed.add(name);
    else if (regionalName(raw)) assumed.add(`${name} (a regional cloud name, counted at the global price)`);
    if (unrecorded) assumed.add('cache writes of no recorded kind');
    if (strange(u.service_tier, 'standard')) assumed.add(`service tier ${printable(u.service_tier)}`);
    let times = 1;
    if (u.speed === 'fast') {
      times *= FAST_TIMES;
      if (!FAST.includes(id)) assumed.add(`fast mode on ${name}`);
    } else if (strange(u.speed, 'standard')) assumed.add(`speed ${printable(u.speed)}`);
    if (u.inference_geo === 'us') {
      times *= US_TIMES;
      if (!id || NO_US_PRICE.includes(id)) assumed.add(`US-only inference on ${name}`);
    } else if (strange(u.inference_geo, 'global', 'not_available')) assumed.add(`inference place ${printable(u.inference_geo)}`);
    const over = LONG_PROMPT[id];
    const rate = over && prompt > over.over ? over.rate : RATES[id || CURRENT.sonnet];
    total += times * rate * (input * WEIGHT.input + (short + unrecorded) * WEIGHT.cache_write_5m + long * WEIGHT.cache_write_1h
      + read * (CHEAPER_READ[id] || CACHE_READ) + output * WEIGHT.output);
  }
  return { w: total, assumed: [...assumed] };
}
const weighted = (u, model) => priced(u, model).w;

// A reply is [epoch seconds, weighted, id, assumed, web searches]. Two readings of one reply (streamed
// lines, or a copy a resumed session made) are one: first written, at its largest reading.
function sameReply(a, b) {
  const larger = b[1] >= a[1] ? b : a;
  return [Math.min(a[0], b[0]), larger[1], a[2], larger[3], Math.max(a[4], b[4])];
}

// One transcript file, read in chunks from `from.offset` (transcripts only grow), never whole: a file
// of any size is counted, and a scan cut short by the deadline resumes where it stopped. A streamed
// message repeats its id on several lines whose output_tokens grow, so the largest reading per id
// counts (PR 54 review I-3). Lines of one message are contiguous, so only the last id needs carrying
// across a resume.
// Returns { offset, msgs, tailId, unreadable, done }.
function scanFile(file, { from = null, deadline = Infinity, chunk = 1 << 20 } = {}) {
  const st = from && Array.isArray(from.msgs) ? { offset: from.offset || 0, msgs: from.msgs.map((m) => [...m]), tailId: from.tailId || null, unreadable: from.unreadable || 0 } : { offset: 0, msgs: [], tailId: null, unreadable: 0 };
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (err) { return { ...st, unreadable: st.unreadable + 1, done: true }; }
  const ids = new Map(st.tailId && st.msgs.length ? [[st.tailId, st.msgs.length - 1]] : []);
  const take = (line) => {
    if (!line.includes('"usage"')) return null;
    let r;
    try { r = JSON.parse(line); } catch (err) { return 'torn'; }
    const m = r && r.type === 'assistant' && r.message;
    if (!m || !m.usage || !r.timestamp) return null;
    const { w, assumed } = priced(m.usage, m.model);
    const key = m.id || r.requestId || r.uuid || null;
    const tools = m.usage.server_tool_use;
    const searches = tools && Number.isFinite(tools.web_search_requests) ? tools.web_search_requests : 0;
    const reply = [Math.floor(Date.parse(r.timestamp) / 1000), w, key, assumed, searches];
    if (key && ids.has(key)) { const i = ids.get(key); st.msgs[i] = sameReply(st.msgs[i], reply); return null; }
    st.msgs.push(reply);
    if (key) { ids.set(key, st.msgs.length - 1); st.tailId = key; }
    return null;
  };
  const buf = Buffer.alloc(chunk);
  let carry = Buffer.alloc(0);
  let pos = st.offset;
  let done = true;
  try {
    for (;;) {
      if (Date.now() > deadline) { done = false; break; }
      const n = fs.readSync(fd, buf, 0, chunk, pos);
      if (n <= 0) break;
      pos += n;
      let data = Buffer.concat([carry, buf.subarray(0, n)]);
      let nl;
      while ((nl = data.indexOf(10)) >= 0) {
        const line = data.subarray(0, nl).toString('utf8');
        data = data.subarray(nl + 1);
        st.offset += nl + 1;
        if (take(line) === 'torn') st.unreadable++;
      }
      // a partial last line is read again next time, from the offset of its start
      carry = Buffer.from(data);
    }
    // a whole last line with no newline yet counts now and is read again next time (its id dedups it)
    if (done && carry.length) take(carry.toString('utf8'));
  } finally { fs.closeSync(fd); }
  return { ...st, done };
}

// Every transcript beside the role sessions' known ones (earlier sessions of the same role directory
// share it), and their subagents' transcripts.
function transcriptFiles(root) {
  let roster = { instances: {} };
  try { roster = require('./roster.js').readRoster(root); } catch (err) { roster = { instances: {} }; }
  const dirs = new Set(Object.values(roster.instances || {}).map((e) => e && e.transcript_path).filter((p) => typeof p === 'string' && p).map((p) => path.dirname(p)));
  // and the folders of the roles that never registered, found as every reader finds them (lib/roster.js)
  try { const RO = require('./roster.js'); for (const e of Object.values(RO.current(root).instances)) if (e.read && !e.registered) for (const d of RO.transcriptDirs(e.role_dir)) dirs.add(d); } catch (err) { /* the roster's own */ }
  const files = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { continue; }
    for (const e of names) {
      if (e.isFile() && e.name.endsWith('.jsonl')) files.push(path.join(dir, e.name));
      else if (e.isDirectory()) {
        const sub = path.join(dir, e.name, 'subagents');
        try { for (const f of fs.readdirSync(sub)) if (f.endsWith('.jsonl')) files.push(path.join(sub, f)); } catch (err) { /* none */ }
      }
    }
  }
  return files;
}

const cacheFile = (root) => path.join(root, '.delivery', 'usage', 'transcripts.json');
const CACHE_VERSION = 5;
// the version at which the figures last changed: only a count older than this cannot be compared
const MEASURE_VERSION = 4;

// The measure changed with this version, so a total counted before cannot be compared with one counted
// now. Whoever first finds an older count leaves a note; `usage.js show` says it once.
const noticeFile = (root) => path.join(root, '.delivery', 'usage', `measure-${MEASURE_VERSION}.json`);
function noteMeasureChanged(root) {
  try { fs.writeFileSync(noticeFile(root), JSON.stringify({ pending: true }), { flag: 'wx' }); } catch (err) { /* already noted */ }
}
function takeMeasureNotice(root) {
  try {
    if (!JSON.parse(fs.readFileSync(noticeFile(root), 'utf8')).pending) return false;
    fs.writeFileSync(noticeFile(root), JSON.stringify({ pending: false }));
    return true;
  } catch (err) { return false; }
}

function saveCache(root, cache) {
  if (!root) return;
  try {
    fs.mkdirSync(path.dirname(cacheFile(root)), { recursive: true });
    const tmp = `${cacheFile(root)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, cacheFile(root));
  } catch (err) { /* a cache that cannot be written only costs a rescan */ }
}

// Weighted tokens of messages at or after `since` across the given files (default: the team's
// transcripts). Each file resumes from its cached offset when it only grew, and is rescanned when it
// shrank or was replaced. With a deadline (the hooks pass theirs), the scan stops in time, keeps what
// it read, and says the figure is partial; the cache is saved as it goes.
// A reply is counted once across the files. { tokens, files, messages, unreadable, partial, assumed,
// searches, note? }, assumed naming everything counted at an assumed price.
function tokensSince(root, since, { files, deadline = Infinity, chunk, seen } = {}) {
  const list = files || transcriptFiles(root);
  const t0 = (Date.parse(since || 0) || 0) / 1000;
  let cache = { v: CACHE_VERSION, files: {} };
  try { cache = JSON.parse(fs.readFileSync(cacheFile(root), 'utf8')); } catch (err) { cache = { v: CACHE_VERSION, files: {} }; }
  let outdated = false;
  if (!cache || cache.v !== CACHE_VERSION || typeof cache.files !== 'object') {
    outdated = !!cache && cache.v < MEASURE_VERSION;
    cache = { v: CACHE_VERSION, files: {} };
  }
  if (outdated) noteMeasureChanged(root);
  const replies = new Map();
  let tokens = 0;
  let messages = 0;
  let unreadable = 0;
  let partial = false;
  const assumed = new Set();
  let lastSave = Date.now();
  let dirty = outdated;
  for (const f of list) {
    let st;
    try { st = fs.statSync(f); } catch (err) { continue; }
    let c = cache.files[f];
    const grew = c && st.size >= c.offset && st.mtimeMs >= c.mtimeMs;
    if (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs || !c.done) {
      if (Date.now() > deadline) partial = true;
      else {
        const r = scanFile(f, { from: grew ? c : null, deadline, chunk });
        c = { size: st.size, mtimeMs: st.mtimeMs, ...r };
        cache.files[f] = c;
        dirty = true;
        if (!r.done) partial = true;
        if (Date.now() - lastSave > 300) { saveCache(root, cache); lastSave = Date.now(); dirty = false; }
      }
    }
    if (!c) continue;
    (c.msgs || []).forEach((r, i) => {
      const key = r[2] || `${f}:${i}`;
      replies.set(key, replies.has(key) ? sameReply(replies.get(key), r) : r);
    });
    unreadable += c.unreadable || 0;
  }
  let searches = 0;
  for (const [key, [t, w, , names, found]] of replies) {
    // `seen` holds the replies an earlier call counted or passed over: each belongs to that call alone
    if (seen) { if (seen.has(key)) continue; seen.add(key); }
    if (t < t0) continue;
    tokens += w;
    messages++;
    searches += found;
    for (const name of names) assumed.add(name);
  }
  if (dirty) saveCache(root, cache);
  const notes = [];
  if (!list.length) notes.push('no role transcripts are known yet (the roster records them)');
  if (partial) notes.push('partial: the scan ran out of time; the rest is read on the next check');
  return { tokens, files: list.length, messages, unreadable, partial, assumed: [...assumed].sort(), searches, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

// ---- every session on the project ----
// A session is on the project when it started in the project folder or below it, in a worktree git
// lists for the project, or in a role folder. Its transcript records the folder; the name of the
// directory the transcript lies in does not tell two folders apart, so it is never read as one.
// The folder of the first line that records one as its own field, however long the lines before it
// are: a session's first message can be large and written ahead of the folder. A "cwd" inside a
// message or a tool's input is not the session's.
function startFolder(file, chunk = 64 * 1024) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (err) { return null; }
  const folder = (line) => {
    if (!line.includes('"cwd"')) return null;
    try {
      const r = JSON.parse(line.toString('utf8'));
      return r && typeof r.cwd === 'string' && r.cwd ? r.cwd : null;
    } catch (err) { return null; }
  };
  try {
    const buf = Buffer.alloc(chunk);
    let parts = [];
    for (let pos = 0, n; (n = fs.readSync(fd, buf, 0, chunk, pos)) > 0; pos += n) {
      let from = 0;
      for (let nl; (nl = buf.subarray(0, n).indexOf(10, from)) >= 0; from = nl + 1) {
        const found = folder(Buffer.concat([...parts, buf.subarray(from, nl)]));
        if (found) return found;
        parts = [];
      }
      parts.push(Buffer.from(buf.subarray(from, n)));
    }
    return folder(Buffer.concat(parts));
  } catch (err) { return null; } finally { fs.closeSync(fd); }
}

// the real path, also of a folder that is gone: what still exists of it is resolved
function real(dir) {
  try { return fs.realpathSync(dir); } catch (err) {
    const up = path.dirname(dir);
    return up === dir ? dir : path.join(real(up), path.basename(dir));
  }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return null; } };

// The project's worktrees, when the project folder is itself one of them: a project folder inside a
// larger repository does not take that repository's checkouts.
function worktreesOf(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  try {
    const out = execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
    const dirs = out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9)));
    return dirs.includes(root) ? dirs : [];
  } catch (err) { return []; }
}

// 'roles', 'other', or null for a folder that is not this project's. The nearest project wins.
function placer(root, roster) {
  const top = real(path.resolve(root));
  const team = readJson(path.join(top, '.delivery', 'team', 'team.json'));
  // the folder the team's role folders are made in, beside the project
  const roleDirs = new Set();
  const teamDir = team && team.project ? path.join(path.dirname(top), `${team.project}-team`) : null;
  // unless a project of its own lives there under that name
  if (teamDir && !fs.existsSync(path.join(teamDir, '.delivery', 'team', 'team.json'))) roleDirs.add(teamDir);
  for (const dir of [...Object.values(roster.instances || {}).map((e) => e && e.role_dir), ...Object.values(roster.role_dirs || {})]) {
    if (typeof dir === 'string' && dir) roleDirs.add(real(path.resolve(top, dir)));
  }
  const trees = new Set(worktreesOf(top));
  return (cwd) => {
    let inTree = false;
    for (let dir = real(cwd); ; dir = path.dirname(dir)) {
      if (dir === top) return 'other';
      if (roleDirs.has(dir)) return 'roles';
      const marker = readJson(path.join(dir, '.delivery-role.json'));
      if (marker && marker.project_root) {
        if (real(marker.project_root) === top) return 'roles';
        break;
      }
      if (trees.has(dir)) inTree = true;
      else if (fs.existsSync(path.join(dir, '.delivery', 'team', 'team.json'))) break;
      if (path.dirname(dir) === dir) break;
    }
    return inTree ? 'other' : null;
  };
}

const dirEntries = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return []; } };
const transcriptsUnder = (dir) => dirEntries(dir).flatMap((e) => {
  if (e.isDirectory()) return transcriptsUnder(path.join(dir, e.name));
  return e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : [];
});

// The transcripts of the report's two lines: { roles, other, unplaced }, unplaced counting the
// transcripts that record no folder. Of a session that is not the project's, only the lines up to the
// first that records its folder are read, and nothing is kept. The budget does not use this: it counts transcriptFiles.
function projectFiles(root) {
  let roster = { instances: {} };
  try { roster = require('./roster.js').readRoster(root); } catch (err) { roster = { instances: {} }; }
  const named = new Set(Object.values(roster.instances || {}).map((e) => e && e.transcript_path).filter((p) => typeof p === 'string' && p));
  const known = new Set(transcriptFiles(root));
  const stores = new Set([path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')]);
  for (const p of named) if (path.basename(path.dirname(path.dirname(p))) === 'projects') stores.add(path.dirname(path.dirname(p)));
  const sessions = new Set([...known].filter((f) => path.basename(path.dirname(f)) !== 'subagents'));
  for (const store of stores) {
    for (const d of dirEntries(store)) {
      for (const e of dirEntries(path.join(store, d.name))) if (e.isFile() && e.name.endsWith('.jsonl')) sessions.add(path.join(store, d.name, e.name));
    }
  }
  const place = placer(root, roster);
  const lines = { roles: new Set(), other: new Set() };
  let unplaced = 0;
  for (const file of sessions) {
    const cwd = startFolder(file);
    let line;
    if (named.has(file) || (!cwd && known.has(file))) line = 'roles';
    else if (cwd) line = place(cwd);
    else unplaced++;
    if (!line) continue;
    lines[line].add(file);
    for (const sub of transcriptsUnder(path.join(file.slice(0, -'.jsonl'.length), 'subagents'))) lines[line].add(sub);
  }
  // a subagent left behind by a removed session goes by the folder it records itself: the directory it
  // lies in may be another project's too, so one that records none cannot be placed
  for (const f of known) {
    if (path.basename(path.dirname(f)) !== 'subagents' || fs.existsSync(`${path.dirname(path.dirname(f))}.jsonl`)) continue;
    const cwd = startFolder(f);
    if (!cwd) unplaced++;
    const line = cwd && place(cwd);
    if (line) lines[line].add(f);
  }
  return { roles: [...lines.roles], other: [...lines.other], unplaced };
}

// ---- the status line snapshot ----
const snapshotFile = (root) => path.join(root, '.delivery', 'usage', 'statusline.json');

// From the status line's JSON input: the weekly window, or null when the input has none.
function snapshotOf(input, now) {
  const w = input && input.rate_limits && input.rate_limits.seven_day;
  if (!w || !Number.isFinite(w.used_percentage) || !Number.isFinite(w.resets_at)) return null;
  return { seven_day: { used_percentage: w.used_percentage, resets_at: w.resets_at }, at: now || new Date().toISOString() };
}

function writeSnapshot(root, snap) {
  if (!root || !snap) return false;
  fs.mkdirSync(path.dirname(snapshotFile(root)), { recursive: true });
  const tmp = `${snapshotFile(root)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap));
  fs.renameSync(tmp, snapshotFile(root));
  return true;
}

// The weekly reading while it is fresh and its window has not reset; else null.
function readSnapshot(root, now) {
  let s;
  try { s = JSON.parse(fs.readFileSync(snapshotFile(root), 'utf8')); } catch (err) { return null; }
  const t = Date.parse(now || new Date().toISOString());
  const w = s && s.seven_day;
  if (!w || !Number.isFinite(w.used_percentage) || !Number.isFinite(w.resets_at)) return null;
  if (t - Date.parse(s.at) > SNAPSHOT_MAX_AGE_MS || w.resets_at * 1000 <= t) return null;
  return { usedPct: w.used_percentage, resetsAt: new Date(w.resets_at * 1000).toISOString(), periodStart: new Date(w.resets_at * 1000 - WEEK_MS).toISOString(), at: s.at };
}

module.exports = { weighted, takeMeasureNotice, scanFile, transcriptFiles, projectFiles, tokensSince, snapshotOf, writeSnapshot, readSnapshot, modelKind, WEIGHT, MODEL, WEEK_MS };
