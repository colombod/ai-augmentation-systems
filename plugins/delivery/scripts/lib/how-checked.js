// lib/how-checked.js — what a check's command did, for the asks of the product map (owner-map.js).
//
// Refused by default. "seen" is said only where every part of the command is known and it asks the product's own surface,
// as the planned check declares it: a program or a script that the surface names, or an address on its host. Asking for a
// version or a help text, a file, and a host that serves files are none. "tests" and "files" are said only of commands
// known to run tests or to read a file. Whatever else is "untold": this is no shell, and what it cannot read it does not guess.
const path = require('path');

const base = (w) => path.basename(String(w || ''));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- known test runs and file reads, for which a loose reading does ----------

const TEST_FILE = /(?:^|[._-])(?:tests?|spec)\.(?:[cm]?[jt]sx?|sh|py|rb)$|^(?:run-tests\.js|test_\w+\.py)$/;
const RUNNERS = new Set(['pytest', 'py.test', 'tox', 'nox', 'vitest', 'jest', 'mocha', 'ava', 'rspec', 'phpunit', 'karma', 'ctest']);
const PACKAGES = new Set(['npm', 'pnpm', 'yarn', 'bun']);
// the task may stand among others (mvn clean test), or is the first word after the program (go test)
const TASKS = new Set(['make', 'gmake', 'just', 'task', 'gradle', 'gradlew', 'mvn', 'mvnw', 'rake']);
const TOOLS = new Set(['go', 'cargo', 'dotnet', 'swift', 'mix', 'deno', 'bazel', 'flutter', 'sbt', 'lein', 'composer', 'playwright']);
const SCRIPTS = new Set(['node', 'deno', 'bun', 'python', 'python3', 'ruby', 'perl', 'php', 'bash', 'sh', 'zsh', 'dash']);
const READERS = new Set(['cat', 'head', 'tail', 'less', 'wc', 'sort', 'uniq', 'cut', 'diff', 'cmp', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq']);
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'jq']);
const PLAIN = new Set(['cd', 'echo', 'printf', 'tee', 'true', 'false', 'exit', 'set', 'export', 'mkdir', 'mktemp', 'rm', 'rmdir', 'cp', 'mv', 'ln', 'touch', 'chmod', 'sleep', 'date', 'read', 'readlink', 'basename', 'dirname', 'id', 'pwd', 'continue', 'break', 'return', 'wait', 'tr', 'ls', 'find', 'stat', 'test', '[', '[[']);
// asking a program what it is, not what it does
const isProbe = (args) => args.some((x) => /^(?:--?version|--?help|--usage|-h|-V)$/.test(x)) || /^(?:version|help)$/.test(args[0] || '') || (args.length === 1 && args[0] === '-v');

