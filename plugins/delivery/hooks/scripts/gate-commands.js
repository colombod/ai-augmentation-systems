// hooks/scripts/gate-commands.js — the plain commands inside a shell command line, for the role gate
// (role-gate.js) and the dry-run check (scripts/lib/check-command.js).
//
// Two steps. open() reads the line as the shell nests it, which lane.js's flat reading of quotes cannot: comments are
// dropped (an apostrophe in one hid the next line), here-document bodies are taken out, and each $(...), <(...) and
// backtick is taken out whole, to be read as a script of its own. What is left holds plain words and plain quotes, and
// lane.js's word reading, unchanged, splits it into calls.
//
// A ${...} is one unit, whatever quote, # or bracket it holds, and a subshell's brackets become { and }, so no bracket is
// left on a word.
//
// Read: every command of a chain, a pipeline, a loop or a subshell; behind VAR=x, env, timeout, nohup, xargs and the
// other wrappers lane.js lists; inside bash -c '...', eval, $(...) and backticks, those of an unquoted here-document
// included; in a here-document or an echo that a shell reads as its script (its own pipeline's, not one
// printed elsewhere in the line); in a trap; across a line continuation.
// The body of a here-document is otherwise data, and so is a comment.
// Not read (this is not a shell): a command word or subcommand held in a variable or a substitution ($GH pr merge), an
// alias or a function called later, a script file, code given to another interpreter (python -c, node -e), find -exec,
// ssh, a here-string, a here-document given to a whole group or loop, and a script that reaches a shell another way:
// printf ... | bash (text printf builds from its format), bash /dev/stdin <<E, source /dev/stdin <<E, . <(echo ...).
// A line whose quotes or brackets do not close is said to be unread: a shell refuses it too.
const path = require('path');
const L = require('./lane.js');

const MAX_DEPTH = 8; // scripts inside scripts
const MAX_NEST = 60; // brackets inside brackets while looking for one's end
const base = (w) => path.basename(String(w || ''));
const SUB = '$__sub'; // stands for a substitution's output: a word that is not literal
// the two questions a push is commonly built with, whose answer the gate can look up; any other stays SUB
const said = (script) => (/^\s*pwd(?:\s+-[LP])?\s*$/.test(script) ? '${PWD}'
  : /^\s*git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(?:-q\s+|--quiet\s+)?--short\s+HEAD)\s*$/.test(script) ? '${__branch}' : SUB);
const IN = '__in'; // a subshell's ( and ): a cd inside it ends with it
const OUT = '__out';
const HERE = '__here_'; // a here-document's word in the flat text: __here_<n> is bodies[n]

