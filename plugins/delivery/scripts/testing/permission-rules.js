// scripts/testing/permission-rules.js — which of a role folder's deny rules (prepare-role.js writes them to
// settings.local.json) refuses a tool call, for the test harness. Never used in production.
//
// It reads only the forms prepare-role.js writes, as Claude Code's own pages describe them ("Configure permissions",
// code.claude.com/docs/en/permissions, read 2026-12-23), and throws on any other form, so a new kind of rule is never
// silently taken as matching or not. It is not Claude Code: where the page is unclear, or a case is not handled here, it
// says "not refused", so a test does not claim a refusal that Claude Code might not make. Forms known to break that, which
// no test may use: a `case` or `[[` inside a function body, `>|`, `$[...]`, a backquoted command joined to a word, and
// `]]` inside quotes within a `[[`. Not handled, though Claude Code
// does refuse some of them: a command inside "$(...)" within double quotes, inside backquotes, inside a parenthesis that
// is no subshell (`<(...)`), on or after the line of a here-document, behind `timeout`, `nice` or `stdbuf` with options,
// or after `case`; and the command that follows an assignment holding a $(...). Reading stops at what this file cannot
// cut safely: a `case`, a `[[` that a separator splits, and double quotes with quotes of their own inside a $(...). What
// Claude Code does not match either, by that page: another spelling of the program (/bin/rm, sh -c 'rm x',
// git -C . push).
// Allow rules, and the auto mode's classifier for what no rule names, are not judged: "not refused" does not mean that a
// real session would run the command.
const path = require('path');