function isTestRun(given) {
  let w = given.slice();
  if (['npx', 'bunx'].includes(base(w[0]))) w = w.slice(1).filter((x, i, all) => i > 0 || !x.startsWith('-') || all.length === 1);
  else if (['bundle', 'poetry', 'pipenv', 'uv', 'pnpm', 'npm', 'yarn'].includes(base(w[0])) && ['exec', 'run'].includes(w[1]) && !/^(?:t|tst|test(?::\S+)?)$/.test(w[2] || '')) w = w.slice(2);
  const name = base(w[0]);
  const args = w.slice(1);
  if (!name || isProbe(args)) return false;
  const words = args.filter((x) => !x.startsWith('-'));
  if (RUNNERS.has(name) || TEST_FILE.test(name)) return true;
  if (name === 'cypress') return words[0] === 'run';
  if (PACKAGES.has(name) && /^(?:t|tst|test(?::\S+)?)$/.test((/^run(?:-script)?$/.test(words[0] || '') ? words[1] : words[0]) || '')) return true;
  if (TASKS.has(name)) return words.includes('test');
  if (TOOLS.has(name) && words[0] === 'test') return true;
  if (/^python[\d.]*$/.test(name) && args[0] === '-m') return /^(?:unittest|pytest|tox|nox)$/.test(args[1] || '');
  if (!SCRIPTS.has(name) && !/^python[\d.]*$/.test(name)) return false;
  if (name === 'node' && args.slice(0, args.findIndex((x) => !x.startsWith('-')) >>> 0).includes('--test')) return true;
  return TEST_FILE.test(base(args.find((x) => !x.startsWith('-')))) && !args.some((x) => /^(?:-e|-p|-c|--check|--eval|--print)$/.test(x));
}
const isPath = (x) => /[/.]\w|^[A-Z]{4,}$|^\w+file$/.test(x) && !/^\/(?:dev|proc|sys)\/|^\w+:\/\//.test(x);
function readsFile(w) {
  const name = base(w[0]);
  if (name === 'git') return ['show', 'cat-file'].includes(w.slice(1).find((x) => !x.startsWith('-'))) && w.some((x) => /^[^\s:]*:[^\s:]+$/.test(x));
  if (!READERS.has(name) || isProbe(w.slice(1)) && name !== 'head' && !w.some(isPath)) return false;
  const words = w.slice(1).filter((x) => !x.startsWith('-'));
  return words.slice(PATTERN_FIRST.has(name) && !w.some((x) => /^-[ef]$/.test(x)) ? 1 : 0).some(isPath);
}
// -> 'tests', 'files', 'mixed' (tests beside something unknown) or null
function looseKind(command) {
  let r;
  try { r = require('../../hooks/scripts/gate-commands.js').readCalls(String(command)); } catch (err) { return null; }
  if (r.unread || r.handed.length) return null;
  const kinds = r.calls.map((c) => { const w = c.map(String); return isTestRun(w) ? 'tests' : readsFile(w) ? 'files' : PLAIN.has(base(w[0])) || READERS.has(base(w[0])) || base(w[0]) === 'git' || /^\w+=/.test(w[0]) ? 'plain' : 'unknown'; });
  if (kinds.includes('tests')) return kinds.includes('unknown') ? 'mixed' : 'tests';
  return kinds.includes('files') && !kinds.includes('unknown') && !/<\(/.test(command) ? 'files' : null;
}

// ---------- a look at the product, for which every part has to be known ----------

// The command as [{ to, inner, calls: [[word]] }]: the parts joined by ; && or a new line, each a pipeline or v=$(...), whose
// words are { t: the text, vars: the variables in it }. null for anything else a shell knows: another redirection, a
// group, ||, a loop, a comment, a substitution elsewhere.
function parts(s, from = 0, end = null) {
  const out = [];
  let calls = [];
  let words = [];
  let word = null;
  let to = null;
  let i = from;
  const add = (t, v) => { word = word || { t: '', vars: [] }; word.t += t; if (v) word.vars.push(v); };
  const endWord = () => { if (word) words.push(word); word = null; };
  const endCall = () => { endWord(); if (!words.length) return false; calls.push(words); words = []; return true; };
  const endPart = () => {
    endWord();
    if (to) { if (words.length || calls.length) return false; out.push({ ...to, calls: [] }); to = null; return true; }
    if (!words.length) { return !calls.length; }
    endCall(); out.push({ calls }); calls = []; return true;
  };
  const variable = () => {
    const m = /^\$(?:(\w+|[?$#])|\{(\w+)\})/.exec(s.slice(i, i + 200));
    if (!m) return false;
    add(m[0], m[1] || m[2]); i += m[0].length; return true;
  };
  for (; i < s.length;) {
    const c = s[i];
    if (c === ')' && end === ')') return endPart() ? { out, at: i + 1 } : null;
    const assigned = /^(\w+)=("?)\$\($/.exec(`${!words.length && !calls.length && word ? word.t : ''}${s.slice(i, i + 2)}`) || /^(\w+)=("?)\$\($/.exec(`${!words.length && !calls.length && word ? word.t : ''}${s.slice(i, i + 3)}`);
    if (assigned && s[i + (assigned[2] ? 3 : 2)] !== '(') {
      const r = parts(s, i + (assigned[2] ? 3 : 2), ')');
      if (!r || (assigned[2] && s[r.at] !== '"')) return null;
      to = { to: assigned[1], inner: r.out }; word = null; i = r.at + (assigned[2] ? 1 : 0);
      if (i < s.length && !/[\s;&)]/.test(s[i])) return null;
      continue;
    }
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return null; add(s.slice(i + 1, e)); i = e + 1; continue; }
    if (c === '"') {
      add(''); i++;
      while (s[i] !== '"') {
        if (i >= s.length || s[i] === '`') return null;
        if (s[i] === '\\' && /["\\$`]/.test(s[i + 1] || '')) { add(s[i + 1]); i += 2; }
        else if (s[i] === '$' && /[\w{(?$#]/.test(s[i + 1] || '')) { if (!variable()) return null; }
        else { add(s[i]); i++; }
      }
      i++; continue;
    }
    if (c === '\\') { if (s[i + 1] === '\n') { endWord(); i += 2; continue; } if (i + 1 >= s.length) return null; add(s[i + 1]); i += 2; continue; }
    if (c === '$') { if (/[\w{(?$#'"]/.test(s[i + 1] || '')) { if (!variable()) return null; } else { add(c); i++; } continue; }
    if (!word) { const quiet = /^2>(?:&1|\s*\/dev\/null)(?=[\s;|&)]|$)/.exec(s.slice(i, i + 40)); if (quiet) { i += quiet[0].length; continue; } }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (s.startsWith('&&', i)) { if (!endPart() || !out.length) return null; i += 2; continue; }
    if (c === ';' || c === '\n') { if (!endPart()) return null; i++; continue; }
    if (c === '|' && s[i + 1] !== '|' && s[i + 1] !== '&') { if (to || !endCall()) return null; i++; continue; }
    if (/[|&()<>`]/.test(c) || (c === '#' && !word)) return null;
    add(c); i++;
  }
  return end || !endPart() ? null : { out, at: i };
}

// a variable that changes which program runs or what it loads
const LOADS = /^(?:PATH|NODE_OPTIONS|NODE_PATH|PYTHON\w*|RUBYOPT|PERL5\w*|BASH_ENV|ENV|IFS|LD_\w+|DYLD_\w+|HOME|\w*_?PROXY|CDPATH|CURL_HOME|WGETRC)$/i;
const ASSIGN = /^(\w+)=/;
// what passes on part of what it reads and says nothing of its own
function isFilter(call) {
  const [name, ...args] = call.map((w) => w.t);
  const values = { grep: 'ABCm', egrep: 'ABCm', fgrep: 'ABCm', head: 'nc', tail: 'nc', cut: 'dfc', sort: 'tk', cat: '', uniq: '', jq: '', sed: '', tr: '' }[name];
  if (values === undefined) return false;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (!/^-./.test(args[i])) words.push(args[i]);
    else if (values && new RegExp(`^-[${values}]$`).test(args[i])) i++;
  }
  const flags = args.filter((x) => /^-./.test(x));
  if (/grep$/.test(name)) return words.length === 1 && flags.every((x) => /^-(?:[EFPinowvxh]+|[ABCm]\d*)$/.test(x));
  if (name === 'jq') return words.length === 1 && /^\s*\./.test(words[0]) && !words[0].includes('"') && flags.every((x) => /^-[rcSM]+$/.test(x));
  if (name === 'sed') return words.length === 1 && /^\d+(?:,(?:\d+|\$))?p$/.test(words[0]) && flags.join() === '-n';
  if (name === 'tr') return words.length > 0 && words.length < 3;
  if (name === 'sort') return !words.length && flags.every((x) => /^-(?:[bdfgHhnrtkuV]+|[tk].+)$/.test(x));
  return !words.length && flags.every((x) => /^-(?:[a-zA-Z]+|[ncdf].*|\d+)$/.test(x));
}

// these are never the product, whatever words the surface is described with
const NEVER = new Set([...PLAIN, ...READERS, ...SCRIPTS, ...PACKAGES, ...TASKS, ...TOOLS, ...RUNNERS, 'git', 'gh', 'command', 'which', 'type', 'whereis', 'hash', 'env', 'sudo', 'xargs', 'eval', 'source', '.', ':', 'docker', 'podman', 'ssh', 'npx', 'uv', 'uname', 'hostname', 'whoami', 'curl', 'wget', 'file', 'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in', 'function', 'time', '!', '{', '}', 'alias', 'unset', 'local', 'declare', 'exec', 'trap', 'seq', 'yes', 'more', 'nl', 'od', 'xxd', 'strings', 'tac', 'rev', 'paste', 'column', 'open', 'the', 'and']);
const FILE_HOST = /(?:^|\.)(?:githubusercontent\.com|github\.com|github\.io|gitlab\.com|bitbucket\.org|jsdelivr\.net|unpkg\.com|statically\.io|githack\.com|pastebin\.com)$/i;
const FILE_PATH = /\/(?:raw|blob)\/|\.(?:md|rst|adoc|txt)$/i;

const named = (x, app) => x.length > 1 && new RegExp(`(?:^|[^\\w.-])${esc(x)}(?![\\w-]|\\.\\w)`).test(app);
// A program is named where the description gives a command, not by any word of it: in backticks, after "run" or "$", as a path, as
// the whole of it, or first in the list after a colon ("the shop command: shop show, shop buy").
function programsOf(app) {
  const list = (/:(?!\/\/|\d)([^]*)/.exec(app) || ['', ''])[1].split(/[,;|(]|\s(?:and|or)\s/);
  const first = [...list, ...[...app.matchAll(/`([^`]+)`|\brun\s+(\S+)|\$\s+(\S+)/g)].map((m) => m[1] || m[2] || m[3]), ...(app.match(/(?:^|\s)[.~]?\/[\w./~-]+/g) || []), ...(/\s/.test(app.trim()) ? [] : [app])];
  return new Set(first.map((x) => base(x.trim().split(/\s/)[0].replace(/^`|[`.,;:)]+$/g, ''))).filter(Boolean));
}
function hostsOf(surface) {
  const app = String(surface.app || '');
  const all = [...String(surface.host || '').split(/[\s,;()]+/), ...(app.match(/https?:\/\/[^\s"'<>),;]+/g) || []), ...(app.match(/[\w.-]+:\d{2,5}\b/g) || [])];
  return new Set(all.map((x) => { try { return new URL(/^https?:\/\//.test(x) ? x : `http://${x}`).host.replace(/\.$/, ''); } catch (err) { return ''; } }).filter(Boolean));
}
function asksAddress(name, args, surface) {
  const urls = [];
  let printed = name === 'curl';
  const flags = name === 'curl' ? /^(?:-[sSfLkgv46]+|--(?:silent|show-error|fail|fail-with-body|location|insecure|compressed|verbose|no-progress-meter))$/ : /^(?:-q|-nv|--quiet|--no-verbose)$/;
  const values = name === 'curl' ? /^(?:-[sSfLk]*[HdmXu]|--(?:header|data|json|request|max-time|connect-timeout|retry|user))$/ : /^(?:-T|--timeout|--header)$/;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (name === 'wget' && /^-q?O$/.test(x) && args[i + 1] === '-') { printed = true; i++; }
    else if (name === 'wget' && /^(?:-q?O-|--output-document=-)$/.test(x)) printed = true;
    else if (flags.test(x)) continue;
    else if (values.test(x)) { i++; if (/X$|--request/.test(x) && /^head$/i.test(args[i] || '')) return false; }
    else if (/^-/.test(x)) return false;
    else urls.push(x);
  }
  const hosts = hostsOf(surface);
  return printed && urls.length > 0 && urls.every((x) => {
    let u;
    try { u = new URL(/^\w+:/.test(x) && !/^[\w.-]+:\d/.test(x) ? x : `http://${x}`); } catch (err) { return false; }
    return /^https?:$/.test(u.protocol) && hosts.has(u.host) && !FILE_HOST.test(u.hostname) && !FILE_PATH.test(u.pathname) && !/[{}[\]]/.test(x);
  });
}
function asksSurface(call, surface) {
  let words = call;
  while (words.length && ASSIGN.test(words[0].t)) { if (LOADS.test(ASSIGN.exec(words[0].t)[1])) return false; words = words.slice(1); }
  if (words.length > 2 && words[0].t === 'timeout' && /^\d+[smh]?$/.test(words[1].t)) words = words.slice(2);
  if (!words.length) return false;
  const text = words.map((w) => w.t);
  const app = String(surface.app || '');
  const name = base(text[0]);
  if (isTestRun(text)) return false;
  if (name === 'curl' || name === 'wget') return text[0] === name && asksAddress(name, text.slice(1), surface);
  // a script, by the name of its file; a program started from its source or as a module, where the surface says so whole
  let at = 1;
  let own = !NEVER.has(name) && !/\$/.test(name) && (programsOf(app).has(name) || (/\.\w+$/.test(name) && named(name, app)));
  if (SCRIPTS.has(name)) { own = /^[^-$][^$]*\.\w+$/.test(base(text[1])) && !text[1].startsWith('-') && named(base(text[1]), app); at = 2; }
  if (!own && ((/^python[\d.]*$/.test(name) && text[1] === '-m') || (['go', 'cargo', 'deno', 'dotnet'].includes(name) && text[1] === 'run'))) { at = name === 'cargo' || name === 'dotnet' ? 2 : 3; own = text.length >= at && named(text.slice(0, at).join(' '), app); }
  return own && !isProbe(text.slice(at).filter((x) => x !== '--'));
}

// -> null, or the lines the command prints of its own beside the look, as patterns. held: the variables that hold a look.
function lookIn(list, surface) {
  const held = new Set();
  const set = new Set();
  const own = [];
  let seen = false;
  for (const p of list) {
    if (p.to) {
      if (LOADS.test(p.to) || set.has(p.to)) return null;
      set.add(p.to);
      const quiet = p.inner.length === 1 && p.inner[0].calls && p.inner[0].calls.length === 1 && /^(?:mktemp|pwd|date)$/.test(p.inner[0].calls[0][0].t);
      if (quiet) continue;
      const r = lookIn(p.inner, surface);
      if (!r || r.length) return null;
      held.add(p.to);
      continue;
    }
    const [first, ...rest] = p.calls;
    const name = first[0].t;
    if (asksSurface(first, surface)) { if (!rest.every(isFilter)) return null; seen = true; continue; }
    if (name === 'echo' || name === 'printf') {
      if (first.some((w) => w.vars.some((v) => held.has(v)))) { if (!rest.every(isFilter)) return null; seen = true; }
      else if (rest.length) return null;
      const text = first.slice(1).filter((w) => !(name === 'echo' && /^-[neE]+$/.test(w.t)));
      // what it prints beside what it holds, or would where that is empty
      const bare = (w) => w.vars.filter((v) => held.has(v)).reduce((t, v) => t.replace(new RegExp(`\\$(?:${v}\\b|\\{${v}\\})`, 'g'), ''), w.t);
      const shown = text.map(bare).join(' ').replace(/%s/g, '').split(/\\n|\n/).map((x) => x.trim()).filter((x) => x && !/^(?:\$\{?\w+\}?\s*)+$/.test(x));
      if (text.some((w) => w.vars.length && !w.vars.some((v) => held.has(v))) && shown.length === 0) return null;
      own.push(...shown.map((x) => new RegExp(`^${esc(x).replace(/\\\$(?:\w+|\\[?$#]|\\\{\w+\\\})/g, '.*')}$`)));
      continue;
    }
    if (rest.length) return null;
    if (first.every((w) => ASSIGN.test(w.t))) {
      for (const w of first) { const v = ASSIGN.exec(w.t)[1]; if (LOADS.test(v) || set.has(v)) return null; set.add(v); }
      continue;
    }
    if (name === 'export') { if (!first.slice(1).every((w) => ASSIGN.test(w.t) && !LOADS.test(ASSIGN.exec(w.t)[1]) && !held.has(ASSIGN.exec(w.t)[1]))) return null; continue; }
    if (!['cd', 'set', 'sleep', 'true'].includes(name)) return null;
  }
  return seen ? own : null;
}

// what a kept output holds -> { command, printed }: the command it begins with, and what that printed. The runner's own form
// (verify-run.js) has lines about the run between the two.
function outputOf(text) {
  if (!text.startsWith('$ ')) return null;
  const head = /\nsha: [0-9a-f]{7,40}\n/.exec(text);
  const at = text.indexOf('\n--- stdout ---\n');
  if (head && at > head.index) return { command: text.slice(2, head.index).trim(), printed: text.slice(at + 16).split(/\n?--- stderr ---\n/)[0], all: text.slice(at + 16) };
  const line = text.indexOf('\n');
  return { command: (line < 0 ? text : text.slice(0, line)).slice(2).trim(), printed: line < 0 ? '' : text.slice(line + 1) };
}

// what a program that could not run or reach the product says of itself: a line of it is nothing the product printed
const FAILED = [/^(?:curl|wget|timeout): /, /^(?:\S*\/)?(?:sh|bash|dash|zsh): .*not found$/, /^% Total\b/, /^Dload\s/,
  /^\* (?:Trying |connect to |Closing connection|Host .* was resolved|IPv[46]: |Immediate connect)/i];
// one such line anywhere is enough, whatever else was printed: strict on purpose
const BROKE = /connection refused|failed to connect|could not resolve|command not found|no such file or directory|permission denied|cannot find module|(?:^|[\s\d])curl: \(\d+\)|^\s*wget: /im;
// what curl -v says of the exchange, beside what came back
const VERBOSE = /\bcurl(?=\s)[^|;&\n]*?\s(?:-[a-zA-Z]*v[a-zA-Z]*|--verbose)(?=\s|$)/;
const EXCHANGE = /^(?:[*>{}]|<(?:\s|$))/;
// a row of curl's progress table, four number columns or more and nothing else, or what curl -v says right after it
const PROGRESS = /^(?:[\d.]+[kMGTP]?\s+){4,}[\d:.\s\-hmsdkMGTP]*(?:[*<>{}].*)?$/;
// what wget says of itself, and how it says that nothing came
const WGET = /^(?:--\d{4}-|\d{4}-\d\d-\d\d [\d:]{8} (?:URL:|\(|ERROR )|Resolving |Connecting to |Reusing existing |HTTP request sent|Length: |Saving to: |Location: |\d+K[\s.]|https?:\/\/\S+:$)/;
const WGET_FAILED = /\bread error\b|^\s*giving up\b/im;
// a line the command's own programs wrote about themselves
const aboutItself = (command) => {
  const its = [...FAILED, ...(/\bcurl\s/.test(command) ? [PROGRESS] : []), ...(VERBOSE.test(command) ? [EXCHANGE] : []), ...(/\bwget\s/.test(command) ? [WGET] : [])];
  return (l) => its.some((x) => x.test(l));
};

// -> { kind: 'seen' | 'tests' | 'files' } or { kind: 'untold', why }. printed: what the command printed, null when not kept.
function howChecked(command, printed, surface, all = printed) {
  const kind = looseKind(command);
  if (kind === 'tests' || kind === 'files') return { kind };
  if (kind === 'mixed') return { kind: 'untold', why: 'ran tests and something else' };
  const p = parts(String(command));
  const own = p && lookIn(p.out, surface || {});
  if (!own) return { kind: 'untold', why: `ran "${String(command).split('\n')[0].slice(0, 80)}"` };
  if (BROKE.test(all || '') || (/\bwget\s/.test(command) && WGET_FAILED.test(all || ''))) return { kind: 'untold', why: 'could not run or reach something' };
  const its = aboutItself(command);
  const kept = String(printed || '').split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !own.some((x) => x.test(l)) && !its(l));
  return kept.length ? { kind: 'seen' } : { kind: 'untold', why: 'kept nothing that the product printed' };
}

module.exports = { howChecked, outputOf };