// whether the next word is a command's first: nothing but keywords since the last separator
const commandNext = (flat) => {
  const tail = flat.slice(-200);
  return /^\s*(?:(?:do|then|else|elif|if|while|until|time|!|\{)\s+)*$/.test(tail.slice(Math.max(...[...';&|(\n'].map((x) => tail.lastIndexOf(x))) + 1));
};

// The text with comments, here-document bodies and substitutions taken out.
// -> { flat, subs: [script], bodies: [text of each here-document], unread }
function open(text) {
  const s = text;
  const top = { subs: [], bodies: [], unread: false, comment: false };
  // the end of a backtick at i, its body with the escapes the shell takes off
  const tick = (i, sink) => {
    let body = '';
    let j = i + 1;
    for (; j < s.length && s[j] !== '`'; j++) { if (s[j] === '\\' && /[\\`$]/.test(s[j + 1] || '')) j++; body += s[j]; }
    if (j >= s.length) top.unread = true;
    if (sink) sink.push(body);
    return j + 1;
  };
  // the end of $(...) or <(...) whose "(" is at i
  const paren = (i, sink, nest) => {
    const r = commands(i + 1, ')', null, nest + 1);
    if (sink) sink.push(s.slice(i + 1, r.closed ? r.at - 1 : r.at));
    return r.at;
  };
  // ((...)) at i: where it ends, or -1 when it is no arithmetic. Its << is a shift, not a here-document.
  const arithmetic = (i, end) => {
    let d = 0;
    const stop = Math.min(end, i + 2000);
    for (let j = i; j < stop; j++) {
      if (s[j] === '(') d++;
      else if (s[j] === ')' && --d === 0) return s[j - 1] === ')' ? j + 1 : -1;
      else if (s[j] === '\n') return -1;
    }
    return -1;
  };
  // the end of ${...} whose "{" is at i, or -1. In double quotes a ' is plain text, but not in a pattern (# % / ^ ,).
  const param = (i, inDouble, sink, nest) => {
    if (nest > MAX_NEST) return -1;
    let j = i + 1;
    while (/[\w!#@*?$-]/.test(s[j] || '') && !(s[j] === '#' && j > i + 1) && !(s[j] === '-' && j > i + 1)) j++;
    if (s[j] === '[') { const e = s.indexOf(']', j); if (e < 0) return -1; j = e + 1; }
    const single = !inDouble || /[#%/^,]/.test(s[j] || '');
    let dq = false;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') j += 2;
      else if (c === '`') j = tick(j, sink);
      else if (c === '$' && s[j + 1] === '(') j = paren(j + 1, sink, nest);
      else if (c === '$' && s[j + 1] === '{') { j = param(j + 1, inDouble || dq, sink, nest + 1); if (j < 0) return -1; }
      else if (c === '"') { dq = !dq; j++; }
      else if (c === "'" && single && !dq) { const e = s.indexOf("'", j + 1); if (e < 0) return -1; j = e + 1; }
      else if (c === '}' && !dq) return j + 1;
      else j++;
    }
    return -1;
  };
  // a plain ${name} stays as written, so a reader of the words still sees which variable it is
  const paramText = (a, b) => { const t = s.slice(a, b); return /^\$\{\w+\}$/.test(t) ? t : SUB; };
  // the substitutions of text the shell expands and does not otherwise read (a here-document's body, arithmetic)
  const expand = (i, end, sink, nest) => {
    while (i < end) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '`') i = tick(i, sink);
      else if (s[i] === '$' && s[i + 1] === '(') i = paren(i + 1, sink, nest);
      else i++;
    }
  };
  // commands from i to the closing bracket (end ")") or the end of the text; sink null: only the end is wanted
  function commands(i, end, sink, nest) {
    let flat = '';
    if (nest > MAX_NEST) { top.unread = true; return { at: s.length, flat, closed: false }; }
    let depth = 0;
    let cases = 0;
    let pending = [];
    let escaped = -1; // how long flat was after the last escaped character
    const wordStart = () => flat === '' || (/[\s;&|<>]/.test(flat[flat.length - 1]) && flat.length !== escaped);
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        if (s[i + 1] === '\n') { i += 2; continue; }
        if (s[i + 1] === '\r' && s[i + 2] === '\n') { i += 3; continue; }
        flat += s.slice(i, i + 2); i += 2; escaped = flat.length; continue;
      }
      if (c === '#' && wordStart()) { top.comment = true; while (i < s.length && s[i] !== '\n') i++; continue; }
      if (c === "'" || (c === '$' && s[i + 1] === "'")) {
        const ansi = c === '$';
        let j = i + (ansi ? 2 : 1);
        let body = '';
        for (; j < s.length && s[j] !== "'"; j++) { if (ansi && s[j] === '\\') { j++; body += { n: '\n', t: '\t' }[s[j]] || s[j] || ''; } else body += s[j]; }
        if (j >= s.length) top.unread = true;
        flat += ansi ? `'${body.replace(/'/g, "'\\''")}'` : `'${body}'`;
        i = j + 1; continue;
      }
      if (c === '"') {
        flat += '"'; i++;
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\') { if (s[i + 1] !== '\n') flat += s.slice(i, i + 2); i += 2; }
          else if (s[i] === '`') { i = tick(i, sink); flat += SUB; }
          else if (s[i] === '$' && s[i + 1] === '(') {
            const a = s[i + 2] === '(' ? arithmetic(i + 1, s.length) : -1;
            if (a > 0) { expand(i + 3, a, sink, nest); i = a; flat += SUB; } else { const from = i + 2; i = paren(i + 1, sink, nest); flat += said(s.slice(from, i - 1)); }
          } else if (s[i] === '$' && s[i + 1] === '{') {
            const a = param(i + 1, true, sink, nest);
            if (a < 0) { top.unread = true; flat += s[i++]; } else { flat += paramText(i, a); i = a; }
          } else flat += s[i++];
        }
        if (i >= s.length) top.unread = true;
        flat += '"'; i++; continue;
      }
      if (c === '`') { i = tick(i, sink); flat += SUB; continue; }
      if (c === '$' && s[i + 1] === '{') {
        const a = param(i + 1, false, sink, nest);
        if (a < 0) top.unread = true; else { flat += paramText(i, a); i = a; continue; }
      }
      // the old arithmetic $[...], and an array's index: a << in one is a shift
      if (c === '[' && /[\w$]/.test(s[i - 1] || '')) {
        const e = /^\[[^\]\n;'"]*<<[^\]\n;'"]*\]/.exec(s.slice(i, i + 200));
        if (e) { expand(i, i + e[0].length, sink, nest); i += e[0].length; flat += SUB; continue; }
      }
      if (c === '(' && s[i + 1] === '(') {
        const a = arithmetic(i, s.length);
        if (a > 0) { expand(i + 2, a, sink, nest); i = a; flat += SUB; continue; }
      }
      if ((c === '$' || c === '<' || c === '>') && s[i + 1] === '(') {
        const a = c === '$' && s[i + 2] === '(' ? arithmetic(i + 1, s.length) : -1;
        if (a > 0) { expand(i + 3, a, sink, nest); i = a; flat += SUB; } else { const from = i + 2; i = paren(i + 1, sink, nest); flat += c === '$' ? said(s.slice(from, i - 1)) : SUB; }
        continue;
      }
      if (c === '<' && s[i + 1] === '<') {
        if (s[i + 2] === '<') { flat += '<<<'; i += 3; continue; }
        const from = i;
        i += 2;
        const tabs = s[i] === '-';
        if (tabs) i++;
        while (s[i] === ' ' || s[i] === '\t') i++;
        let word = '';
        let quoted = false;
        let q = null;
        for (; i < s.length; i++) {
          const d = s[i];
          if (q) { if (d === q) q = null; else word += d; continue; }
          if (d === "'" || d === '"') { q = d; quoted = true; continue; }
          if (d === '\\') { quoted = true; if (i + 1 < s.length) word += s[++i]; continue; }
          if (/\s/.test(d) || ';|&<>()'.includes(d)) break;
          word += d;
        }
        if (word || quoted) { flat += `<<${HERE}${top.bodies.length + pending.length} `; pending.push({ word, tabs, quoted }); } else flat += s.slice(from, i);
        continue;
      }
      if (c === '\n') {
        flat += /[^|\\]\|\s*$/.test(flat.slice(-20)) ? ' ' : c; i++; // a line ending in | goes on
        for (const h of pending) {
          const at = i;
          let stop = -1;
          while (i < s.length) {
            const nl = s.indexOf('\n', i);
            const e = nl < 0 ? s.length : nl;
            const line = s.slice(i, e);
            if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.word) { stop = i; i = e; break; }
            i = nl < 0 ? s.length : nl + 1;
          }
          if (stop < 0) { top.unread = true; stop = s.length; }
          if (sink) top.bodies.push(s.slice(at, stop));
          if (!h.quoted) expand(at, stop, sink, nest);
          if (s[i] === '\n' && h !== pending[pending.length - 1]) i++;
        }
        pending = [];
        continue;
      }
      // a case arm's ")" closes nothing
      if ((c === 'c' || c === 'e') && wordStart()) {
        const w = /^(?:case|esac)(?=[\s;&|)]|$)/.exec(s.slice(i, i + 5));
        if (w && w[0] === 'case' && commandNext(flat)) cases++;
        if (w && w[0] === 'esac' && cases) cases--;
      }
      // name=( ... ): a list of words, not commands
      if (c === '(' && s[i - 1] === '=' && /\w\+?=$/.test(flat.slice(-3))) { i = commands(i + 1, ')', sink, nest + 1).at; flat += SUB; continue; }
      if (c === '(') { depth++; flat += ` { ${IN};`; i++; continue; }
      if (c === ')') {
        if (depth) { depth--; flat += `;${OUT};};`; i++; continue; }
        if (end === ')' && !cases) return { at: i + 1, flat, closed: true };
        flat += ';'; i++; continue;
      }
      if (c === '|' && s[i + 1] === '&') { flat += '|'; i += 2; continue; }
      flat += c; i++;
    }
    if (end || pending.length) top.unread = true;
    return { at: s.length, flat, closed: false };
  }
  const r = commands(0, null, top.subs, 0);
  return { flat: r.flat, subs: top.subs, bodies: top.bodies, comment: top.comment, unread: top.unread };
}