// Stands in a command for a $(...), whose own commands are listed apart, or an array: text no rule names. The words
// after it still belong to the outer command, so `echo $(date) at noon` runs no `at`.
const HELD = '\0';
// what a double-quoted $(...), ${...} or `...` may look like for its closing quote to be found without reading a shell
const PLAIN_IN_QUOTES = /^(?:\$\([^"'()`\\]*\)|\$\{[^"'{}`\\]*\}|`[^"'`\\]*`)/;

// The commands of a line as the rules see them: cut at the shell's separators outside quotes, subshells and $(...)
// opened up, comments left out.
function subcommands(command) {
  const text = String(command == null ? '' : command).replace(/\\\r?\n/g, ' ');
  const out = [];
  const open = []; // what is open, innermost last: { kind, end, outer }
  let cur = '';
  let q = null;
  let dollar = -1; // where the last `$` that is not escaped nor half of `$$` stands
  let stop = false;
  const cut = () => {
    const one = cur.trim();
    cur = '';
    if (!one || stop) return;
    const plain = unwrapped(one);
    if (/^case\s/.test(plain) || (/^\[\[\s/.test(plain) && !/\s\]\](?:\s|$)/.test(plain))) stop = true; else out.push(one);
  };
  for (let i = 0; i < text.length && !stop; i++) {
    const c = text[i];
    const top = open[open.length - 1];
    if (q === '"' && (c === '`' || (c === '$' && '({'.includes(text[i + 1] || ' ')))) {
      const m = PLAIN_IN_QUOTES.exec(text.slice(i));
      if (!m) { q = null; break; }
      cur += m[0]; i += m[0].length - 1;
      continue;
    }
    if (q) {
      cur += c;
      if (c === '\\' && q !== "'") cur += text[++i] || ''; else if (c === q[q.length - 1]) q = null;
      continue;
    }
    const expands = dollar === i - 1 && i > 0; // this character follows a live `$`
    if (c === '\\') { cur += c + (text[++i] || ''); continue; }
    if (c === '$') { if (!expands) dollar = i; cur += c; continue; }
    if (c === "'" || c === '"') { q = c === "'" && expands ? "$'" : c; cur += c; continue; }
    if (c === '`') break;
    if (c === '<' && text[i + 1] === '<') break;
    if (c === '#' && /(^|\s)$/.test(cur)) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (c === '{' && expands) { open.push({ kind: 'text', end: '}' }); cur += c; continue; }
    if (c === '(') {
      if (text[i + 1] === '(') break; // arithmetic: its words are no commands
      if (expands) { open.push({ kind: 'commands', end: ')', outer: cur.slice(0, -1) + HELD }); cur = ''; continue; }
      if (!cur.trim()) { open.push({ kind: 'commands', end: ')', outer: '' }); cur = ''; continue; }
      if (/[\w\]]\+?=$/.test(cur)) { open.push({ kind: 'text', end: ')', outer: cur + HELD }); cur = ''; continue; }
      open.push({ kind: 'text', end: ')' }); // a function's (), a pattern, <(...)
      cur += c;
      continue;
    }
    if (top && c === top.end) {
      open.pop();
      if (top.kind === 'commands') cut();
      cur = top.outer === undefined ? cur + c : top.outer;
      continue;
    }
    if (c === '&' && (/[<>]$/.test(cur) || text[i + 1] === '>')) { cur += c; continue; } // 2>&1, &>file
    if (';|&\n'.includes(c) && !(top && top.kind === 'text')) { cut(); continue; }
    cur += c;
  }
  // an open quote, or an open array or pattern: the last command is not complete
  if (!q && !open.some((o) => o.kind === 'text')) cut();
  return out;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'\0])*\s+/;
const WRAPPER = /^(?:(?:do|then|else|if|while|until|!|\{|time|nohup|noglob|builtin|nice)\s+|command\s+(?!-)|timeout\s+[\d.]+[smhd]?\s+|xargs\s+(?!-))/;
function unwrapped(command) {
  let text = command;
  for (let was = null; was !== text;) { was = text; text = text.replace(ASSIGNMENT, '').replace(WRAPPER, ''); }
  return text;
}

const SHELLS = ['Bash', 'Monitor']; // Monitor takes the rules written for Bash
const EDITS = ['Edit', 'Write', 'NotebookEdit']; // an Edit rule covers every file tool
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function bashRule(spec) {
  const pattern = spec.replace(/:\*$/, ' *');
  const stars = pattern.split('*').length - 1;
  // a trailing " *" that is the only star also matches the command with nothing after it
  if (stars === 1 && pattern.endsWith(' *')) return new RegExp(`^${literal(pattern.slice(0, -2))}(?: [\\s\\S]*)?$`);
  return new RegExp(`^${pattern.split('*').map(literal).join('[\\s\\S]*')}$`);
}

// whether one rule names this call; throws on a rule this file does not read
function matches(rule, toolName, input = {}) {
  const m = /^([A-Za-z]\w*)\((.+)\)$/s.exec(rule);
  if (!m) {
    if (!/^[A-Za-z][\w-]*$/.test(rule)) throw new Error(`permission-rules.js does not read the rule ${rule}`);
    return toolName === rule || (rule.startsWith('mcp__') && toolName.startsWith(`${rule}__`));
  }
  const [, tool, spec] = m;
  if (tool === 'Bash') {
    if (!SHELLS.includes(toolName) || typeof input.command !== 'string') return false;
    const re = bashRule(spec);
    return subcommands(input.command).some((c) => re.test(c) || re.test(unwrapped(c)));
  }
  const anywhere = tool === 'Edit' && /^\/\/\*\*\/([^*/]+)$/.exec(spec);
  if (!anywhere) throw new Error(`permission-rules.js does not read the rule ${rule}`);
  const file = input.file_path || input.notebook_path;
  return EDITS.includes(toolName) && typeof file === 'string' && path.basename(path.normalize(file)) === anywhere[1];
}

// the first of the settings' deny rules that refuses the call, or null
function refusingRule(settings, toolName, input) {
  const deny = (settings && settings.permissions && settings.permissions.deny) || [];
  return deny.find((rule) => matches(rule, toolName, input)) || null;
}

module.exports = { refusingRule, matches, subcommands };
