// hooks/scripts/gate-commands.js — the plain commands inside a shell command line, for the role gate
// (role-gate.js) and the dry-run check (scripts/lib/check-command.js).
//
// Two steps. open() reads the line as the shell nests it, which lane.js's flat reading of quotes cannot: comments are
// dropped (an apostrophe in one hid the next line), here-document bodies are taken out, and each $(...), <(...) and
// backtick is taken out whole, to be read as a script of its own. What is left holds plain words and plain quotes, and
// lane.js's word reading, unchanged, splits it into calls.
//
// Read: every command of a chain, a pipeline, a loop or a subshell; behind VAR=x, env, timeout, nohup, xargs and the
// other wrappers lane.js lists; inside bash -c '...', eval, $(...) and backticks, those of an unquoted here-document
// included; in a here-document or an echo that a shell reads as its script; across a line continuation.
// The body of a here-document is otherwise data, and so is a comment.
// Not read (this is not a shell): a command word or subcommand held in a variable or a substitution ($GH pr merge), an
// alias or a function called later, a script file, code given to another interpreter (python -c, node -e), find -exec,
// ssh, a here-string. A line whose quotes or brackets do not close is said to be unread: a shell refuses it too.
const path = require('path');
const L = require('./lane.js');

const MAX_DEPTH = 8; // scripts inside scripts
const MAX_NEST = 60; // brackets inside brackets while looking for one's end
const base = (w) => path.basename(String(w || ''));
const SUB = '$__sub'; // stands for a substitution's output: a word that is not literal

// The text with comments, here-document bodies and substitutions taken out.
// -> { flat, subs: [script], bodies: [text of each here-document], unread }
function open(text) {
  const s = text;
  const top = { subs: [], bodies: [], unread: false };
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
    const wordStart = () => i === 0 || (/[\s;&|()]/.test(s[i - 1]) && s[i - 2] !== '\\');
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        if (s[i + 1] === '\n') { i += 2; continue; }
        if (s[i + 1] === '\r' && s[i + 2] === '\n') { i += 3; continue; }
        flat += s.slice(i, i + 2); i += 2; continue;
      }
      if (c === '#' && wordStart()) { while (i < s.length && s[i] !== '\n') i++; continue; }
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
            if (a > 0) { expand(i + 3, a, sink, nest); i = a; } else i = paren(i + 1, sink, nest);
            flat += SUB;
          } else flat += s[i++];
        }
        if (i >= s.length) top.unread = true;
        flat += '"'; i++; continue;
      }
      if (c === '`') { i = tick(i, sink); flat += SUB; continue; }
      if (c === '(' && s[i + 1] === '(') {
        const a = arithmetic(i, s.length);
        if (a > 0) { expand(i + 2, a, sink, nest); i = a; flat += SUB; continue; }
      }
      if ((c === '$' || c === '<' || c === '>') && s[i + 1] === '(') {
        const a = c === '$' && s[i + 2] === '(' ? arithmetic(i + 1, s.length) : -1;
        if (a > 0) { expand(i + 3, a, sink, nest); i = a; } else i = paren(i + 1, sink, nest);
        flat += SUB; continue;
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
        if (word || quoted) pending.push({ word, tabs, quoted });
        flat += s.slice(from, i); continue;
      }
      if (c === '\n') {
        flat += c; i++;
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
        if (w && w[0] === 'case' && /(?:^|[;&|(\n]|\b(?:do|then|else))\s*$/.test(flat.slice(-12))) cases++;
        if (w && w[0] === 'esac' && cases) cases--;
      }
      if (c === '(') depth++;
      if (c === ')') {
        if (depth) depth--;
        else if (end === ')' && !cases) return { at: i + 1, flat, closed: true };
      }
      flat += c; i++;
    }
    if (end || pending.length) top.unread = true;
    return { at: s.length, flat, closed: false };
  }
  const r = commands(0, null, top.subs, 0);
  return { flat: r.flat, subs: top.subs, bodies: top.bodies, unread: top.unread };
}

// -> { calls: [[word, ...], ...], unread }: quotes and redirections taken out. A call xargs or parallel feeds has
// fed = true: it gets more words than are written here.
function readCalls(command, depth = 0) {
  if (depth > MAX_DEPTH) return { calls: [], unread: true };
  const { flat, subs, bodies, unread: broken } = open(String(command == null ? '' : command));
  const calls = [];
  let unread = broken;
  const inner = (script) => { const r = readCalls(script, depth + 1); calls.push(...r.calls); if (r.unread) unread = true; };
  const printed = [];
  let shellReads = false;
  for (const seg of L.splitCommand(flat)) {
    const all = L.stripGrammar(L.argWords(seg));
    const words = L.commandWords(all);
    if (!words.length) continue;
    const name = base(words[0]);
    if (L.SHELLS.has(name)) {
      const c = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c$/.test(w));
      const script = c > 0 ? words.slice(c + 1).find((w) => w !== '--') : undefined;
      if (script !== undefined) inner(script);
      else if (words.slice(1).some((w) => !w.startsWith('-'))) calls.push(words); // a script file: the call, not its text
      else shellReads = true;
      continue;
    }
    if (name === 'eval') { inner(words.slice(1).join(' ')); continue; }
    if (name === 'echo' || name === 'printf') printed.push(words.slice(1).join(' '));
    if (all.slice(0, Math.max(0, all.length - words.length)).some((w) => /^(?:xargs|parallel)$/.test(base(w)))) words.fed = true;
    calls.push(words);
  }
  for (const sub of subs) inner(sub);
  if (shellReads) for (const p of [...printed, ...bodies]) inner(p);
  return { calls, unread };
}
const simpleCalls = (command) => readCalls(command).calls;

const quoted = (w) => (/^[A-Za-z0-9_./:@%+,=-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`);
// one call as a command line again, for the parsers that take one
const lineOf = (words) => words.map(quoted).join(' ');

module.exports = { readCalls, simpleCalls, lineOf, base };