const HERE_WORD = new RegExp(`<<${HERE}(\\d+)`, 'g');
// lane.js's stripGrammar takes ) and } off the end of every word; here only a bracket that is a word of its own is
// grammar, and a quoted text keeps its last one ('echo $(date)'). It drops an empty word too, which
// `--assignee ""` means.
const KEEP = '\u0001';
const grammar = (words) => L.stripGrammar(words.map((w) => (w === '' || (/[)}]$/.test(w) && !/^[)}]+$/.test(w)) ? w + KEEP : w))).map((w) => (w.endsWith(KEEP) ? w.slice(0, -1) : w));
// a -c text that is nothing but variables and substitutions: what it runs is not written in the line
const UNWRITTEN = /^(?:\s*\$(?:\{\w+\}|\w+|[@*]))+\s*$/;
// what a shell call runs: { script, rest: the words after it, noexec: -n } for -c, { file } for a script file, neither when it reads its input (-s too)
function shellArgs(words) {
  let i = 1;
  let c = false;
  let input = false;
  let noexec = false;
  for (; i < words.length && /^[-+]./.test(words[i]); i++) {
    const w = words[i];
    if (w === '--') { i++; break; }
    if (w.startsWith('--')) { if (/^--(?:rcfile|init-file)$/.test(w)) i++; continue; }
    if (w[0] === '-' && w.includes('c')) c = true;
    if (w[0] === '-' && w.includes('s')) input = true;
    if (w[0] === '-' && w.includes('n')) noexec = true;
    if (/[oO]$/.test(w)) i++;
  }
  if (c) return { script: words[i] === undefined ? '' : words[i], rest: words.slice(i + 1), noexec };
  return { file: !input && words[i] !== undefined && words[i] !== '-' };
}

// whether the flat text expands anything outside single quotes: a variable, or a substitution (SUB in the flat text)
function expands(flat) {
  let q = null;
  for (let i = 0; i < flat.length; i++) {
    const c = flat[i];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '"') q = q ? null : '"';
    else if (c === "'" && !q) q = "'";
    else if (c === '$' && /[\w{(@*#?$![-]/.test(flat[i + 1] || '')) return true;
  }
  return false;
}

// -> { calls: [[word, ...], ...], handed, unread, lone }: handed is, for each sh, bash, dash or zsh -c whose text is
// not written out, the words after it: the name the text is given (often the script it was read from) and its arguments.
// They are no calls; only the deploy check reads them. In the rest: quotes and redirections taken out. lone is the one of the calls that is
// the whole line, written as it runs (no other command, separator, comment, redirection, here-document, assignment,
// wrapper, variable or substitution), or null. A call xargs or parallel feeds has
// fed = true: it gets more words than are written here. A call after a cd has cds: the folders cd (or env -C) was given, in order,
// '-' for one that is not written out; one with GIT_ variables in front has env: those. Neither is listed with the words,
// so a call still compares as its words.
function readCalls(command, depth = 0, from = []) {
  if (depth > MAX_DEPTH) return { calls: [], handed: [], unread: true };
  const { flat, subs, bodies, comment, unread: broken } = open(String(command == null ? '' : command));
  const calls = [];
  const handed = [];
  let unread = broken;
  let cds = from;
  const shells = [];
  const inner = (script, at = cds) => { const r = readCalls(script, depth + 1, at); calls.push(...r.calls); handed.push(...r.handed); if (r.unread) unread = true; };
  // what a shell with no script of its own reads: what its pipeline printed so far. When the pipeline holds a group or
  // a loop, which of the texts reaches it is not followed: all of them so far count.
  const every = [];
  let piped = [];
  let grouped = false;
  const parts = L.splitWithOps(flat);
  const only = !comment && parts.length === 1 && parts[0].text === flat.trim() && !expands(flat) ? parts[0].text : null;
  let lone = null;
  for (const { text, op } of parts) {
    if (op !== '|') piped = [];
    const all = grammar(L.argWords(text));
    const words = L.commandWords(all);
    const group = /^(?:[{}]|while|until|for|if|case|done|fi|esac)(?![\w-])/.test(text);
    if (op === '|' && group) grouped = true;
    const said = [...text.matchAll(HERE_WORD)].map((m) => bodies[Number(m[1])]).filter((x) => x !== undefined);
    const own = said.length ? [said[said.length - 1]] : null; // a here-document takes the pipe's place
    if (words.length && /^(?:echo|printf)$/.test(base(words[0]))) said.push(words.slice(1).join(' '));
    every.push(...said);
    piped.push(...said);
    if (/^(?:done|fi|esac)\b|^[}]/.test(text)) piped = [...every];
    if (!words.length) continue;
    if (words[0] === IN) { shells.push(cds); continue; }
    if (words[0] === OUT) { cds = shells.pop() || cds; continue; }
    const name = base(words[0]);
    if (/^(?:cd|pushd|popd)$/.test(words[0])) cds = [...cds, words[0] === 'popd' ? '-' : words.slice(1).filter((w) => w === '-' || w[0] !== '-')[0] || '~'];
    // the folder env runs its command in counts as one more cd, for that command alone
    const lead = all.slice(0, Math.max(0, all.length - words.length));
    const at = lead.some((w) => base(w) === 'env') ? lead.reduce((to, w, i) => { const m = /^(?:-C|--chdir(?:=|$))(.*)$/.exec(w); return m ? [...to, m[1] || lead[i + 1]] : to; }, cds) : cds;
    if (at.length && !/^(?:cd|pushd|popd)$/.test(words[0])) Object.defineProperty(words, 'cds', { value: at });
    if (L.SHELLS.has(name)) {
      const { script, file, rest, noexec } = shellArgs(words);
      // a shell's name there only stands in for one (sh -c "$x" sh <args>)
      if (script !== undefined && /^(?:ba|z|da)?sh$/.test(name) && !noexec && UNWRITTEN.test(script) && rest.length && !L.SHELLS.has(base(rest[0]))) handed.push(rest);
      if (script !== undefined) inner(script, at);
      else if (file) calls.push(words); // a script file: the call, not its text
      else for (const p of own || new Set(grouped ? every : piped)) inner(p);
      continue;
    }
    if (name === 'eval') { inner(words.slice(1).join(' ')); continue; }
    if (name === 'trap') { const t = words.slice(1).filter((w) => w !== '--'); if (t.length > 1 && !/^-/.test(t[0])) inner(t[0]); continue; }
    if (lead.some((w) => /^(?:xargs|parallel)$/.test(base(w)))) words.fed = true;
    const before = lead.filter((w) => /^GIT_\w+=/.test(w));
    if (before.length) Object.defineProperty(words, 'env', { value: before });
    calls.push(words);
    // tokens() keeps redirections and every word before the command, so it equals the call only where there is none
    if (only !== null && JSON.stringify(L.tokens(only)) === JSON.stringify(words)) lone = words;
  }
  for (const sub of subs) inner(sub);
  return { calls, handed, unread, lone };
}
const simpleCalls = (command) => readCalls(command).calls;

const quoted = (w) => (/^[A-Za-z0-9_./:@%+,=-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`);
// one call as a command line again, for the parsers that take one
const lineOf = (words) => words.map(quoted).join(' ');

module.exports = { readCalls, simpleCalls, lineOf, base };
